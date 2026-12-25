import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { temPermissao } from '../../lib/permissoes.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { acharFornecedor, analisarXml, importarXml, lerNotaEntrada } from './xml-entrada.service.js';
import { notaLigadaAoPedido, pedidosDaNota } from './nota-pedido.service.js';
import { aplicarPrecos, precosParaRever } from './preco-margem.service.js';
import { exigirCompraVisivel, exigirFilialDeCompra, limiteDeCompras } from './escopo-compras.js';
import { prisma } from '../../lib/prisma.js';

/** Entrada de mercadoria pelo XML da NF-e do fornecedor (plano de melhoria 1.6). */
const xmlSchema = z.string().min(50, 'Envie o conteúdo do XML.').max(5_000_000, 'XML grande demais.');
const LIMITE_CORPO = 6 * 1024 * 1024;

export async function compraXmlRoutes(app: FastifyInstance): Promise<void> {
  const criar = [app.authenticate, await permissaoMiddleware('compras', 'criar')];

  app.post('/api/v1/compras/xml/analisar', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const { xml } = z.object({ xml: xmlSchema }).parse(req.body);
    return analisarXml(req.user.empresaId, xml);
  });

  /** Pedidos em aberto deste fornecedor e, com um escolhido, o que veio diferente do pedido. */
  app.post('/api/v1/compras/xml/pedidos', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const d = z.object({
      xml: xmlSchema, filialId: z.string().min(1), compraId: z.string().min(1).nullable().optional(),
      vinculos: z.array(z.object({ nItem: z.number().int().min(1), produtoId: z.string().min(1), fator: z.number().finite().positive().max(1e6) })).max(990),
    }).parse(req.body);
    await exigirFilialDeCompra(req, d.filialId);
    if (!(await notaLigadaAoPedido(req.user.empresaId))) return { pedidos: [], comparacao: null };
    const nota = lerNotaEntrada(d.xml);
    const fornecedor = await acharFornecedor(prisma, req.user.empresaId, nota.emitente.documento);
    return pedidosDaNota({
      empresaId: req.user.empresaId, fornecedorId: fornecedor?.id ?? null, filialId: d.filialId, compraId: d.compraId,
      linhas: d.vinculos.flatMap((v) => {
        const i = nota.itens.find((x) => x.nItem === v.nItem);
        return i ? [{ produtoId: v.produtoId, quantidade: Math.round(i.quantidade * v.fator * 1000) / 1000, valor: i.valorProdutos - i.desconto }] : [];
      }),
    });
  });

  /** Produtos e kits cujo custo subiu nesta compra, com o preço que mantém a margem. */
  app.get('/api/v1/compras/:id/precos-para-rever', { preHandler: [app.authenticate, await permissaoMiddleware('compras', 'visualizar'), await permissaoMiddleware('custos', 'visualizar')] }, async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(40) }).parse(req.params);
    await exigirCompraVisivel(req, id);
    if (!(await notaLigadaAoPedido(req.user.empresaId))) return { itens: [] };
    return { itens: await precosParaRever(req.user.empresaId, id, await limiteDeCompras(req)) };
  });

  app.post('/api/v1/compras/:id/precos-para-rever', { preHandler: [app.authenticate, await permissaoMiddleware('produtos', 'editar'), await permissaoMiddleware('custos', 'visualizar')] }, async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(40) }).parse(req.params);
    const { itens } = z.object({
      itens: z.array(z.object({ produtoId: z.string().min(1), filialId: z.string().min(1).nullable().optional(), precoAtual: z.number().finite().positive(), precoNovo: z.number().finite().positive().max(99_999_999) })).min(1).max(990),
    }).parse(req.body);
    await exigirCompraVisivel(req, id);
    if (!(await notaLigadaAoPedido(req.user.empresaId))) throw new ErroDeNegocio('A sugestão de preço está desligada em Configurações › Estoque.', 409);
    const feitos = await aplicarPrecos({ empresaId: req.user.empresaId, usuarioId: req.user.id, compraId: id, limiteFilial: await limiteDeCompras(req), itens });
    for (const f of feitos) {
      await registrarAuditoria({
        usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Produto', entidadeId: f.produtoId, origem: 'MANUAL', ip: req.ip,
        contexto: 'Preço revisto depois da entrada da compra', valorAnterior: { precoVenda: f.de, filialId: f.filialId }, valorNovo: { precoVenda: f.para, filialId: f.filialId },
      });
    }
    return { alterados: feitos.length };
  });

  app.post('/api/v1/compras/xml/importar', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req, reply) => {
    const d = z.object({
      xml: xmlSchema,
      filialId: z.string().min(1),
      receber: z.boolean().default(true),
      observacoes: z.string().trim().max(1000).nullable().optional(),
      compraId: z.string().min(1).nullable().optional(),
      vinculos: z.array(z.object({ nItem: z.number().int().min(1), produtoId: z.string().min(1), fator: z.number().finite().positive().max(1e6).nullable().optional() })).min(1).max(990),
    }).parse(req.body);
    await exigirFilialDeCompra(req, d.filialId);
    if (d.compraId) await exigirCompraVisivel(req, d.compraId);
    // Dar entrada no estoque é um recebimento: exige também compras.editar (a mesma regra da tela de recebimento).
    if (d.receber && !(await temPermissao(req.user.id, 'compras', 'editar'))) throw new ErroDeNegocio('Dar entrada no estoque exige a permissão compras.editar.', 403);
    const r = await importarXml({
      empresaId: req.user.empresaId, usuarioId: req.user.id, xml: d.xml, filialId: d.filialId, vinculos: d.vinculos, receber: d.receber,
      observacoes: d.observacoes, compraId: d.compraId, podeAprovar: await temPermissao(req.user.id, 'compras', 'administrar'),
    });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId: req.user.empresaId, acao: r.pedido ? 'EDITAR' : 'CRIAR', entidade: 'Compra', entidadeId: r.compraId, origem: 'IMPORTADO', ip: req.ip,
      contexto: `Entrada pelo XML da NF-e${r.pedido ? ' dentro do pedido' : ''}${r.recebida ? ' → estoque e contas a pagar' : ''}${r.fornecedorNovo ? ' (fornecedor cadastrado pela nota)' : ''}`,
      valorNovo: { numero: r.numero, itens: r.itens, valorTotal: r.valorTotal, recebida: r.recebida },
    });
    return reply.status(201).send(r);
  });
}
