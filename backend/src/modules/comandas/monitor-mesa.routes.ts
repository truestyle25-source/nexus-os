/**
 * 26/12 — rotas do monitor da mesa: páginas públicas em /publico/monitor/:token (sem login, limite
 * de uso por monitor) e, na loja, configuração, avisos ao caixa e registro da venda.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { comTenant, comoSistema, definirSistemaDaRequisicao } from '../../lib/tenant-context.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { PedidoQrEntrada, registrarPedidoQr } from './alimentacao.service.js';
import {
  MOTIVOS_CHAMADO, PagamentoEntrada, atenderChamado, avisosDosMonitores, cancelarPagamento, cardapioDoMonitor, chamarAtendente, configurarMonitores, enviarComprovante,
  gerarPixDaParte, iniciarPagamento, ligarMonitor, marcarDevolvido, monitorPeloToken, situacaoDaMesa, vendaDoPagamento, verPagamento,
} from './monitor-mesa.service.js';

const idParam = z.object({ id: z.string().min(1).max(40) });
const filialQuery = z.object({ filialId: z.string().max(40).optional() });

export async function monitorMesaRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] };
  const lancar = { preHandler: [auth, await permissaoMiddleware('pdv', 'criar')] };
  const gestor = { preHandler: [auth, await permissaoMiddleware('pdv', 'cancelar')] };
  const configurar = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'produtos', acao: 'editar' }, { modulo: 'empresa', acao: 'editar' }])] };
  const limite = (req: any) => filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
  /** Quem tem filial definida só mexe no que é da própria filial. */
  const naFilial = async (req: any, filialId: string | undefined, oQue: string) => {
    if (!filialId) throw NaoEncontrado(`${oQue} não encontrado.`);
    const lim = await limite(req);
    if (lim) exigirFilialPermitida(lim, filialId);
  };
  const pagamentoNaFilial = async (req: any) => {
    const { id } = idParam.parse(req.params);
    await naFilial(req, (await prisma.pagamentoMesa.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } }))?.filialId, 'Pagamento');
    return id;
  };

  // ------------------------------------------------------------ loja: monitor de cada mesa
  app.post('/cardapio/qr/:id/monitor', configurar, async (req: any) => {
    const { id } = idParam.parse(req.params);
    const { ligar } = z.object({ ligar: z.boolean() }).parse(req.body);
    await naFilial(req, (await prisma.cardapioQr.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } }))?.filialId, 'QR');
    const qr = await ligarMonitor(req.user.empresaId, id, ligar);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'CardapioQr', entidadeId: id, valorNovo: { mesa: qr.mesa, monitor: ligar }, origem: 'MANUAL', ip: req.ip, contexto: ligar ? 'Monitor da mesa ligado' : 'Monitor da mesa desligado' });
    return qr;
  });
  app.put('/cardapio/monitor/config', configurar, async (req: any) => {
    const d = z.object({ filialId: z.string().min(1).max(40), tema: z.enum(['ESCURO', 'CLARO']).optional(), pix: z.boolean().optional() }).parse(req.body);
    await naFilial(req, d.filialId, 'Filial');
    const r = await configurarMonitores(req.user.empresaId, d.filialId, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'CardapioQr', entidadeId: d.filialId, valorNovo: { tema: d.tema, pix: d.pix }, origem: 'MANUAL', ip: req.ip, contexto: 'Monitores das mesas: cor e PIX' });
    return r;
  });

  // ------------------------------------------------------------ loja: avisos (caixa e garçom)
  app.get('/garcom/avisos', ver, async (req: any) => {
    const q = filialQuery.parse(req.query);
    const lim = await limite(req);
    if (lim && q.filialId) exigirFilialPermitida(lim, q.filialId);
    return avisosDosMonitores(req.user.empresaId, req.user.id, lim ?? q.filialId);
  });
  app.post('/garcom/chamados/:id/atender', ver, async (req: any) => {
    const { id } = idParam.parse(req.params);
    await naFilial(req, (await prisma.chamadoMesa.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } }))?.filialId, 'Chamado');
    return atenderChamado(req.user.empresaId, req.user.id, id);
  });
  /** Registra a venda do que o cliente já pagou no monitor, pelo mesmo POST /vendas do caixa. */
  app.post('/garcom/pagamentos-mesa/:id/registrar-venda', lancar, async (req: any, reply) => {
    const id = await pagamentoNaFilial(req);
    const { completarEmDinheiro } = z.object({ completarEmDinheiro: z.boolean().default(false) }).parse(req.body ?? {});
    const v = await vendaDoPagamento(req.user.empresaId, req.user.id, id, completarEmDinheiro);
    if (!v.corpo) return { jaRegistrada: true, vendaId: v.jaRegistrada };
    // Sem chave de repetição: quem impede a venda em dobro é a trava da conta, dos itens e dos PIX.
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    for (const h of ['authorization', 'cookie', 'x-nexus-app']) if (req.headers[h]) headers[h] = String(req.headers[h]);
    const venda = await app.inject({ method: 'POST', url: '/vendas', headers, payload: v.corpo });
    return reply.status(venda.statusCode).send(venda.json());
  });
  app.post('/garcom/pagamentos-mesa/:id/cancelar', lancar, async (req: any) => {
    const id = await pagamentoNaFilial(req);
    const p = await cancelarPagamento(req.user.empresaId, id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'PagamentoMesa', entidadeId: id, valorNovo: { status: p.status, mesa: p.mesa, total: Number(p.total) }, origem: 'MANUAL', ip: req.ip, contexto: 'PIX do monitor da mesa cancelado pela loja' });
    return { status: p.status };
  });
  app.post('/garcom/pagamentos-mesa/:id/devolvido', gestor, async (req: any) => {
    const id = await pagamentoNaFilial(req);
    const r = await marcarDevolvido(req.user.empresaId, id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'PagamentoMesa', entidadeId: id, valorNovo: { status: 'DEVOLVIDO' }, origem: 'MANUAL', ip: req.ip, contexto: 'PIX do monitor devolvido por fora' });
    return r;
  });

  // ------------------------------------------------------------ público (monitor da mesa)
  const doMonitor = (req: any) => `m:${String(req.params?.token ?? '').slice(0, 60)}|ip:${ipDoCliente(req)}`;
  const leitura = { preHandler: [createRateLimiter(120, 60_000, { nome: 'publico:monitor', chaveExtra: doMonitor })] };
  const acao = (n: number, nome: string) => ({ preHandler: [createRateLimiter(n, 60_000, { nome: `publico:monitor:${nome}`, chaveExtra: doMonitor })], bodyLimit: 32 * 1024 });
  type Monitor = Awaited<ReturnType<typeof monitorPeloToken>>;
  const noMonitor = async <T>(req: any, fn: (qr: Monitor) => Promise<T>) => {
    definirSistemaDaRequisicao('publico:monitor');
    const { token } = z.object({ token: z.string().max(60) }).parse(req.params);
    const qr = await comoSistema('publico:monitor', () => monitorPeloToken(token));
    return comTenant(qr.empresaId, () => fn(qr));
  };
  const parteParam = z.object({ id: z.string().min(1).max(40), parteId: z.string().min(1).max(40) });

  app.get('/publico/monitor/:token', leitura, (req) => noMonitor(req, cardapioDoMonitor));
  app.get('/publico/monitor/:token/mesa', leitura, (req) => noMonitor(req, situacaoDaMesa));
  app.post('/publico/monitor/:token/pedidos', acao(6, 'pedido'), async (req, reply) => {
    const d = PedidoQrEntrada.parse(req.body);
    return reply.status(201).send(await noMonitor(req, (qr) => registrarPedidoQr({ ...qr, permitePedido: true }, d)));
  });
  app.post('/publico/monitor/:token/chamar', acao(6, 'chamar'), (req) => {
    const { motivo } = z.object({ motivo: z.enum(MOTIVOS_CHAMADO) }).parse(req.body);
    return noMonitor(req, (qr) => chamarAtendente(qr, motivo));
  });
  app.post('/publico/monitor/:token/pagamentos', acao(8, 'pagar'), async (req, reply) => {
    const d = PagamentoEntrada.parse(req.body);
    return reply.status(201).send(await noMonitor(req, (qr) => iniciarPagamento(qr, d)));
  });
  app.get('/publico/monitor/:token/pagamentos/:id', leitura, (req) => noMonitor(req, (qr) => verPagamento(qr, idParam.parse(req.params).id)));
  app.post('/publico/monitor/:token/pagamentos/:id/partes/:parteId/pix', acao(20, 'pagar-parte'), (req) => {
    const p = parteParam.parse(req.params);
    return noMonitor(req, (qr) => gerarPixDaParte(qr, p.id, p.parteId));
  });
  app.post('/publico/monitor/:token/pagamentos/:id/cancelar', acao(12, 'cancelar'), (req) => noMonitor(req, async (qr) => ({ status: (await cancelarPagamento(qr.empresaId, idParam.parse(req.params).id, qr.id)).status })));
  app.post('/publico/monitor/:token/pagamentos/:id/partes/:parteId/comprovante', acao(5, 'comprovante'), (req) => {
    const p = parteParam.parse(req.params);
    const { email } = z.object({ email: z.string().trim().max(120).email('Confira o e-mail digitado.') }).parse(req.body);
    return noMonitor(req, (qr) => enviarComprovante(qr, p.id, { email, parteId: p.parteId }));
  });
}
