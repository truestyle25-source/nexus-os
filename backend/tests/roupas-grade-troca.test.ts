/**
 * Etapa E (roupas): grade tamanho × cor, venda com vendedor, troca com vale-troca,
 * vale usado como pagamento (sem gastar duas vezes) e comissão.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';
import { eanComDv, ordenarTamanhos } from '../src/modules/roupas/roupas.service.js';

test('tamanhos em ordem natural e EAN interno válido', () => {
  assert.deepEqual(ordenarTamanhos(['G', 'P', 'GG', 'M', 'PP']), ['PP', 'P', 'M', 'G', 'GG']);
  assert.deepEqual(ordenarTamanhos(['40', '36', '38']), ['36', '38', '40']);
  assert.equal(eanComDv('290000000001').length, 13);
});

test('grade, venda com vendedor, troca com vale e comissão', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(roupasRoutes);
  await app.ready();

  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Moda ${s}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja' } });
  const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `g-${s}@teste.local`, senhaHash: 'x' } });
  const vendedora = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Ana Vendedora', email: `v-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: gerente.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: gerente.id, empresaId: empresa.id, email: gerente.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` };
  const inj = async (method: string, url: string, payload?: any) => { const r = await app.inject({ method: method as any, url, headers: H, payload }); return { s: r.statusCode, b: r.json() as any }; };
  const modelo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Camiseta Básica', sku: `CAM${s}`, unidade: 'UN', custo: 20, precoVenda: 59.9, comissaoPercentual: 5 } });
  try {
    const g = await inj('POST', `/produtos/${modelo.id}/grade`, { tamanhos: ['M', 'P'], cores: ['Azul', 'Preto'], colecao: 'Verão 2027' });
    assert.equal(g.s, 201, JSON.stringify(g.b));
    assert.equal(g.b.criados, 4);
    assert.ok(g.b.variacoes.every((v: any) => /^29\d{11}$/.test(v.codigoBarras)));
    assert.equal((await inj('POST', `/produtos/${modelo.id}/grade`, { tamanhos: ['P', 'M', 'G'], cores: ['Azul'] })).b.criados, 1, 'só cria o que falta');
    assert.equal((await prisma.produto.findUniqueOrThrow({ where: { id: modelo.id } })).disponivelPdv, false, 'o modelo sai do caixa');

    const matriz = await inj('GET', `/produtos/${modelo.id}/grade`);
    assert.deepEqual(matriz.b.tamanhos, ['P', 'M', 'G']);
    assert.deepEqual(matriz.b.cores, ['Azul', 'Preto']);
    assert.equal(matriz.b.colecao, 'Verão 2027');
    const mAzul = matriz.b.celulas.find((c: any) => c.tamanho === 'M' && c.cor === 'Azul');
    assert.equal(mAzul.nome, 'Camiseta Básica Azul M');

    await prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: empresa.id, filialId: filial.id, produtoId: mAzul.produtoId, usuarioId: gerente.id, tipo: 'ENTRADA', quantidade: 10, origem: 'MANUAL' }));
    const venda = await inj('POST', '/vendas', { filialId: filial.id, vendedorId: vendedora.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: mAzul.produtoId, quantidade: 2 }] });
    assert.equal(venda.s, 201, JSON.stringify(venda.b));
    const vendaId = venda.b.venda?.id ?? venda.b.id;
    assert.equal((await prisma.venda.findUniqueOrThrow({ where: { id: vendaId } })).vendedorId, vendedora.id);
    assert.equal((await inj('POST', '/vendas', { filialId: filial.id, vendedorId: 'outra-empresa', formaPagamento: 'DINHEIRO', itens: [{ produtoId: mAzul.produtoId, quantidade: 1 }] })).s, 422);

    // Troca de 1 peça: volta ao estoque e gera vale de 59,90.
    const dev = await inj('POST', `/vendas/${vendaId}/devolucao`, { itens: [{ produtoId: mAzul.produtoId, quantidade: 1 }], motivo: 'Ficou apertada' });
    assert.equal(dev.s, 201, JSON.stringify(dev.b));
    assert.equal(dev.b.valor, 59.9);
    assert.match(dev.b.vale.codigo, /^VT-[A-Z2-9]{8}$/);
    const est = await prisma.estoque.findFirst({ where: { filialId: filial.id, produtoId: mAzul.produtoId } });
    assert.equal(Number(est?.quantidade), 9);
    assert.equal((await inj('POST', `/vendas/${vendaId}/devolucao`, { itens: [{ produtoId: mAzul.produtoId, quantidade: 2 }], motivo: 'de novo' })).s, 422, 'não devolve mais do que comprou');
    assert.equal((await inj('GET', `/vales-troca/${dev.b.vale.codigo}`)).b.saldo, 59.9);
    const dvv = await inj('GET', `/vendas/${vendaId}/devolvivel`);
    assert.equal(dvv.s, 200, JSON.stringify(dvv.b));
    const linhaAzul = dvv.b.itens.find((i: any) => i.produtoId === mAzul.produtoId);
    assert.equal(linhaAzul.jaDevolvida, 1);
    assert.equal(linhaAzul.podeDevolver, linhaAzul.vendida - 1);
    const vend = await inj('GET', '/pdv/vendedores');
    assert.equal(vend.s, 200);
    assert.ok(vend.b.every((u: any) => Object.keys(u).sort().join() === 'id,nome'), 'só id e nome');

    // Vale paga parte da nova compra; o mesmo saldo não paga duas vezes.
    const comVale = await inj('POST', '/vendas', { filialId: filial.id, formaPagamento: 'OUTRO', itens: [{ produtoId: mAzul.produtoId, quantidade: 2 }],
      pagamentos: [{ forma: 'OUTRO', valor: 59.9, referencia: dev.b.vale.codigo }, { forma: 'DINHEIRO', valor: 59.9 }] });
    assert.equal(comVale.s, 201, JSON.stringify(comVale.b));
    const vale = await inj('GET', `/vales-troca/${dev.b.vale.codigo}`);
    assert.deepEqual([vale.b.saldo, vale.b.status], [0, 'USADO']);
    const deNovo = await inj('POST', '/vendas', { filialId: filial.id, formaPagamento: 'OUTRO', itens: [{ produtoId: mAzul.produtoId, quantidade: 1 }], pagamentos: [{ forma: 'OUTRO', valor: 59.9, referencia: dev.b.vale.codigo }] });
    assert.equal(deNovo.s, 409);

    // Comissão: a vendedora vendeu 119,80, devolveram 59,90 → 5% de 59,90.
    const mes = new Date().toISOString().slice(0, 7);
    const com = await inj('GET', `/relatorios/comissao?mes=${mes}`);
    const ana = com.b.vendedores.find((v: any) => v.vendedorId === vendedora.id);
    assert.equal(ana.totalVendido, 119.8);
    assert.equal(ana.devolucoes, 59.9);
    assert.equal(ana.comissao, 3);
  } finally {
    await prisma.valeTroca.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.devolucaoVenda.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.vendaPagamento.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.venda.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.financeiro.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produtoCodigoBarras.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id, gradePaiId: { not: null } } });
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.permissao.deleteMany({ where: { usuarioId: gerente.id } });
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
