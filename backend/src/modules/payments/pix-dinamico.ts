/**
 * Fase 4 · plano 1 — PIX dinâmico do PDV pelo Asaas ou pelo Mercado Pago da PRÓPRIA empresa.
 *
 * - Ligado por empresa: o PIX do caixa existe só para quem conectou Asaas ou Mercado Pago na
 *   Central de Integrações (status CONECTADO). Sem isso, 503 "não configurado" como antes.
 * - Cada QR Code é uma linha de `PixCobranca` (txid = id da linha). A cobrança no provedor leva
 *   a referência externa `pdvpix:<txid>`, que o aviso (webhook) usa para achar a linha.
 * - PAGO só depois de consultar o provedor com a credencial da empresa: status pago E valor em
 *   centavos igual ao da cobrança. O aviso (webhook) e a tela nunca são prova de pagamento.
 * - A venda (POST /vendas) aceita o PIX só se a cobrança é desta empresa, está PAGA, tem o valor
 *   da parcela e ainda não pagou outra venda (trava em `vendas.routes.ts`).
 *
 * Asaas (docs.asaas.com): POST /v3/payments {customer, billingType PIX, value, dueDate,
 *   externalReference} e GET /v3/payments/{id}/pixQrCode → {encodedImage, payload}. O cliente
 *   da cobrança é o "Consumidor do caixa" da empresa (CPF/CNPJ = CNPJ da empresa).
 * Mercado Pago (developers/pt/reference/payments): POST /v1/payments {transaction_amount,
 *   payment_method_id pix, payer.email, external_reference, date_of_expiration} com
 *   X-Idempotency-Key → point_of_interaction.transaction_data.{qr_code, qr_code_base64}.
 */
import { randomBytes } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { ASAAS_BASE } from '../integracoes/central/adaptadores.js';
import { falhaIgnorada } from '../../lib/logger.js';

export const mensagemPixSemProvedor =
  'PIX indisponível: conecte o Asaas ou o Mercado Pago da empresa em Central de Integrações para gerar e confirmar o PIX no caixa.';

/** Validade da cobrança no provedor (o Mercado Pago exige pelo menos 30 minutos). */
const VALIDADE_MIN = 30;
const UA = 'NexusOS/1.0';
const TIMEOUT = 15_000;
const centavos = (v: unknown) => Math.round(Number(v) * 100);

export type IdProvedorPix = 'asaas' | 'mercadopago';
const NOME_GRAVADO: Record<IdProvedorPix, 'ASAAS' | 'MERCADO_PAGO'> = { asaas: 'ASAAS', mercadopago: 'MERCADO_PAGO' };

export interface CobrancaCriada { idProvedor: string; copiaECola: string; qrCodeBase64: string }
export interface SituacaoNoProvedor { pago: boolean; valor: number; status: string; pagoEm: Date | null; referencia: string | null }

/** O que o PDV precisa de um provedor de PIX. Os testes trocam por um provedor simulado. */
export interface ProvedorPix {
  id: IdProvedorPix;
  criar(p: { empresaId: string; txid: string; valor: number; descricao: string; expiraEm: Date; emailPagador: string; urlAviso: string | null }): Promise<CobrancaCriada>;
  consultar(p: { empresaId: string; idProvedor: string }): Promise<SituacaoNoProvedor>;
  /** 10/12 — devolve ao cliente `valor` do PIX `idProvedor` (total ou parcial). */
  devolver?(p: { empresaId: string; idProvedor: string; valor: number; chave: string; descricao: string }): Promise<DevolucaoNoProvedor>;
}

/** CONCLUIDA = dinheiro devolvido; EM_PROCESSAMENTO = aceita, o provedor ainda vai concluir. */
export interface DevolucaoNoProvedor { status: 'CONCLUIDA' | 'EM_PROCESSAMENTO'; idDevolucao: string | null; statusProvedor: string }

