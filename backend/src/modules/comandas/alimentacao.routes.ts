/**
 * Fase 5 — rotas de alimentação: setores e impressão por setor, painel do garçom e cardápio por QR
 * (páginas públicas em /publico/cardapio/:token, sem login, com limite de uso por IP).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { comTenant, comoSistema, definirSistemaDaRequisicao } from '../../lib/tenant-context.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import {
  PedidoQrEntrada, SetorEntrada, aceitarPedidoQr, confirmarTicket, criarQr, painelDoGarcom, qrPeloToken, recusarPedidoQr,
  registrarPedidoQr, reimprimir, situacaoPedidoQr, ticketsPendentes, validarSetor,
} from './alimentacao.service.js';
import { MOTIVOS_CHAMADO, cardapioDoCelular, chamarAtendente } from './monitor-mesa.service.js';

const idParam = z.object({ id: z.string().min(1) });

export async function alimentacaoRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] };
  const lancar = { preHandler: [auth, await permissaoMiddleware('pdv', 'criar')] };
  const configurar = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'produtos', acao: 'editar' }, { modulo: 'empresa', acao: 'editar' }])] };
  const filialDe = async (req: any, pedida?: string | null) => {
    const lim = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
    if (lim && pedida) exigirFilialPermitida(lim, pedida);
    const f = lim ?? pedida;
    if (!f) throw NaoEncontrado('Informe a filial.');
    return f;
  };

  // ------------------------------------------------------------ setores
  app.get('/cozinha/setores', ver, async (req: any) => prisma.setorProducao.findMany({ where: { empresaId: req.user.empresaId }, orderBy: [{ ordem: 'asc' }, { nome: 'asc' }] }));
  app.post('/cozinha/setores', configurar, async (req: any, reply) => {
    const d = SetorEntrada.parse(req.body);
    await validarSetor(req.user.empresaId, d);
    const s = await prisma.setorProducao.create({ data: { ...d, filialId: d.filialId ?? null, impressoraEndereco: d.impressoraEndereco ?? null, empresaId: req.user.empresaId } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'SetorProducao', entidadeId: s.id, valorNovo: s, origem: 'MANUAL', ip: req.ip });
    return reply.status(201).send(s);
  });
  app.put('/cozinha/setores/:id', configurar, async (req: any) => {
    const { id } = idParam.parse(req.params);
    const antes = await prisma.setorProducao.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!antes) throw NaoEncontrado('Setor não encontrado.');
    const d = SetorEntrada.parse(req.body);
    await validarSetor(req.user.empresaId, d);
    const s = await prisma.setorProducao.update({ where: { id }, data: { ...d, filialId: d.filialId ?? null, impressoraEndereco: d.impressoraEndereco ?? null } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'SetorProducao', entidadeId: id, valorAnterior: antes, valorNovo: s, origem: 'MANUAL', ip: req.ip });
    return s;
  });

  // ------------------------------------------------------------ impressão (estação do setor ou agente local)
  app.get('/cozinha/impressao/pendentes', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), setorId: z.string().optional() }).parse(req.query);
    const filialId = await filialDe(req, q.filialId);
    return ticketsPendentes(req.user.empresaId, filialId, q.setorId === undefined ? undefined : q.setorId === 'sem' ? null : q.setorId);
  });
  app.post('/cozinha/impressao/:id/confirmar', ver, async (req: any) => {
    const d = z.object({ ok: z.boolean(), motivo: z.string().max(200).optional().nullable() }).parse(req.body);
    return confirmarTicket(req.user.empresaId, req.user.id, idParam.parse(req.params).id, d.ok, d.motivo);
  });
  app.post('/cozinha/impressao/:id/reimprimir', lancar, async (req: any, reply) => {
    const t = await reimprimir(req.user.empresaId, idParam.parse(req.params).id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'ImpressaoCozinha', entidadeId: t.id, valorNovo: { comandaId: t.comandaId }, origem: 'MANUAL', ip: req.ip, contexto: 'Reimpressão de pedido da cozinha' });
    return reply.status(201).send(t);
  });

  // ------------------------------------------------------------ garçom
  app.get('/garcom/painel', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional() }).parse(req.query);
    return painelDoGarcom(req.user.empresaId, await filialDe(req, q.filialId));
  });
  app.post('/garcom/pedidos-qr/:id/aceitar', lancar, async (req: any) => {
    const { id } = idParam.parse(req.params);
    const p = await prisma.pedidoQr.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!p) throw NaoEncontrado('Pedido não encontrado.');
    await filialDe(req, p.filialId);
    const r = await aceitarPedidoQr(req.user.empresaId, req.user.id, id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'PedidoQr', entidadeId: id, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: 'Pedido do QR aceito pelo garçom' });
    return r;
  });
  app.post('/garcom/pedidos-qr/:id/recusar', lancar, async (req: any) => {
    const { id } = idParam.parse(req.params);
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(200) }).parse(req.body);
    const p = await prisma.pedidoQr.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!p) throw NaoEncontrado('Pedido não encontrado.');
    await filialDe(req, p.filialId);
    return recusarPedidoQr(req.user.empresaId, req.user.id, id, motivo);
  });

  // ------------------------------------------------------------ QR das mesas (loja)
  app.get('/cardapio/qr', ver, async (req: any) => prisma.cardapioQr.findMany({ where: { empresaId: req.user.empresaId }, orderBy: [{ filialId: 'asc' }, { mesa: 'asc' }] }));
  app.post('/cardapio/qr', configurar, async (req: any, reply) => {
    const d = z.object({ filialId: z.string().min(1), mesa: z.string().trim().max(30).nullable().optional(), permitePedido: z.boolean().default(false), categoriaIds: z.array(z.string()).max(100).default([]) }).parse(req.body);
    const qr = await criarQr(req.user.empresaId, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'CardapioQr', entidadeId: qr.id, valorNovo: { mesa: qr.mesa, permitePedido: qr.permitePedido }, origem: 'MANUAL', ip: req.ip });
    return reply.status(201).send(qr);
  });
  // Imagem do QR para imprimir na mesa: o link aponta para a página pública do cardápio no endereço do app.
  app.get('/cardapio/qr/:id/imagem', ver, async (req: any) => {
    const { id } = idParam.parse(req.params);
    const { origem } = z.object({ origem: z.string().url().max(200).refine((u) => /^https?:\/\/[^/]+$/.test(u.replace(/\/$/, '')), 'Endereço inválido.') }).parse(req.query);
    const qr = await prisma.cardapioQr.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { token: true, mesa: true } });
    if (!qr) throw NaoEncontrado('QR não encontrado.');
    const link = `${origem.replace(/\/$/, '')}/cardapio/${qr.token}`;
    return { link, mesa: qr.mesa, imagem: await QRCode.toDataURL(link, { margin: 1, width: 480 }) };
  });
  app.post('/cardapio/qr/:id/desativar', configurar, async (req: any) => {
    const r = await prisma.cardapioQr.updateMany({ where: { id: idParam.parse(req.params).id, empresaId: req.user.empresaId }, data: { ativo: false, tokenMonitor: null } });
    if (!r.count) throw NaoEncontrado('QR não encontrado.');
    return { ok: true };
  });

  // ------------------------------------------------------------ público (cliente na mesa)
  // Por mesa (token) e IP: no Wi-Fi do restaurante todos saem pelo mesmo IP, então o limite não pode ser só por IP.
  const porMesa = (req: any) => `t:${String(req.params?.token ?? '').slice(0, 40)}|ip:${ipDoCliente(req)}`;
  const limiteLeitura = createRateLimiter(120, 60_000, { nome: 'publico:cardapio', chaveExtra: porMesa });
  const limitePedido = createRateLimiter(6, 60_000, { nome: 'publico:cardapio:pedido', chaveExtra: porMesa });
  const limiteChamado = createRateLimiter(6, 60_000, { nome: 'publico:cardapio:chamar', chaveExtra: porMesa });
  const doToken = async (token: string) => comoSistema('publico:cardapio', () => qrPeloToken(token));
  app.get('/publico/cardapio/:token', { preHandler: [limiteLeitura] }, async (req: any) => {
    definirSistemaDaRequisicao('publico:cardapio');
    const qr = await doToken(z.object({ token: z.string().max(60) }).parse(req.params).token);
    return comTenant(qr.empresaId, () => cardapioDoCelular(qr));
  });
  app.post('/publico/cardapio/:token/chamar', { preHandler: [limiteChamado], bodyLimit: 1024 }, async (req: any) => {
    definirSistemaDaRequisicao('publico:cardapio');
    const { motivo } = z.object({ motivo: z.enum(MOTIVOS_CHAMADO) }).parse(req.body);
    const { mesa, ...qr } = await doToken(z.object({ token: z.string().max(60) }).parse(req.params).token);
    if (!mesa) throw new ErroDeNegocio('Este cardápio não é de uma mesa. Fale com o atendente.', 422);
    return comTenant(qr.empresaId, () => chamarAtendente({ ...qr, mesa }, motivo));
  });
  app.post('/publico/cardapio/:token/pedidos', { preHandler: [limitePedido], bodyLimit: 32 * 1024 }, async (req: any, reply) => {
    definirSistemaDaRequisicao('publico:cardapio');
    const qr = await doToken(z.object({ token: z.string().max(60) }).parse(req.params).token);
    const d = PedidoQrEntrada.parse(req.body);
    return reply.status(201).send(await comTenant(qr.empresaId, () => registrarPedidoQr(qr, d)));
  });
  app.get('/publico/cardapio/:token/pedidos/:pedidoId', { preHandler: [limiteLeitura] }, async (req: any) => {
    definirSistemaDaRequisicao('publico:cardapio');
    const p = z.object({ token: z.string().max(60), pedidoId: z.string().max(40) }).parse(req.params);
    const qr = await doToken(p.token);
    return comTenant(qr.empresaId, () => situacaoPedidoQr(qr.id, p.pedidoId));
  });
}
