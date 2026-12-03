import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ean13Valido, lerEtiquetaBalanca, quantidadeDaEtiqueta } from '../lib/pdv/etiqueta-balanca';

function comDv(doze: string) {
  const soma = doze.split('').reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return doze + String((10 - (soma % 10)) % 10);
}

test('etiqueta da balança: preço total com código de 4 dígitos', () => {
  const ean = comDv('2' + '0123' + '0001250');
  assert.ok(ean13Valido(ean));
  const l = lerEtiquetaBalanca(ean)!;
  assert.deepEqual(l, { codigo: '0123', codigoSemZeros: '123', tipo: 'PRECO', valor: 12.5 });
  assert.equal(quantidadeDaEtiqueta(l, 49.9), 0.251);
});

test('etiqueta da balança: peso com código de 5 dígitos', () => {
  const ean = comDv('2' + '00042' + '000750');
  const l = lerEtiquetaBalanca(ean, { prefixos: ['2'], digitosCodigo: 5, valor: 'PESO' })!;
  assert.equal(l.codigoSemZeros, '42');
  assert.equal(quantidadeDaEtiqueta(l, 10), 0.75);
});

test('etiqueta da balança: recusa EAN comum, dígito errado e valor zero', () => {
  assert.equal(lerEtiquetaBalanca(comDv('789123456789')), null, 'EAN de fábrica (789) não é etiqueta');
  const ean = comDv('2' + '0123' + '0001250');
  assert.equal(lerEtiquetaBalanca(ean.slice(0, 12) + String((Number(ean[12]) + 1) % 10)), null);
  assert.equal(lerEtiquetaBalanca(comDv('2' + '0123' + '0000000')), null);
});
