/**
 * Fase 7 — pedidos do iFood no NEXUS (código pronto; liga depois do credenciamento).
 *
 * Polling a cada 30 s (o iFood exige), só com IFOOD_POLLING=1 e o card iFood CONECTADO com
 * "Receber pedidos automaticamente". Cada evento é gravado (IfoodEvento, único por empresa) antes
 * de tratar, e só recebe "acknowledgment" depois de tratado: um pedido nunca entra duas vezes e
 * um pedido com erro (ex.: item sem código) volta no próximo polling depois de corrigido.
 *
 * Pedido novo (PLC) vira PedidoDelivery origem IFOOD + comanda ENTREGA (cozinha e impressão
 * normais). Itens pelo "código externo" (externalCode) do iFood = SKU ou id do produto no NEXUS.
 * Cancelado pelo iFood (CAN) cancela aqui. Mudanças de status no NEXUS avisam o iFood antes.
 */
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { credenciaisInternas, registrarEvento } from '../integracoes/central/central.service.js';
import { chamarIfood, ErroIfood } from '../integracoes/central/ifood.js';
import { comTenant, comoSistema } from '../../lib/tenant-context.js';
import { criarPedido, mudarStatus, type AvisoCanal } from './delivery.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const ACAO_POR_STATUS: Record<string, string> = { CONFIRMADO: 'confirm', PREPARANDO: 'startPreparation', PRONTO: 'readyToPickup', SAIU: 'dispatch' };

async function credIfood(empresaId: string) {
  const c = await credenciaisInternas(empresaId, 'ifood');
  if (!c || c.status !== 'CONECTADO') throw new ErroDeNegocio('O iFood não está conectado na Central de Integrações.', 409);
  return c;
}

/** Avisa o iFood da mudança feita no NEXUS. Se recusar, o NEXUS não muda (ver mudarStatus). */
export const avisarIfood: AvisoCanal = async (pedido, para, extra) => {
  if (pedido.origem !== 'IFOOD' || !pedido.externoId) return;
  const c = await credIfood(pedido.empresaId);
  const id = encodeURIComponent(pedido.externoId);
  let r;
  try {
    if (para === 'CANCELADO') {
      if (!extra.codigoCancelamento) throw new ErroDeNegocio('Escolha o motivo de cancelamento do iFood.', 422);
      r = await chamarIfood(c.config, c.segredos, 'POST', `/order/v1.0/orders/${id}/requestCancellation`, { reason: (extra.motivo ?? '').slice(0, 250), cancellationCode: extra.codigoCancelamento });
    } else if (para === 'ENTREGUE') {
      return; // o iFood conclui sozinho (evento CON)
    } else {
      const acao = ACAO_POR_STATUS[para];
      if (!acao) return;
      r = await chamarIfood(c.config, c.segredos, 'POST', `/order/v1.0/orders/${id}/${acao}`);
    }
  } catch (e) {
    if (e instanceof ErroIfood) throw new ErroDeNegocio(e.message, 502);
    throw e;
  }
  if (r.status >= 300) throw new ErroDeNegocio(`O iFood recusou a mudança para ${para} (HTTP ${r.status}). Nada foi alterado.`, 502);
};

export async function motivosCancelamentoIfood(empresaId: string, externoId: string) {
  const c = await credIfood(empresaId);
  const r = await chamarIfood(c.config, c.segredos, 'GET', `/order/v1.0/orders/${encodeURIComponent(externoId)}/cancellationReasons`);
  if (r.status === 204) return [];
  if (r.status !== 200 || !Array.isArray(r.json)) throw new ErroDeNegocio(`O iFood não devolveu os motivos (HTTP ${r.status}).`, 502);
  return r.json.map((m: any) => ({ codigo: String(m.cancelCodeId ?? m.code ?? ''), descricao: String(m.description ?? '') }));
}

