import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { z } from 'zod';
import QRCode from 'qrcode';
import { avaliarStatusFiscal } from './fiscal.status.js';
import { cancelarDocumento, consultarDocumento, emitirNfceDaVenda, emitirNfeDaVenda, provedorFiscalDaEmpresa } from './nfce.service.js';
import { filialDoUsuario, exigirFilialPermitida, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { emitirNfeDevolucao, emitirNfeTransferencia } from './notas-avulsas.service.js';
import { apuracaoDoMes, gerarSpedContribuicoes, gerarSpedFiscal } from './sped/sped.service.js';
import { cadastrarNaFocus, situacaoCertificado } from './focus-revenda.service.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { emitirCartaCorrecao, inutilizarNumeracao, lacunasNumeracao, listarPendencias, pacoteDoMes, reprocessarPendencias } from './fiscal-atencao.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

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
    origem: true, devolucaoId: true, transferenciaId: true, valorTotal: true,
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
      where: { empresaId: user.empresaId, id: { in: docs.map((d) => d.vendaId).filter((v): v is string => Boolean(v)) } },
      select: { id: true, total: true, createdAt: true, cliente: { select: { nome: true, documento: true } }, itens: { select: { quantidade: true, preco: true, produtoId: true } } },
    });
    const porVenda = new Map(vendas.map((v) => [v.id, v]));
    const produtos = await prisma.produto.findMany({ where: { empresaId: user.empresaId, id: { in: [...new Set(vendas.flatMap((v) => v.itens.map((i) => i.produtoId)))] } }, select: { id: true, nome: true } });
    const nomeDe = new Map(produtos.map((p) => [p.id, p.nome]));
    return docs.map((d) => {
      const v = d.vendaId ? porVenda.get(d.vendaId) : undefined;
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

  /**
   * Próxima fase · item 6 — dados da NFC-e para o cupom do PDV (permissão do PDV, não da tela Fiscal).
   * `automatica`: a empresa emite NFC-e sozinha após a venda (o PDV espera alguns segundos pela nota
   * antes de imprimir). Só a nota AUTORIZADA traz chave e QR; o QR é a URL oficial devolvida pela SEFAZ.
   */
  app.get('/pdv/vendas/:vendaId/nfce-cupom', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { vendaId } = IdVenda.parse(req.params);
    const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId: user.empresaId }, select: { filialId: true } });
    if (!venda) throw NaoEncontrado('Venda não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), venda.filialId);
    const [provedor, doc] = await Promise.all([
      provedorFiscalDaEmpresa(user.empresaId).catch(falhaIgnorada('fiscal/fiscal.routes', null)),
      prisma.fiscalDocumento.findFirst({ where: { empresaId: user.empresaId, vendaId, modelo: 'NFCE' }, select: { status: true, ambiente: true, numero: true, serie: true, chave: true, protocolo: true, qrcodeUrl: true, urlConsulta: true, autorizadaEm: true } }),
    ]);
    const automatica = !!provedor?.emitirAutomatico;
    if (!doc || doc.status !== 'AUTORIZADO' || !doc.chave) return { automatica, status: doc?.status ?? null };
    const qrcode = doc.qrcodeUrl && /^https:\/\//.test(doc.qrcodeUrl)
      ? await QRCode.toDataURL(doc.qrcodeUrl, { errorCorrectionLevel: 'M', margin: 1, width: 240 }).catch(falhaIgnorada('fiscal/fiscal.routes', null))
      : null;
    return {
      automatica, status: doc.status, ambiente: doc.ambiente, numero: doc.numero, serie: doc.serie, chave: doc.chave,
      protocolo: doc.protocolo, urlConsulta: doc.urlConsulta, autorizadaEm: doc.autorizadaEm, qrcode,
    };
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

  // Próxima fase · item 7 — NF-e (modelo 55) para venda a empresa (cliente com CNPJ).
  app.get('/fiscal/vendas/:vendaId/nfe', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { vendaId } = IdVenda.parse(req.params);
    const doc = await prisma.fiscalDocumento.findFirst({ where: { empresaId: user.empresaId, vendaId, modelo: 'NFE' }, select: camposPublicos });
    if (!doc) throw NaoEncontrado('Esta venda ainda não tem NF-e.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), doc.filialId);
    return doc;
  });

  app.post('/fiscal/vendas/:vendaId/nfe', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { vendaId } = IdVenda.parse(req.params);
    const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId: user.empresaId }, select: { filialId: true, status: true } });
    if (!venda) throw NaoEncontrado('Venda não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), venda.filialId);
    if (venda.status !== 'FINALIZADA') throw new ErroDeNegocio('Só venda finalizada recebe NF-e.', 409);
    const doc = await emitirNfeDaVenda(user.empresaId, vendaId, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id }, select: camposPublicos });
  });

  app.post('/fiscal/documentos/:id/consultar', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    await docDaEmpresa(req, id);
    await consultarDocumento(user.empresaId, id, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id }, select: camposPublicos });
  });

  /* ---------------- Plano de melhoria, Fase 1 (fiscal) ---------------- */

  // 1.2 Notas que precisam de atenção (rejeitadas, sem resposta, pendentes, contingência, vendas sem nota).
  app.get('/fiscal/pendencias', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    return listarPendencias(user.empresaId, await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS));
  });

  app.post('/fiscal/pendencias/tentar-de-novo', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { ids } = z.object({ ids: z.array(z.string().regex(/^[a-z0-9]{20,40}$/)).max(50).optional() }).parse(req.body ?? {});
    return reprocessarPendencias(user.empresaId, await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), user.id, ids);
  });

  // 1.3 Inutilização de numeração.
  app.get('/fiscal/inutilizacoes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const [registros, lacunas] = await Promise.all([
      prisma.fiscalInutilizacao.findMany({ where: { empresaId: user.empresaId }, orderBy: { createdAt: 'desc' }, take: 100 }),
      lacunasNumeracao(user.empresaId),
    ]);
    return { registros, lacunas };
  });

  app.post('/fiscal/inutilizacoes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'cancelar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const d = z.object({
      modelo: z.enum(['NFCE', 'NFE']), serie: z.string().trim().max(3),
      numeroInicial: z.coerce.number().int().positive(), numeroFinal: z.coerce.number().int().positive(),
      justificativa: z.string().max(255), filialId: z.string().max(40).optional(),
    }).parse(req.body ?? {});
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    if (limite && d.filialId && d.filialId !== limite) exigirFilialPermitida(limite, d.filialId);
    return inutilizarNumeracao(user.empresaId, user.id, { ...d, filialId: limite ?? d.filialId ?? null });
  });

  // 1.4 Carta de correção (NF-e).
  app.get('/fiscal/documentos/:id/cartas-correcao', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    await docDaEmpresa(req, id);
    return prisma.fiscalCartaCorrecao.findMany({ where: { empresaId: user.empresaId, documentoId: id }, orderBy: { createdAt: 'desc' } });
  });

  app.post('/fiscal/documentos/:id/carta-correcao', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    const { correcao } = z.object({ correcao: z.string().max(1000) }).parse(req.body ?? {});
    await docDaEmpresa(req, id);
    return emitirCartaCorrecao(user.empresaId, id, correcao, user.id);
  });

  // 1.8 Enviar o mês ao contador: .zip com os XMLs e o resumo.
  app.get('/fiscal/contador/:mes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest, reply) => {
    const user = (req as any).user;
    const { mes } = z.object({ mes: z.string().regex(/^\d{4}-\d{2}$/) }).parse(req.params);
    const pacote = await pacoteDoMes(user.empresaId, mes, await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS));
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="${pacote.nome}"`);
    reply.header('X-Notas', String(pacote.notas));
    reply.header('X-Arquivos-Faltando', String(pacote.faltando));
    return reply.send(pacote.buffer);
  });

  // Fase 2 · NF-e de devolução (volta da mercadoria do cliente) e de transferência entre lojas.
  app.post('/fiscal/devolucoes/:id/nfe', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    const dev = await prisma.devolucaoVenda.findFirst({ where: { id, empresaId: user.empresaId }, select: { vendaId: true } });
    if (!dev) throw NaoEncontrado('Devolução não encontrada.');
    const venda = await prisma.venda.findFirst({ where: { id: dev.vendaId, empresaId: user.empresaId }, select: { filialId: true } });
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), venda?.filialId ?? null);
    const doc = await emitirNfeDevolucao(user.empresaId, id, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id }, select: camposPublicos });
  });

  // Devoluções e transferências recentes com a situação da NF-e (para emitir à mão o que não saiu sozinho).
  app.get('/fiscal/avulsas', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { dias } = z.object({ dias: z.coerce.number().int().min(1).max(180).default(60) }).parse(req.query);
    const desde = new Date(Date.now() - dias * 86_400_000);
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    const devs = await prisma.devolucaoVenda.findMany({ where: { empresaId: user.empresaId, createdAt: { gte: desde } }, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, vendaId: true, valor: true, motivo: true, destino: true, createdAt: true } });
    const vendas = await prisma.venda.findMany({ where: { empresaId: user.empresaId, id: { in: devs.map((d) => d.vendaId) } }, select: { id: true, total: true, filialId: true } });
    const vendaDe = new Map(vendas.map((v) => [v.id, v]));
    const comNota = new Set((await prisma.fiscalDocumento.findMany({ where: { empresaId: user.empresaId, vendaId: { in: devs.map((d) => d.vendaId) }, status: 'AUTORIZADO', origem: 'VENDA' }, select: { vendaId: true } })).map((d) => d.vendaId));
    const trs = await prisma.transferenciaEstoque.findMany({ where: { empresaId: user.empresaId, enviadoEm: { gte: desde }, status: { not: 'CANCELADA' }, ...(limite ? { filialOrigemId: limite } : {}) }, orderBy: { enviadoEm: 'desc' }, take: 200, select: { id: true, documento: true, produtoId: true, filialOrigemId: true, filialDestinoId: true, quantidade: true, status: true, enviadoEm: true } });
    const docs = await prisma.fiscalDocumento.findMany({ where: { empresaId: user.empresaId, OR: [{ devolucaoId: { in: devs.map((d) => d.id) } }, { transferenciaId: { in: trs.map((t) => t.id) } }] }, orderBy: { createdAt: 'desc' }, select: { ...camposPublicos, devolucaoId: true, transferenciaId: true } });
    const docDe = (campo: 'devolucaoId' | 'transferenciaId', id: string) => docs.find((d: any) => d[campo] === id) ?? null;
    const [prods, filiais] = await Promise.all([
      prisma.produto.findMany({ where: { empresaId: user.empresaId, id: { in: [...new Set(trs.map((t) => t.produtoId))] } }, select: { id: true, nome: true } }),
      prisma.filial.findMany({ where: { empresaId: user.empresaId }, select: { id: true, nome: true, cnpj: true } }),
    ]);
    const nomeFilial = (id: string) => filiais.find((f) => f.id === id)?.nome ?? '—';
    const cnpj = (id: string) => String(filiais.find((f) => f.id === id)?.cnpj ?? '').replace(/\D/g, '');
    return {
      devolucoes: devs.filter((d) => !limite || vendaDe.get(d.vendaId)?.filialId === limite).map((d) => ({
        id: d.id, vendaId: d.vendaId, vendaTotal: Number(vendaDe.get(d.vendaId)?.total ?? 0), valor: Number(d.valor), motivo: d.motivo, destino: d.destino, em: d.createdAt,
        vendaTemNota: comNota.has(d.vendaId), nota: docDe('devolucaoId', d.id),
      })),
      transferencias: trs.map((t) => ({
        id: t.id, documento: t.documento, produto: prods.find((p) => p.id === t.produtoId)?.nome ?? '—', quantidade: Number(t.quantidade), status: t.status, em: t.enviadoEm,
        origem: nomeFilial(t.filialOrigemId), destino: nomeFilial(t.filialDestinoId),
        pedeNota: cnpj(t.filialOrigemId).length === 14 && cnpj(t.filialDestinoId).length === 14 && cnpj(t.filialOrigemId) !== cnpj(t.filialDestinoId),
        nota: docDe('transferenciaId', t.id),
      })),
    };
  });

  app.post('/fiscal/transferencias/:id/nfe', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'criar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = IdDoc.parse(req.params);
    const t = await prisma.transferenciaEstoque.findFirst({ where: { id, empresaId: user.empresaId }, select: { filialOrigemId: true } });
    if (!t) throw NaoEncontrado('Transferência não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), t.filialOrigemId);
    const doc = await emitirNfeTransferencia(user.empresaId, id, user.id);
    return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id }, select: camposPublicos });
  });

  // ---------------- Fase 2: SPED, apuração mensal, configuração do SPED e certificado A1 (revenda Focus)
  const Mes = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
  const entregarArquivo = (reply: any, r: { texto: string; erros: string[]; avisos: string[]; nome: string; hash: string }, forcar: boolean) => {
    if (r.erros.length && !forcar) return reply.status(422).send({ error: 'O arquivo tem pendências. Corrija ou baixe assim mesmo para conferir no PVA.', erros: r.erros, avisos: r.avisos });
    reply.header('Content-Type', 'text/plain; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${r.nome}"`);
    reply.header('X-Pendencias', String(r.erros.length));
    reply.header('X-Hash', r.hash);
    return reply.send(r.texto);
  };

  app.get('/fiscal/sped/icms-ipi/:mes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest, reply) => {
    const user = (req as any).user;
    const { mes } = Mes.parse(req.params);
    const q = z.object({ filialId: z.string().min(1), inventario: z.enum(['0', '1']).default('0'), forcar: z.enum(['0', '1']).default('0') }).parse(req.query);
    exigirFilialPermitida(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), q.filialId);
    const r = await gerarSpedFiscal(user.empresaId, mes, q.filialId, user.id, { inventario: q.inventario === '1' });
    return entregarArquivo(reply, r, q.forcar === '1');
  });

  app.get('/fiscal/sped/contribuicoes/:mes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest, reply) => {
    const user = (req as any).user;
    const { mes } = Mes.parse(req.params);
    const q = z.object({ forcar: z.enum(['0', '1']).default('0') }).parse(req.query);
    // Arquivo da empresa inteira: só quem enxerga todas as filiais.
    if (await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS)) throw new ErroDeNegocio('A EFD-Contribuições é da empresa inteira: peça a quem gerencia todas as filiais.', 403);
    return entregarArquivo(reply, await gerarSpedContribuicoes(user.empresaId, mes, user.id), q.forcar === '1');
  });

  app.get('/fiscal/apuracao/:mes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { mes } = Mes.parse(req.params);
    const q = z.object({ filialId: z.string().optional() }).parse(req.query);
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    exigirFilialPermitida(limite, q.filialId);
    return apuracaoDoMes(user.empresaId, mes, q.filialId ?? limite ?? null);
  });

  app.get('/fiscal/apuracoes', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const q = z.object({ tipo: z.enum(['EFD_ICMS_IPI', 'EFD_CONTRIBUICOES']).optional() }).parse(req.query);
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    return prisma.apuracaoFiscal.findMany({
      where: { empresaId: user.empresaId, ...(q.tipo ? { tipo: q.tipo } : {}), ...(limite ? { filialId: limite } : {}) },
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, filialId: true, mes: true, tipo: true, valores: true, erros: true, avisos: true, hashArquivo: true, linhas: true, geradoPorId: true, createdAt: true },
    });
  });

  app.put('/fiscal/configuracao-sped', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'editar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const opc = (max: number) => z.string().trim().max(max).optional().nullable();
    const d = z.object({
      codigoMunicipio: z.string().regex(/^\d{7}$/, 'Código IBGE tem 7 dígitos.').optional().nullable(),
      spedPerfil: z.enum(['A', 'B', 'C']).optional(),
      contador: z.object({ nome: z.string().trim().min(3).max(100), cpf: z.string().regex(/^\D*(\d\D*){11}$/, 'CPF com 11 dígitos.'), crc: z.string().trim().min(3).max(15), cnpj: opc(18), cep: opc(9), endereco: opc(60), numero: opc(10), bairro: opc(60), telefone: opc(20), email: z.string().email().max(120).optional().nullable(), codigoMunicipio: z.string().regex(/^\d{7}$/).optional().nullable() }).optional(),
    }).parse(req.body ?? {});
    const antes = await prisma.empresa.findUnique({ where: { id: user.empresaId }, select: { codigoMunicipio: true, spedPerfil: true, contadorDados: true } });
    const depois = await prisma.empresa.update({
      where: { id: user.empresaId },
      data: { ...(d.codigoMunicipio !== undefined ? { codigoMunicipio: d.codigoMunicipio } : {}), ...(d.spedPerfil ? { spedPerfil: d.spedPerfil } : {}), ...(d.contador ? { contadorDados: d.contador } : {}) },
      select: { codigoMunicipio: true, spedPerfil: true, contadorDados: true },
    });
    await registrarAuditoria({ usuarioId: user.id, empresaId: user.empresaId, acao: 'EDITAR', entidade: 'Empresa', entidadeId: user.empresaId, valorAnterior: antes as any, valorNovo: depois as any, origem: 'MANUAL', ip: req.ip, contexto: 'Configuração do SPED (contador, município, perfil)' });
    return depois;
  });

  app.get('/fiscal/certificado', { preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'visualizar')] }, async (req: FastifyRequest) =>
    situacaoCertificado((req as any).user.empresaId));

  app.post('/fiscal/certificado', { bodyLimit: 256 * 1024, preHandler: [app.authenticate, await permissaoMiddleware('fiscal', 'editar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const d = z.object({
      certificadoBase64: z.string().min(100).max(200_000), senha: z.string().min(1).max(200),
      cscProducao: z.string().max(64).optional().nullable(), idTokenProducao: z.number().int().positive().optional().nullable(),
      cscHomologacao: z.string().max(64).optional().nullable(), idTokenHomologacao: z.number().int().positive().optional().nullable(),
    }).parse(req.body ?? {});
    const r = await cadastrarNaFocus(user.empresaId, user.id, d);
    // Auditoria sem o arquivo e sem a senha.
    await registrarAuditoria({ usuarioId: user.id, empresaId: user.empresaId, acao: 'EDITAR', entidade: 'CertificadoA1', entidadeId: user.empresaId, valorNovo: { validoAte: r.certificadoValidoAte, renovado: r.renovado, ambiente: r.ambiente }, origem: 'MANUAL', ip: req.ip, contexto: 'Certificado A1 enviado à Focus (revenda)' });
    return r;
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
