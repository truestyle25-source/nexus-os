/**
 * Etapa B · S1 — cobrança automática da assinatura pelo Asaas DA PLATAFORMA.
 *
 * Não confundir com o Asaas da Central de Integrações (que é da empresa cliente, para
 * cobrar os clientes DELA). Este usa a conta do dono do NEXUS, configurada só no servidor:
 *   ASAAS_PLATAFORMA_CHAVE          chave da API ($aact_prod_… ou $aact_hmlg_…)
 *   ASAAS_PLATAFORMA_AMBIENTE       SANDBOX (padrão) | PRODUCAO
 *   ASAAS_PLATAFORMA_WEBHOOK_TOKEN  token que o Asaas manda no cabeçalho asaas-access-token
 *
 * API (https://docs.asaas.com): POST /customers; POST /subscriptions {customer, billingType,
 * value, nextDueDate, cycle: MONTHLY, externalReference}; GET /subscriptions/{id}/payments;
 * PUT /subscriptions/{id} {value, updatePendingPayments}; DELETE /subscriptions/{id};
 * GET /payments/{id}. Pago = RECEIVED | CONFIRMED | RECEIVED_IN_CASH; atrasado = OVERDUE.
 *
 * REGRA DE SEGURANÇA (a mesma das cobranças da Central): o corpo do aviso (webhook) nunca
 * é prova de pagamento. O servidor consulta o pagamento no Asaas e só então muda o status.
 */
import { ehHomologacao } from '../../lib/ambiente.js';
import { timingSafeEqual } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { enviarEmail } from '../../lib/email.js';
import { CARENCIA_DIAS } from './planos.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { esquecerAcesso } from './acesso.service.js';
import { CATALOGO_PLANOS, type Plano } from './planos.js';
import { mensalidadeDaEmpresa, tabelaDePrecos, contarLojasCobradas } from './licenca.service.js';
import type { Mensalidade } from './precos.js';
import { falhaIgnorada } from '../../lib/logger.js';

const BASE: Record<string, string> = { PRODUCAO: 'https://api.asaas.com/v3', SANDBOX: 'https://api-sandbox.asaas.com/v3' };
const PAGO = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
export type FormaCobranca = 'PIX' | 'BOLETO' | 'CREDIT_CARD' | 'UNDEFINED';

type Chamador = (url: string, init: { method?: string; headers: Record<string, string>; body?: unknown }) => Promise<{ ok: boolean; status: number; json: any }>;