export function haProvedorPixDeTeste(): boolean { return provedorDeTeste !== null; }
let provedorDeTeste: ((empresaId: string) => ProvedorPix | null) | null = null;
/** Só para testes automáticos: nenhum dinheiro de verdade passa por aqui. */
export function definirProvedorPixDeTeste(fn: ((empresaId: string) => ProvedorPix | null) | null): void {
  if (fn && process.env.NODE_ENV === 'production') throw new Error('provedor PIX de teste não pode ser usado em produção');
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

function erroDoProvedor(nome: string, r: { status: number; json: any }): ErroDeNegocio {
  if (r.status === 0) return new ErroDeNegocio(`${nome}: sem comunicação (timeout ou rede). Tente de novo.`, 502);
  if (r.status === 401 || r.status === 403) return new ErroDeNegocio(`${nome}: credencial recusada. Reconecte na Central de Integrações.`, 502);
  const detalhe = r.json?.errors?.[0]?.description ?? r.json?.message ?? `HTTP ${r.status}`;
  return new ErroDeNegocio(`${nome} recusou o PIX: ${String(detalhe).slice(0, 200)}`, 502);
}

function erroDaDevolucao(nome: string, r: { status: number; json: any }): ErroDeNegocio {
  if (r.status === 0) return new ErroDeNegocio(`${nome}: sem comunicação (timeout ou rede). Nada foi devolvido; tente de novo.`, 502);
  if (r.status === 401 || r.status === 403) return new ErroDeNegocio(`${nome}: credencial recusada. Reconecte na Central de Integrações.`, 502);
  const detalhe = r.json?.errors?.[0]?.description ?? r.json?.message ?? `HTTP ${r.status}`;
  return new ErroDeNegocio(`${nome} recusou a devolução do PIX: ${String(detalhe).slice(0, 200)}`, 502);
}

/** Exportado só para o teste de contrato (tests/pix-provedores-contrato.test.ts). */
export function provedorAsaas(cred: { config: Record<string, string>; segredos: Record<string, string> }): ProvedorPix {
  const base = ASAAS_BASE[cred.config.ambiente] ?? ASAAS_BASE.PRODUCAO;
  const h = { access_token: cred.segredos.apiKey };
  return {
    id: 'asaas',
    async criar(p) {
      const empresa = await prisma.empresa.findUnique({ where: { id: p.empresaId }, select: { nome: true, cnpj: true } });
      const doc = String(empresa?.cnpj ?? '').replace(/\D/g, '');
      if (doc.length !== 14) throw new ErroDeNegocio('Para gerar PIX pelo Asaas, cadastre o CNPJ da empresa.', 409);
      const ref = `nexus-pdv:${p.empresaId}`;
      const busca = await chamar(`${base}/customers?externalReference=${encodeURIComponent(ref)}`, { headers: h });
      if (!busca.ok) throw erroDoProvedor('Asaas', busca);
      let cliente: string | undefined = busca.json?.data?.[0]?.id;
      if (!cliente) {
        const novo = await chamar(`${base}/customers`, { method: 'POST', headers: h, body: { name: `Consumidor do caixa - ${String(empresa?.nome ?? '').slice(0, 80)}`, cpfCnpj: doc, externalReference: ref, notificationDisabled: true } });
        if (!novo.ok || !novo.json?.id) throw erroDoProvedor('Asaas', novo);
        cliente = String(novo.json.id);
      }
      const venc = p.expiraEm.toISOString().slice(0, 10);
      const cob = await chamar(`${base}/payments`, { method: 'POST', headers: h, body: { customer: cliente, billingType: 'PIX', value: p.valor, dueDate: venc, description: p.descricao, externalReference: `pdvpix:${p.txid}` } });
      if (!cob.ok || !cob.json?.id) throw erroDoProvedor('Asaas', cob);
      const qr = await chamar(`${base}/payments/${cob.json.id}/pixQrCode`, { headers: h });
      if (!qr.ok || !qr.json?.payload) throw erroDoProvedor('Asaas', qr);
      return { idProvedor: String(cob.json.id), copiaECola: String(qr.json.payload), qrCodeBase64: `data:image/png;base64,${qr.json.encodedImage}` };
    },
    async consultar({ idProvedor }) {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(idProvedor)) throw new ErroDeNegocio('Cobrança inválida.', 422);
      const r = await chamar(`${base}/payments/${idProvedor}`, { headers: h });
      if (!r.ok) throw erroDoProvedor('Asaas', r);
      return {
        pago: ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(r.json.status), valor: Number(r.json.value), status: String(r.json.status ?? ''),
        pagoEm: r.json.paymentDate ? new Date(r.json.paymentDate) : null, referencia: r.json.externalReference ? String(r.json.externalReference) : null,
      };
    },
    // docs.asaas.com/reference/estornar-cobranca: POST /v3/payments/{id}/refund {value, description};
    // PIX aceita devolução total ou várias parciais até o valor da cobrança.
    async devolver({ idProvedor, valor, descricao }) {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(idProvedor)) throw new ErroDeNegocio('Cobrança inválida.', 422);
      const r = await chamar(`${base}/payments/${idProvedor}/refund`, { method: 'POST', headers: h, body: { value: valor, description: descricao.slice(0, 200) } });
      if (!r.ok) throw erroDaDevolucao('Asaas', r);
      const st = String(r.json?.status ?? '');
      return { status: st === 'REFUNDED' ? 'CONCLUIDA' : 'EM_PROCESSAMENTO', idDevolucao: r.json?.refunds?.[0]?.id ? String(r.json.refunds[0].id) : null, statusProvedor: st };
    },
  };
}

