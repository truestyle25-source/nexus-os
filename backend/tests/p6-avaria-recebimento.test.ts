/**
 * P6 — Avaria e recusa no recebimento de compra.
 *
 * "Recebida" é o que chegou fisicamente; avariada e recusada estão dentro dela.
 * Só o ACEITO (recebida − avariada − recusada) entra no estoque, no custo e na
 * conta a pagar. Avaria e recusa continuam pendentes no pedido: o fornecedor
 * repõe, ou "Concluir" encerra o saldo sem pagar o que não foi aceito.
 *
 * Roda só no Postgres de teste (localhost:5432/nexus_os_test), como compras-ficha.
 */
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { ErroDeNegocio } from '../src/lib/erros.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { produtosRoutes } from '../src/modules/produtos/produtos.routes.js';
import { produtoFichaRoutes } from '../src/modules/produtos/produto-ficha.routes.js';
import { fornecedorFichaRoutes } from '../src/modules/fornecedores/fornecedor-ficha.routes.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);

test('P6: avaria e recusa não entram no estoque nem na conta a pagar e ficam pendentes', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error: any, _req: any, reply: any) => {
    if (error?.name === 'ZodError') return reply.status(400).send({ error: 'Dados inválidos.', detalhes: error.issues });
    if (error instanceof ErroDeNegocio) return reply.status(error.status).send({ error: error.message });
    if (error?.statusCode >= 400 && error?.statusCode < 500) return reply.status(error.statusCode).send({ error: error.message });
    return reply.status(500).send({ error: 'Erro interno do servidor.', detalhe: String(error?.message).slice(0, 300) });
  });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [comprasRoutes, compraFichaRoutes, produtosRoutes, produtoFichaRoutes, fornecedorFichaRoutes]) await app.register(r);
  await app.ready();

  const empresa = await prisma.empresa.create({ data: { nome: `P6 ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
  const admin = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial.id, nome: 'admin', email: `p6-admin-${SUF}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: admin.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: admin.id, empresaId: empresa.id, email: admin.email, jti: `j-${admin.id}`, emitidoEmMs: Date.now() } as any)}` };
  const call = async (method: string, url: string, payload?: any) => {
    const r = await app.inject({ method: method as any, url, headers: H, payload });
    let body: any; try { body = r.json(); } catch { body = r.body; }
    return { s: r.statusCode, b: body };
  };

  try {
    const cat = (await call('GET', '/produtos/catalogos')).b;
    const un = cat.unidades.find((u: any) => u.simbolo === 'UN');
    const prod = await call('POST', '/produtos', { nome: `Bombom P6 ${SUF}`, sku: `P6${SUF}`, custo: 18.5, precoVenda: 30, unidade: 'UN', unidadeBaseId: un.id });
    assert.equal(prod.s, 200, JSON.stringify(prod.b).slice(0, 200));
    const produtoId = prod.b.id;
    const forn = await call('POST', '/api/v1/fornecedores/ficha', { tipoPessoa: 'JURIDICA', documento: generateRandomValidCnpj(), nome: `Fornecedor P6 ${SUF}`, cep: '01310100', cidade: 'São Paulo', uf: 'SP', contatos: [{ nome: 'Ana' }] });
    assert.equal(forn.s, 201, JSON.stringify(forn.b).slice(0, 200));

    // Pedido pronto para receber (o fluxo de aprovação já é coberto em compras-ficha).
    const novaCompra = async (quantidade: number) => {
      const r = await call('POST', '/api/v1/compras/ficha', { filialId: filial.id, fornecedorId: forn.b.fornecedor.id, condPagamento: '30', parcelas: 1, itens: [{ produtoId, quantidade, valorUnit: 18.5, unidadeCompra: 'UN' }] });
      assert.equal(r.s, 201, JSON.stringify(r.b).slice(0, 300));
      await prisma.compra.update({ where: { id: r.b.compra.id }, data: { status: 'PEDIDO' } });
      return { id: r.b.compra.id as string, item: r.b.itens[0].id as string };
    };
    const saldo = async () => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId: filial.id, produtoId } } }))?.quantidade ?? 0);
    const aPagar = async (compraId: string) => Math.round(Number((await prisma.financeiro.aggregate({ where: { compraId, tipo: 'DESPESA' }, _sum: { valor: true } }))._sum.valor ?? 0) * 100) / 100;
    const receber = (c: { id: string; item: string }, chave: string, q: { rec: number; av?: number; rc?: number }) =>
      call('POST', `/api/v1/compras/${c.id}/recebimentos`, { idempotencyKey: `p6-${SUF}-${chave}`, itens: [{ compraItemId: c.item, quantidadeRecebida: q.rec, quantidadeAvariada: q.av ?? 0, quantidadeRecusada: q.rc ?? 0 }] });

    // ── Caso da simulação: 200 pedidas, chegam 120 com 5 avariadas ───────────
    const A = await novaCompra(200);
    let r = await receber(A, 'a1', { rec: 120, av: 5 });
    assert.equal(r.s, 201, JSON.stringify(r.b).slice(0, 300));
    assert.equal(await saldo(), 115, 'entram só as 115 aceitas');
    assert.equal(await aPagar(A.id), 2127.5, '115 × 18,50 — a avaria não é paga');
    assert.equal(r.b.ficha.compra.status, 'PARCIAL');
    let item = r.b.ficha.itens.find((i: any) => i.id === A.item);
    assert.equal(item.quantidadePendente, 85, '80 que faltaram + 5 avariadas para repor');
    const rec1 = await prisma.compraRecebimento.findUnique({ where: { id: r.b.recebimentoId }, include: { itens: true } });
    assert.equal(Number(rec1!.valorRecebido), 2127.5);
    assert.equal(Number(rec1!.itens[0].quantidadeRecebida), 120, 'o que chegou fica registrado');
    assert.equal(Number(rec1!.itens[0].quantidadeAvariada), 5);
    assert.equal(Number(rec1!.itens[0].quantidadeBase), 115, 'base = o que entrou no estoque');
    const mov = await prisma.estoqueMovimentacao.findFirst({ where: { recebimentoId: r.b.recebimentoId } });
    assert.equal(Number(mov!.quantidade), 115);
    assert.equal(Number((await prisma.produto.findUnique({ where: { id: produtoId } }))!.custo), 18.5, 'custo pelo aceito');

    // Avaria + recusa maior que o recebido → 422, nada gravado
    r = await receber(A, 'a-ruim', { rec: 10, av: 6, rc: 5 });
    assert.equal(r.s, 422, JSON.stringify(r.b));
    assert.equal(await saldo(), 115);
    assert.equal(await prisma.compraRecebimento.count({ where: { compraId: A.id } }), 1);

    // Reposição: chegam as 85 restantes, todas boas → RECEBIDA, pago o pedido inteiro
    r = await receber(A, 'a2', { rec: 85 });
    assert.equal(r.s, 201, JSON.stringify(r.b).slice(0, 300));
    assert.equal(r.b.ficha.compra.status, 'RECEBIDA');
    assert.equal(await saldo(), 200);
    assert.equal(await aPagar(A.id), 3700, '200 × 18,50');

    // ── Recusa sem reposição: Concluir encerra o saldo sem pagar a recusa ────
    const B = await novaCompra(100);
    r = await receber(B, 'b1', { rec: 100, rc: 4 });
    assert.equal(r.s, 201);
    assert.equal(await saldo(), 296, '+96 aceitas');
    assert.equal(r.b.ficha.compra.status, 'PARCIAL', 'as 4 recusadas seguem pendentes');
    const conc = await call('POST', `/api/v1/compras/${B.id}/acao`, { acao: 'CONCLUIR' });
    assert.equal(conc.s, 200, JSON.stringify(conc.b).slice(0, 200));
    assert.equal(conc.b.compra.status, 'CONCLUIDA');
    assert.equal(await aPagar(B.id), 1776, '96 × 18,50');

    // ── Tudo avariado: registra, não mexe no estoque nem gera conta ─────────
    const C = await novaCompra(10);
    r = await receber(C, 'c1', { rec: 10, av: 10 });
    assert.equal(r.s, 201, JSON.stringify(r.b).slice(0, 300));
    assert.equal(await saldo(), 296);
    assert.equal(await aPagar(C.id), 0);
    item = r.b.ficha.itens.find((i: any) => i.id === C.item);
    assert.equal(item.quantidadePendente, 10);
    assert.equal(await prisma.estoqueMovimentacao.count({ where: { recebimentoId: r.b.recebimentoId } }), 0);
  } finally {
    await app.close();
  }
});