/** Converte o pedido do iFood no pedido de entrega do NEXUS (itens pelo externalCode). */
export async function montarPedidoIfood(empresaId: string, ordem: any) {
  const itens = [];
  for (const it of (ordem.items ?? []) as any[]) {
    const codigo = String(it.externalCode ?? '').trim();
    const prod = codigo ? await prisma.produto.findFirst({ where: { empresaId, status: 'ATIVO', OR: [{ sku: codigo }, { id: codigo }] }, select: { id: true } }) : null;
    if (!prod) throw new ErroDeNegocio(`Item "${String(it.name ?? '').slice(0, 60)}" do iFood sem código externo igual ao SKU de um produto do NEXUS.`, 422);
    const opcoes = ((it.options ?? []) as any[]).map((o) => `${Number(o.quantity ?? 1) > 1 ? `${o.quantity}x ` : ''}${o.name}`).join(', ');
    const obs = [opcoes && `+ ${opcoes}`, it.observations].filter(Boolean).join(' | ').slice(0, 140) || null;
    itens.push({ produtoId: prod.id, quantidade: Number(it.quantity ?? 1), observacao: obs });
  }
  const entrega = ordem.orderType === 'DELIVERY';
  const end = ordem.delivery?.deliveryAddress ?? {};
  const prePago = Number(ordem.payments?.prepaid ?? 0);
  const metodo = (ordem.payments?.methods ?? [])[0];
  return {
    modalidade: (entrega ? 'ENTREGA' : 'RETIRADA') as 'ENTREGA' | 'RETIRADA',
    clienteNome: String(ordem.customer?.name ?? 'Cliente iFood').slice(0, 80),
    telefone: ordem.customer?.phone?.number ? String(ordem.customer.phone.number) : null,
    endereco: entrega ? { logradouro: String(end.streetName ?? end.formattedAddress ?? ''), numero: String(end.streetNumber ?? ''), complemento: end.complement ?? undefined, bairro: end.neighborhood ?? undefined, cidade: end.city ?? undefined, referencia: end.reference ?? undefined } : null,
    taxaEntrega: entrega ? Number(ordem.total?.deliveryFee ?? 0) : 0,
    pagamentoPrevisto: prePago > 0 ? 'ONLINE' : (metodo?.method ? String(metodo.method).toUpperCase().slice(0, 20) : null),
    trocoPara: metodo?.cash?.changeFor ? Number(metodo.cash.changeFor) : null,
    itens,
    externo: { id: String(ordem.id), numero: ordem.displayId ? String(ordem.displayId) : null, prePago: prePago > 0, valorPrePago: prePago },
  };
}