async function chamarPadrao(url: string, init: { method?: string; headers: Record<string, string>; body?: unknown }) {
  try {
    const r = await fetch(url, {
      method: init.method ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': 'NexusOS/1.0', Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    return { ok: r.ok, status: r.status, json: (await r.json().catch(() => ({}))) as any };
  } catch {
    return { ok: false, status: 0, json: {} as any };
  }
}

/** Trocável nos testes (não há rede no CI). */
let chamar: Chamador = chamarPadrao;
export function definirChamadorAsaasPlataforma(fn: Chamador | null) { chamar = fn ?? chamarPadrao; }

export function cobrancaConfigurada(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ASAAS_PLATAFORMA_CHAVE && BASE[(env.ASAAS_PLATAFORMA_AMBIENTE || 'SANDBOX').toUpperCase()]);
}

function config() {
  const chave = process.env.ASAAS_PLATAFORMA_CHAVE;
  // Homologação do NEXUS nunca cobra de verdade (lib/ambiente.ts).
  const base = BASE[ehHomologacao() ? 'SANDBOX' : (process.env.ASAAS_PLATAFORMA_AMBIENTE || 'SANDBOX').toUpperCase()];
  if (!chave || !base) throw new FuncionalidadeNaoConfigurada('A cobrança automática da assinatura ainda não foi configurada pelo NEXUS. Fale com o suporte.');
  return { base, headers: { access_token: chave } };
}

function erro(r: { status: number; json: any }) {
  if (r.status === 0) return new ErroDeNegocio('Asaas: sem comunicação (tente de novo em instantes).', 502);
  const d = r.json?.errors?.[0]?.description ?? `HTTP ${r.status}`;
  return new ErroDeNegocio(`Asaas recusou: ${String(d).slice(0, 200)}`, 502);
}

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const dataISO = (d: Date) => d.toISOString().slice(0, 10);

/** Próximo vencimento: o fim do teste (se ainda não passou) ou amanhã. */
function primeiroVencimento(trialFim: Date, agora = new Date()): string {
  const amanha = new Date(agora.getTime() + 86_400_000);
  return dataISO(trialFim > amanha ? trialFim : amanha);
}

async function sincronizarPagamentos(assinaturaId: string, assinaturaAsaasId: string) {
  const { base, headers } = config();
  const r = await chamar(`${base}/subscriptions/${encodeURIComponent(assinaturaAsaasId)}/payments`, { headers });
  if (!r.ok) throw erro(r);
  const lista: any[] = Array.isArray(r.json?.data) ? r.json.data : [];
  for (const p of lista) await gravarPagamento(assinaturaId, p);
  return lista;
}

async function gravarPagamento(assinaturaId: string, p: any) {
  if (!p?.id) return;
  const status = PAGO.has(p.status) ? 'PAGO' : p.status === 'REFUNDED' ? 'ESTORNADO' : 'PENDENTE';
  const dados = {
    valor: Number(p.value ?? 0), status: status as any, vencimento: p.dueDate ? new Date(`${p.dueDate}T12:00:00Z`) : null,
    linkPagamento: typeof p.invoiceUrl === 'string' ? p.invoiceUrl : null,
    pagoEm: status === 'PAGO' ? new Date(p.paymentDate || p.clientPaymentDate || p.confirmedDate || Date.now()) : null,
  };
  const existente = await prisma.pagamento.findFirst({ where: { assinaturaId, externalId: String(p.id) } });
  if (existente) await prisma.pagamento.update({ where: { id: existente.id }, data: dados });
  else await prisma.pagamento.create({ data: { assinaturaId, externalId: String(p.id), ...dados } });
}

const descricao = (m: Mensalidade) => `NEXUS OS — plano ${CATALOGO_PLANOS[m.plano!].nome}${m.lojasExtras ? ` + ${m.lojasExtras} loja(s) extra(s)` : ''}${m.ciclo === 'ANUAL' ? ' (anual)' : ''}`;

/** Atualiza no Asaas o valor de uma assinatura que já existe (mudou loja, extra ou desconto). */
export async function atualizarValorAsaas(assinaturaAsaasId: string, m: Mensalidade) {
  const { base, headers } = config();
  const r = await chamar(`${base}/subscriptions/${encodeURIComponent(assinaturaAsaasId)}`, { method: 'PUT', headers, body: { value: m.valorCobranca, cycle: m.ciclo === 'ANUAL' ? 'YEARLY' : 'MONTHLY', description: descricao(m), updatePendingPayments: true } });
  if (!r.ok) throw erro(r);
}

/** Contrata (ou troca) o plano: cria cliente e assinatura recorrente no Asaas. Devolve o link da 1ª cobrança. */
export async function contratarPlano(empresaId: string, usuarioId: string, plano: Plano, forma: FormaCobranca, ciclo: 'MENSAL' | 'ANUAL' = 'MENSAL') {
  const { base, headers } = config();
  const assinatura = await prisma.assinatura.findUnique({ where: { empresaId }, include: { empresa: true } });
  if (!assinatura) throw new ErroDeNegocio('Assinatura não encontrada.', 404);
  // 04/12: o valor é o do plano + lojas a mais + extras (tabela de preços do NEXUS Admin).
  const [lojas, tabela] = await Promise.all([contarLojasCobradas(empresaId), tabelaDePrecos()]);
  const max = tabela.planos[plano].maxLojas;
  if (max != null && lojas > max) {
    throw new ErroDeNegocio(`Você tem ${lojas} lojas que vendem e o plano ${CATALOGO_PLANOS[plano].nome} permite até ${max}. Escolha o plano Rede ou marque como depósito as lojas que não vendem (Configurações › Empresa e filiais).`, 409);
  }
  const m = (await mensalidadeDaEmpresa(empresaId, { plano, ciclo }))!;
  const valor = m.total;
  const cycle = ciclo === 'ANUAL' ? 'YEARLY' : 'MONTHLY';

  // Já tem assinatura no Asaas: só troca o plano/valor (vale também para as cobranças em aberto).
  if (assinatura.cobrancaAssinaturaId && assinatura.status !== 'CANCELADA') {
    const r = await chamar(`${base}/subscriptions/${encodeURIComponent(assinatura.cobrancaAssinaturaId)}`, { method: 'PUT', headers, body: { value: m.valorCobranca, cycle, billingType: forma, description: descricao(m), updatePendingPayments: true } });
    if (!r.ok) throw erro(r);
    await prisma.assinatura.update({ where: { id: assinatura.id }, data: { plano, valorMensal: valor, cobrancaForma: forma, ciclo } });
    const lista = await sincronizarPagamentos(assinatura.id, assinatura.cobrancaAssinaturaId);
    esquecerAcesso(empresaId);
    return { linkPagamento: lista.find((p) => !PAGO.has(p.status))?.invoiceUrl ?? null, plano, valor };
  }

  const doc = soDigitos(assinatura.empresa.cnpj || assinatura.empresa.responsavelCpf);
  if (doc.length !== 14 && doc.length !== 11) throw new ErroDeNegocio('Cadastre o CNPJ da empresa (Configurações › Empresa) antes de contratar.', 400);
  const usuario = await prisma.usuario.findUnique({ where: { id: usuarioId }, select: { email: true, nome: true } });

  let clienteId = assinatura.cobrancaClienteId;
  if (!clienteId) {
    const busca = await chamar(`${base}/customers?cpfCnpj=${doc}`, { headers });
    clienteId = busca.ok ? busca.json?.data?.[0]?.id ?? null : null;
    if (!clienteId) {
      const c = await chamar(`${base}/customers`, { method: 'POST', headers, body: { name: assinatura.empresa.razaoSocial || assinatura.empresa.nome, cpfCnpj: doc, email: usuario?.email, externalReference: empresaId, notificationDisabled: false } });
      if (!c.ok || !c.json?.id) throw erro(c);
      clienteId = String(c.json.id);
    }
  }
  // Cancelou mas ainda está no período pago e voltou atrás: segue em dia, e a 1ª cobrança nova
  // só vence quando acabar o que já foi pago (não cobra duas vezes o mesmo período).
  const aindaPago = assinatura.status === 'CANCELADA' && assinatura.canceladaEm && assinatura.canceladaEm > new Date() ? assinatura.canceladaEm : null;
  const base1 = aindaPago && aindaPago > assinatura.trialFim ? aindaPago : assinatura.trialFim;
  const s = await chamar(`${base}/subscriptions`, {
    method: 'POST', headers,
    body: { customer: clienteId, billingType: forma, value: m.valorCobranca, nextDueDate: primeiroVencimento(base1), cycle, description: descricao(m), externalReference: assinatura.id },
  });
  if (!s.ok || !s.json?.id) throw erro(s);
  await prisma.assinatura.update({
    where: { id: assinatura.id },
    data: { ...(aindaPago ? { status: 'ATIVA' as const } : {}), plano, valorMensal: valor, ciclo, cobrancaProvedor: 'ASAAS', cobrancaClienteId: clienteId, cobrancaAssinaturaId: String(s.json.id), cobrancaForma: forma, canceladaEm: null, proximaCobranca: s.json.nextDueDate ? new Date(`${s.json.nextDueDate}T12:00:00Z`) : null },
  });
  const lista = await sincronizarPagamentos(assinatura.id, String(s.json.id));
  esquecerAcesso(empresaId);
  return { linkPagamento: lista.find((p) => !PAGO.has(p.status))?.invoiceUrl ?? null, plano, valor };
}

/**
 * Fim do período já pago: vencimento do último pagamento pago + 1 mês (12 no anual).
 * Política de Cancelamento/Reembolso (10/12/2026): quem cancela usa até o fim do que pagou.
 */
export async function fimDoPeriodoPago(assinaturaId: string, ciclo: string | null | undefined, agora: Date = new Date()): Promise<Date> {
  const ultimo = await prisma.pagamento.findFirst({
    where: { assinaturaId, status: 'PAGO' },
    orderBy: [{ vencimento: { sort: 'desc', nulls: 'last' } }, { pagoEm: { sort: 'desc', nulls: 'last' } }],
    select: { vencimento: true, pagoEm: true },
  });
  const ref = ultimo?.vencimento ?? ultimo?.pagoEm;
  if (!ref) return agora;
  const fim = new Date(ref);
  fim.setUTCMonth(fim.getUTCMonth() + (ciclo === 'ANUAL' ? 12 : 1));
  return fim > agora ? fim : agora;
}

/**
 * Cancela: para as próximas cobranças no Asaas (não renova) e grava em canceladaEm até quando
 * o acesso segue completo. Sem `quando`: assinatura em dia usa o fim do período já pago; teste
 * ou atraso, agora. A exclusão por atraso passa a data do bloqueio.
 */
export async function cancelarAssinatura(empresaId: string, quando?: Date): Promise<{ acessoAte: Date }> {
  const assinatura = await prisma.assinatura.findUnique({ where: { empresaId } });
  if (!assinatura) throw new ErroDeNegocio('Assinatura não encontrada.', 404);
  if (!quando) quando = assinatura.status === 'ATIVA' ? await fimDoPeriodoPago(assinatura.id, assinatura.ciclo) : new Date();
  if (assinatura.cobrancaAssinaturaId) {
    const { base, headers } = config();
    const r = await chamar(`${base}/subscriptions/${encodeURIComponent(assinatura.cobrancaAssinaturaId)}`, { method: 'DELETE', headers });
    if (!r.ok && r.status !== 404) throw erro(r);
  }
  await prisma.assinatura.update({ where: { id: assinatura.id }, data: { status: 'CANCELADA', canceladaEm: quando } });
  esquecerAcesso(empresaId);
  return { acessoAte: quando };
}

/**
 * Aplica um pagamento consultado NO ASAAS à assinatura dona dele.
 * Pago → ATIVA (zera o atraso). Vencido → ATRASADA desde o vencimento. Idempotente.
 */
export async function aplicarPagamentoConfirmado(pagamentoAsaasId: string) {
  const { base, headers } = config();
  const r = await chamar(`${base}/payments/${encodeURIComponent(pagamentoAsaasId)}`, { headers });
  if (!r.ok) throw erro(r);
  const p = r.json;
  if (!p?.subscription) return { aplicado: false, motivo: 'pagamento sem assinatura' };
  const assinatura = await prisma.assinatura.findFirst({ where: { cobrancaAssinaturaId: String(p.subscription) } });
  if (!assinatura) return { aplicado: false, motivo: 'assinatura desconhecida' };
  await gravarPagamento(assinatura.id, p);

  if (PAGO.has(p.status)) {
    // Ainda há outra cobrança vencida? Então continua atrasada a partir dela.
    const outraVencida = await prisma.pagamento.findFirst({ where: { assinaturaId: assinatura.id, status: 'PENDENTE', vencimento: { lt: new Date(Date.now() - 86_400_000) } }, orderBy: { vencimento: 'asc' } });
    const proxima = await prisma.pagamento.findFirst({ where: { assinaturaId: assinatura.id, status: 'PENDENTE', vencimento: { gte: new Date() } }, orderBy: { vencimento: 'asc' } });
    await prisma.assinatura.update({
      where: { id: assinatura.id },
      data: outraVencida
        ? { status: 'ATRASADA', atrasadaDesde: outraVencida.vencimento }
        // Cancelada de vez (canceladaEm gravado) continua cancelada; recontratada (canceladaEm zerado) volta a ATIVA.
        : { status: assinatura.status === 'CANCELADA' && assinatura.canceladaEm ? 'CANCELADA' : 'ATIVA', atrasadaDesde: null, ...(proxima?.vencimento ? { proximaCobranca: proxima.vencimento } : {}) },
    });
  } else if (p.status === 'OVERDUE' && assinatura.status !== 'CANCELADA') {
    const venc = p.dueDate ? new Date(`${p.dueDate}T12:00:00Z`) : new Date();
    const desde = assinatura.atrasadaDesde && assinatura.atrasadaDesde < venc ? assinatura.atrasadaDesde : venc;
    await prisma.assinatura.update({ where: { id: assinatura.id }, data: { status: 'ATRASADA', atrasadaDesde: desde } });
    if (assinatura.status !== 'ATRASADA') void avisarAtraso(assinatura.empresaId, desde, p.invoiceUrl ?? null).catch(falhaIgnorada('assinatura/cobranca-plataforma.service'));
  }
  esquecerAcesso(assinatura.empresaId);
  return { aplicado: true };
}

/** E-mail ao dono e aos gestores quando a mensalidade vence sem pagamento: diz o dia do bloqueio. */
async function avisarAtraso(empresaId: string, desde: Date, link: string | null) {
  const usuarios = await prisma.usuario.findMany({ where: { empresaId, status: 'ATIVO' }, orderBy: { createdAt: 'asc' }, select: { email: true, cargo: true } });
  const destinos = [...new Set([usuarios[0]?.email, ...usuarios.filter((u) => /ADMIN|GESTOR|DONO|GERENTE/i.test(u.cargo ?? '')).map((u) => u.email)].filter((e): e is string => Boolean(e)))].slice(0, 5);
  const quando = new Date(desde.getTime() + (CARENCIA_DIAS + 1) * 86_400_000).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const texto = `A mensalidade do NEXUS está em atraso. Pague até ${quando} para o acesso não ser bloqueado.${link ? `\nPagar: ${link}` : ''}\nDepois do pagamento, o acesso volta na hora.`;
  const html = `<p>A mensalidade do NEXUS está em atraso.</p><p><b>Pague até ${quando}</b> para o acesso não ser bloqueado.</p>${link ? `<p><a href="${link.replace(/"/g, '')}">Pagar agora</a></p>` : ''}<p>Depois do pagamento, o acesso volta na hora.</p>`;
  await Promise.all(destinos.map((para) => enviarEmail({ para, assunto: 'NEXUS: mensalidade em atraso', texto, html })));
}

export function tokenWebhookConfere(recebido: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const esperado = env.ASAAS_PLATAFORMA_WEBHOOK_TOKEN;
  if (!esperado || typeof recebido !== 'string') return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Aviso do Asaas (webhook). Só usa o id do pagamento; o resto é consultado na API. */
export async function receberAvisoAsaas(corpo: any) {
  const id = corpo?.payment?.id;
  if (typeof id !== 'string' || !/^[\w-]{3,64}$/.test(id)) return { aplicado: false, motivo: 'sem pagamento' };
  return comoSistema('assinatura:webhook-asaas', () => aplicarPagamentoConfirmado(id));
}
