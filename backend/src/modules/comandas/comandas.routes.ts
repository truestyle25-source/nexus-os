import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { faltasDeIngredientes } from './operacao-restaurante.service.js';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { filialDoUsuario, exigirFilialPermitida, filtroDeFilial, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { temPermissao } from '../../lib/permissoes.js';
import {
  abrirComanda, avancarCozinha, cancelarItem, concluirComanda, detalharComanda, fecharParaCaixa, filaCozinha, lancarItem,
  margensDoCardapio, normalizarOpcoes, reabrirComanda, totaisDaConta, transferirItens,
} from './comandas.service.js';
import { enfileirarItem } from './alimentacao.service.js';
import { exigirContaLivreDoMonitor } from './monitor-mesa.service.js';

export async function comandasRoutes(app: FastifyInstance) {
  const ver = { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] };
  const lancar = { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'criar')] };
  const id = z.object({ id: z.string().min(1) });
  // D6 (SIM-C) — mesma regra de filial do PDV e das vendas: quem tem filial definida só vê e
  // mexe nas mesas/comandas e na cozinha da própria filial (de outra filial = "não encontrada").
  const limite = (req: any) => filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
  const naFilial = async (req: any, comandaId: string) => {
    const lim = await limite(req);
    if (!lim) return;
    const c = await prisma.comanda.findFirst({ where: { id: comandaId, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!c || c.filialId !== lim) throw NaoEncontrado('Comanda não encontrada.');
  };
  const itemNaFilial = async (req: any, itemId: string) => {
    const lim = await limite(req);
    if (!lim) return;
    const i = await prisma.comandaItem.findFirst({ where: { id: itemId, empresaId: req.user.empresaId }, select: { comanda: { select: { filialId: true } } } });
    if (!i || i.comanda.filialId !== lim) throw NaoEncontrado('Item não encontrado.');
  };

  app.get('/comandas', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), status: z.enum(['ABERTA', 'FECHANDO', 'PAGA', 'CANCELADA', 'ATIVAS']).default('ATIVAS') }).parse(req.query);
    const comandas = await prisma.comanda.findMany({
      where: { empresaId: req.user.empresaId, ...((f) => (f ? { filialId: f } : {}))(filtroDeFilial(await limite(req), q.filialId)), status: q.status === 'ATIVAS' ? { in: ['ABERTA', 'FECHANDO'] } : q.status },
      include: { itens: { select: { quantidade: true, precoUnit: true, canceladoEm: true, statusCozinha: true, vendaId: true, acrescimo: true, descontoUnit: true } } },
      orderBy: [{ tipo: 'asc' }, { abertaEm: 'asc' }], take: 300,
    });
    // Auditoria P1 (Mesas): o card mostra quem abriu (garçom) — nome resolvido numa consulta só.
    const idsAbertura = [...new Set(comandas.map((c) => c.abertaPorId).filter(Boolean))];
    const nomes = idsAbertura.length
      ? new Map((await prisma.usuario.findMany({ where: { empresaId: req.user.empresaId, id: { in: idsAbertura } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]))
      : new Map<string, string>();
    return comandas.map(({ itens, ...c }) => ({
      ...c, abertaPorNome: nomes.get(c.abertaPorId) ?? null,
      totais: totaisDaConta(itens, Number(c.taxaServicoPct), c.pessoas), itens: itens.filter((i) => !i.canceladoEm).length,
      prontosParaServir: itens.filter((i) => !i.canceladoEm && i.statusCozinha === 'PRONTO').length,
    }));
  });

  app.post('/comandas', lancar, async (req: any, reply) => {
    const d = z.object({
      filialId: z.string().min(1), tipo: z.enum(['MESA', 'COMANDA', 'BALCAO', 'ENTREGA']).default('MESA'), identificacao: z.string().trim().min(1).max(30),
      pessoas: z.number().int().min(1).max(100).optional().nullable(), clienteNome: z.string().max(80).optional().nullable(), taxaServicoPct: z.number().min(0).max(10).default(0),
    }).parse(req.body);
    exigirFilialPermitida(await limite(req), d.filialId);
    return reply.status(201).send(await abrirComanda({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d }));
  });

  app.get('/comandas/:id', ver, async (req: any) => {
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    return detalharComanda(req.user.empresaId, cid);
  });

  app.patch('/comandas/:id', lancar, async (req: any) => {
    const d = z.object({ pessoas: z.number().int().min(1).max(100).nullable().optional(), taxaServicoPct: z.number().min(0).max(10).optional(), clienteNome: z.string().max(80).nullable().optional() }).parse(req.body);
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    await detalharComanda(req.user.empresaId, cid);
    await prisma.comanda.update({ where: { id: cid }, data: d });
    return detalharComanda(req.user.empresaId, cid);
  });

  app.post('/comandas/:id/itens', lancar, async (req: any, reply) => {
    const d = z.object({
      produtoId: z.string().min(1), quantidade: z.number().positive().max(999).default(1),
      escolhas: z.array(z.object({ grupo: z.string().max(40), nome: z.string().max(40) })).max(40).default([]), observacao: z.string().max(140).optional().nullable(),
    }).parse(req.body);
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    const item = await lancarItem({ empresaId: req.user.empresaId, usuarioId: req.user.id, comandaId: cid, ...d });
    // Fase 5: item de preparo vai para a fila de impressão do setor (cozinha, bar...). Falha aqui não perde o pedido:
    // ele já está na tela da cozinha.
    await enfileirarItem(req.user.empresaId, item.id).catch((err) => req.log.warn({ err: err instanceof Error ? err.message : 'erro' }, 'ticket de cozinha não gerado'));
    // Fase 7: aviso (não bloqueia) quando os ingredientes da ficha técnica não dão para os pedidos em aberto.
    const comanda = await prisma.comanda.findFirst({ where: { id: cid, empresaId: req.user.empresaId }, select: { filialId: true } });
    const faltas = comanda ? await faltasDeIngredientes(req.user.empresaId, comanda.filialId).catch(() => []) : [];
    return reply.status(201).send({ ...item, alertasEstoque: faltas.map((f) => `Falta ${f.nome}: precisa ${f.precisa} ${f.unidade}, tem ${f.tem}.`) });
  });

  app.post('/comandas/itens/:id/cancelar', lancar, async (req: any) => {
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(140) }).parse(req.body);
    const itemId = id.parse(req.params).id;
    await itemNaFilial(req, itemId);
    const doItem = await prisma.comandaItem.findFirst({ where: { id: itemId, empresaId: req.user.empresaId }, select: { comandaId: true } });
    if (doItem) await exigirContaLivreDoMonitor(req.user.empresaId, doItem.comandaId, [itemId]);
    const r = await cancelarItem({ empresaId: req.user.empresaId, usuarioId: req.user.id, itemId, motivo });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EXCLUIR', entidade: 'ComandaItem', entidadeId: itemId, valorNovo: { motivo, nome: r.nome }, origem: 'MANUAL', ip: req.ip, contexto: 'Item cancelado na comanda' });
    return r;
  });

  app.post('/comandas/:id/transferir', lancar, async (req: any) => {
    const d = z.object({ paraId: z.string().min(1), itemIds: z.array(z.string()).max(200).optional() }).parse(req.body);
    await naFilial(req, id.parse(req.params).id);
    await naFilial(req, d.paraId);
    await exigirContaLivreDoMonitor(req.user.empresaId, id.parse(req.params).id, d.itemIds);
    return transferirItens({ empresaId: req.user.empresaId, deId: id.parse(req.params).id, paraId: d.paraId, itemIds: d.itemIds });
  });

  app.post('/comandas/:id/fechar', lancar, async (req: any) => {
    // 10/12 — `itens` = dividir a conta por item (só estes itens/quantidades vão ao caixa).
    const d = z.object({ itens: z.array(z.object({ itemId: z.string().min(1).max(40), quantidade: z.number().positive().max(999).optional() })).max(300).optional() }).parse(req.body ?? {});
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    await exigirContaLivreDoMonitor(req.user.empresaId, cid, d.itens?.map((i) => i.itemId));
    return fecharParaCaixa(req.user.empresaId, cid, d.itens, req.user.id);
  });
  app.post('/comandas/:id/reabrir', lancar, async (req: any) => {
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    await exigirContaLivreDoMonitor(req.user.empresaId, cid);
    return reabrirComanda(req.user.empresaId, cid);
  });
  // D2 (SIM-C) — dar a conta como paga exige uma venda finalizada (o caixa faz isso sozinho ao
  // receber a mesa). Sem venda: só quem pode cancelar no PDV (gestor), com motivo e auditoria.
  app.post('/comandas/:id/concluir', lancar, async (req: any) => {
    const d = z.object({ vendaId: z.string().min(1).nullable().default(null), motivo: z.string().trim().max(140).optional() }).parse(req.body ?? {});
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    await exigirContaLivreDoMonitor(req.user.empresaId, cid);
    if (d.vendaId) return concluirComanda(req.user.empresaId, cid, d.vendaId);
    if (!(await temPermissao(req.user.id, 'pdv', 'cancelar'))) {
      throw new ErroDeNegocio('A conta só fica paga quando é recebida no caixa. Sem venda, só o gestor pode dar a conta como paga.', 403);
    }
    if (!d.motivo || d.motivo.length < 5) throw new ErroDeNegocio('Informe o motivo (mínimo 5 caracteres) para dar a conta como paga sem venda no caixa.', 422);
    const antes = await detalharComanda(req.user.empresaId, cid);
    const r = await concluirComanda(req.user.empresaId, cid, null, { motivo: d.motivo });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Comanda', entidadeId: cid, valorAnterior: { status: antes.status, total: antes.totais.total }, valorNovo: { status: 'PAGA', semVenda: true, motivo: d.motivo }, origem: 'MANUAL', ip: req.ip, contexto: `Conta dada como paga sem venda no caixa (R$ ${antes.totais.total.toFixed(2)}): ${d.motivo}` });
    return r;
  });
  app.post('/comandas/:id/cancelar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'cancelar')] }, async (req: any) => {
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(140) }).parse(req.body);
    const cid = id.parse(req.params).id;
    await naFilial(req, cid);
    const c = await detalharComanda(req.user.empresaId, cid);
    await exigirContaLivreDoMonitor(req.user.empresaId, cid);
    if (c.status === 'PAGA') throw Conflito('Comanda já paga não pode ser cancelada aqui.');
    await prisma.comanda.update({ where: { id: cid }, data: { status: 'CANCELADA', fechadaEm: new Date(), observacao: motivo } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EXCLUIR', entidade: 'Comanda', entidadeId: cid, valorNovo: { motivo, total: c.totais.total }, origem: 'MANUAL', ip: req.ip, contexto: 'Comanda cancelada' });
    return { ok: true };
  });

  // ---- Cozinha ----
  app.get('/cozinha/pedidos', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), setorId: z.string().optional() }).parse(req.query);
    const fila = await filaCozinha(req.user.empresaId, filtroDeFilial(await limite(req), q.filialId));
    // Fase 5: tela da cozinha por setor (?setorId=... ; "sem" = itens sem setor definido).
    if (!q.setorId) return fila;
    const setores = new Map((await prisma.comandaItem.findMany({ where: { empresaId: req.user.empresaId, id: { in: fila.map((f) => f.id) } }, select: { id: true, setorProducaoId: true } })).map((i) => [i.id, i.setorProducaoId]));
    return fila.filter((f) => (q.setorId === 'sem' ? !setores.get(f.id) : setores.get(f.id) === q.setorId));
  });
  app.post('/cozinha/itens/:id/avancar', ver, async (req: any) => {
    const { status } = z.object({ status: z.enum(['PENDENTE', 'PREPARANDO', 'PRONTO', 'ENTREGUE']).optional() }).parse(req.body ?? {});
    const itemId = id.parse(req.params).id;
    await itemNaFilial(req, itemId);
    return avancarCozinha(req.user.empresaId, itemId, status);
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
