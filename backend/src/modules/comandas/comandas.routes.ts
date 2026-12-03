import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import {
  abrirComanda, avancarCozinha, cancelarItem, concluirComanda, detalharComanda, fecharParaCaixa, filaCozinha, lancarItem,
  margensDoCardapio, normalizarOpcoes, reabrirComanda, totaisDaConta, transferirItens,
} from './comandas.service.js';

export async function comandasRoutes(app: FastifyInstance) {
  const ver = { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] };
  const lancar = { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'criar')] };
  const id = z.object({ id: z.string().min(1) });

  app.get('/comandas', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), status: z.enum(['ABERTA', 'FECHANDO', 'PAGA', 'CANCELADA', 'ATIVAS']).default('ATIVAS') }).parse(req.query);
    const comandas = await prisma.comanda.findMany({
      where: { empresaId: req.user.empresaId, ...(q.filialId ? { filialId: q.filialId } : {}), status: q.status === 'ATIVAS' ? { in: ['ABERTA', 'FECHANDO'] } : q.status },
      include: { itens: { select: { quantidade: true, precoUnit: true, canceladoEm: true, statusCozinha: true } } },
      orderBy: [{ tipo: 'asc' }, { abertaEm: 'asc' }], take: 300,
    });
    return comandas.map(({ itens, ...c }) => ({
      ...c, totais: totaisDaConta(itens, Number(c.taxaServicoPct), c.pessoas), itens: itens.filter((i) => !i.canceladoEm).length,
      prontosParaServir: itens.filter((i) => !i.canceladoEm && i.statusCozinha === 'PRONTO').length,
    }));
  });

  app.post('/comandas', lancar, async (req: any, reply) => {
    const d = z.object({
      filialId: z.string().min(1), tipo: z.enum(['MESA', 'COMANDA', 'BALCAO', 'ENTREGA']).default('MESA'), identificacao: z.string().trim().min(1).max(30),
      pessoas: z.number().int().min(1).max(100).optional().nullable(), clienteNome: z.string().max(80).optional().nullable(), taxaServicoPct: z.number().min(0).max(20).default(0),
    }).parse(req.body);
    return reply.status(201).send(await abrirComanda({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d }));
  });

  app.get('/comandas/:id', ver, async (req: any) => detalharComanda(req.user.empresaId, id.parse(req.params).id));

  app.patch('/comandas/:id', lancar, async (req: any) => {
    const d = z.object({ pessoas: z.number().int().min(1).max(100).nullable().optional(), taxaServicoPct: z.number().min(0).max(20).optional(), clienteNome: z.string().max(80).nullable().optional() }).parse(req.body);
    const cid = id.parse(req.params).id;
    await detalharComanda(req.user.empresaId, cid);
    await prisma.comanda.update({ where: { id: cid }, data: d });
    return detalharComanda(req.user.empresaId, cid);
  });

  app.post('/comandas/:id/itens', lancar, async (req: any, reply) => {
    const d = z.object({
      produtoId: z.string().min(1), quantidade: z.number().positive().max(999).default(1),
      escolhas: z.array(z.object({ grupo: z.string().max(40), nome: z.string().max(40) })).max(40).default([]), observacao: z.string().max(140).optional().nullable(),
    }).parse(req.body);
    return reply.status(201).send(await lancarItem({ empresaId: req.user.empresaId, usuarioId: req.user.id, comandaId: id.parse(req.params).id, ...d }));
  });

  app.post('/comandas/itens/:id/cancelar', lancar, async (req: any) => {
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(140) }).parse(req.body);
    const itemId = id.parse(req.params).id;
    const r = await cancelarItem({ empresaId: req.user.empresaId, usuarioId: req.user.id, itemId, motivo });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EXCLUIR', entidade: 'ComandaItem', entidadeId: itemId, valorNovo: { motivo, nome: r.nome }, origem: 'MANUAL', ip: req.ip, contexto: 'Item cancelado na comanda' });
    return r;
  });

  app.post('/comandas/:id/transferir', lancar, async (req: any) => {
    const d = z.object({ paraId: z.string().min(1), itemIds: z.array(z.string()).max(200).optional() }).parse(req.body);
    return transferirItens({ empresaId: req.user.empresaId, deId: id.parse(req.params).id, paraId: d.paraId, itemIds: d.itemIds });
  });

  app.post('/comandas/:id/fechar', lancar, async (req: any) => fecharParaCaixa(req.user.empresaId, id.parse(req.params).id));
  app.post('/comandas/:id/reabrir', lancar, async (req: any) => reabrirComanda(req.user.empresaId, id.parse(req.params).id));
  app.post('/comandas/:id/concluir', lancar, async (req: any) => {
    const { vendaId } = z.object({ vendaId: z.string().min(1).nullable().default(null) }).parse(req.body ?? {});
    return concluirComanda(req.user.empresaId, id.parse(req.params).id, vendaId);
  });
  app.post('/comandas/:id/cancelar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'cancelar')] }, async (req: any) => {
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(140) }).parse(req.body);
    const cid = id.parse(req.params).id;
    const c = await detalharComanda(req.user.empresaId, cid);
    if (c.status === 'PAGA') throw new Error('Comanda já paga não pode ser cancelada aqui.');
    await prisma.comanda.update({ where: { id: cid }, data: { status: 'CANCELADA', fechadaEm: new Date(), observacao: motivo } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EXCLUIR', entidade: 'Comanda', entidadeId: cid, valorNovo: { motivo, total: c.totais.total }, origem: 'MANUAL', ip: req.ip, contexto: 'Comanda cancelada' });
    return { ok: true };
  });

  // ---- Cozinha ----
  app.get('/cozinha/pedidos', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional() }).parse(req.query);
    return filaCozinha(req.user.empresaId, q.filialId);
  });
  app.post('/cozinha/itens/:id/avancar', ver, async (req: any) => {
    const { status } = z.object({ status: z.enum(['PENDENTE', 'PREPARANDO', 'PRONTO', 'ENTREGUE']).optional() }).parse(req.body ?? {});
    return avancarCozinha(req.user.empresaId, id.parse(req.params).id, status);
  });

  // ---- Cardápio: escolhas do preparo e custo do prato ----
  app.get('/cardapio/margens', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'visualizar')] }, async (req: any) => margensDoCardapio(req.user.empresaId));
  app.get('/produtos/:id/opcoes-preparo', ver, async (req: any) => {
    const p = await prisma.produto.findFirst({ where: { id: id.parse(req.params).id, empresaId: req.user.empresaId }, select: { opcoesPreparo: true } });
    return normalizarOpcoes(p?.opcoesPreparo);
  });
  app.put('/produtos/:id/opcoes-preparo', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'editar')] }, async (req: any) => {
    const pid = id.parse(req.params).id;
    const grupos = normalizarOpcoes(req.body);
    const ids = grupos.flatMap((g) => g.opcoes.map((o) => o.produtoId)).filter((x): x is string => Boolean(x));
    if (ids.length) {
      const n = await prisma.produto.count({ where: { empresaId: req.user.empresaId, id: { in: ids } } });
      if (n !== new Set(ids).size) throw new Error('Algum adicional aponta para um produto que não é desta empresa.');
    }
    const r = await prisma.produto.updateMany({ where: { id: pid, empresaId: req.user.empresaId }, data: { opcoesPreparo: grupos as any } });
    if (!r.count) throw new Error('Produto não encontrado.');
    return grupos;
  });
}
