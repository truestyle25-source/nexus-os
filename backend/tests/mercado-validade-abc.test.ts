/**
 * Etapa C (mercados): lote/validade (vence primeiro, sai primeiro), lotes vindos do XML,
 * descarte, etiquetas de gôndola, curva ABC e carga da balança.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';
import { lerNotaEntrada } from '../src/modules/compras/xml-entrada.service.js';
import {
  arquivoCargaBalanca, classificarAbc, descartarLote, distribuirFefo, etiquetasAlteradas, normalizarConfigBalanca, painelValidade, registrarLote,
} from '../src/modules/mercado/mercado.service.js';
import { xmlNotaFornecedor } from './fixtures/nfe-entrada.js';

const DIA = 86_400_000;

test('vence primeiro, sai primeiro: o estoque fica nos lotes que vencem por último', () => {
  const d = (n: number) => new Date(Date.UTC(2027, 0, n));
  const lotes = [
    { id: 'a', validade: d(5), quantidade: 10, createdAt: d(1) },
    { id: 'b', validade: d(20), quantidade: 10, createdAt: d(2) },
    { id: 'c', validade: d(10), quantidade: 10, createdAt: d(3) },
  ];
  const r = Object.fromEntries(distribuirFefo(15, lotes).map((l) => [l.id, l.saldo]));
  assert.deepEqual(r, { a: 0, b: 10, c: 5 });
  assert.deepEqual(Object.fromEntries(distribuirFefo(0, lotes).map((l) => [l.id, l.saldo])), { a: 0, b: 0, c: 0 });
  assert.deepEqual(Object.fromEntries(distribuirFefo(99, lotes).map((l) => [l.id, l.saldo])), { a: 10, b: 10, c: 10 });
});

test('curva ABC: 80% / 15% / 5% do faturamento', () => {
  const r = classificarAbc([
    { id: 1, faturamento: 700 }, { id: 2, faturamento: 150 }, { id: 3, faturamento: 100 }, { id: 4, faturamento: 30 }, { id: 5, faturamento: 20 },
  ]);
  assert.deepEqual(r.map((x) => `${x.id}${x.classe}`), ['1A', '2A', '3B', '4C', '5C']);
  assert.equal(r[0].participacao, 70);
});

test('balança: configuração normalizada', () => {
  assert.deepEqual(normalizarConfigBalanca(null), { prefixos: ['2'], digitosCodigo: 4, valor: 'PRECO' });
  assert.deepEqual(normalizarConfigBalanca({ prefixos: ['2', '20', 'x'], digitosCodigo: 5, valor: 'PESO' }), { prefixos: ['2', '20'], digitosCodigo: 5, valor: 'PESO' });
});

test('XML do fornecedor traz lote e validade (grupo rastro)', () => {
  const nota = lerNotaEntrada(xmlNotaFornecedor({ chave: '3'.repeat(44), cnpjEmit: generateRandomValidCnpj(), cnpjDest: generateRandomValidCnpj(), ean: '7891234567895', rastro: true }));
  assert.equal(nota.itens[0].rastros.length, 2);
  assert.equal(nota.itens[0].rastros[0].numero, 'L2026-11');
  assert.equal(nota.itens[0].rastros[0].validade.toISOString().slice(0, 10), '2027-01-10');
  assert.equal(nota.itens[1].rastros.length, 0);
});

test('validade, descarte, etiquetas e carga da balança no banco', async () => {
  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Mercado C ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 1' } });
  const usuario = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `ger-${sufixo}@teste.local`, senhaHash: 'x' } });
  const iogurte = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Iogurte', unidade: 'UN', custo: 2, precoVenda: 4.5 } });
  const queijo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Queijo prato', unidade: 'KG', custo: 30, precoVenda: 49.9, controlaBalanca: true, sku: '1234', diasValidade: 5 } });
  const semCodigo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Presunto', unidade: 'KG', custo: 20, precoVenda: 39.9, controlaBalanca: true } });
  try {
    const agora = new Date();
    await prisma.$transaction(async (tx) => {
      await aplicarMovimento(tx, { empresaId: empresa.id, filialId: filial.id, produtoId: iogurte.id, usuarioId: usuario.id, tipo: 'ENTRADA', quantidade: 30, origem: 'MANUAL' });
    });
    await registrarLote({ empresaId: empresa.id, usuarioId: usuario.id, filialId: filial.id, produtoId: iogurte.id, numero: 'V', validade: new Date(agora.getTime() - 2 * DIA), quantidade: 10 });
    await registrarLote({ empresaId: empresa.id, usuarioId: usuario.id, filialId: filial.id, produtoId: iogurte.id, numero: 'S', validade: new Date(agora.getTime() + 5 * DIA), quantidade: 10 });
    await registrarLote({ empresaId: empresa.id, usuarioId: usuario.id, filialId: filial.id, produtoId: iogurte.id, numero: 'L', validade: new Date(agora.getTime() + 60 * DIA), quantidade: 10 });
    // Vendeu 5: saem do lote vencido primeiro (V fica com 5).
    await prisma.$transaction(async (tx) => {
      await aplicarMovimento(tx, { empresaId: empresa.id, filialId: filial.id, produtoId: iogurte.id, usuarioId: usuario.id, tipo: 'SAIDA', quantidade: 5, origem: 'MANUAL' });
    });
    const painel = await painelValidade(empresa.id, { dias: 30 });
    assert.deepEqual(painel.itens.map((i: any) => `${i.numero}:${i.saldo}`), ['V:5', 'S:10']);
    assert.equal(painel.resumo.vencidos, 1);
    assert.equal(painel.resumo.ate7, 1);
    assert.equal(painel.resumo.valorEmRisco, 30, '15 unidades × custo 2');

    // Descartar o vencido baixa 5 do estoque como DESCARTE.
    const vencido = painel.itens[0] as any;
    const r = await descartarLote({ empresaId: empresa.id, usuarioId: usuario.id, loteId: vencido.loteId, motivo: 'vencido na gôndola' });
    assert.equal(r.descartado, 5);
    const est = await prisma.estoque.findFirst({ where: { filialId: filial.id, produtoId: iogurte.id } });
    assert.equal(Number(est?.quantidade), 20);
    assert.ok(await prisma.estoqueMovimentacao.findFirst({ where: { empresaId: empresa.id, produtoId: iogurte.id, tipo: 'DESCARTE' } }));
    assert.equal((await painelValidade(empresa.id, { dias: 30 })).resumo.vencidos, 0);
    await assert.rejects(descartarLote({ empresaId: empresa.id, usuarioId: usuario.id, loteId: vencido.loteId, motivo: 'de novo' }));

    // Etiquetas: só o que mudou de preço desde hoje.
    await prisma.produtoPrecoHistorico.create({ data: { empresaId: empresa.id, produtoId: queijo.id, campo: 'PRECO_VENDA', valorAnterior: 45.9, valorNovo: 49.9 } });
    const etq = await etiquetasAlteradas(empresa.id, new Date(agora.getTime() - 60_000));
    assert.equal(etq.length, 1);
    assert.equal(etq[0].nome, 'Queijo prato');
    assert.equal(etq[0].precoDe, 45.9);
    assert.equal(etq[0].unidade, 'kg');

    // Carga da balança: produtos de balança com código numérico; avisa os sem código.
    const carga = await arquivoCargaBalanca(empresa.id);
    assert.equal(carga.total, 1);
    assert.match(carga.csv, /^codigo;descricao;preco_kg;validade_dias;tipo\r\n1234;Queijo prato;49,90;5;P\r\n$/);
    assert.deepEqual(carga.semCodigo, ['Presunto']);
  } finally {
    await prisma.estoqueLote.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produtoPrecoHistorico.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produto.deleteMany({ where: { id: { in: [iogurte.id, queijo.id, semCodigo.id] } } });
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } }).catch(() => undefined);
  }
});
