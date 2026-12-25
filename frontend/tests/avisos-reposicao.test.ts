import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { avisosNovos, lerVistos, marcarVistos, textoAcaba, textoEntrega, textoTitulo, type AvisoReposicao } from '../lib/avisos-reposicao';
import { criarTradutor } from '../lib/traducao/motor';

const DIA = 86_400_000;
const a = (x: Partial<AvisoReposicao> = {}): AvisoReposicao => ({ produtoId: 'p', nome: 'Arroz', unidade: 'UN', filialId: 'f', filial: 'Loja', dias: 3, prazoEntregaDias: 5, prazoInformado: true, saldo: 6, aCaminho: 0, sugerido: 24, poucosDados: false, fornecedor: null, ...x });

test('"Já vi" esconde por 7 dias, só aquele produto, e volta antes se acabar', () => {
  const vistos = marcarVistos([a()], {}, 1000);
  assert.deepEqual(avisosNovos([a(), a({ produtoId: 'q' })], vistos, 1000 + DIA).map((x) => x.produtoId), ['q']);
  assert.equal(avisosNovos([a({ filialId: 'g' })], vistos, 1000).length, 1, 'outra loja é outro aviso');
  assert.equal(avisosNovos([a({ saldo: 0, dias: 0 })], vistos, 1000 + DIA).length, 1, 'acabou: avisa de novo');
  assert.equal(avisosNovos([a({ saldo: 0, dias: 0 })], marcarVistos([a({ saldo: 0, dias: 0 })], vistos, 2000), 2000 + DIA).length, 0);
  assert.equal(avisosNovos([a()], vistos, 1000 + 7 * DIA).length, 1);
  assert.deepEqual(Object.keys(marcarVistos([a({ produtoId: 'q' })], vistos, 1000 + 8 * DIA)), ['q|f'], 'marca vencida sai');
});

test('marca estragada no navegador não derruba a tela', () => {
  for (const t of [null, '', '{', '[]', 'null', '3']) assert.equal(avisosNovos([a()], lerVistos(t)).length, 1);
  assert.equal(avisosNovos([a()], lerVistos('{"p|f":null}')).length, 1);
  assert.equal(avisosNovos([a()], lerVistos('{"p|f":{}}')).length, 1);
  assert.doesNotThrow(() => marcarVistos([a()], lerVistos('{"x":null}')));
});

test('textos e tradução para inglês e espanhol', () => {
  assert.deepEqual([a({ dias: 0, saldo: 0 }), a({ dias: 0, saldo: 1 }), a({ dias: 1 }), a()].map(textoAcaba), ['Acabou', 'Acaba hoje', 'Acaba em 1 dia', 'Acaba em 3 dias']);
  assert.equal(textoEntrega(a({ prazoInformado: false, prazoEntregaDias: 7 })), 'Entrega estimada em 7 dias');
  const frases = [textoTitulo(1), textoTitulo(12), textoEntrega(a()), textoEntrega(a({ prazoInformado: false })), textoAcaba(a()), 'Acabou', 'Acaba hoje', '12 UN a caminho', 'Comprar 24 UN', 'Poucos dados', 'Já vi'];
  for (const idioma of ['en', 'es']) {
    const traduzir = criarTradutor(JSON.parse(readFileSync(new URL(`../lib/traducao/${idioma}.json`, import.meta.url), 'utf8')));
    // Em espanhol "Comprar 24 UN" é igual ao português: o motor devolve nulo e o texto fica como está.
    for (const f of frases) assert.ok(traduzir(f) || (idioma === 'es' && f === 'Comprar 24 UN'), `${idioma}: ${f}`);
  }
  const en = criarTradutor(JSON.parse(readFileSync(new URL('../lib/traducao/en.json', import.meta.url), 'utf8')));
  assert.equal(en('Comprar 24 UN'), 'Buy 24 UN'); assert.equal(en('Acaba em 3 dias'), 'Runs out in 3 days');
});
