import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aplicarMedidas, conferido, faltaConferir, ingredienteEmBranco, margemDaReceita, opcoesDeLigacao, resumoDoResultado, simples, type ConferenciaItem, type ConferenciaReceita } from '../lib/receita-foto';

const conf = (p: Partial<ConferenciaItem> = {}): ConferenciaItem => ({ nItem: 1, id: 'c1', travas: [], avisos: [], parecidos: [], ligado: null, unidades: [], porUnidade: null, ...p });
const rec = (p: Partial<ConferenciaReceita['receita']>) => ({ id: 'r', travas: [], avisos: [], produto: null, ...p });

test('trava não se marca; aviso pede conferência só dele; linha nova tem número próprio e nada preenchido', () => {
  assert.equal(conferido(conf({ travas: ['x'] }), new Set(['c1'])), false); assert.equal(conferido(conf(), new Set(['c1'])), true); assert.equal(conferido(conf(), new Set()), false);
  assert.equal(simples(conf({ avisos: ['x'] })), false); assert.equal(simples(conf()), true);
  const novo = ingredienteEmBranco([{ ...ingredienteEmBranco([]), nItem: 7 }]); assert.deepEqual([novo.nItem, novo.quantidade, novo.unidade, novo.destino], [8, null, null, null]);
});

test('ligação: o produto da busca continua na lista; com nome igual não se oferece cadastrar outro', () => {
  const valores = (c?: ConferenciaItem) => opcoesDeLigacao(c).map((o) => o.valor);
  assert.deepEqual(valores(undefined), ['NOVO|', 'BUSCAR']);
  assert.deepEqual(valores(conf({ ligado: { id: 'b', nome: 'B' }, parecidos: [{ id: 'a', nome: 'A', igual: false }] })), ['EXISTENTE|b', 'EXISTENTE|a', 'NOVO|', 'BUSCAR']);
  assert.deepEqual(valores(conf({ ligado: { id: 'a', nome: 'A' }, parecidos: [{ id: 'a', nome: 'A', igual: true }] })), ['EXISTENTE|a', 'BUSCAR']);
});

test('margem só aparece quando o custo está completo', () => {
  assert.equal(margemDaReceita(rec({ preco: 1, custoPorUnidade: 0.1815, semCusto: 0 })), 81.9);
  assert.equal(margemDaReceita(rec({ preco: 1, custoPorUnidade: 0.1815, semCusto: 1 })), null); assert.equal(margemDaReceita(rec({ preco: 0, custoPorUnidade: 1 })), null); assert.equal(margemDaReceita(rec({ preco: 5 })), null);
});

test('textos', () => {
  assert.equal(faltaConferir(0, false), 'Tudo conferido.'); assert.equal(faltaConferir(0, true), 'Falta conferir o rendimento e o custo.'); assert.equal(faltaConferir(1, true), 'Falta conferir 1 ingrediente.'); assert.equal(faltaConferir(4, false), 'Faltam conferir 4 ingredientes.');
  assert.deepEqual(resumoDoResultado({ produtoId: 'p', produto: 'Pão', ingredientes: 4, novos: 1, modo: 'FORNADA' }), ['Ficha técnica salva.', '4 ingredientes.', '1 cadastrado agora, sem custo nem saldo.']);
});

test('medida padrão: entra quando o produto muda, nunca por cima do que foi digitado', () => {
  const i = (nItem: number, quantidade: number | null, unidade: string | null) => ({ ...ingredienteEmBranco([]), nItem, quantidade, unidade });
  const g = { quantidade: 240, unidade: 'g' }; const itens = [i(1, 240, 'mL'), i(2, 200, 'mL'), i(3, 5, 'g')];
  const cs = [conf({ nItem: 1, sugestao: g }), conf({ nItem: 2, sugestao: g }), conf({ nItem: 3, sugestao: null })];
  const novos = aplicarMedidas(itens, cs, new Set([2])); assert.deepEqual(novos.map((x) => [x.quantidade, x.unidade]), [[240, 'g'], [200, 'mL'], [5, 'g']]);
  assert.equal(aplicarMedidas(novos, cs, new Set([2])), novos, 'sem mudança devolve a mesma lista, para não conferir em laço');
});
