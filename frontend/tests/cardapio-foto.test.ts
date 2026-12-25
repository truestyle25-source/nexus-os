import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conferido, decidirIguais, faltaConferir, iguaisSemDecisao, itemEmBranco, porGrupo, resumoDoResultado, simples, type Conferencia, type ItemCardapio } from '../lib/cardapio-foto';

const item = (nItem: number, grupo: string, p: Partial<ItemCardapio> = {}): ItemCardapio => ({ nItem, grupo, nome: `Item ${nItem}`, descricao: '', tamanho: '', preco: 10, porQuilo: false, pronto: false, destino: null, produtoId: null, ...p });
const conf = (nItem: number, p: Partial<Conferencia> = {}): Conferencia => ({ nItem, id: `c${nItem}`, travas: [], avisos: [], parecidos: [], ...p });

test('seções juntam os itens na ordem do cardápio, e o item novo tem número próprio', () => {
  const itens = [item(1, 'Lanches'), item(2, 'Bebidas'), item(7, 'Lanches')];
  assert.deepEqual(porGrupo(itens).map((g) => [g.grupo, g.itens.map((i) => i.nItem)]), [['Lanches', [1, 7]], ['Bebidas', [2]]]);
  const novo = itemEmBranco(itens, 'Bebidas'); assert.equal(novo.nItem, 8); assert.equal(novo.preco, null); assert.equal(itemEmBranco([], '').nItem, 1);
});

test('trava não se marca; aviso pede conferência só dele', () => {
  assert.equal(conferido(conf(1, { travas: ['Sem preço.'] }), new Set(['c1'])), false);
  assert.equal(conferido(conf(1), new Set()), false); assert.equal(conferido(conf(1), new Set(['c1'])), true);
  assert.equal(simples(conf(1, { avisos: ['x'] })), false); assert.equal(simples(conf(1)), true);
});

test('decidir de uma vez vale só para nome igual e ainda sem decisão', () => {
  const itens = [item(1, 'A'), item(2, 'A'), item(3, 'A', { destino: 'MANTER', produtoId: 'z' }), item(4, 'A')];
  const igual = (id: string) => [{ id, nome: 'x', preco: 5, igual: true }];
  const m = new Map([conf(1, { parecidos: igual('p1') }), conf(2, { parecidos: [{ id: 'p2', nome: 'y', preco: 5, igual: false }] }), conf(3, { parecidos: igual('p3') }), conf(4)].map((c) => [c.nItem, c]));
  assert.deepEqual(iguaisSemDecisao(itens, m).map((i) => i.nItem), [1]);
  assert.deepEqual(decidirIguais(itens, m, 'PRECO').map((i) => [i.destino, i.produtoId]), [['PRECO', 'p1'], [null, null], ['MANTER', 'z'], [null, null]]);
});

test('textos', () => {
  assert.equal(faltaConferir(0), 'Tudo conferido.'); assert.equal(faltaConferir(1), 'Falta conferir 1 item.'); assert.equal(faltaConferir(3), 'Faltam conferir 3 itens.');
  assert.deepEqual(resumoDoResultado({ criados: 8, atualizados: 1, mantidos: 0, categoriasNovas: [] }), ['Cardápio salvo.', '8 itens cadastrados.', '1 preço atualizado.']);
});
