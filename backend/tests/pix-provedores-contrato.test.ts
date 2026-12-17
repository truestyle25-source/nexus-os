/**
 * Fase 3 (A-05): payments/pix-dinamico.ts tinha 59,2% de cobertura — os adaptadores reais
 * do Asaas e do Mercado Pago nunca rodavam nos testes (os testes do PDV usam um provedor simulado).
 *
 * Aqui o `fetch` é trocado por respostas gravadas no formato da documentação de cada provedor.
 * Isto testa o CONTRATO (o que o NEXUS envia e como lê a resposta); NÃO é homologação com o
 * provedor de verdade: nenhuma chamada sai do computador e nenhum dinheiro é movimentado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { provedorAsaas, provedorMercadoPago } from '../src/modules/payments/pix-dinamico.js';

type Chamada = { url: string; method: string; headers: Record<string, string>; body: any };
type Resposta = { status: number; json?: unknown } | 'rede';

/** Troca o fetch global por uma fila de respostas e guarda o que foi pedido. */
function simularProvedor(respostas: Resposta[]) {
  const chamadas: Chamada[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any = {}) => {
    chamadas.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
    const r = respostas.shift();
    if (!r) throw new Error(`chamada inesperada: ${url}`);
    if (r === 'rede') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { chamadas, restaurar: () => { globalThis.fetch = original; }, sobrou: () => respostas.length };
}

const asaas = provedorAsaas({ config: { ambiente: 'SANDBOX' }, segredos: { apiKey: 'chave-de-teste' } });
const mp = provedorMercadoPago({ segredos: { accessToken: 'token-de-teste' } });
const expiraEm = new Date('2027-03-10T15:30:00Z');

test('Asaas: consultar só dá pago para RECEIVED/CONFIRMED/RECEIVED_IN_CASH e lê valor e referência', async () => {
  const s = simularProvedor([
    { status: 200, json: { id: 'pay_1', status: 'RECEIVED', value: 25.9, paymentDate: '2027-03-10', externalReference: 'pdvpix:abc' } },
    { status: 200, json: { id: 'pay_2', status: 'PENDING', value: 25.9 } },
    { status: 200, json: { id: 'pay_3', status: 'OVERDUE', value: 25.9 } },
  ]);
  try {
    const pago = await asaas.consultar({ empresaId: 'e', idProvedor: 'pay_1' });
    assert.deepEqual({ ...pago, pagoEm: pago.pagoEm?.toISOString().slice(0, 10) }, { pago: true, valor: 25.9, status: 'RECEIVED', pagoEm: '2027-03-10', referencia: 'pdvpix:abc' });
    assert.equal((await asaas.consultar({ empresaId: 'e', idProvedor: 'pay_2' })).pago, false);
    assert.equal((await asaas.consultar({ empresaId: 'e', idProvedor: 'pay_3' })).pago, false);
    assert.equal(s.chamadas[0].url, 'https://api-sandbox.asaas.com/v3/payments/pay_1', 'ambiente SANDBOX usa o endereço de sandbox');
    assert.equal(s.chamadas[0].headers.access_token, 'chave-de-teste');
  } finally { s.restaurar(); }
});

test('Asaas: id estranho nem chega ao provedor; credencial recusada e rede fora viram mensagens claras', async () => {
  const s = simularProvedor([{ status: 401, json: { errors: [{ description: 'invalid' }] } }, 'rede', { status: 400, json: { errors: [{ description: 'Valor mínimo é R$ 5,00' }] } }]);
  try {
    await assert.rejects(asaas.consultar({ empresaId: 'e', idProvedor: '../customers' }), (e: any) => e.status === 422);
    assert.equal(s.chamadas.length, 0, 'id com barra não monta URL');
    await assert.rejects(asaas.consultar({ empresaId: 'e', idProvedor: 'pay_1' }), (e: any) => e.status === 502 && /credencial recusada/.test(e.message));
    await assert.rejects(asaas.consultar({ empresaId: 'e', idProvedor: 'pay_1' }), (e: any) => e.status === 502 && /sem comunicação/.test(e.message));
    await assert.rejects(asaas.devolver!({ empresaId: 'e', idProvedor: 'pay_1', valor: 1, chave: 'k', descricao: 'Troca' }), (e: any) => /recusou a devolução do PIX: Valor mínimo/.test(e.message));
  } finally { s.restaurar(); }
});

test('Asaas: devolução total concluída e parcial em processamento', async () => {
  const s = simularProvedor([
    { status: 200, json: { status: 'REFUNDED', refunds: [{ id: 'ref_1' }] } },
    { status: 200, json: { status: 'RECEIVED', refunds: [{ id: 'ref_2' }] } },
  ]);
  try {
    assert.deepEqual(await asaas.devolver!({ empresaId: 'e', idProvedor: 'pay_1', valor: 25.9, chave: 'k', descricao: 'Devolução do item' }), { status: 'CONCLUIDA', idDevolucao: 'ref_1', statusProvedor: 'REFUNDED' });
    assert.deepEqual(await asaas.devolver!({ empresaId: 'e', idProvedor: 'pay_1', valor: 5, chave: 'k', descricao: 'Parcial' }), { status: 'EM_PROCESSAMENTO', idDevolucao: 'ref_2', statusProvedor: 'RECEIVED' });
    assert.equal(s.chamadas[0].url, 'https://api-sandbox.asaas.com/v3/payments/pay_1/refund');
    assert.deepEqual(s.chamadas[0].body, { value: 25.9, description: 'Devolução do item' });
  } finally { s.restaurar(); }
});

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);

