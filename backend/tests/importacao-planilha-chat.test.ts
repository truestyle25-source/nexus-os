import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodificarTexto, gtinValido, lerCsv, numeroBr, sugerirMapeamento } from '../src/modules/produtos/importacao-planilha.service.js';
import { variantesTelefone } from '../src/modules/fornecedores/chat-fornecedor.service.js';

test('numeroBr entende os formatos de preço comuns', () => {
  assert.equal(numeroBr('27,90'), 27.9);
  assert.equal(numeroBr('27.90'), 27.9);
  assert.equal(numeroBr('R$ 1.234,56'), 1234.56);
  assert.equal(numeroBr('1,234.56'), 1234.56);
  assert.equal(numeroBr('1.234.567'), 1234567);
  assert.equal(numeroBr(''), undefined);
  assert.ok(Number.isNaN(numeroBr('abc')));
});

test('gtinValido confere o dígito verificador', () => {
  assert.equal(gtinValido('7896006716112'), true);
  assert.equal(gtinValido('7896006716113'), false);
  assert.equal(gtinValido('2001'), false);
});

test('CSV: separador ; com aspas e acentos de arquivo Windows-1252', () => {
  const buf = Buffer.from('Descrição;Preço\n"Café, Torrado";21,90\n', 'latin1');
  const linhas = lerCsv(decodificarTexto(buf));
  assert.deepEqual(linhas, [['Descrição', 'Preço'], ['Café, Torrado', '21,90']]);
});

test('sugere o mapeamento pelos nomes de coluna de outros sistemas', () => {
  const m = sugerirMapeamento(['Código', 'Descrição do Produto', 'EAN', 'Grupo', 'Preço Custo', 'Preço Venda', 'Qtde']);
  assert.deepEqual(m, { sku: 0, nome: 1, codigoBarras: 2, categoria: 3, custo: 4, precoVenda: 5, estoque: 6 });
});

test('celular brasileiro casa com e sem o 9 (como a Meta às vezes envia)', () => {
  assert.deepEqual(variantesTelefone('5548999112233').sort(), ['554899112233', '5548999112233'].sort());
  assert.deepEqual(variantesTelefone('554899112233').sort(), ['554899112233', '5548999112233'].sort());
  assert.deepEqual(variantesTelefone('14155550123'), ['14155550123']);
});
