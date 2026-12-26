import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diasDoMes, textoDoValor, ultimosMeses } from '../lib/indicadores-ramo';

test('valor sem fonte vira traço, e cada formato sai em português', () => {
  assert.equal(textoDoValor(null, 'REAIS'), '—');
  assert.equal(textoDoValor(38400.4, 'REAIS_INTEIRO'), 'R$ 38.400');
  assert.equal(textoDoValor(47.8, 'REAIS'), 'R$ 47,80');
  assert.equal(textoDoValor(4.2, 'PERCENTUAL'), '4,2%');
  assert.equal(textoDoValor(62, 'PERCENTUAL'), '62%');
  assert.equal(textoDoValor(-12.5, 'PERCENTUAL'), '-12,5%');
  assert.equal(textoDoValor(8, 'NUMERO'), '8,0');
  assert.equal(textoDoValor(3.2, 'VEZES'), '3,2x');
  assert.equal(textoDoValor(14, 'MINUTOS'), '14 min');
});

test('meses: 12 opções, atravessando a virada do ano', () => {
  const lista = ultimosMeses(new Date(2027, 0, 31));
  assert.equal(lista.length, 12);
  assert.deepEqual(lista[0], { valor: '2027-01', rotulo: 'Janeiro de 2027' });
  assert.deepEqual(lista[1], { valor: '2026-12', rotulo: 'Dezembro de 2026' });
});

test('mês em andamento vai até hoje; mês fechado vai até o último dia', () => {
  const hoje = new Date(2026, 11, 26);
  assert.deepEqual(diasDoMes('2026-12', hoje), { inicio: '2026-12-01', fim: '2026-12-26' });
  assert.deepEqual(diasDoMes('2026-02', hoje), { inicio: '2026-02-01', fim: '2026-02-28' });
});
