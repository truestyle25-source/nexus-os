/**
 * D-01 (Master Stress Lab): em empresa nova, a compra de um produto vendido por KG falhava com
 * "Unidade de origem UN não encontrada nesta empresa": a rota assumia UN quando a tela não manda
 * a unidade de compra, e a tabela de unidades nasce vazia.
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
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('D-01: compra por quilo em empresa nova', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(comprasRoutes);
  await app.ready();
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `D01 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresaId = empresa.id;
  try {
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const u = await prisma.usuario.create({ data: { empresaId, nome: 'Dono', email: `d01-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const inj = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId, email: u.email })}` }, payload });
    const filial = await prisma.filial.create({ data: { empresaId, nome: 'Matriz' } });
    const forn = await prisma.fornecedor.create({ data: { empresaId, nome: 'Hortifruti Teste', cnpj: generateRandomValidCnpj() } as any });
    const tomate = await prisma.produto.create({ data: { empresaId, nome: 'Tomate', sku: `TOM-${suf}`, precoVenda: 9.9, custo: 5, unidade: 'KG', status: 'ATIVO' } });
    const lata = await prisma.produto.create({ data: { empresaId, nome: 'Molho lata', sku: `MOL-${suf}`, precoVenda: 4, custo: 2, status: 'ATIVO' } });
    assert.equal(await prisma.unidade.count({ where: { empresaId } }), 0, 'empresa nova: nenhuma unidade cadastrada');

    // Como a tela manda: sem unidade de compra.
    const c = await inj('POST', '/compras', { filialId: filial.id, fornecedorId: forn.id, itens: [{ produtoId: tomate.id, quantidade: 12.5, valorUnit: 5 }, { produtoId: lata.id, quantidade: 24, valorUnit: 2 }] });
    assert.ok([200, 201].includes(c.statusCode), c.body);
    const itens = await prisma.compraItem.findMany({ where: { compra: { empresaId } }, include: { produto: { select: { nome: true } } } });
    const t = itens.find((i) => i.produto.nome === 'Tomate')!;
    assert.equal(t.unidadeCompra, 'KG', 'compra na unidade do produto, não em UN');
    assert.equal(Number(t.quantidadeBase), 12.5);
    assert.equal(Number(t.fatorAplicado), 1);
    assert.equal(itens.find((i) => i.produto.nome === 'Molho lata')!.unidadeCompra, 'UN');

    // Gramas de um produto em KG: converte pelo catálogo padrão, criado sozinho (500 g = 0,5 kg).
    const g = await inj('POST', '/compras', { filialId: filial.id, fornecedorId: forn.id, itens: [{ produtoId: tomate.id, quantidade: 500, valorUnit: 0.01, unidadeCompra: 'g' }] });
    assert.ok([200, 201].includes(g.statusCode), g.body);
    assert.ok(await prisma.unidade.count({ where: { empresaId } }) > 0, 'catálogo padrão criado quando precisou');
    const ig = await prisma.compraItem.findFirst({ where: { compraId: g.json().id ?? g.json().compra?.id } });
    if (ig) assert.equal(Number(ig.quantidadeBase), 0.5);

    // UN não é KG: sem fator cadastrado, recusa com mensagem que diz o que fazer.
    const un = await inj('POST', '/compras', { filialId: filial.id, fornecedorId: forn.id, itens: [{ produtoId: tomate.id, quantidade: 3, valorUnit: 10, unidadeCompra: 'UN' }] });
    assert.equal(un.statusCode, 400, un.body);
    assert.match(un.body, /fator|quanto/i);
  } finally {
    await app.close();
    for (const del of [
      () => prisma.compraItem.deleteMany({ where: { compra: { empresaId } } }), () => prisma.financeiro.deleteMany({ where: { empresaId } }), () => prisma.compra.deleteMany({ where: { empresaId } }),
      () => prisma.fatorConversao.deleteMany({ where: { empresaId } }), () => prisma.produto.deleteMany({ where: { empresaId } }),
      () => prisma.unidade.deleteMany({ where: { empresaId } }), () => prisma.dimensao.deleteMany({ where: { empresaId } }), () => prisma.tipoProduto.deleteMany({ where: { empresaId } }),
      () => prisma.fornecedor.deleteMany({ where: { empresaId } }), () => prisma.filial.deleteMany({ where: { empresaId } }),
      () => prisma.auditoria.deleteMany({ where: { empresaId } }),
      () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
      () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
    ]) await del().catch(() => undefined);
  }
});
