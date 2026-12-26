/**
 * Fase 4 · plano 2 — cartão no PDV pela maquininha Mercado Pago Point (modo integrado).
 *
 * - Ligado por empresa: Mercado Pago CONECTADO na Central de Integrações e o ID da maquininha
 *   (campo "Maquininha Point") preenchido. Sem isso, cartão continua "não configurado" (503).
 * - O caixa manda o valor para a maquininha (intenção de pagamento). O cliente passa o cartão.
 * - APROVADO só depois de consultar o Mercado Pago com a credencial da empresa: a intenção
 *   terminou, o pagamento está "approved" e o valor em centavos é o da cobrança. A tela nunca
 *   é prova de pagamento, igual ao PIX.
 * - A venda (POST /vendas) aceita o cartão só se a cobrança é desta empresa, está APROVADA, tem o
 *   valor da parcela e ainda não pagou outra venda.
 *
 * Mercado Pago Point Integration API (developers/pt/reference/integrations_api):
 *   POST /point/integration-api/devices/{device}/payment-intents
 *        {amount (centavos), payment {type credit_card|debit_card, installments, installments_cost}, additional_info {external_reference, print_on_terminal}}
 *   GET  /point/integration-api/payment-intents/{id} → {state, payment {id}}
 *   DELETE /point/integration-api/devices/{device}/payment-intents/{id} (cancela enquanto não foi paga)
 *   GET  /v1/payments/{id} → {status approved, transaction_amount, external_reference}
 */
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

export const mensagemCartaoSemProvedor =
  'Cartão indisponível: conecte o Mercado Pago e informe a maquininha Point em Central de Integrações para cobrar cartão no caixa.';

const UA = 'NexusOS/1.0';
const TIMEOUT = 15_000;
const BASE = 'https://api.mercadopago.com';
const centavos = (v: unknown) => Math.round(Number(v) * 100);

export type TipoCartao = 'CREDITO' | 'DEBITO';
export interface SituacaoCartao { terminada: boolean; aprovado: boolean; valor: number; status: string; idPagamento: string | null; referencia: string | null }

/** O que o PDV precisa da maquininha. Os testes trocam por uma maquininha simulada. */
export interface ProvedorCartao {
  deviceId: string;
  criar(p: { referencia: string; valor: number; tipo: TipoCartao; parcelas: number }): Promise<{ idIntencao: string }>;
  consultar(p: { idIntencao: string }): Promise<SituacaoCartao>;
  cancelar(p: { idIntencao: string }): Promise<boolean>;
}

let provedorDeTeste: ((empresaId: string) => ProvedorCartao | null) | null = null;
/** Só para testes automáticos: nenhuma cobrança de verdade passa por aqui. */
export function definirProvedorCartaoDeTeste(fn: ((empresaId: string) => ProvedorCartao | null) | null): void {
  if (fn && process.env.NODE_ENV === 'production') throw new Error('maquininha de teste não pode ser usada em produção');
  provedorDeTeste = fn;
}

