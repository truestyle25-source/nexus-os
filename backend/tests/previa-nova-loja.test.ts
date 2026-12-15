/** 15/12 — botão "Adicionar loja" da tela Assinatura: prévia do valor da próxima loja. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previaNovaLoja, tabelaPadrao } from '../src/modules/assinatura/precos.js';

const tab = tabelaPadrao({} as any);

test('prévia da próxima loja: valor, limite do plano e isenta', () => {
  const p = previaNovaLoja({ plano: 'ESSENCIAL', lojas: 1 }, tab)!;
  assert.equal(p.permitido, true);
  assert.equal(p.valor, 129.9);
  assert.equal(p.totalAtual, 149.9);
  assert.equal(p.novoTotal, 279.8);

  assert.equal(previaNovaLoja({ plano: 'ESSENCIAL', lojas: 3 }, tab)!.permitido, false, 'Essencial vai até 3 lojas');
  assert.equal(previaNovaLoja({ plano: 'REDE', lojas: 40 }, tab)!.permitido, true, 'Rede sem limite');
  assert.equal(previaNovaLoja({ plano: 'REDE', lojas: 40 }, tab)!.valor, 159.9, 'faixa da 41ª loja');
  assert.equal(previaNovaLoja({ plano: 'COMPLETO', lojas: 1, isenta: true }, tab)!.valor, 0, 'empresa isenta não paga');
  assert.equal(previaNovaLoja({ plano: null, lojas: 1 }, tab), null, 'sem plano: sem prévia');
});
