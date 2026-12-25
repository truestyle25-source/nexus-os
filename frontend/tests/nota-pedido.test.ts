import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { criarTradutor } from '../lib/traducao/motor';
import {
  comDiferenca, corpoDosPrecos, erroDoPreco, ficaPendente, iniciarRevisao, margemDoPreco, precoDigitado, textoMudarPrecos, textoPrecoMudou, textoQuantidades, textoSituacao,
  unidadeDoProdutoNovo, type Diferenca, type PrecoParaRever,
} from '../lib/nota-pedido';

const dif = (x: Partial<Diferenca>): Diferenca => ({ produtoId: 'a', nome: 'Café', unidade: 'UN', situacao: 'IGUAL', pedido: 10, nota: 10, diferenca: 0, precoPedido: 5, precoNota: 5, precoMudou: false, ...x });
const preco = (x: Partial<PrecoParaRever> = {}): PrecoParaRever => ({ produtoId: 'a', nome: 'Café', kit: false, filialId: null, filial: null, custoAntes: 20, custoAgora: 22, preco: 32, margemAntes: 37.5, margemAgora: 31.25, precoSugerido: 35.2, ...x });

test('nota e pedido: textos de cada situação e o que fica pendente', () => {
  assert.equal(textoSituacao(dif({ situacao: 'FALTOU', diferenca: -2.5, unidade: 'KG' })).texto, 'Faltou 2,5 KG');
  assert.equal(textoSituacao(dif({ situacao: 'SOBROU', diferenca: 2 })).texto, 'Veio a mais: 2 UN');
  assert.equal(textoSituacao(dif({ situacao: 'FORA_DO_PEDIDO' })).texto, 'Não estava no pedido'); assert.equal(textoSituacao(dif({ situacao: 'NAO_VEIO' })).texto, 'Não veio');
  assert.equal(textoQuantidades(dif({ nota: 12 })), 'No pedido: 10 UN. Na nota: 12 UN');
  assert.equal(textoPrecoMudou(dif({}))?.length, undefined); assert.match(textoPrecoMudou(dif({ precoMudou: true, precoNota: 5.5 }))!, /de R\$\s5,00 para R\$\s5,50/);
  assert.equal(comDiferenca([dif({}), dif({ precoMudou: true }), dif({ situacao: 'NAO_VEIO' })]).length, 2);
  assert.equal(ficaPendente([dif({ situacao: 'SOBROU' })]), false); assert.equal(ficaPendente([dif({ situacao: 'NAO_VEIO' })]), true);
});

test('preços: nada vem marcado, e só o marcado é enviado', () => {
  const l = iniciarRevisao([preco(), preco({ produtoId: 'b', filialId: 'f2', precoSugerido: 1234.5 }), preco({ produtoId: 'c', precoSugerido: null })]);
  assert.deepEqual(l.map((p) => [p.marcado, p.texto]), [[false, '35,20'], [false, '1234,50'], [false, '']]);
  assert.deepEqual(corpoDosPrecos(l), { itens: [] });
  assert.deepEqual(corpoDosPrecos([{ ...l[0], marcado: true, texto: '35,90' }, l[1]]), { itens: [{ produtoId: 'a', filialId: null, precoAtual: 32, precoNovo: 35.9 }] });
  assert.deepEqual(corpoDosPrecos([{ ...l[1], marcado: true }]).itens[0], { produtoId: 'b', filialId: 'f2', precoAtual: 32, precoNovo: 1234.5 });
  assert.equal(textoMudarPrecos(1), 'Mudar 1 preço'); assert.equal(textoMudarPrecos(3), 'Mudar 3 preços');
});

test('preços: recusa vazio, abaixo do custo e menor que o atual', () => {
  const com = (texto: string, x: Partial<PrecoParaRever> = {}) => erroDoPreco({ ...iniciarRevisao([preco(x)])[0], texto });
  assert.equal(com(''), 'Informe o preço novo'); assert.equal(com('abc'), 'Informe o preço novo'); assert.equal(com('-3'), 'Informe o preço novo');
  assert.equal(com('22'), 'Fica igual ou abaixo do custo'); assert.equal(com('30'), 'Menor que o preço atual'); assert.equal(com('35,20'), null); assert.equal(com('1.035,20'), null);
  assert.equal(precoDigitado('1.035,206'), 1035.21); assert.equal(margemDoPreco(35.2, 22), 37.5);
});

test('produto novo: embalagem vira UN; unidade de estoque é mantida', () => {
  assert.deepEqual(['CX', 'FD', 'kg', 'UN', 'L'].map(unidadeDoProdutoNovo), ['UN', 'UN', 'KG', 'UN', 'L']);
});

test('traduções: textos da nota ligada ao pedido em inglês e espanhol', () => {
  for (const l of ['en', 'es']) {
    const t = criarTradutor(JSON.parse(readFileSync(new URL(`../lib/traducao/${l}.json`, import.meta.url), 'utf8')));
    for (const f of ['Pedido CP-000012 feito em 20/12/2026', textoSituacao(dif({ situacao: 'FALTOU', diferenca: -2 })).texto, textoSituacao(dif({ situacao: 'SOBROU', diferenca: 2 })).texto, textoQuantidades(dif({})),
      textoPrecoMudou(dif({ precoMudou: true }))!, 'Falta chegar R$\u00a010,00', 'Dar entrada no pedido CP-000012', 'Nota 12 lançada no pedido CP-000012. O que não veio continua pendente.', 'Custo: de R$\u00a05,00 para R$\u00a06,00',
      'Nota 12 lançada no pedido CP-000012, que está todo recebido. Preços alterados: 2.', 'Margem: de 37,5% para 31,3%', 'O custo subiu', 'Nota ligada ao pedido e preço novo']) {
      const r = t(f); assert.ok(r && r !== f, `${l}: ${f} → ${r}`); assert.doesNotMatch(r!, /\b(nota|lançada|Falta chegar|custo|preço)\b/i, `${l}: ${r}`);
    }
  }
});
