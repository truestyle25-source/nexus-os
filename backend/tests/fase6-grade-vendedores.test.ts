/**
 * Fase 6: grade nos marketplaces (corpos de cada canal, casamento de variações, publicação na
 * Nuvemshop com servidor dublê, pedido por variant_id) e vendedores (regras de comissão por
 * faixa/categoria/produto, metas, ranking, isolamento por empresa), grade no dia a dia
 * (preço em lote, reposição, curva de tamanhos).
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { gradeVendedoresRoutes } from '../src/modules/roupas/grade-vendedores.routes.js';
import { casarVariacoes, payloadMercadoLivre, payloadNuvemshop, payloadShopee, payloadShopify, type ModeloGrade } from '../src/modules/roupas/grade-canais.service.js';
import { percentualDaFaixa, percentualDoItem } from '../src/modules/roupas/vendedores.service.js';
import { importarPedidoWoo } from '../src/modules/integracoes/central/woocommerce-pedidos.service.js';
import { pedidoShopifyParaWoo } from '../src/modules/integracoes/central/pedidos-lojas.service.js';
import { estoqueDasVariacoesML } from '../src/modules/integracoes/mercadolivre-sync.service.js';
import { moduloDaRota } from '../src/modules/assinatura/planos.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

const modelo: ModeloGrade = {
  modeloId: 'm1', nome: 'Camiseta Básica', descricao: 'Algodão', marca: 'NX', imagem: 'https://cdn.exemplo/camiseta.jpg', preco: 50,
  variacoes: [
    { produtoId: 'a', nome: 'P Azul', sku: 'CAM-AZ-P', codigoBarras: '2900000000017', tamanho: 'P', cor: 'Azul', preco: 50, estoque: 3, ativo: true },
    { produtoId: 'b', nome: 'M Azul', sku: 'CAM-AZ-M', codigoBarras: null, tamanho: 'M', cor: 'Azul', preco: 50, estoque: 0, ativo: true },
    { produtoId: 'c', nome: 'P Preta', sku: 'CAM-PR-P', codigoBarras: null, tamanho: 'P', cor: 'Preta', preco: 55, estoque: 7, ativo: true },
    { produtoId: 'd', nome: 'G Preta', sku: 'CAM-PR-G', codigoBarras: null, tamanho: 'G', cor: 'Preta', preco: 55, estoque: 1, ativo: false },
  ],
};

test('Fase 6: corpo de cada canal leva a grade inteira (só variações ativas)', () => {
  const ml = payloadMercadoLivre(modelo, { categoriaId: 'MLB31447' });
  assert.equal(ml.variations.length, 3);
  assert.deepEqual(ml.variations[2].attribute_combinations, [{ id: 'SIZE', value_name: 'P' }, { id: 'COLOR', value_name: 'Preta' }]);
  assert.equal((ml.variations[0] as any).seller_custom_field, 'CAM-AZ-P');
  assert.equal(ml.price, 55); assert.equal(ml.category_id, 'MLB31447');

  const sh = payloadShopee(modelo);
  assert.deepEqual(sh.tier_variation.map((t) => t.name), ['Tamanho', 'Cor']);
  assert.deepEqual(sh.model.map((m) => m.tier_index), [[0, 0], [1, 0], [0, 1]]);
  assert.equal(sh.model[2].seller_stock[0].stock, 7);

  const nv = payloadNuvemshop(modelo);
  assert.equal(nv.variants.length, 3); assert.deepEqual(nv.variants[1].values, [{ pt: 'M' }, { pt: 'Azul' }]); assert.equal(nv.variants[0].barcode, '2900000000017');

  const sf = payloadShopify(modelo);
  assert.equal(sf.product.status, 'draft', 'Shopify nasce rascunho para o lojista revisar');
  assert.deepEqual(sf.product.options, [{ name: 'Tamanho', values: ['P', 'M'] }, { name: 'Cor', values: ['Azul', 'Preta'] }]);

  // Cor "Única" em toda a grade não vira atributo.
  const unica: ModeloGrade = { ...modelo, variacoes: modelo.variacoes.map((v) => ({ ...v, cor: 'Única', ativo: v.produtoId !== 'c' && v.produtoId !== 'd' })) };
  assert.equal(payloadShopify(unica).product.options.length, 1);
  assert.equal(payloadMercadoLivre(unica, { categoriaId: 'X' }).variations[0].attribute_combinations.length, 1);
});

test('Fase 6: casamento de variações por SKU, código de barras e tamanho+cor', () => {
  const r = casarVariacoes([
    { id: '1', sku: 'cam-az-p', tamanho: null, cor: null }, // SKU (sem diferenciar maiúsculas)
    { id: '2', sku: null, tamanho: 'M', cor: 'azul' }, // tamanho + cor
    { id: '3', sku: '2900000000017', tamanho: null, cor: null }, // código de barras de "a", já usado → sem par
    { id: '4', sku: null, tamanho: 'XG', cor: 'Azul' }, // não existe
  ], modelo.variacoes);
  assert.deepEqual(r.pares.map((p) => [p.externa.id, p.produtoId, p.como]), [['1', 'a', 'SKU'], ['2', 'b', 'TAMANHO_COR']]);
  assert.deepEqual(r.semPar.map((e) => e.id), ['3', '4']);
});

test('Fase 6: comissão produto → categoria → faixa → padrão', () => {
  const faixas = [{ minimo: 0, percentual: 2 }, { minimo: 5000, percentual: 4 }, { minimo: 10000, percentual: 6 }];
  assert.equal(percentualDaFaixa(4999.99, faixas, 1), 2);
  assert.equal(percentualDaFaixa(5000, faixas, 1), 4);
  assert.equal(percentualDaFaixa(25000, faixas, 1), 6);
  assert.equal(percentualDaFaixa(100, [], 3), 3);
  const cats = new Map([['jeans', 8]]);
  assert.equal(percentualDoItem({ produtoPct: 10, categoriaId: 'jeans' }, cats, 4), 10);
  assert.equal(percentualDoItem({ produtoPct: null, categoriaId: 'jeans' }, cats, 4), 8);
  assert.equal(percentualDoItem({ produtoPct: null, categoriaId: 'outra' }, cats, 4), 4);
  assert.equal(moduloDaRota('/vendedores/ranking'), 'moda');
  assert.equal(moduloDaRota('/moda/grade-canais/previa'), 'moda');
});

test('Fase 6 com banco: grade nos canais, vendedores e grade no dia a dia', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [roupasRoutes, gradeVendedoresRoutes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F6 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F6 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const fetchOriginal = globalThis.fetch;
  try {
    const loja = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja' } });
    const loja2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 2' } });
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `f6-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const ana = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Ana', email: `f6-a-${suf}@teste.local`, senhaHash: 'x' } });
    const bia = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Bia', email: `f6-b-${suf}@teste.local`, senhaHash: 'x' } });
    const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f6-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
    const inj = (method: any, url: string, payload?: any, u: any = gerente) => app.inject({ method, url, headers: h(u), payload });

    const jeans = await prisma.categoria.create({ data: { empresaId: empresa.id, nome: `Jeans ${suf}` } });
    const pai = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Camiseta ${suf}`, sku: `F6C${suf}`, custo: 20, precoVenda: 50, unidade: 'UN', status: 'ATIVO', imagem: 'https://cdn.exemplo/c.jpg' } });
    const g = await inj('POST', `/produtos/${pai.id}/grade`, { tamanhos: ['P', 'M', 'G'], cores: ['Azul', 'Preta'], gerarCodigos: false });
    assert.equal(g.statusCode, 201, g.body);
    const vs = await prisma.produto.findMany({ where: { empresaId: empresa.id, gradePaiId: pai.id } });
    assert.equal(vs.length, 6);
    const v = (t: string, c: string) => vs.find((x) => x.gradeTamanho === t && x.gradeCor === c)!;
    for (const x of vs) await prisma.estoque.updateMany({ where: { filialId: loja.id, produtoId: x.id }, data: { quantidade: 10 } });
    const calca = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Calça ${suf}`, sku: `F6K${suf}`, custo: 50, precoVenda: 200, unidade: 'UN', status: 'ATIVO', categoriaId: jeans.id } });

    // ---------- Grade nos canais ----------
    const pv = await inj('GET', `/moda/grade-canais/previa?produtoId=${v('P', 'Azul').id}&canal=SHOPIFY&filialId=${loja.id}`);
    assert.equal(pv.statusCode, 200, pv.body);
    assert.equal(pv.json().variacoes, 6); assert.equal(pv.json().corpo.product.variants.length, 6); assert.equal(pv.json().avisos.length, 0);
    assert.equal((await inj('GET', `/moda/grade-canais/previa?produtoId=${pai.id}&canal=SHOPIFY`, undefined, outroUser)).statusCode, 404, 'outra empresa não vê');

    // Nuvemshop com servidor dublê: salvar na Central (teste), publicar e mandar estoque.
    const chamadas: Array<{ metodo: string; url: string; corpo: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const u = String(url); const metodo = init?.method ?? 'GET';
      const corpo = init?.body ? JSON.parse(init.body) : null;
      if (!u.startsWith('https://api.nuvemshop.com.br/')) return fetchOriginal(url, init);
      chamadas.push({ metodo, url: u, corpo });
      const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
      if (u.endsWith('/store')) return json({ name: { pt: 'Loja Teste' } });
      if (u.includes('/orders')) return json([]);
      if (metodo === 'POST' && u.endsWith('/products')) return json({ id: 777, variants: corpo.variants.map((x: any, i: number) => ({ id: 9000 + i, sku: x.sku })) }, 201);
      if (metodo === 'PUT' && /\/products\/777\/variants\/\d+$/.test(u)) return json({ ok: true });
      return json({ erro: 'rota não simulada' }, 404);
    }) as any;
    const { salvar } = await import('../src/modules/integracoes/central/central.service.js');
    const sv = await salvar(empresa.id, gerente.id, 'nuvemshop', { lojaId: '123456', accessToken: 'token-de-teste' });
    assert.equal(sv.ok, true, sv.mensagem);
    const pub = await inj('POST', '/moda/grade-canais/publicar', { produtoId: pai.id, canal: 'NUVEMSHOP', filialId: loja.id });
    assert.equal(pub.statusCode, 201, pub.body);
    assert.deepEqual([pub.json().anuncioId, pub.json().ligadas], ['777', 6]);
    const enviado = chamadas.find((c) => c.metodo === 'POST')!.corpo;
    assert.equal(enviado.variants.length, 6); assert.equal(enviado.variants[0].stock, 10);
    const lista = await inj('GET', `/moda/grade-canais/vinculos?produtoId=${pai.id}`);
    assert.equal(lista.json().length, 6); assert.ok(lista.json().every((x: any) => x.origem === 'PUBLICADO'));
    await prisma.estoque.updateMany({ where: { filialId: loja.id, produtoId: v('M', 'Preta').id }, data: { quantidade: 4 } });
    const est = await inj('POST', '/moda/grade-canais/estoque/nuvemshop', { filialId: loja.id });
    assert.equal(est.json().enviados, 6, est.body);
    const putM = chamadas.filter((c) => c.metodo === 'PUT').find((c) => c.corpo.stock === 4);
    assert.ok(putM, 'estoque da M Preta foi enviado');
    globalThis.fetch = fetchOriginal;

    // Vínculo manual (Shopify) e pedido pela variante, mesmo com SKU diferente no canal.
    const vm = await inj('PUT', '/moda/grade-canais/vinculo', { canal: 'SHOPIFY', anuncioId: '555', variacaoExternaId: '42', produtoId: v('G', 'Azul').id });
    assert.equal(vm.statusCode, 200, vm.body);
    assert.equal((await inj('PUT', '/moda/grade-canais/vinculo', { canal: 'SHOPIFY', anuncioId: '555', variacaoExternaId: '43', produtoId: v('G', 'Azul').id }, outroUser)).statusCode, 404, 'outra empresa não liga produto alheio');
    const pedido = pedidoShopifyParaWoo({ id: 99, financial_status: 'paid', currency: 'BRL', total_price: '50.00', created_at: new Date().toISOString(), line_items: [{ sku: 'SKU-DO-CANAL', product_id: 555, variant_id: 42, quantity: 1, price: '50.00', title: 'Camiseta G Azul' }] });
    const imp = await importarPedidoWoo({ empresaId: empresa.id, filialId: loja.id, usuarioId: gerente.id, loja: 'teste.myshopify.com', inicioIntegracao: null, fusoHorario: null, pedido, canal: { prefixo: 'shopify', nome: 'Shopify' } });
    assert.equal(imp.acao, 'importada', JSON.stringify(imp));
    const item = await prisma.vendaItem.findFirstOrThrow({ where: { vendaId: imp.vendaId! } });
    assert.equal(item.produtoId, v('G', 'Azul').id, 'baixou a variação ligada');

    // ML: sem vínculo não envia; com vínculo e quantidade igual não chama o ML.
    assert.equal((await estoqueDasVariacoesML({ empresaId: empresa.id, cadastroId: 'x', filialId: loja.id, anuncioId: 'MLB1', variacoes: [{ id: 1 }] })).acao, 'semVinculo');
    await prisma.gradeAnuncio.create({ data: { empresaId: empresa.id, canal: 'MERCADO_LIVRE', anuncioId: 'MLB1', variacaoExternaId: '1', produtoId: v('P', 'Azul').id } });
    assert.equal((await estoqueDasVariacoesML({ empresaId: empresa.id, cadastroId: 'x', filialId: loja.id, anuncioId: 'MLB1', variacoes: [{ id: 1, available_quantity: 10 }, { id: 2, available_quantity: 3 }] })).acao, 'semAlteracao');

    // ---------- Vendedores ----------
    const vender = async (vendedorId: string, itens: Array<{ produtoId: string; q: number; preco: number }>, filialId = loja.id) => {
      const total = itens.reduce((s, i) => s + i.q * i.preco, 0);
      await prisma.venda.create({ data: { empresaId: empresa.id, filialId, status: 'FINALIZADA', vendedorId, subtotal: total, total, itens: { create: itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.q, preco: i.preco, custoUnitario: 10, total: i.q * i.preco })) } } });
    };
    await vender(ana.id, [{ produtoId: v('P', 'Azul').id, q: 4, preco: 50 }, { produtoId: calca.id, q: 1, preco: 200 }]); // 400
    await vender(ana.id, [{ produtoId: v('M', 'Azul').id, q: 2, preco: 50 }]); // 100 → Ana 500, 7 peças, 2 vendas
    await vender(bia.id, [{ produtoId: v('P', 'Preta').id, q: 2, preco: 50 }]); // 100
    await vender(bia.id, [{ produtoId: v('G', 'Preta').id, q: 1, preco: 50 }], loja2.id); // 50 na Loja 2
    const mes = new Date().toISOString().slice(0, 7);

    // Sem regras: igual ao relatório antigo (padrão 3%).
    let c = await inj('GET', `/relatorios/comissao?mes=${mes}&padrao=3`);
    assert.equal(c.statusCode, 200, c.body);
    const anaC = c.json().vendedores.find((x: any) => x.vendedorId === ana.id);
    assert.deepEqual([anaC.totalVendido, anaC.comissao, anaC.vendas], [500, 15, 2]);

    // Regras: faixa 2% (0+) e 5% (a partir de 450); categoria Jeans 8%; produto P Azul 10%.
    const rg = await inj('PUT', '/vendedores/regras-comissao', { regras: [{ tipo: 'FAIXA', minimo: 0, percentual: 2 }, { tipo: 'FAIXA', minimo: 450, percentual: 5 }, { tipo: 'CATEGORIA', categoriaId: jeans.id, percentual: 8 }] });
    assert.equal(rg.statusCode, 200, rg.body); assert.equal(rg.json().length, 3);
    assert.equal((await inj('PUT', '/vendedores/regras-comissao', { regras: [{ tipo: 'CATEGORIA', categoriaId: jeans.id, percentual: 8 }] }, outroUser)).statusCode, 404, 'categoria de outra empresa');
    await prisma.produto.update({ where: { id: v('P', 'Azul').id }, data: { comissaoPercentual: 10 } });
    c = await inj('GET', `/relatorios/comissao?mes=${mes}&padrao=3`);
    const a2 = c.json().vendedores.find((x: any) => x.vendedorId === ana.id);
    // Ana 500 líquido → faixa 5%: P Azul 200×10% = 20; calça 200×8% = 16; M Azul 100×5% = 5 → 41
    assert.deepEqual([a2.faixaPct, a2.comissao], [5, 41]);
    const b2 = c.json().vendedores.find((x: any) => x.vendedorId === bia.id);
    assert.deepEqual([b2.totalVendido, b2.faixaPct, b2.comissao], [150, 2, 3]);
    const soLoja2 = await inj('GET', `/relatorios/comissao?mes=${mes}&padrao=3&filialId=${loja2.id}`);
    assert.deepEqual(soLoja2.json().vendedores.map((x: any) => [x.nome, x.totalVendido]), [['Bia', 50]]);

    // Metas e ranking.
    assert.equal((await inj('PUT', '/vendedores/metas', { mes, metas: [{ vendedorId: ana.id, metaValor: 1000 }, { vendedorId: gerente.id, metaValor: 300 }] })).statusCode, 200);
    assert.equal((await inj('PUT', '/vendedores/metas', { mes, metas: [{ vendedorId: ana.id, metaValor: 1 }] }, outroUser)).statusCode, 404, 'vendedor de outra empresa');
    const rk = await inj('GET', `/vendedores/ranking?mes=${mes}`);
    assert.equal(rk.statusCode, 200, rk.body);
    const linhas = rk.json().vendedores;
    assert.deepEqual(linhas.map((x: any) => x.nome), ['Ana', 'Bia', 'Gerente'], 'quem tem meta e não vendeu aparece no fim');
    assert.deepEqual([linhas[0].posicao, linhas[0].meta, linhas[0].atingidoPct, linhas[0].pecasPorAtendimento, linhas[0].faltaParaMeta], [1, 1000, 50, 3.5, 500]);
    assert.equal(linhas[2].vendas, 0);
    assert.equal(rk.json().totais.meta, 1300);
    const rkOutra = await inj('GET', `/vendedores/ranking?mes=${mes}`, undefined, outroUser);
    assert.equal(rkOutra.json().vendedores.length, 0, 'outra empresa não vê o ranking');

    // ---------- Grade no dia a dia ----------
    const pl = await inj('PUT', `/moda/grade/${pai.id}/preco`, { preco: 59.9, tamanhos: ['G'] });
    assert.equal(pl.json().alteradas, 2, pl.body);
    assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: v('G', 'Preta').id } })).precoVenda), 59.9);
    assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: v('P', 'Preta').id } })).precoVenda), 50);

    await prisma.estoque.updateMany({ where: { filialId: loja.id, produtoId: v('P', 'Azul').id }, data: { quantidade: 1 } });
    const rp = await inj('GET', `/moda/grade/reposicao?filialId=${loja.id}&dias=30&cobertura=30&produtoId=${pai.id}`);
    assert.equal(rp.statusCode, 200, rp.body);
    const pAzul = rp.json().itens.find((x: any) => x.produtoId === v('P', 'Azul').id);
    assert.deepEqual([rp.json().itens[0].produtoId, pAzul.vendidos, pAzul.sugerido], [v('P', 'Azul').id, 4, 3], 'P Azul acaba primeiro; 4 vendidas/30 dias, tem 1 → comprar 3');

    const cv = await inj('GET', `/moda/grade/curva-tamanhos?de=${new Date(Date.now() - 86400000).toISOString()}&ate=${new Date(Date.now() + 86400000).toISOString()}`);
    assert.deepEqual(cv.json().tamanhos.map((x: any) => [x.tamanho, x.pecas]), [['P', 6], ['M', 2], ['G', 2]]);

    const tr = await inj('POST', '/moda/grade/transferencia', { filialOrigemId: loja.id, filialDestinoId: loja2.id, itens: [{ produtoId: v('M', 'Azul').id, quantidade: 2 }, { produtoId: v('G', 'Azul').id, quantidade: 1 }] });
    assert.equal(tr.statusCode, 201, tr.body);
    assert.equal((await inj('POST', '/moda/grade/transferencia', { filialOrigemId: loja.id, filialDestinoId: loja2.id, itens: [{ produtoId: calca.id, quantidade: 1 }] })).statusCode, 422, 'só variações de grade');
  } finally {
    globalThis.fetch = fetchOriginal;
    await app.close();
    for (const empresaId of empresas) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      for (const del of [
        () => prisma.gradeAnuncio.deleteMany({ where: { empresaId } }), () => prisma.comissaoRegra.deleteMany({ where: { empresaId } }), () => prisma.meta.deleteMany({ where: { empresaId } }),
        () => prisma.transferenciaEstoque.deleteMany({ where: { empresaId } }),
        () => prisma.integracaoEvento.deleteMany({ where: { empresaId } }), () => prisma.integracaoExterno.deleteMany({ where: { empresaId } }),
        () => prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.idempotencyKey.deleteMany({ where: { empresaId } }),
        () => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }), () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }),
        () => prisma.financeiroMovimento.deleteMany({ where: { empresaId } }), () => prisma.financeiro.deleteMany({ where: { empresaId } }),
        () => prisma.venda.deleteMany({ where: { empresaId } }), () => prisma.indicadorDiario.deleteMany({ where: { empresaId } }),
        () => prisma.estoque.deleteMany({ where: { empresaId } }), () => prisma.produtoFiscal.deleteMany({ where: { empresaId } }),
        () => prisma.produtoCodigoBarras.deleteMany({ where: { empresaId } }), () => prisma.produto.deleteMany({ where: { empresaId } }),
        () => prisma.categoria.deleteMany({ where: { empresaId } }), () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
