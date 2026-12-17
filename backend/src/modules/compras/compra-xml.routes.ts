import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { temPermissao } from '../../lib/permissoes.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { analisarXml, importarXml } from './xml-entrada.service.js';
import { exigirFilialDeCompra } from './escopo-compras.js';

/** Entrada de mercadoria pelo XML da NF-e do fornecedor (plano de melhoria 1.6). */
const xmlSchema = z.string().min(50, 'Envie o conteúdo do XML.').max(5_000_000, 'XML grande demais.');
const LIMITE_CORPO = 6 * 1024 * 1024;

export async function compraXmlRoutes(app: FastifyInstance): Promise<void> {
  const criar = [app.authenticate, await permissaoMiddleware('compras', 'criar')];

  app.post('/api/v1/compras/xml/analisar', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const { xml } = z.object({ xml: xmlSchema }).parse(req.body);
    return analisarXml(req.user.empresaId, xml);
  });

  app.post('/api/v1/compras/xml/importar', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req, reply) => {
    const d = z.object({
      xml: xmlSchema,
      filialId: z.string().min(1),
      receber: z.boolean().default(true),
      observacoes: z.string().trim().max(1000).nullable().optional(),
      vinculos: z.array(z.object({ nItem: z.number().int().min(1), produtoId: z.string().min(1), fator: z.number().finite().positive().max(1e6).nullable().optional() })).min(1).max(990),
    }).parse(req.body);
    await exigirFilialDeCompra(req, d.filialId);
    // Dar entrada no estoque é um recebimento: exige também compras.editar (a mesma regra da tela de recebimento).
    if (d.receber && !(await temPermissao(req.user.id, 'compras', 'editar'))) throw new ErroDeNegocio('Dar entrada no estoque exige a permissão compras.editar.', 403);
    const r = await importarXml({
      empresaId: req.user.empresaId, usuarioId: req.user.id, xml: d.xml, filialId: d.filialId, vinculos: d.vinculos, receber: d.receber,
      observacoes: d.observacoes, podeAprovar: await temPermissao(req.user.id, 'compras', 'administrar'),
    });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Compra', entidadeId: r.compraId, origem: 'IMPORTADO', ip: req.ip,
      contexto: `Entrada pelo XML da NF-e${r.recebida ? ' → estoque e contas a pagar' : ''}${r.fornecedorNovo ? ' (fornecedor cadastrado pela nota)' : ''}`,
      valorNovo: { numero: r.numero, itens: r.itens, valorTotal: r.valorTotal, recebida: r.recebida },
    });
    return reply.status(201).send(r);
  });
}