async function usuarioDaIntegracao(empresaId: string) {
  const u = await prisma.usuario.findFirst({ where: { empresaId, status: 'ATIVO' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!u) throw new ErroDeNegocio('Empresa sem usuário ativo para registrar os pedidos do iFood.', 422);
  return u.id;
}

/** Uma rodada de polling da empresa: grava, trata e confirma (ack) os eventos. */
export async function processarEventosIfood(empresaId: string) {
  const c = await credIfood(empresaId);
  const merchantId = String(c.config.merchantId ?? '').trim();
  const filialId = String(c.config.filialPedidos ?? '').trim();
  const r = await chamarIfood(c.config, c.segredos, 'GET', '/events/v1.0/events:polling', undefined, { 'x-polling-merchants': merchantId });
  if (r.status === 204 || (r.status === 200 && (!Array.isArray(r.json) || !r.json.length))) return { recebidos: 0, importados: 0, erros: 0 };
  if (r.status !== 200) throw new ErroDeNegocio(`Polling do iFood falhou (HTTP ${r.status}).`, 502);
  const usuarioId = await usuarioDaIntegracao(empresaId);
  const ack: Array<{ id: string }> = [];
  let importados = 0; let erros = 0;
  for (const ev of r.json as any[]) {
    const eventoId = String(ev.id ?? ''); const codigo = String(ev.code ?? ev.fullCode ?? ''); const pedidoId = String(ev.orderId ?? '');
    if (!eventoId || !pedidoId) continue;
    let reg = await prisma.ifoodEvento.findUnique({ where: { empresaId_eventoId: { empresaId, eventoId } } });
    if (!reg) reg = await prisma.ifoodEvento.create({ data: { empresaId, eventoId, codigo, pedidoExternoId: pedidoId, merchantId: ev.merchantId ? String(ev.merchantId) : null } }).catch(falhaIgnorada('comandas/ifood.service', null))
      ?? await prisma.ifoodEvento.findUniqueOrThrow({ where: { empresaId_eventoId: { empresaId, eventoId } } });
    if (reg.processadoEm) { ack.push({ id: eventoId }); continue; }
    try {
      if (codigo === 'PLC' || codigo === 'PLACED') {
        if (!filialId) throw new ErroDeNegocio('Escolha a filial que recebe os pedidos do iFood (Central › iFood).', 422);
        const ja = await prisma.pedidoDelivery.findFirst({ where: { empresaId, origem: 'IFOOD', externoId: pedidoId }, select: { id: true } });
        if (!ja) {
          const det = await chamarIfood(c.config, c.segredos, 'GET', `/order/v1.0/orders/${encodeURIComponent(pedidoId)}`);
          if (det.status !== 200 || !det.json) throw new ErroDeNegocio(`Detalhe do pedido não veio (HTTP ${det.status}).`, 502);
          const montado = await montarPedidoIfood(empresaId, det.json);
          const ped = await criarPedido({ empresaId, usuarioId, filialId, origem: 'IFOOD', ...montado });
          importados++;
          if (String(c.config.confirmarAutomatico ?? '') === 'SIM') {
            await mudarStatus({ empresaId, usuarioId, id: ped.id, status: 'CONFIRMADO', avisarCanal: avisarIfood });
          }
        }
      } else if (codigo === 'CAN' || codigo === 'CANCELLED') {
        const ped = await prisma.pedidoDelivery.findFirst({ where: { empresaId, origem: 'IFOOD', externoId: pedidoId } });
        if (ped && ped.status !== 'CANCELADO' && ped.status !== 'ENTREGUE') await mudarStatus({ empresaId, usuarioId, id: ped.id, status: 'CANCELADO', motivo: 'Cancelado pelo iFood', doCanal: true });
      } else if (codigo === 'CON' || codigo === 'CONCLUDED') {
        const ped = await prisma.pedidoDelivery.findFirst({ where: { empresaId, origem: 'IFOOD', externoId: pedidoId } });
        if (ped && ped.status !== 'ENTREGUE' && ped.status !== 'CANCELADO') {
          await prisma.pedidoDelivery.update({ where: { id: ped.id }, data: { status: 'ENTREGUE', entregueEm: new Date(), historico: [...((ped.historico as any[]) ?? []), { status: 'ENTREGUE', em: new Date().toISOString(), por: 'canal' }] as any } });
        }
      }
      await prisma.ifoodEvento.update({ where: { id: reg.id }, data: { processadoEm: new Date(), erro: null } });
      ack.push({ id: eventoId });
    } catch (e) {
      erros++;
      await prisma.ifoodEvento.update({ where: { id: reg.id }, data: { erro: (e instanceof Error ? e.message : 'falha').slice(0, 300) } });
    }
  }
  if (ack.length) await chamarIfood(c.config, c.segredos, 'POST', '/events/v1.0/events/acknowledgment', ack);
  await registrarEvento({ empresaId, provedor: 'ifood', operacao: 'SINCRONIZAR', ok: erros === 0, codigoErro: erros ? 'PEDIDOS_COM_ERRO' : null, mensagem: `iFood: ${importados} pedido(s) novo(s), ${erros} com erro.` });
  return { recebidos: (r.json as any[]).length, importados, erros };
}

let timer: NodeJS.Timeout | null = null;
let rodando = false;
export function iniciarPollingIfood(log?: { warn: (o: unknown, m: string) => void }) {
  if (timer || process.env.IFOOD_POLLING !== '1') return;
  timer = setInterval(async () => {
    if (rodando) return;
    rodando = true;
    try {
      const regs = await comoSistema('ifood:polling', () => prisma.integracaoExterno.findMany({ where: { tipo: 'IFOOD', status: 'CONECTADO' }, select: { empresaId: true, config: true } }));
      for (const r of regs) {
        if ((r.config as any)?.receberAutomatico !== 'SIM') continue;
        await comTenant(r.empresaId, () => processarEventosIfood(r.empresaId)).catch((err) => log?.warn({ err: err instanceof Error ? err.message : 'erro' }, 'polling do iFood falhou'));
      }
    } finally { rodando = false; }
  }, 30_000);
  timer.unref?.();
}
export function pararPollingIfood() { if (timer) clearInterval(timer); timer = null; }
