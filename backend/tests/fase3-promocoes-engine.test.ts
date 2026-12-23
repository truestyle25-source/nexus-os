/** Fase 3 · motor das promoções do mercado (sem banco). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularPromocoesMercado, regraVigente, type RegraPromo, type LinhaPromo } from '../src/modules/mercado/promocoes-mercado.js';
import { classificarPerda } from '../src/modules/mercado/perdas-caixa.service.js';

const base = (p: Partial<RegraPromo>): RegraPromo => ({ id: p.id ?? 'r', nome: 'Promo', tipo: 'PERCENTUAL', alvo: 'TODOS', alvoIds: [], prioridade: 0, acumula: false,
  inicio: new Date('2026-01-01T00:00:00Z'), fim: new Date('2027-01-01T00:00:00Z'), todasFiliais: true, filialIds: [], diasSemana: [], ...p });
const linha = (idx: number, p: Partial<LinhaPromo>): LinhaPromo => { const q = p.quantidade ?? 1; const pu = p.precoUnitario ?? 10; return { idx, produtoId: 'p1', categoriaId: null, marca: null, jaTemPromocao: false, quantidade: q, precoUnitario: pu, total: q * pu, ...p }; };
// Quarta-feira 15:00 em Brasília = 18:00 UTC.
const AGORA = new Date('2026-12-09T18:00:00Z');
const ctx = { filialId: 'f1', agora: AGORA };

test('leve 3 pague 2: a cada 3 unidades, 1 grátis (a mais barata), sem expandir quantidades grandes', () => {
  const r = base({ tipo: 'LEVE_PAGUE', alvo: 'PRODUTO', alvoIds: ['p1'], leve: 3, pague: 2 });
  assert.deepEqual(calcularPromocoesMercado([linha(0, { quantidade: 7 })], [r], ctx).map((d) => d.desconto), [20]);
  // Duas linhas do mesmo produto com preços diferentes: grátis sai da mais barata.
  const d = calcularPromocoesMercado([linha(0, { quantidade: 2, precoUnitario: 12 }), linha(1, { quantidade: 1, precoUnitario: 9 })], [r], ctx);
  assert.deepEqual(d.map((x) => [x.idx, x.desconto]), [[1, 9]]);
  // Quantidade fracionada (kg) não entra.
  assert.equal(calcularPromocoesMercado([linha(0, { quantidade: 3.5 })], [r], ctx).length, 0);
  const grande = calcularPromocoesMercado([linha(0, { quantidade: 300000, precoUnitario: 1 })], [r], ctx);
  assert.equal(grande[0].desconto, 100000);
});

test('atacado: preço a partir de N unidades; abaixo de N não aplica', () => {
  const r = base({ tipo: 'ATACADO', alvo: 'PRODUTO', alvoIds: ['p1'], quantidadeMinima: 6, preco: 8 });
  assert.equal(calcularPromocoesMercado([linha(0, { quantidade: 5 })], [r], ctx).length, 0);
  assert.equal(calcularPromocoesMercado([linha(0, { quantidade: 6 })], [r], ctx)[0].desconto, 12);
});

test('grupo e marca; prioridade; sem desconto em dobro; oferta do cadastro só com "acumula"', () => {
  const grupo = base({ id: 'g', tipo: 'PERCENTUAL', percentual: 10, alvo: 'CATEGORIA', alvoIds: ['cat'], prioridade: 1 });
  const marca = base({ id: 'm', tipo: 'PERCENTUAL', percentual: 30, alvo: 'MARCA', alvoIds: ['Nestlé'], prioridade: 5 });
  const l = linha(0, { categoriaId: 'cat', marca: 'nestlé', quantidade: 1, precoUnitario: 100 });
  const d = calcularPromocoesMercado([l], [grupo, marca], ctx);
  assert.deepEqual(d.map((x) => [x.regraId, x.desconto]), [['m', 30]]);
  assert.equal(calcularPromocoesMercado([{ ...l, jaTemPromocao: true }], [grupo, marca], ctx).length, 0);
  assert.equal(calcularPromocoesMercado([{ ...l, jaTemPromocao: true }], [{ ...grupo, acumula: true }], ctx)[0].desconto, 10);
});

test('agenda: filial, dia da semana e horário (inclusive virando a meia-noite)', () => {
  assert.equal(regraVigente(base({ todasFiliais: false, filialIds: ['f2'] }), 'f1', AGORA), false);
  assert.equal(regraVigente(base({ diasSemana: [3] }), 'f1', AGORA), true); // quarta
  assert.equal(regraVigente(base({ diasSemana: [0, 6] }), 'f1', AGORA), false);
  assert.equal(regraVigente(base({ horaInicio: '14:00', horaFim: '16:00' }), 'f1', AGORA), true);
  assert.equal(regraVigente(base({ horaInicio: '16:00', horaFim: '18:00' }), 'f1', AGORA), false);
  assert.equal(regraVigente(base({ horaInicio: '22:00', horaFim: '02:00' }), 'f1', new Date('2026-12-10T04:30:00Z')), true); // 01:30 BRT
  assert.equal(regraVigente(base({ fim: new Date('2026-12-09T17:00:00Z') }), 'f1', AGORA), false);
});

test('o desconto nunca passa do valor da linha', () => {
  const r = base({ tipo: 'PRECO_FIXO', alvo: 'PRODUTO', alvoIds: ['p1'], preco: 0.01 });
  const d = calcularPromocoesMercado([linha(0, { quantidade: 2, precoUnitario: 5, total: 4 })], [r], ctx);
  assert.equal(d[0].desconto, 4);
});

test('perdas: classificação do motivo', () => {
  assert.equal(classificarPerda('DESCARTE', null), 'VENCIDO');
  assert.equal(classificarPerda('PERDA', 'produto vencido'), 'VENCIDO');
  assert.equal(classificarPerda('AVARIA', ''), 'AVARIA');
  // O tipo escolhido manda: o texto do motivo não troca avaria por vencido nem perda por avaria.
  assert.equal(classificarPerda('AVARIA', 'amassada, perto da validade'), 'AVARIA');
  assert.equal(classificarPerda('PERDA', 'caiu e quebrou'), 'PERDA');
  assert.equal(classificarPerda('PERDA', 'furto'), 'FURTO');
  assert.equal(classificarPerda('AJUSTE', 'furto na loja'), 'FURTO');
  assert.equal(classificarPerda('AJUSTE', 'contagem'), 'AJUSTE');
});
