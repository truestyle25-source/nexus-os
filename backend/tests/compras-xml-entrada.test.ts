/**
 * Entrada de mercadoria pelo XML da NF-e do fornecedor (plano de melhoria 1.6).
 *  - leitura do XML (envelope nfeProc, namespaces, entidades, duplicatas) e recusa de DOCTYPE;
 *  - análise: sugere o produto pelo código de barras; fornecedor novo; aviso de outro CNPJ;
 *  - importação: cadastra o fornecedor, aprende o código dele, cria a compra, registra a NF,
 *    dá entrada no estoque (CX × 12 → UN) e gera as contas a pagar nas datas das duplicatas;
 *  - a mesma nota não entra duas vezes; a próxima análise já reconhece o código do fornecedor
 *    e traz preenchido o fator da embalagem usado na nota anterior (1 CX = 12 UN);
 *  - isolamento entre empresas.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { ErroDeNegocio } from '../src/lib/erros.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { compraXmlRoutes } from '../src/modules/compras/compra-xml.routes.js';
import { lerNotaEntrada } from '../src/modules/compras/xml-entrada.service.js';
import { xmlNotaFornecedor } from './fixtures/nfe-entrada.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);
const SEGREDO = 'segredo-teste-compras-xml-0123456789abcdef';
const chaveFake = () => `3526${String(Date.now()).padStart(13, '0')}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`.padEnd(44, '7').slice(0, 44);

test('xml da NF-e — leitura', () => {
  const chave = '35261112345678000199550010000045211000045210';
  const nota = lerNotaEntrada(xmlNotaFornecedor({ chave, cnpjEmit: '11222333000181', cnpjDest: '99888777000166', ean: '7891234567895' }));
  assert.equal(nota.chave, chave);
  assert.equal(nota.numero, '4521');
  assert.equal(nota.emitente.nome, 'Distribuidora Bom Preço LTDA');
  assert.equal(nota.emitente.endereco.cidade, 'São Paulo');
  assert.equal(nota.itens.length, 2);
  assert.equal(nota.itens[0].ean, '7891234567895');
  assert.equal(nota.itens[1].ean, null);
  assert.equal(nota.itens[1].unidade, 'CX');
  assert.equal(nota.itens[0].desconto, 10);
  assert.deepEqual(nota.totais, { produtos: 430, desconto: 10, frete: 20, outros: 5, total: 445 });
  assert.equal(nota.duplicatas.length, 2);
  assert.equal(nota.autorizada, true);
  assert.throws(() => lerNotaEntrada(xmlNotaFornecedor({ chave, cnpjEmit: '1', cnpjDest: '2', ean: '1', doctype: true })), /DOCTYPE/);
  assert.throws(() => lerNotaEntrada('<a><b></a>'), /ler o arquivo/);
  assert.throws(() => lerNotaEntrada('<x>nada de nota aqui, só texto para passar do tamanho</x>'), /não é o XML de uma NF-e/);
});

test('xml da NF-e — análise e entrada no estoque', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error: any, _req: any, reply: any) => {
    if (error?.name === 'ZodError') return reply.status(400).send({ error: 'Dados inválidos.', detalhes: error.issues });
    if (error instanceof ErroDeNegocio) return reply.status(error.status).send({ error: error.message });
    return reply.status(500).send({ error: String(error?.message) });
  });
  await app.register(jwt, { secret: SEGREDO });
  await registerAuthentication(app);
  await app.register(compraXmlRoutes);
  await app.ready();

  const criarEmpresa = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
    const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial.id, nome: 'Comprador', email: `xml-${nome}-${SUF}@teste.local`.toLowerCase(), senhaHash: 'x' } });
    await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
    const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` };
    return { empresa, filial, u, H };
  };
  const A = await criarEmpresa('XmlA');
  const B = await criarEmpresa('XmlB');
  const ean = `789${String(Date.now()).slice(-9)}`.padEnd(13, '1').slice(0, 13);
  const arroz = await prisma.produto.create({ data: { empresaId: A.empresa.id, nome: 'Arroz 5kg', codigoBarras: ean, unidade: 'UN', custo: 20, precoVenda: 32, status: 'ATIVO' } });
  const oleo = await prisma.produto.create({ data: { empresaId: A.empresa.id, nome: 'Óleo de soja 900ml', unidade: 'UN', custo: 6, precoVenda: 9.9, status: 'ATIVO' } });
  const cnpjEmit = generateRandomValidCnpj().replace(/\D/g, '');
  const chave = chaveFake();
  const xml = xmlNotaFornecedor({ chave, cnpjEmit, cnpjDest: A.empresa.cnpj!.replace(/\D/g, ''), ean, rastro: true });
  const call = async (url: string, H: any, payload: any) => {
    const r = await app.inject({ method: 'POST', url, headers: H, payload });
    return { s: r.statusCode, b: r.json() as any };
  };

  // Análise: fornecedor novo, arroz reconhecido pelo código de barras, óleo sem sugestão.
  const an = await call('/api/v1/compras/xml/analisar', A.H, { xml });
  assert.equal(an.s, 200, JSON.stringify(an.b));
  assert.equal(an.b.fornecedor.encontrado, false);
  assert.equal(an.b.itens[0].sugestao.produtoId, arroz.id);
  assert.equal(an.b.itens[0].sugestao.motivo, 'Mesmo código de barras');
  assert.equal(an.b.itens[0].sugestao.fator, 1);
  assert.equal(an.b.itens[1].sugestao, null);
  assert.equal(an.b.jaImportada, null);
  assert.deepEqual(an.b.avisos, []);

  // Sem escolher o produto do item 2 → pede.
  const falta = await call('/api/v1/compras/xml/importar', A.H, { xml, filialId: A.filial.id, vinculos: [{ nItem: 1, produtoId: arroz.id }] });
  assert.equal(falta.s, 422);
  assert.match(falta.b.error, /item 2/);
  // CX sem conversão cadastrada e sem fator → pede o fator.
  const semFator = await call('/api/v1/compras/xml/importar', A.H, { xml, filialId: A.filial.id, vinculos: [{ nItem: 1, produtoId: arroz.id }, { nItem: 2, produtoId: oleo.id }] });
  assert.equal(semFator.s, 422);
  assert.match(semFator.b.error, /1 CX/);

  // Produto de outra empresa → recusado.
  const outro = await prisma.produto.create({ data: { empresaId: B.empresa.id, nome: 'Outro', unidade: 'UN', custo: 1, precoVenda: 2, status: 'ATIVO' } });
  const cruzado = await call('/api/v1/compras/xml/importar', A.H, { xml, filialId: A.filial.id, vinculos: [{ nItem: 1, produtoId: outro.id }, { nItem: 2, produtoId: oleo.id, fator: 12 }] });
  assert.equal(cruzado.s, 404);

  const imp = await call('/api/v1/compras/xml/importar', A.H, { xml, filialId: A.filial.id, vinculos: [{ nItem: 1, produtoId: arroz.id }, { nItem: 2, produtoId: oleo.id, fator: 12 }] });
  assert.equal(imp.s, 201, JSON.stringify(imp.b));
  assert.equal(imp.b.recebida, true);
  assert.equal(imp.b.fornecedorNovo, true);
  assert.equal(imp.b.valorTotal, 445);

  const est = async (produtoId: string) => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId: A.filial.id, produtoId } } }))?.quantidade ?? 0);
  assert.equal(await est(arroz.id), 10);
  assert.equal(await est(oleo.id), 24);
  // Etapa C: os lotes da nota (grupo rastro) viraram lotes com validade.
  const lotes = await prisma.estoqueLote.findMany({ where: { empresaId: A.empresa.id, produtoId: arroz.id }, orderBy: { validade: 'asc' } });
  assert.deepEqual(lotes.map((l) => [l.numero, Number(l.quantidade), l.validade.toISOString().slice(0, 10), l.origem]), [['L2026-11', 6, '2027-01-10', 'XML'], ['L2026-12', 4, '2027-03-01', 'XML']]);
  const compra = await prisma.compra.findUniqueOrThrow({ where: { id: imp.b.compraId }, include: { notasFiscais: true, fornecedor: true } });
  assert.equal(compra.status, 'RECEBIDA');
  assert.equal(Number(compra.valorTotal), 445);
  assert.equal(compra.notasFiscais[0].chaveAcesso, chave);
  assert.equal(compra.notasFiscais[0].status, 'CONFERIDA');
  assert.equal(compra.fornecedor.cnpj, cnpjEmit);
  assert.equal(compra.fornecedor.cidade, 'São Paulo');
  // Custo do arroz: (250 − 10) / 10 = 24; do óleo: 180 / 24 = 7,50 a unidade.
  assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: oleo.id } })).ultimoCustoAquisicao), 7.5);
  assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: arroz.id } })).ultimoCustoAquisicao), 24);
  const contas = await prisma.financeiro.findMany({ where: { compraId: compra.id }, orderBy: { vencimento: 'asc' } });
  assert.equal(contas.length, 2);
  assert.deepEqual(contas.map((c) => [c.vencimento.toISOString().slice(0, 10), Number(c.valor)]), [['2026-12-28', 222.5], ['2027-01-27', 222.5]]);

  // A mesma nota não entra de novo; a análise mostra onde ela já está.
  const de2 = await call('/api/v1/compras/xml/importar', A.H, { xml, filialId: A.filial.id, vinculos: [{ nItem: 1, produtoId: arroz.id }, { nItem: 2, produtoId: oleo.id, fator: 12 }] });
  assert.equal(de2.s, 409);
  assert.equal(await est(oleo.id), 24);

  // Próxima nota do mesmo fornecedor: os dois itens já vêm ligados pelo código dele.
  const xml2 = xmlNotaFornecedor({ chave: chaveFake(), cnpjEmit, cnpjDest: A.empresa.cnpj!.replace(/\D/g, ''), ean: '7890000000000' });
  const an2 = await call('/api/v1/compras/xml/analisar', A.H, { xml: xml2 });
  assert.equal(an2.b.fornecedor.encontrado, true);
  assert.equal(an2.b.itens[0].sugestao.produtoId, arroz.id);
  assert.equal(an2.b.itens[1].sugestao.produtoId, oleo.id);
  assert.equal(an2.b.itens[1].sugestao.motivo, 'Código já usado com este fornecedor');
  // O fator digitado na nota anterior (1 CX = 12 UN) volta preenchido, sem cadastro na ficha.
  assert.equal(an2.b.itens[1].sugestao.fator, 12);
  assert.equal(an2.b.itens[1].sugestao.fatorLembrado, true);
  assert.equal(an2.b.itens[0].sugestao.fator, 1);
  const vinc = await prisma.fornecedorProduto.findFirst({ where: { produtoId: oleo.id }, select: { unidadeNota: true, fatorNota: true } });
  assert.equal(vinc?.unidadeNota, 'CX');
  assert.equal(Number(vinc?.fatorNota), 12);
  const an1 = await call('/api/v1/compras/xml/analisar', A.H, { xml });
  assert.equal(an1.b.jaImportada.compraId, compra.id);

  // Empresa B: nada de A aparece; a nota é para outro CNPJ (aviso).
  const anB = await call('/api/v1/compras/xml/analisar', B.H, { xml });
  assert.equal(anB.b.fornecedor.encontrado, false);
  assert.equal(anB.b.itens[0].sugestao, null);
  assert.equal(anB.b.jaImportada, null);
  assert.match(anB.b.avisos.join(' '), /outro CNPJ/);
  await app.close();
});
