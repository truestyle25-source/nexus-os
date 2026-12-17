/**
 * Fase 7 (Alimentação): delivery próprio, iFood e operação do restaurante (couvert, consumação
 * mínima, happy hour, faltas de ingredientes). Tudo no módulo Mesas do plano (planos.ts).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, filtroDeFilial, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { comTenant, comoSistema, definirSistemaDaRequisicao } from '../../lib/tenant-context.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { fecharParaCaixa } from './comandas.service.js';
import { acertoEntregadores, acompanhamento, criarPedido, listarEntregadores, listarPedidos, mudarStatus, salvarEntregador, STATUS_DELIVERY } from './delivery.service.js';
import { avisarIfood, motivosCancelamentoIfood, processarEventosIfood } from './ifood.service.js';
import { faltasDeIngredientes, fichasSemBaixa, listarHorarios, obterOperacao, salvarHorario, salvarOperacao } from './operacao-restaurante.service.js';
import { zDataReal } from '../../lib/data-calendario.js';

const Endereco = z.object({ logradouro: z.string().max(120).optional(), numero: z.string().max(20).optional(), complemento: z.string().max(80).optional(), bairro: z.string().max(80).optional(), cidade: z.string().max(80).optional(), referencia: z.string().max(120).optional() });
const Horario = z.object({
  nome: z.string().trim().min(2).max(60), filialId: z.string().optional().nullable(), diasSemana: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  inicio: z.string().max(5), fim: z.string().max(5), tipo: z.enum(['PERCENTUAL', 'PRECO']), valor: z.number().min(0).max(100_000),
  produtoIds: z.array(z.string()).max(500).default([]), categoriaIds: z.array(z.string()).max(100).default([]), ativo: z.boolean().optional(),
});

export async function deliveryRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] };
  const lancar = { preHandler: [auth, await permissaoMiddleware('pdv', 'criar')] };
  const configurar = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'produtos', acao: 'editar' }, { modulo: 'empresa', acao: 'editar' }])] };
  const integrar = { preHandler: [auth, await permissaoMiddleware('integracoes', 'editar')] };
  const limite = (req: any) => filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
  const pedidoNaFilial = async (req: any, id: string) => {
    const p = await prisma.pedidoDelivery.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!p) throw NaoEncontrado('Pedido não encontrado.');
    const lim = await limite(req);
    if (lim && p.filialId !== lim) throw NaoEncontrado('Pedido não encontrado.');
    return p;
  };

  // ---------------- Delivery ----------------
  app.get('/delivery/pedidos', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), status: z.string().optional(), horas: z.coerce.number().int().min(1).max(720).default(24) }).parse(req.query);
    const status = q.status ? q.status.split(',').filter((s) => (STATUS_DELIVERY as readonly string[]).includes(s)) : undefined;
    return listarPedidos(req.user.empresaId, { filialId: filtroDeFilial(await limite(req), q.filialId), status, de: new Date(Date.now() - q.horas * 3600_000) });
  });

  app.post('/delivery/pedidos', lancar, async (req: any, reply) => {
    const d = z.object({
      filialId: z.string().min(1), origem: z.enum(['BALCAO', 'TELEFONE', 'WHATSAPP', 'SITE']).default('TELEFONE'), modalidade: z.enum(['ENTREGA', 'RETIRADA']).default('ENTREGA'),
      clienteId: z.string().optional().nullable(), clienteNome: z.string().trim().min(2).max(80), telefone: z.string().max(20).optional().nullable(), endereco: Endereco.optional().nullable(),
      taxaEntrega: z.number().min(0).max(1000).optional().nullable(), pagamentoPrevisto: z.enum(['DINHEIRO', 'PIX', 'CARTAO']).optional().nullable(), trocoPara: z.number().min(0).max(100_000).optional().nullable(),
      previsaoMin: z.number().int().min(5).max(300).optional().nullable(),
      itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().positive().max(999), escolhas: z.array(z.object({ grupo: z.string().max(40), nome: z.string().max(40) })).max(40).default([]), observacao: z.string().max(140).optional().nullable() })).min(1).max(100),
    }).parse(req.body);
    exigirFilialPermitida(await limite(req), d.filialId);
    return reply.status(201).send(await criarPedido({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d }));
  });

  app.post('/delivery/pedidos/:id/status', lancar, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = z.object({ status: z.enum(STATUS_DELIVERY), entregadorId: z.string().optional().nullable(), motivo: z.string().max(140).optional(), codigoCancelamento: z.string().max(20).optional() }).parse(req.body);
    await pedidoNaFilial(req, id);
    return mudarStatus({ empresaId: req.user.empresaId, usuarioId: req.user.id, id, ...d, avisarCanal: avisarIfood });
  });

  app.get('/delivery/pedidos/:id/motivos-cancelamento', ver, async (req: any) => {
    const p = await pedidoNaFilial(req, z.object({ id: z.string().min(1) }).parse(req.params).id);
    if (p.origem !== 'IFOOD' || !p.externoId) return [];
    return motivosCancelamentoIfood(req.user.empresaId, p.externoId);
  });

  /**
   * Recebe a conta do pedido no caixa: fecha a conta (com a taxa de entrega) e registra a venda
   * pelo mesmo POST /vendas do PDV (pagamentos informados; iFood pago online = OUTRO com IFOOD-n).
   */
  app.post('/delivery/pedidos/:id/receber', lancar, async (req: any, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = z.object({ caixaId: z.string().optional(), pagamentos: z.array(z.object({ forma: z.string().max(30), valor: z.number().positive(), referencia: z.string().max(60).optional() })).max(10).optional(), chave: z.string().min(8).max(80) }).parse(req.body);
    const p = await pedidoNaFilial(req, id);
    if (p.status === 'CANCELADO') throw new ErroDeNegocio('Pedido cancelado.', 409);
    const conta = await fecharParaCaixa(req.user.empresaId, p.comandaId, undefined, req.user.id);
    const total = conta.totais.total;
    const pagamentos = d.pagamentos?.length ? d.pagamentos : p.prePago ? [{ forma: 'OUTRO', valor: total, referencia: `IFOOD-${p.externoNumero ?? p.numero}` }] : null;
    if (!pagamentos) throw new ErroDeNegocio('Informe como o cliente pagou.', 422);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-idempotency-key': `delivery-${p.id}-${d.chave}` };
    for (const h of ['authorization', 'cookie', 'x-nexus-app']) if (req.headers[h]) headers[h] = String(req.headers[h]);
    const venda = await app.inject({ method: 'POST', url: '/vendas', headers, payload: {
      filialId: p.filialId, caixaId: d.caixaId, clienteId: p.clienteId ?? undefined, origem: 'PDV', comandaId: p.comandaId, cobrarTaxaServico: false,
      formaPagamento: pagamentos[0].forma, pagamentos, itens: conta.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade, desconto: 0 })),
    } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'PedidoDelivery', entidadeId: p.id, valorNovo: { venda: venda.statusCode < 300, total }, origem: 'MANUAL', ip: req.ip, contexto: venda.statusCode < 300 ? 'Pedido de entrega recebido no caixa' : 'Venda do pedido de entrega recusada' });
    return reply.status(venda.statusCode).send(venda.json());
  });

  app.get('/delivery/entregadores', ver, async (req: any) => listarEntregadores(req.user.empresaId));
  app.post('/delivery/entregadores', configurar, async (req: any, reply) => {
    const d = z.object({ nome: z.string().trim().min(2).max(80), telefone: z.string().max(20).optional().nullable(), veiculo: z.string().max(40).optional().nullable(), filialId: z.string().optional().nullable(), ativo: z.boolean().optional() }).parse(req.body);
    return reply.status(201).send(await salvarEntregador(req.user.empresaId, req.user.id, d));
  });
  app.put('/delivery/entregadores/:id', configurar, async (req: any) => {
    const d = z.object({ nome: z.string().trim().min(2).max(80), telefone: z.string().max(20).optional().nullable(), veiculo: z.string().max(40).optional().nullable(), filialId: z.string().optional().nullable(), ativo: z.boolean().optional() }).parse(req.body);
    return salvarEntregador(req.user.empresaId, req.user.id, d, z.object({ id: z.string().min(1) }).parse(req.params).id);
  });
  app.get('/delivery/acerto-entregadores', ver, async (req: any) => {
    const q = z.object({ de: zDataReal(), ate: zDataReal(), filialId: z.string().optional() }).parse(req.query);
    return acertoEntregadores(req.user.empresaId, q.de, q.ate, filtroDeFilial(await limite(req), q.filialId) ?? null);
  });

  // Acompanhamento público (link enviado ao cliente).
  const limitePublico = createRateLimiter(60, 60_000, { nome: 'publico:delivery', chaveExtra: (req: any) => `t:${String(req.params?.token ?? '').slice(0, 40)}|ip:${ipDoCliente(req)}` });
  app.get('/publico/delivery/:token', { preHandler: [limitePublico] }, async (req: any) => {
    definirSistemaDaRequisicao('publico:delivery');
    const { token } = z.object({ token: z.string().min(10).max(60) }).parse(req.params);
    const p = await comoSistema('publico:delivery', () => prisma.pedidoDelivery.findFirst({ where: { tokenAcompanhamento: token }, select: { empresaId: true } }));
    if (!p) throw NaoEncontrado('Pedido não encontrado.');
    return comTenant(p.empresaId, () => acompanhamento(token));
  });

  // ---------------- iFood ----------------
  app.post('/ifood/sincronizar', integrar, async (req: any) => processarEventosIfood(req.user.empresaId));
  app.get('/ifood/eventos-com-erro', integrar, async (req: any) =>
    prisma.ifoodEvento.findMany({ where: { empresaId: req.user.empresaId, processadoEm: null }, orderBy: { recebidoEm: 'desc' }, take: 100, select: { id: true, codigo: true, pedidoExternoId: true, recebidoEm: true, erro: true } }));

  // ---------------- Operação do restaurante ----------------
  app.get('/restaurante/operacao', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().min(1) }).parse(req.query);
    exigirFilialPermitida(await limite(req), q.filialId);
    return (await obterOperacao(req.user.empresaId, q.filialId)) ?? { filialId: q.filialId, couvertValor: 0, couvertDias: [], couvertInicio: null, couvertFim: null, consumacaoMinima: 0 };
  });
  app.put('/restaurante/operacao', configurar, async (req: any) => {
    const d = z.object({ filialId: z.string().min(1), couvertValor: z.number().min(0).max(1000), couvertDias: z.array(z.number().int().min(0).max(6)).max(7).default([]), couvertInicio: z.string().max(5).optional().nullable(), couvertFim: z.string().max(5).optional().nullable(), consumacaoMinima: z.number().min(0).max(10_000) }).parse(req.body);
    exigirFilialPermitida(await limite(req), d.filialId);
    return salvarOperacao(req.user.empresaId, req.user.id, d);
  });
  app.get('/restaurante/horarios-especiais', ver, async (req: any) => listarHorarios(req.user.empresaId));
  app.post('/restaurante/horarios-especiais', configurar, async (req: any, reply) => reply.status(201).send(await salvarHorario(req.user.empresaId, req.user.id, Horario.parse(req.body))));
  app.put('/restaurante/horarios-especiais/:id', configurar, async (req: any) => salvarHorario(req.user.empresaId, req.user.id, Horario.parse(req.body), z.object({ id: z.string().min(1) }).parse(req.params).id));

  app.get('/cozinha/faltas', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().min(1) }).parse(req.query);
    exigirFilialPermitida(await limite(req), q.filialId);
    return faltasDeIngredientes(req.user.empresaId, q.filialId);
  });
  app.get('/cozinha/fichas-sem-baixa', ver, async (req: any) => fichasSemBaixa(req.user.empresaId));
}
