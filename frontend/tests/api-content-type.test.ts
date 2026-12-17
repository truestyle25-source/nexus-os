import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import api from '../lib/api';

// C-08 (Master Stress Lab 16/12): o cliente mandava `Content-Type: application/json`
// em toda requisição, também sem corpo, e o Fastify recusava com 400.
type Chamada = { url: string; init: RequestInit };
let chamadas: Chamada[] = [];

beforeEach(() => {
  chamadas = [];
  (globalThis as any).fetch = async (url: string, init: RequestInit) => {
    chamadas.push({ url, init });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
});

const cabecalhos = () => chamadas[0].init.headers as Record<string, string>;
const temContentType = () => Object.keys(cabecalhos()).some((k) => k.toLowerCase() === 'content-type');

test('GET não manda Content-Type', async () => {
  await api.get('/produtos');
  assert.equal(chamadas[0].init.method ?? 'GET', 'GET');
  assert.equal(temContentType(), false);
});

test('POST sem corpo (ex.: Duplicar compra) não manda Content-Type nem corpo', async () => {
  await api.post('/api/v1/compras/abc/duplicar');
  assert.equal(chamadas[0].init.method, 'POST');
  assert.equal(chamadas[0].init.body, undefined);
  assert.equal(temContentType(), false);
});

test('POST com corpo manda JSON e Content-Type', async () => {
  await api.post('/clientes', { nome: 'A' });
  assert.equal(chamadas[0].init.body, '{"nome":"A"}');
  assert.equal(cabecalhos()['Content-Type'], 'application/json');
});

test('POST com corpo vazio {} continua mandando Content-Type', async () => {
  await api.post('/integracoes/x/desconectar', {});
  assert.equal(chamadas[0].init.body, '{}');
  assert.equal(cabecalhos()['Content-Type'], 'application/json');
});

test('PUT e PATCH com e sem corpo', async () => {
  await api.put('/a', { x: 1 });
  await api.patch('/b', { y: 2 });
  await api.put('/c');
  await api.patch('/d');
  const ct = (i: number) => (chamadas[i].init.headers as Record<string, string>)['Content-Type'];
  assert.equal(ct(0), 'application/json');
  assert.equal(ct(1), 'application/json');
  assert.equal(ct(2), undefined);
  assert.equal(ct(3), undefined);
});

test('DELETE mantém o corpo {} e o Content-Type (contrato atual das exclusões)', async () => {
  await api.delete('/categorias/abc');
  assert.equal(chamadas[0].init.method, 'DELETE');
  assert.equal(chamadas[0].init.body, '{}');
  assert.equal(cabecalhos()['Content-Type'], 'application/json');
});

test('cabeçalho x-nexus-app continua indo em todas', async () => {
  await api.post('/x');
  assert.equal(cabecalhos()['x-nexus-app'], '1');
});