test('Asaas: criar reaproveita/cria o "Consumidor do caixa" e pede o QR Code da cobrança', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const { prisma } = await import('../src/lib/prisma.js');
  const { generateRandomValidCnpj } = await import('../src/domain/cnpj.js');
  const cnpj = generateRandomValidCnpj();
  const emp = await prisma.empresa.create({ data: { nome: `Pix Contrato ${Date.now().toString(36)}`, cnpj } });
  const semCnpj = await prisma.empresa.create({ data: { nome: `Pix Sem CNPJ ${Date.now().toString(36)}`, cnpj: null as any } }).catch(() => null);
  const s = simularProvedor([
    { status: 200, json: { data: [] } },
    { status: 200, json: { id: 'cus_1' } },
    { status: 200, json: { id: 'pay_9' } },
    { status: 200, json: { payload: '00020126...6304ABCD', encodedImage: 'iVBORw0' } },
    { status: 200, json: { data: [{ id: 'cus_1' }] } },
    { status: 200, json: { id: 'pay_10' } },
    { status: 200, json: { payload: '0002...', encodedImage: 'x' } },
  ]);
  try {
    const p = { empresaId: emp.id, txid: 'pdvabc', valor: 25.9, descricao: 'Venda no caixa', expiraEm, emailPagador: 'caixa@loja.test', urlAviso: null };
    const c = await asaas.criar(p);
    assert.deepEqual(c, { idProvedor: 'pay_9', copiaECola: '00020126...6304ABCD', qrCodeBase64: 'data:image/png;base64,iVBORw0' });
    assert.match(s.chamadas[0].url, /\/customers\?externalReference=nexus-pdv%3A/);
    assert.equal(s.chamadas[1].method, 'POST');
    assert.equal(s.chamadas[1].body.cpfCnpj, cnpj.replace(/\D/g, ''));
    assert.equal(s.chamadas[1].body.notificationDisabled, true);
    assert.deepEqual(s.chamadas[2].body, { customer: 'cus_1', billingType: 'PIX', value: 25.9, dueDate: '2027-03-10', description: 'Venda no caixa', externalReference: 'pdvpix:pdvabc' });
    assert.equal(s.chamadas[3].url, 'https://api-sandbox.asaas.com/v3/payments/pay_9/pixQrCode');
    // Segunda venda: o cliente já existe, não cria outro.
    await asaas.criar({ ...p, txid: 'pdvdef' });
    assert.equal(s.chamadas.filter((c) => c.method === 'POST' && c.url.endsWith('/customers')).length, 1);
    assert.equal(s.sobrou(), 0);
    if (semCnpj) await assert.rejects(asaas.criar({ ...p, empresaId: semCnpj.id }), (e: any) => e.status === 409 && /CNPJ/.test(e.message));
  } finally {
    s.restaurar();
    await prisma.empresa.deleteMany({ where: { id: { in: [emp.id, ...(semCnpj ? [semCnpj.id] : [])] } } });
  }
});

