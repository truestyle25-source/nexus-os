import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { z } from 'zod';
import { avaliarStatusFiscal } from './fiscal.status.js';
import { cancelarDocumento, consultarDocumento, emitirNfceDaVenda, provedorFiscalDaEmpresa } from './nfce.service.js';
import { filialDoUsuario, exigirFilialPermitida, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { NaoEncontrado } from '../../lib/erros.js';

export async function fiscalRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/fiscal/status',
    { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] },
    async (req: FastifyRequest, reply) => {
      const tokenUser = (req as any).user as { id: string; empresaId: string };
      const user = await prisma.usuario.findUnique({
        where: { id: tokenUser.id },
        select: { empresaId: true, filialId: true },
      });
      if (!user || user.empresaId !== tokenUser.empresaId) {
        return reply.status(403).send({ error: 'Acesso fiscal não autorizado.' });
      }
      const empresa = await prisma.empresa.findUnique({
        where: { id: user.empresaId },
        select: {
          cnpj: true,
          inscricaoEstadual: true,
          cep: true,
          endereco: true,
          cidade: true,
          estado: true,
          filiais: {
            where: user.filialId ? { id: user.filialId, empresaId: user.empresaId } : undefined,
            orderBy: { nome: 'asc' },
            select: { id: true, nome: true, cnpj: true, cidade: true, estado: true },
          },
        },
      });

      if (!empresa) return reply.status(404).send({ error: 'Empresa não encontrada.' });
      const { filiais, ...cadastroEmpresa } = empresa;
      const provedor = await provedorFiscalDaEmpresa(user.empresaId);
      return avaliarStatusFiscal(cadastroEmpresa, filiais, provedor ? { provedor: 'FOCUS_NFE', ambiente: provedor.ambiente, emitirAutomatico: provedor.emitirAutomatico } : null);
    },
  );

  /* ---------------- Fase 4 · plano 3 — NFC-e pela Focus NFe ---------------- */
  const IdDoc = z.object({ id: z.string().regex(/^[a-z0-9]{20,40}$/) });
  const IdVenda = z.object({ vendaId: z.string().regex(/^[a-z0-9]{20,40}$/) });
  const camposPublicos = {
    id: true, vendaId: true, filialId: true, modelo: true, ambiente: true, status: true, numero: true, serie: true, chave: true,
    protocolo: true, mensagem: true, urlDanfe: true, urlXml: true, qrcodeUrl: true, urlConsulta: true, tentativas: true,
    autorizadaEm: true, canceladaEm: true, createdAt: true, updatedAt: true,
  } as const;
  /** Usuário limitado a uma filial só vê e mexe nas notas da filial dele (regra do P3). */
  const docDaEmpresa = async (req: FastifyRequest, id: string) => {
    const user = (req as any).user;
    const doc = await prisma.fiscalDocumento.findFirst({ where: { id, empresaId: user.empresaId }, select: { id: true, filialId: true } });
    if (!doc) throw NaoEncontrado('Documento fiscal não encontrado.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), doc.filialId);
    return doc;
  };

  app.get('/fiscal/documentos', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const q = z.object({ status: z.string().max(20).optional() }).parse(req.query ?? {});
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    const docs = await prisma.fiscalDocumento.findMany({
      where: { empresaId: user.empresaId, ...(limite ? { filialId: limite } : {}), ...(q.status ? { status: q.status } : {}) },
      select: camposPublicos, orderBy: { createdAt: 'desc' }, take: 200,
    });
    // Dados da venda para a lista (cliente, total, itens), sem custo.
    const vendas = await prisma.venda.findMany({
      where: { empresaId: user.empresaId, id: { in: docs.map((d) => d.vendaId) } },
      select: { id: true, total: true, createdAt: true, cliente: { select: { nome: true, documento: true } }, itens: { select: { quantidade: true, preco: true, produtoId: true } } },
    });
    const porVenda = new Map(vendas.map((v) => [v.id, v]));
    const produtos = await prisma.produto.findMany({ where: { empresaId: user.empresaId, id: { in: [...new Set(vendas.flatMap((v) => v.itens.map((i) => i.produtoId)))] } }, select: { id: true, nome: true } });
    const nomeDe = new Map(produtos.map((p) => [p.id, p.nome]));
    return docs.map((d) => {
      const v = porVenda.get(d.vendaId);
      return {
        ...d,
        venda: v ? {
          total: Number(v.total), data: v.createdAt, cliente: v.cliente?.nome ?? null, documento: v.cliente?.documento ?? null,
          itens: v.itens.map((i) => ({ descricao: nomeDe.get(i.produtoId) ?? 'Produto', qtd: Number(i.quantidade), valor: Number(i.preco) })),
        } : null,
      };
    });
  });

  app.get('/fiscal/vendas/:vendaId/nfce', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { vendaId } = IdVenda.parse(req.params);
    const doc = await prisma.fiscalDocumento.findFirst({ where: { empresaId: user.empresaId, vendaId, modelo: 'NFCE' }, select: camposPublicos });
    if (!doc) throw NaoEncontrado('Esta venda ainda não tem NFC-e.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), doc.filialId);
    return doc;
  });

  app.post('/fiscal/vendas/:vendaId/nfce', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { vendaId } = IdVenda.parse(req.params);
    const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId: user.empresaId }, select: { filialId: true } });
    if (!venda) throw NaoEncontrado('Venda não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), venda.filialId);
    const doc = await emitirNfceDaVenda(user.empresaId, vendaId, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id }, select: camposPublicos });
  });

  app.post('/fiscal/documentos/:id/consultar', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    await docDaEmpresa(req, id);
    await consultarDocumento(user.empresaId, id, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id }, select: camposPublicos });
  });

  app.post('/fiscal/documentos/:id/cancelar', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'cancelar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    const { justificativa } = z.object({ justificativa: z.string().max(255) }).parse(req.body ?? {});
    await docDaEmpresa(req, id);
    await cancelarDocumento(user.empresaId, id, justificativa, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id }, select: camposPublicos });
  });
}
