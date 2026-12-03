import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limparTexto, deveAlertar, montarAlerta, alertarErro, _zerarAlertas } from '../src/lib/alerta-erro.js';

test('alerta de erro: tira tokens, senhas e chaves do texto', () => {
  const sujo = 'falhou Bearer abc.def.ghi senha=123456 token: "xyz" postgresql://user:segredo@host/db '
    + ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcdefghij'].join('.') + ' ' + 'a'.repeat(40);
  const limpo = limparTexto(sujo);
  for (const segredo of ['abc.def.ghi', '123456', 'xyz', 'segredo', 'eyJhbGciOiJIUzI1NiJ9', 'a'.repeat(40)]) {
    assert.ok(!limpo.includes(segredo), `vazou: ${segredo} em ${limpo}`);
  }
  assert.match(limpo, /falhou/);
});

test('alerta de erro: o mesmo erro só avisa uma vez por hora e conta os repetidos', () => {
  _zerarAlertas();
  const t0 = 1_000_000;
  assert.equal(deveAlertar('k', 'api', t0).alertar, true);
  assert.equal(deveAlertar('k', 'api', t0 + 1000).alertar, false);
  assert.equal(deveAlertar('k', 'api', t0 + 2000).alertar, false);
  const depois = deveAlertar('k', 'api', t0 + 60 * 60 * 1000 + 1);
  assert.deepEqual(depois, { alertar: true, suprimidos: 2 });
});

test('alerta de erro: teto por hora e cota separada para erros de tela', () => {
  _zerarAlertas();
  const t0 = 5_000_000;
  for (let i = 0; i < 5; i++) assert.equal(deveAlertar(`f${i}`, 'frontend', t0).alertar, true);
  assert.equal(deveAlertar('f-extra', 'frontend', t0).alertar, false, 'tela tem no máximo 5 por hora');
  for (let i = 0; i < 20; i++) assert.equal(deveAlertar(`a${i}`, 'api', t0).alertar, true, 'erros do servidor não perdem cota por causa da tela');
  assert.equal(deveAlertar('a-extra', 'api', t0).alertar, false);
});

test('alerta de erro: texto em português com referência e sem segredo', () => {
  const erro = new Error('conexão recusada senha=abc123');
  const { titulo, texto } = montarAlerta({ origem: 'api', onde: 'POST /vendas', referencia: 'req-42', erro, empresaId: 'emp-1' }, 3, new Date('2026-12-03T15:00:00Z'));
  assert.equal(titulo, '[NEXUS] Erro no servidor: POST /vendas');
  assert.match(texto, /Referência \(o usuário vê este código\): req-42/);
  assert.match(texto, /mais 3 vez\(es\)/);
  assert.match(texto, /12:00/);
  assert.ok(!texto.includes('abc123'));
});

test('alerta de erro: sem destino configurado não envia nada', () => {
  _zerarAlertas();
  const antes = { e: process.env.ALERTA_ERRO_EMAIL, w: process.env.ALERTA_ERRO_WEBHOOK_URL };
  delete process.env.ALERTA_ERRO_EMAIL; delete process.env.ALERTA_ERRO_WEBHOOK_URL;
  try {
    assert.equal(alertarErro({ origem: 'teste', erro: new Error('x') }), false);
  } finally {
    if (antes.e !== undefined) process.env.ALERTA_ERRO_EMAIL = antes.e;
    if (antes.w !== undefined) process.env.ALERTA_ERRO_WEBHOOK_URL = antes.w;
  }
});

test('alerta de erro: com e-mail configurado, um 500 dispara o envio (Resend simulado)', async () => {
  _zerarAlertas();
  const fetchOriginal = globalThis.fetch;
  const chamadas: Array<{ url: string; corpo: any }> = [];
  globalThis.fetch = (async (url: any, init: any) => {
    chamadas.push({ url: String(url), corpo: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 'm1' }), { status: 200 });
  }) as typeof fetch;
  const env = { ...process.env };
  process.env.ALERTA_ERRO_EMAIL = 'dono@exemplo.com.br';
  process.env.RESEND_API_KEY = 'chave-de-teste';
  try {
    assert.equal(alertarErro({ origem: 'teste', onde: 'GET /x', erro: new Error('quebrou') }), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url, 'https://api.resend.com/emails');
    assert.deepEqual(chamadas[0].corpo.to, ['dono@exemplo.com.br']);
    assert.match(chamadas[0].corpo.subject, /Teste do alerta: GET \/x/);
  } finally {
    globalThis.fetch = fetchOriginal;
    process.env = env;
  }
});
