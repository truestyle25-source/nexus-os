/**
 * Fase 7 (F7-02) — aviso de pagamento não pode se perder.
 *
 * Antes: se a consulta ao Asaas/Mercado Pago falhava por rede, tempo esgotado ou erro 5xx,
 * o webhook respondia 200 e o provedor não reenviava: o título ficava PENDENTE para sempre
 * (no Mercado Pago o Financeiro não tem botão "Atualizar status").
 * Agora: falha transitória → 503 (o provedor reenvia); no reenvio a baixa acontece uma vez só.
 * 401/403/404 do provedor continuam 200 (reenviar não resolveria).
 * Sem rede: o fetch é substituído no teste e nenhuma chamada sai do container.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { prisma } from '../src/lib/prisma.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { cobrancasWebhookRoutes } from '../src/modules/integracoes/central/central.routes.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const SUF = Date.now().toString(36);
const TOKEN_WEBHOOK = `tk-${SUF}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

type Resposta = { status: number; corpo?: unknown } | 'rede';

test('F7-02 — webhook pede reenvio quando a consulta ao provedor falha de forma transitória', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async (t) => {
  const fetchOriginal = globalThis.fetch;
  let fila: Resposta[] = [];
  const chamadas: string[] = [];
  globalThis.fetch = (async (url: any) => {
    chamadas.push(String(url));
    const r = fila.shift();
    if (!r || r === 'rede') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.corpo ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const app = Fastify({ logger: false });
  await app.register(cobrancasWebhookRoutes);
  await app.ready();
  const empresa = await prisma.empresa.create({ data: { nome: `F7 webhook ${SUF}`, cnpj: generateRandomValidCnpj() } });
  try {
    const regAsaas = (await prisma.integracaoExterno.create({ data: { empresaId: empresa.id, tipo: 'ASAAS', nome: 'Asaas', status: 'CONECTADO', config: { ambiente: 'SANDBOX' }, credenciais: encryptSecret(JSON.stringify({ apiKey: `chave-${SUF}`, webhookToken: TOKEN_WEBHOOK })) } })).id;
    const regMp = (await prisma.integracaoExterno.create({ data: { empresaId: empresa.id, tipo: 'MERCADO_PAGO', nome: 'Mercado Pago', status: 'CONECTADO', config: {}, credenciais: encryptSecret(JSON.stringify({ accessToken: `token-${SUF}` })) } })).id;
    const receita = (valor: number) => prisma.financeiro.create({ data: { empresaId: empresa.id, tipo: 'RECEITA', categoria: 'vendas', descricao: `F7 ${SUF}`, valor, vencimento: new Date(Date.now() + 86400_000) } });
    const statusDe = async (id: string) => (await prisma.financeiro.findUniqueOrThrow({ where: { id } })).status;
    const baixas = (id: string) => prisma.financeiroMovimento.count({ where: { financeiroId: id, tipo: 'BAIXA' } });

    await t.test('Asaas: rede caiu → 503; reenvio → baixa; 3º aviso → nada em dobro', async () => {
      const f = await receita(120.5);
      const aviso = () => app.inject({ method: 'POST', url: `/integracoes/asaas/webhook/${regAsaas}`, headers: { 'asaas-access-token': TOKEN_WEBHOOK }, payload: { event: 'PAYMENT_RECEIVED', payment: { id: 'pay_f7a' } } });
      const pago = { status: 200, corpo: { id: 'pay_f7a', status: 'RECEIVED', value: 120.5, externalReference: f.id, paymentDate: '2026-12-17' } };
      fila = ['rede'];
      assert.equal((await aviso()).statusCode, 503, 'sem rede: pedir reenvio');
      fila = [{ status: 502 }];
      assert.equal((await aviso()).statusCode, 503, '5xx do provedor: pedir reenvio');
      fila = [{ status: 429 }];
      assert.equal((await aviso()).statusCode, 503, 'limite do provedor: pedir reenvio');
      assert.equal(await statusDe(f.id), 'PENDENTE');
      fila = [pago];
      assert.equal((await aviso()).statusCode, 200);
      assert.equal(await statusDe(f.id), 'PAGO');
      fila = [pago];
      assert.equal((await aviso()).statusCode, 200);
      assert.equal(await baixas(f.id), 1, 'reenvio repetido não baixa duas vezes');
      assert.ok(chamadas.every((u) => u.includes('/payments/pay_f7a')));
    });

    await t.test('Asaas: 401/404 do provedor → 200 (reenviar não resolveria)', async () => {
      const aviso = () => app.inject({ method: 'POST', url: `/integracoes/asaas/webhook/${regAsaas}`, headers: { 'asaas-access-token': TOKEN_WEBHOOK }, payload: { event: 'PAYMENT_RECEIVED', payment: { id: 'pay_f7b' } } });
      fila = [{ status: 401 }];
      assert.equal((await aviso()).statusCode, 200);
      fila = [{ status: 404 }];
      assert.equal((await aviso()).statusCode, 200);
      const ev = await prisma.integracaoEvento.count({ where: { empresaId: empresa.id, provedor: 'asaas', codigoErro: 'FALHA_CONSULTA' } });
      assert.ok(ev >= 5, 'cada falha fica no histórico da integração');
    });

    await t.test('Mercado Pago: tempo esgotado → 503; reenvio → baixa', async () => {
      const f = await receita(70);
      const aviso = () => app.inject({ method: 'POST', url: `/integracoes/mercadopago/webhook/${regMp}`, payload: { type: 'payment', data: { id: '9988776655' } } });
      fila = ['rede'];
      assert.equal((await aviso()).statusCode, 503);
      fila = [{ status: 500 }];
      assert.equal((await aviso()).statusCode, 503);
      assert.equal(await statusDe(f.id), 'PENDENTE');
      fila = [{ status: 200, corpo: { id: 9988776655, status: 'approved', transaction_amount: 70, external_reference: f.id, date_approved: '2026-12-17T12:00:00Z' } }];
      assert.equal((await aviso()).statusCode, 200);
      assert.equal(await statusDe(f.id), 'PAGO');
      fila = [{ status: 403 }];
      assert.equal((await aviso()).statusCode, 200, 'credencial recusada: não adianta reenviar');
      assert.equal(await baixas(f.id), 1);
    });
  } finally {
    globalThis.fetch = fetchOriginal;
    await app.close();
    await prisma.financeiroMovimento.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.financeiro.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.integracaoEvento.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.integracaoExterno.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } });
  }
});
