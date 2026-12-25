import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { criarTradutor } from '../lib/traducao/motor';
import { ehPdf } from '../lib/arquivo-nota';
import { confirmacoes, duvidasAbertas, itemVazio, medidasDeEnvio, mostrarChave, mostrarDocumento, mostrarNumero, numeroDigitado, porCampo, soDigitos, textoFalta, type Duvida } from '../lib/nota-foto';

const d = (id: string, campo: string, impeditiva = false): Duvida => ({ id, campo, motivo: 'x', impeditiva });

test('dúvida trava até conferir; a que exige correção não aceita "Conferi"', () => {
  const lista = [d('a', 'total'), d('b', 'chave', true), d('c', 'total')];
  assert.deepEqual(duvidasAbertas(lista, new Set()).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(duvidasAbertas(lista, new Set(['a', 'b', 'c', 'velha'])).map((x) => x.id), ['b']);
  assert.deepEqual(confirmacoes(lista, new Set(['a', 'b', 'velha'])), ['a'], 'conferência velha ou impeditiva não segue');
  assert.deepEqual(porCampo(lista).get('total')!.map((x) => x.id), ['a', 'c']);
});

test('números: mostra todas as casas da nota e lê o que a pessoa digita', () => {
  assert.equal(mostrarNumero(1234.5), '1.234,50'); assert.equal(mostrarNumero(0.123456), '0,123456'); assert.equal(mostrarNumero(10, 0), '10'); assert.equal(mostrarNumero(null), '');
  for (const n of [1234.5, 0.123456, 25, 999999.99]) assert.equal(numeroDigitado(mostrarNumero(n)), n);
  assert.equal(numeroDigitado('12,5'), 12.5); assert.equal(numeroDigitado(''), null); assert.equal(numeroDigitado('-3'), null); assert.equal(numeroDigitado('abc'), null); assert.equal(numeroDigitado('9999999999'), null);
});

test('foto é reduzida sem deformar; chave, CNPJ e item novo', () => {
  assert.deepEqual(medidasDeEnvio(4000, 3000), { largura: 2600, altura: 1950 }); assert.deepEqual(medidasDeEnvio(800, 1200), { largura: 800, altura: 1200 });
  assert.equal(mostrarChave('123456789'), '1234 5678 9'); assert.equal(soDigitos(mostrarChave('1'.repeat(50)), 44).length, 44);
  assert.equal(mostrarDocumento('11222333000181'), '11.222.333/0001-81'); assert.equal(mostrarDocumento('123'), '123');
  assert.equal(itemVazio([{ nItem: 7 } as any, { nItem: 2 } as any]).nItem, 8, 'número do item não se repete');
});

test('traduções da entrada por foto em inglês e espanhol', () => {
  const rs = (v: string) => `R$ ${v}`;
  for (const l of ['en', 'es']) {
    const t = criarTradutor(JSON.parse(readFileSync(new URL(`../lib/traducao/${l}.json`, import.meta.url), 'utf8')));
    for (const f of ['Entrada pela foto da nota', 'Ler a nota', 'Escolher foto ou PDF', 'Este PDF tem 5 páginas e só cabem mais 4. Para notas longas, use o XML.', 'A nota não foi lançada.', 'Confira a nota com a foto', 'Conferi', textoFalta(0), textoFalta(1), textoFalta(3), `Quantidade × preço dá ${rs('400,00')}, e a linha diz ${rs('250,00')}.`,
      `Os boletos somam ${rs('1,00')}, e a nota é de ${rs('2,00')}. Corrija os boletos ou retire todos para lançar à vista.`, 'A chave de acesso tem 44 números; aqui há 40.', 'Informe o vencimento do boleto.', 'Confira o vencimento e o valor deste boleto.']) {
      const r = t(f); assert.ok(r && r !== f, `${l}: ${f} → ${r}`); assert.doesNotMatch(r!, /\b(nota|conferir|linha|Informe|foto da)\b/i, `${l}: ${r}`);
    }
  }
});

test('PDF é reconhecido pelo tipo ou pelo nome', () => {
  assert.ok(ehPdf({ name: 'nota.PDF', type: '' })); assert.ok(ehPdf({ name: 'x', type: 'application/pdf' })); assert.equal(ehPdf({ name: 'pdf.jpg', type: 'image/jpeg' }), false);
});