async function chamar(url: string, init: { method?: string; headers: Record<string, string>; body?: unknown }) {
  try {
    const r = await fetch(url, {
      method: init.method ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    return { ok: r.ok, status: r.status, json: (await r.json().catch(() => ({}))) as any };
  } catch {
    return { ok: false, status: 0, json: {} as any };
  }
}

function erroMp(r: { status: number; json: any }): ErroDeNegocio {
  if (r.status === 0) return new ErroDeNegocio('Mercado Pago: sem comunicação (timeout ou rede). Tente de novo.', 502);
  if (r.status === 401 || r.status === 403) return new ErroDeNegocio('Mercado Pago: credencial recusada. Reconecte na Central de Integrações.', 502);
  if (r.status === 409) return new ErroDeNegocio('A maquininha já tem uma cobrança em aberto. Cancele na maquininha ou aguarde e tente de novo.', 409);
  const detalhe = r.json?.message ?? r.json?.error ?? `HTTP ${r.status}`;
  return new ErroDeNegocio(`Mercado Pago recusou a cobrança na maquininha: ${String(detalhe).slice(0, 200)}`, 502);
}

/** Estados finais da intenção de pagamento no Point. */
const TERMINADA = new Set(['FINISHED', 'PROCESSED', 'CANCELED', 'ERROR', 'ABANDONED']);

function provedorPoint(token: string, deviceId: string): ProvedorCartao {
  const h = { Authorization: `Bearer ${token}` };
  const dev = encodeURIComponent(deviceId);
  return {
    deviceId,
    async criar(p) {
      const r = await chamar(`${BASE}/point/integration-api/devices/${dev}/payment-intents`, {
        method: 'POST', headers: h,
        body: {
          amount: centavos(p.valor),
          payment: { type: p.tipo === 'CREDITO' ? 'credit_card' : 'debit_card', installments: p.tipo === 'CREDITO' ? p.parcelas : 1, installments_cost: 'seller' },
          additional_info: { external_reference: p.referencia, print_on_terminal: true },
        },
      });
      if (!r.ok || !r.json?.id) throw erroMp(r);
      return { idIntencao: String(r.json.id) };
    },
    async consultar({ idIntencao }) {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(idIntencao)) throw new ErroDeNegocio('Cobrança inválida.', 422);
      const r = await chamar(`${BASE}/point/integration-api/payment-intents/${idIntencao}`, { headers: h });
      if (!r.ok) throw erroMp(r);
      const estado = String(r.json?.state ?? '');
      const idPagamento = r.json?.payment?.id ? String(r.json.payment.id) : null;
      if (!idPagamento) return { terminada: TERMINADA.has(estado), aprovado: false, valor: 0, status: estado, idPagamento: null, referencia: null };
      if (!/^[0-9]{1,30}$/.test(idPagamento)) throw new ErroDeNegocio('Pagamento inválido.', 422);
      const pg = await chamar(`${BASE}/v1/payments/${idPagamento}`, { headers: h });
      if (!pg.ok) throw erroMp(pg);
      const st = String(pg.json?.status ?? '');
      return {
        terminada: TERMINADA.has(estado) || ['approved', 'rejected', 'cancelled'].includes(st), aprovado: st === 'approved', valor: Number(pg.json?.transaction_amount ?? 0),
        status: `${estado}/${st}`, idPagamento, referencia: pg.json?.external_reference ? String(pg.json.external_reference) : null,
      };
    },
    async cancelar({ idIntencao }) {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(idIntencao)) return false;
      const r = await chamar(`${BASE}/point/integration-api/devices/${dev}/payment-intents/${idIntencao}`, { method: 'DELETE', headers: h });
      return r.ok;
    },
  };
}

export async function provedorCartaoDaEmpresa(empresaId: string): Promise<ProvedorCartao | null> {
  if (provedorDeTeste) return provedorDeTeste(empresaId);
  const cred = await credenciaisInternas(empresaId, 'mercadopago').catch(falhaIgnorada('payments/pagamento-cartao', null));
  const deviceId = String(cred?.config?.pointDeviceId ?? '').trim();
  if (!cred || cred.status !== 'CONECTADO' || !cred.segredos.accessToken || !/^[A-Za-z0-9_.-]{3,100}$/.test(deviceId)) return null;
  return provedorPoint(cred.segredos.accessToken, deviceId);
}

export async function cartaoDisponivel(empresaId: string): Promise<boolean> {
  return (await provedorCartaoDaEmpresa(empresaId)) !== null;
}

/** Manda o valor para a maquininha. */
export async function cobrarCartaoPdv(p: { empresaId: string; usuarioId: string; filialId: string | null; valor: number; tipo: TipoCartao; parcelas: number }) {
  const valor = Math.round(p.valor * 100) / 100;
  if (!(valor >= 1) || valor > 1_000_000) throw new ErroDeNegocio('Valor do cartão inválido (mínimo R$ 1,00).', 422);
  const parcelas = p.tipo === 'CREDITO' ? Math.max(1, Math.min(12, Math.trunc(p.parcelas || 1))) : 1;
  const provedor = await provedorCartaoDaEmpresa(p.empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemCartaoSemProvedor);
  const linha = await prisma.cartaoCobranca.create({
    data: { empresaId: p.empresaId, filialId: p.filialId, usuarioId: p.usuarioId, deviceId: provedor.deviceId, tipo: p.tipo, parcelas, valor },
  });
  try {
    const { idIntencao } = await provedor.criar({ referencia: `pdvcartao:${linha.id}`, valor, tipo: p.tipo, parcelas });
    await prisma.cartaoCobranca.update({ where: { id: linha.id }, data: { idIntencao } });
    return { id: linha.id, status: 'PENDENTE' as const, valor, tipo: p.tipo, parcelas };
  } catch (e) {
    await prisma.cartaoCobranca.update({ where: { id: linha.id }, data: { status: 'CANCELADO', statusProvedor: 'FALHA_AO_ENVIAR' } }).catch(falhaIgnorada('payments/pagamento-cartao'));
    throw e;
  }
}

async function cobrancaDaEmpresa(empresaId: string, id: string, limiteFilial: string | null) {
  const c = await prisma.cartaoCobranca.findFirst({ where: { id, empresaId } });
  if (!c || (limiteFilial && c.filialId && c.filialId !== limiteFilial)) throw NaoEncontrado('Cobrança de cartão não encontrada.');
  return c;
}

