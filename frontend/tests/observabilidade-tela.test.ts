import { test } from 'node:test';
import assert from 'node:assert/strict';
import api, { ApiHttpError } from '../lib/api';
import { deveRelatar } from '../lib/pdv/relatarFalhaFila';

// Fase 9: a falha do servidor mostra o código de referência do log; 4xx não muda.
test('erro 500 mostra a referência (8 caracteres); erro 4xx não', async () => {
  (globalThis as any).fetch = async () => new Response(JSON.stringify({ error: 'Erro interno do servidor.', referencia: '1234abcd-5678-90ef-aaaa-bbbbccccdddd' }), { status: 500 });
  await assert.rejects(api.get('/produtos'), (e: unknown) => {
    assert.ok(e instanceof ApiHttpError);
    assert.match((e as Error).message, /\(referência 1234abcd\)$/);
    return true;
  });
  (globalThis as any).fetch = async () => new Response(JSON.stringify({ error: 'Estoque insuficiente.' }), { status: 422 });
  await assert.rejects(api.get('/produtos'), (e: unknown) => (e as Error).message === 'Estoque insuficiente.');
});

test('fila do PDV: relata recusa definitiva sempre e falha passageira no 5º envio e a cada 20', () => {
  assert.equal(deveRelatar({ tentativas: 1 }, true), 'DIVERGENCIA');
  assert.equal(deveRelatar({ tentativas: 1 }, false), null);
  assert.equal(deveRelatar({ tentativas: 4 }, false), null);
  assert.equal(deveRelatar({ tentativas: 5 }, false), 'PERSISTENTE');
  assert.equal(deveRelatar({ tentativas: 6 }, false), null);
  assert.equal(deveRelatar({ tentativas: 20 }, false), 'PERSISTENTE');
  assert.equal(deveRelatar({ tentativas: 39 }, false), null);
  assert.equal(deveRelatar({ tentativas: 40 }, false), 'PERSISTENTE');
});
