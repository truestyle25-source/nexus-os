/**
 * A-03 (Fase 3): passo auxiliar que falha não derruba a operação, mas deixa rastro no log.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { falhaIgnorada, logger } from '../src/lib/logger.js';

test('falhaIgnorada devolve o mesmo valor de antes e registra a falha com o local', async () => {
  const avisos: any[] = [];
  const original = logger.warn.bind(logger);
  (logger as any).warn = (obj: any, msg: string) => { avisos.push({ obj, msg }); };
  try {
    const semValor = await Promise.reject(new Error('banco fora')).catch(falhaIgnorada('teste/auditoria'));
    assert.equal(semValor, undefined);
    const comNulo = await Promise.reject('texto solto').catch(falhaIgnorada('teste/credenciais', null));
    assert.equal(comNulo, null);
    const ok = await Promise.resolve(42).catch(falhaIgnorada('teste/ok', null));
    assert.equal(ok, 42, 'sem falha nada muda e nada é registrado');
  } finally {
    (logger as any).warn = original;
  }
  assert.equal(avisos.length, 2);
  assert.deepEqual(avisos[0].obj, { local: 'teste/auditoria', erro: 'banco fora' });
  assert.deepEqual(avisos[1].obj, { local: 'teste/credenciais', erro: 'texto solto' });
});