/** Exportado só para o teste de contrato (tests/pix-provedores-contrato.test.ts). */
export function provedorMercadoPago(cred: { segredos: Record<string, string> }): ProvedorPix {
  const h = { Authorization: `Bearer ${cred.segredos.accessToken}` };
  return {
    id: 'mercadopago',
    async criar(p) {
      const r = await chamar('https://api.mercadopago.com/v1/payments', {
        method: 'POST', headers: { ...h, 'X-Idempotency-Key': `pdvpix-${p.txid}` },
        body: {
          transaction_amount: p.valor, description: p.descricao, payment_method_id: 'pix', payer: { email: p.emailPagador },
          external_reference: `pdvpix:${p.txid}`, date_of_expiration: p.expiraEm.toISOString().replace('Z', '+00:00'),
          ...(p.urlAviso ? { notification_url: p.urlAviso } : {}),
        },
      });
      const dados = r.json?.point_of_interaction?.transaction_data;
      if (!r.ok || !r.json?.id || !dados?.qr_code) throw erroDoProvedor('Mercado Pago', r);
      return { idProvedor: String(r.json.id), copiaECola: String(dados.qr_code), qrCodeBase64: `data:image/png;base64,${dados.qr_code_base64 ?? ''}` };
    },
    async consultar({ idProvedor }) {
      if (!/^[0-9]{1,30}$/.test(idProvedor)) throw new ErroDeNegocio('Cobrança inválida.', 422);
      const r = await chamar(`https://api.mercadopago.com/v1/payments/${idProvedor}`, { headers: h });
      if (!r.ok) throw erroDoProvedor('Mercado Pago', r);
      return {
        pago: r.json.status === 'approved', valor: Number(r.json.transaction_amount), status: String(r.json.status ?? ''),
        pagoEm: r.json.date_approved ? new Date(r.json.date_approved) : null, referencia: r.json.external_reference ? String(r.json.external_reference) : null,
      };
    },
    // developers/pt/reference/payments: POST /v1/payments/{id}/refunds {amount} com X-Idempotency-Key
    // (repetir a mesma chave não devolve duas vezes).
    async devolver({ idProvedor, valor, chave }) {
      if (!/^[0-9]{1,30}$/.test(idProvedor)) throw new ErroDeNegocio('Cobrança inválida.', 422);
      const r = await chamar(`https://api.mercadopago.com/v1/payments/${idProvedor}/refunds`, { method: 'POST', headers: { ...h, 'X-Idempotency-Key': chave.slice(0, 64) }, body: { amount: valor } });
      if (!r.ok) throw erroDaDevolucao('Mercado Pago', r);
      const st = String(r.json?.status ?? '');
      if (st === 'rejected' || st === 'cancelled') throw new ErroDeNegocio(`Mercado Pago recusou a devolução do PIX (${st}).`, 502);
      return { status: st === 'approved' ? 'CONCLUIDA' : 'EM_PROCESSAMENTO', idDevolucao: r.json?.id != null ? String(r.json.id) : null, statusProvedor: st };
    },
  };
}

