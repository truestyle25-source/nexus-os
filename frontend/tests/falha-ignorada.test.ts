// A-03 (Fase 3): carregamento auxiliar que falha deixa a tela igual, mas avisa no console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { falhaIgnorada } from '../lib/falha-ignorada';

test('falhaIgnorada devolve o valor de antes e avisa no console com o local', async () => {
  const avisos: string[] = [];
  const original = console.warn;
  console.warn = (m: string) => { avisos.push(m); };
  try {
    assert.equal(await Promise.reject(new Error('503')).catch(falhaIgnorada('gondola/filiais')), undefined);
    assert.equal(await Promise.reject(new Error('rede')).catch(falhaIgnorada('caixa/atual', null)), null);
    assert.equal(await Promise.resolve('ok').catch(falhaIgnorada('x', null)), 'ok');
  } finally {
    console.warn = original;
  }
  assert.deepEqual(avisos, ['[NEXUS] falha ignorada em gondola/filiais: 503', '[NEXUS] falha ignorada em caixa/atual: rede']);
});
