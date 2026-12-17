import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { compraXmlRoutes } from '../src/modules/compras/compra-xml.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Fase 4 (F4-01) — Compras seguem o isolamento por filial de PDV, vendas e estoque:
// quem tem filial definida (e não tem compras:administrar) vê e opera só os pedidos da sua filial.
// Antes, o comprador da filial A listava, abria (ficha/PDF) e criava pedidos da filial B.

test('F4-01: comprador limitado à filial não vê nem opera pedidos de compra de outra filial', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(comprasRoutes);
  await app.register(compraFichaRoutes);
  await app.register(compraXmlRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F4 Compras ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const fA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F4 A ${sufixo}` } });
  const fB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F4 B ${sufixo}` } });
  const fornecedor = await prisma.fornecedor.create({ data: { empresaId: empresa.id, nome: `F4 Fornecedor ${sufixo}` } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `F4 Produto ${sufixo}`, sku: `F4-${sufixo}`, custo: 1, precoVenda: 2, unidade: 'UN', status: 'ATIVO' } });
  const perms = (lista: Array<[string, string]>) => ({ create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) });
  const comprador: Array<[string, string]> = [['compras', 'visualizar'], ['compras', 'criar'], ['compras', 'editar'], ['fornecedores', 'visualizar']];
  const criar = (nome: string, filialId: string | null, lista: Array<[string, string]>) => prisma.usuario.create({
    data: { empresaId: empresa.id, filialId, nome, email: `f4-${nome}-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)', permissoes: perms(lista) },
  });
  const compradorA = await criar('compradorA', fA.id, comprador);
  const livre = await criar('livre', null, comprador);
  const gestor = await criar('gestor', fA.id, [...comprador, ['compras', 'administrar']]);
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const req = (u: { id: string; email: string }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H(u), 'x-idempotency-key': randomUUID() }, ...(payload ? { payload: payload as any } : {}) });
  const ficha = (filialId: string) => ({ filialId, fornecedorId: fornecedor.id, itens: [{ produtoId: produto.id, quantidade: 2, valorUnit: 1 }] });

  try {
    // pedido da filial B, feito por quem enxerga todas
    const pB = await req(livre, 'POST', '/api/v1/compras/ficha', ficha(fB.id));
    assert.equal(pB.statusCode, 201, pB.body);
    const idB = pB.json().compra.id as string;

    // ---- comprador da filial A: criar só na própria filial
    assert.equal((await req(compradorA, 'POST', '/api/v1/compras/ficha', ficha(fB.id))).statusCode, 403);
    assert.equal((await req(compradorA, 'POST', '/compras', { ...ficha(fB.id), condPagamento: '30 dias' })).statusCode, 403);
    const pA = await req(compradorA, 'POST', '/api/v1/compras/ficha', ficha(fA.id));
    assert.equal(pA.statusCode, 201, pA.body);
    const idA = pA.json().compra.id as string;

    // ---- listas: só a própria filial; pedir a outra é 403
    const lista = await req(compradorA, 'GET', '/api/v1/compras');
    assert.equal(lista.statusCode, 200);
    assert.deepEqual(lista.json().map((c: any) => c.id), [idA]);
    assert.equal((await req(compradorA, 'GET', `/api/v1/compras?filialId=${fB.id}`)).statusCode, 403);
    const antiga = await req(compradorA, 'GET', '/compras');
    assert.deepEqual(antiga.json().compras.map((c: any) => c.id), [idA]);
    assert.equal((await req(compradorA, 'GET', `/compras?filialId=${fB.id}`)).statusCode, 403);
    for (const url of ['/api/v1/compras/recebimentos', '/api/v1/compras/notas-fiscais', '/api/v1/compras/historico', `/fornecedores/${fornecedor.id}`]) {
      const r = await req(compradorA, 'GET', url);
      assert.equal(r.statusCode, 200, `${url}: ${r.body}`);
      assert.ok(!r.body.includes(idB), `${url} não pode trazer o pedido da filial B`);
    }
    const painel = await req(compradorA, 'GET', '/api/v1/compras/painel');
    assert.deepEqual(painel.json().filiais.map((f: any) => f.id), [fA.id]);
    assert.equal(painel.json().indicadores.total, 1);

    // ---- pedido da filial B pelo id: como se não existisse
    for (const [m, url, corpo] of [
      ['GET', `/api/v1/compras/${idB}/ficha`], ['GET', `/api/v1/compras/${idB}/pdf`], ['GET', `/api/v1/compras/${idB}/envio/previa`],
      ['GET', `/api/v1/compras/historico?compraId=${idB}`], ['GET', `/compras/${idB}`],
      ['PUT', `/api/v1/compras/${idB}/ficha`, { observacoesFornecedor: 'x' }], ['POST', `/api/v1/compras/${idB}/duplicar`, {}],
      ['POST', `/api/v1/compras/${idB}/acao`, { acao: 'APROVAR' }], ['POST', `/api/v1/compras/${idB}/notas-fiscais`, { numero: '1' }],
      ['POST', `/compras/${idB}/cancelar`, { motivo: 'teste' }], ['POST', `/compras/${idB}/receber`, {}], ['PUT', `/compras/${idB}`, { condPagamento: 'x' }],
    ] as Array<['GET' | 'POST' | 'PUT', string, unknown?]>) {
      const r = await req(compradorA, m, url, corpo);
      assert.equal(r.statusCode, 404, `${m} ${url} deveria ser 404: ${r.statusCode} ${r.body.slice(0, 160)}`);
    }
    // e mover o próprio pedido para a filial B também não pode
    assert.equal((await req(compradorA, 'PUT', `/api/v1/compras/${idA}/ficha`, { filialId: fB.id })).statusCode, 403);
    const pedidoB = await prisma.compra.findUniqueOrThrow({ where: { id: idB } });
    assert.equal(pedidoB.status, 'RASCUNHO', 'o pedido da filial B não mudou');
    assert.equal(await prisma.compra.count({ where: { empresaId: empresa.id, filialId: fB.id } }), 1, 'nenhum pedido novo na filial B pelo comprador da A');

    // ---- quem não tem filial e quem tem compras:administrar continuam vendo tudo
    for (const u of [livre, gestor]) {
      const r = await req(u, 'GET', '/api/v1/compras');
      assert.deepEqual(new Set(r.json().map((c: any) => c.id)), new Set([idA, idB]));
      assert.equal((await req(u, 'GET', `/api/v1/compras/${idB}/ficha`)).statusCode, 200);
    }
    assert.equal((await req(gestor, 'POST', '/api/v1/compras/ficha', ficha(fB.id))).statusCode, 201);
  } finally {
    const where = { empresaId: empresa.id };
    for (const apagar of [
      () => prisma.auditoria.deleteMany({ where }),
      () => prisma.idempotencyKey.deleteMany({ where }),
      () => prisma.compraItem.deleteMany({ where: { compra: where } }),
      () => prisma.compra.deleteMany({ where }),
      () => prisma.fornecedorProduto.deleteMany({ where: { fornecedor: where } }),
      () => prisma.fornecedor.deleteMany({ where }),
      () => prisma.produto.deleteMany({ where }),
      () => prisma.permissao.deleteMany({ where: { usuario: where } }),
      () => prisma.usuario.deleteMany({ where }),
      () => prisma.filial.deleteMany({ where }),
      () => prisma.empresa.deleteMany({ where: { id: empresa.id } }),
    ]) {
      await apagar().catch(() => undefined);
    }
    await app.close();
  }
});