test('Mercado Pago: criar manda chave de idempotência, referência e aviso; lê o QR Code', async () => {
  const s = simularProvedor([
    { status: 201, json: { id: 123456789, point_of_interaction: { transaction_data: { qr_code: '0002MP', qr_code_base64: 'AAA' } } } },
    { status: 201, json: { id: 5, point_of_interaction: {} } },
  ]);
  try {
    const c = await mp.criar({ empresaId: 'e', txid: 'pdvxyz', valor: 10, descricao: 'Venda', expiraEm, emailPagador: 'caixa@loja.test', urlAviso: 'https://api.exemplo/integracoes/mercadopago/webhook/reg1' });
    assert.deepEqual(c, { idProvedor: '123456789', copiaECola: '0002MP', qrCodeBase64: 'data:image/png;base64,AAA' });
    const ch = s.chamadas[0];
    assert.equal(ch.headers.Authorization, 'Bearer token-de-teste');
    assert.equal(ch.headers['X-Idempotency-Key'], 'pdvpix-pdvxyz');
    assert.equal(ch.body.external_reference, 'pdvpix:pdvxyz');
    assert.equal(ch.body.payment_method_id, 'pix');
    assert.equal(ch.body.notification_url, 'https://api.exemplo/integracoes/mercadopago/webhook/reg1');
    assert.equal(ch.body.date_of_expiration, '2027-03-10T15:30:00.000+00:00');
    // Resposta sem QR Code não vira "PIX gerado".
    await assert.rejects(mp.criar({ empresaId: 'e', txid: 'pdv2', valor: 10, descricao: 'V', expiraEm, emailPagador: 'a@b.c', urlAviso: null }), (e: any) => e.status === 502);
    assert.ok(!('notification_url' in s.chamadas[1].body), 'sem endereço público não manda aviso');
  } finally { s.restaurar(); }
});

test('Mercado Pago: consultar só aprova "approved"; devolução recusada nunca vira concluída', async () => {
  const s = simularProvedor([
    { status: 200, json: { status: 'approved', transaction_amount: 10, date_approved: '2027-03-10T15:00:00Z', external_reference: 'pdvpix:pdvxyz' } },
    { status: 200, json: { status: 'pending', transaction_amount: 10 } },
    { status: 201, json: { id: 77, status: 'approved' } },
    { status: 201, json: { id: 78, status: 'in_process' } },
    { status: 201, json: { id: 79, status: 'rejected' } },
  ]);
  try {
    const ok = await mp.consultar({ empresaId: 'e', idProvedor: '123456789' });
    assert.equal(ok.pago, true); assert.equal(ok.valor, 10); assert.equal(ok.referencia, 'pdvpix:pdvxyz');
    assert.equal((await mp.consultar({ empresaId: 'e', idProvedor: '123456789' })).pago, false);
    await assert.rejects(mp.consultar({ empresaId: 'e', idProvedor: 'abc' }), (e: any) => e.status === 422, 'id do MP é só número');
    assert.deepEqual(await mp.devolver!({ empresaId: 'e', idProvedor: '1', valor: 10, chave: 'dev-1', descricao: '' }), { status: 'CONCLUIDA', idDevolucao: '77', statusProvedor: 'approved' });
    assert.deepEqual(await mp.devolver!({ empresaId: 'e', idProvedor: '1', valor: 4, chave: 'dev-2', descricao: '' }), { status: 'EM_PROCESSAMENTO', idDevolucao: '78', statusProvedor: 'in_process' });
    await assert.rejects(mp.devolver!({ empresaId: 'e', idProvedor: '1', valor: 4, chave: 'dev-3', descricao: '' }), (e: any) => /recusou a devolução do PIX \(rejected\)/.test(e.message));
    assert.equal(s.chamadas[2].headers['X-Idempotency-Key'], 'dev-1', 'repetir a mesma chave não devolve duas vezes');
    assert.deepEqual(s.chamadas[2].body, { amount: 10 });
  } finally { s.restaurar(); }
});