/** Provedor de PIX da empresa: Asaas conectado primeiro, depois Mercado Pago. Null = PIX desligado. */
export async function provedorPixDaEmpresa(empresaId: string, preferido?: IdProvedorPix | null): Promise<(ProvedorPix & { registroId: string | null }) | null> {
  if (provedorDeTeste) {
    const p = provedorDeTeste(empresaId);
    return p ? { ...p, registroId: null } : null;
  }
  for (const id of preferido ? [preferido] : (['asaas', 'mercadopago'] as const)) {
    const cred = await credenciaisInternas(empresaId, id).catch(falhaIgnorada('payments/pix-dinamico', null));
    if (!cred || cred.status !== 'CONECTADO') continue;
    const p = id === 'asaas' ? provedorAsaas(cred) : provedorMercadoPago(cred);
    return { ...p, registroId: cred.id };
  }
  return null;
}

export async function pixDisponivel(empresaId: string): Promise<boolean> {
  return (await provedorPixDaEmpresa(empresaId)) !== null;
}

export const ID_GRAVADO_PARA: Record<string, IdProvedorPix> = { ASAAS: 'asaas', MERCADO_PAGO: 'mercadopago' };

/** Gera o QR Code do caixa. Devolve exatamente o que o PixQrCodeModal já espera. */
export async function gerarPixPdv(p: { empresaId: string; usuarioId: string | null; emailUsuario: string; filialId: string | null; valor: number; baseUrlPublica: string | null; descricao?: string; validadeMin?: number }) {
  const valor = Math.round(p.valor * 100) / 100;
  if (!(valor > 0) || valor > 1_000_000) throw new ErroDeNegocio('Valor do PIX inválido.', 422);
  const provedor = await provedorPixDaEmpresa(p.empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemPixSemProvedor);
  const expiraEm = new Date(Date.now() + (p.validadeMin ?? VALIDADE_MIN) * 60_000);
  const linha = await prisma.pixCobranca.create({
    data: {
      empresaId: p.empresaId, filialId: p.filialId, usuarioId: p.usuarioId, txid: `pdv${randomBytes(10).toString('hex')}`,
      valor, payload: '', expiraEm, provedor: NOME_GRAVADO[provedor.id],
    },
  });
  try {
    const urlAviso = provedor.id === 'mercadopago' && provedor.registroId && p.baseUrlPublica
      ? `${p.baseUrlPublica}/integracoes/mercadopago/webhook/${provedor.registroId}` : null;
    const c = await provedor.criar({ empresaId: p.empresaId, txid: linha.txid, valor, descricao: p.descricao ?? `Venda no caixa (PDV) - PIX ${linha.txid}`, expiraEm, emailPagador: p.emailUsuario, urlAviso });
    await prisma.pixCobranca.update({ where: { id: linha.id }, data: { idProvedor: c.idProvedor, payload: c.copiaECola } });
    return { txid: linha.txid, payload: c.copiaECola, copiaECola: c.copiaECola, qrCodeBase64: c.qrCodeBase64, valor, expiraEm: expiraEm.toISOString(), provedor: NOME_GRAVADO[provedor.id] };
  } catch (e) {
    await prisma.pixCobranca.update({ where: { id: linha.id }, data: { status: 'CANCELADO', statusProvedor: 'FALHA_AO_CRIAR' } }).catch(falhaIgnorada('payments/pix-dinamico'));
    throw e;
  }
}

/**
 * Aplica o que o provedor informou. Só PENDENTE/EXPIRADO → PAGO, e só com o valor certo.
 * Um PIX pago depois de expirar no caixa vira PAGO sem venda: o gestor vê e resolve.
 */
