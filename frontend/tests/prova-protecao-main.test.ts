import { test } from 'node:test';
import assert from 'node:assert/strict';

// Falha de propósito: prova que a main recusa um PR com teste vermelho. Este PR nunca entra.
test('prova da proteção da main', () => {
  assert.equal('vermelho', 'verde');
});