/** "Consultar" do caixa: pergunta ao Mercado Pago e grava o resultado (só PENDENTE muda). */
export async function consultarCartaoPdv(empresaId: string, id: string, limiteFilial: string | null) {
  const c = await cobrancaDaEmpresa(empresaId, id, limiteFilial);
  if (c.status !== 'PENDENTE' || !c.idIntencao) return { id, status: c.status, valor: Number(c.valor) };
  const provedor = await provedorCartaoDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemCartaoSemProvedor);
  const s = await provedor.consultar({ idIntencao: c.idIntencao });
  await prisma.cartaoCobranca.updateMany({ where: { id: c.id }, data: { statusProvedor: s.status.slice(0, 60), ...(s.idPagamento ? { idPagamento: s.idPagamento } : {}) } });
  if (s.aprovado) {
    if (s.referencia && s.referencia !== `pdvcartao:${c.id}`) throw new ErroDeNegocio('O pagamento informado pela maquininha não é desta cobrança.', 409);
    if (centavos(s.valor) !== centavos(c.valor)) throw new ErroDeNegocio('A maquininha aprovou um valor diferente desta cobrança. A venda não foi confirmada.', 409);
    await prisma.cartaoCobranca.updateMany({ where: { id: c.id, status: 'PENDENTE' }, data: { status: 'APROVADO' } });
    return { id, status: 'APROVADO' as const, valor: Number(c.valor) };
  }
  if (s.terminada) {
    await prisma.cartaoCobranca.updateMany({ where: { id: c.id, status: 'PENDENTE' }, data: { status: 'RECUSADO' } });
    return { id, status: 'RECUSADO' as const, valor: Number(c.valor) };
  }
  return { id, status: 'PENDENTE' as const, valor: Number(c.valor) };
}

/** Cancelar no caixa: tira a cobrança da maquininha. Se ela já foi aprovada, não cancela. */
export async function cancelarCartaoPdv(empresaId: string, id: string, limiteFilial: string | null) {
  const atual = await consultarCartaoPdv(empresaId, id, limiteFilial);
  if (atual.status !== 'PENDENTE') return atual;
  const c = await cobrancaDaEmpresa(empresaId, id, limiteFilial);
  const provedor = await provedorCartaoDaEmpresa(empresaId);
  if (provedor && c.idIntencao) {
    const retirada = await provedor.cancelar({ idIntencao: c.idIntencao });
    // Confere de novo: o cliente pode ter pago no mesmo instante.
    const s = await provedor.consultar({ idIntencao: c.idIntencao });
    if (s.aprovado || (!retirada && s.terminada)) return consultarCartaoPdv(empresaId, id, limiteFilial);
    // A maquininha não confirmou o cancelamento: o cliente ainda pode pagar. A cobrança segue pendente.
    if (!retirada) throw new ErroDeNegocio('A cobrança ainda está na maquininha. Cancele nela, ou aguarde o cliente terminar, e tente de novo.', 409);
  }
  await prisma.cartaoCobranca.updateMany({ where: { id: c.id, status: 'PENDENTE' }, data: { status: 'CANCELADO' } });
  return { id, status: 'CANCELADO' as const, valor: Number(c.valor) };
}

/** Conferência do POST /vendas para cada pagamento em cartão. */
export async function verificarCartaoParaVenda(input: { id: string; valor: number; forma: 'CARTAO_CREDITO' | 'CARTAO_DEBITO'; empresaId: string }): Promise<void> {
  let c = await prisma.cartaoCobranca.findFirst({ where: { id: input.id, empresaId: input.empresaId } });
  if (!c) throw new ErroDeNegocio('Pagamento em cartão não encontrado nesta empresa. Cobre pela maquininha do caixa.', 422);
  if (c.status === 'PENDENTE') {
    await consultarCartaoPdv(input.empresaId, input.id, null);
    c = await prisma.cartaoCobranca.findFirstOrThrow({ where: { id: c.id } });
  }
  if (c.status !== 'APROVADO') throw new ErroDeNegocio('A maquininha não aprovou este pagamento. A venda não foi registrada.', 422);
  if ((c.tipo === 'CREDITO') !== (input.forma === 'CARTAO_CREDITO')) throw new ErroDeNegocio('A forma do pagamento (crédito ou débito) não confere com a maquininha.', 422);
  if (centavos(c.valor) !== centavos(input.valor)) throw new ErroDeNegocio('O valor aprovado na maquininha é diferente do valor desta parcela.', 422);
  if (c.vendaId) throw new ErroDeNegocio('Este pagamento em cartão já foi usado em outra venda.', 409);
}