export async function aplicarSituacaoPix(empresaId: string, txid: string, s: SituacaoNoProvedor): Promise<'PAGO' | 'PENDENTE' | 'EXPIRADO' | 'VALOR_DIVERGENTE' | 'NAO_ENCONTRADO' | 'CANCELADO'> {
  const c = await prisma.pixCobranca.findFirst({ where: { empresaId, txid } });
  if (!c) return 'NAO_ENCONTRADO';
  if (s.referencia && s.referencia !== `pdvpix:${txid}`) return 'NAO_ENCONTRADO';
  await prisma.pixCobranca.updateMany({ where: { id: c.id }, data: { statusProvedor: s.status.slice(0, 40) } });
  if (c.status === 'PAGO') return 'PAGO';
  if (c.status === 'CANCELADO') return 'CANCELADO';
  if (s.pago) {
    if (centavos(s.valor) !== centavos(c.valor)) return 'VALOR_DIVERGENTE';
    await prisma.pixCobranca.updateMany({ where: { id: c.id, status: { in: ['PENDENTE', 'EXPIRADO'] } }, data: { status: 'PAGO', pagoEm: s.pagoEm ?? new Date(), valorPago: s.valor } });
    return 'PAGO';
  }
  if (c.expiraEm.getTime() < Date.now()) {
    await prisma.pixCobranca.updateMany({ where: { id: c.id, status: 'PENDENTE' }, data: { status: 'EXPIRADO' } });
    return 'EXPIRADO';
  }
  return 'PENDENTE';
}

/** "Consultar pagamento" do caixa: pergunta ao provedor com a credencial da empresa. */
export async function consultarPixPdv(empresaId: string, txid: string, limiteFilial: string | null) {
  const c = await prisma.pixCobranca.findFirst({ where: { empresaId, txid, provedor: { not: null } } });
  if (!c) throw NaoEncontrado('Cobrança PIX não encontrada.');
  if (limiteFilial && c.filialId && c.filialId !== limiteFilial) throw NaoEncontrado('Cobrança PIX não encontrada.');
  if (c.status === 'PAGO' || c.status === 'CANCELADO' || !c.idProvedor) return { txid, status: c.status, valor: Number(c.valor) };
  const provedor = await provedorPixDaEmpresa(empresaId, provedorDeTeste ? null : ID_GRAVADO_PARA[c.provedor ?? '']);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemPixSemProvedor);
  const s = await provedor.consultar({ empresaId, idProvedor: c.idProvedor });
  const r = await aplicarSituacaoPix(empresaId, txid, s);
  if (r === 'VALOR_DIVERGENTE') throw new ErroDeNegocio('O provedor informa um valor pago diferente do valor desta cobrança. A venda não foi confirmada.', 409);
  return { txid, status: r === 'NAO_ENCONTRADO' ? 'PENDENTE' : r, valor: Number(c.valor) };
}

/** Webhook do Asaas/Mercado Pago com referência `pdvpix:<txid>` (já consultado no provedor). */
export async function aplicarAvisoPixPdv(empresaId: string, referencia: string, s: SituacaoNoProvedor) {
  const txid = referencia.slice('pdvpix:'.length);
  if (!/^[A-Za-z0-9]{1,25}$/.test(txid)) return 'NAO_ENCONTRADO' as const;
  return aplicarSituacaoPix(empresaId, txid, s);
}

/**
 * Conferência do POST /vendas: a cobrança é desta empresa, está PAGA (consulta o provedor se
 * ainda estiver pendente), tem o valor da parcela e não pagou outra venda.
 */
export async function verificarPixParaVenda(input: { txid: string; valor: number; empresaId: string }): Promise<void> {
  let c = await prisma.pixCobranca.findFirst({ where: { empresaId: input.empresaId, txid: input.txid, provedor: { not: null } } });
  if (!c) throw new ErroDeNegocio('PIX não encontrado nesta empresa. Gere o QR Code pelo caixa.', 422);
  if (c.status !== 'PAGO') {
    await consultarPixPdv(input.empresaId, input.txid, null);
    c = await prisma.pixCobranca.findFirstOrThrow({ where: { id: c.id } });
  }
  if (c.status !== 'PAGO') throw new ErroDeNegocio('O provedor ainda não confirmou este PIX. A venda não foi registrada.', 422);
  if (centavos(c.valor) !== centavos(input.valor)) throw new ErroDeNegocio('O valor do PIX pago é diferente do valor desta parcela.', 422);
  if (c.vendaId) throw new ErroDeNegocio('Este PIX já foi usado em outra venda.', 409);
}
