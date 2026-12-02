import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { estoqueRoutes } from '../src/modules/estoque/estoque.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Fase 4 · 7.4 — transferência entre filiais em 2 passos: enviada (sai da origem, em trânsito)
// e recebida pelo destino com conferência; ou cancelada (volta para a origem).
test('F4 7.4: transferência enviada → recebida, divergência, cancelamento, escopo e concorrência', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(estoqueRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F474 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F474 outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const fA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F474 A ${sufixo}` } });
  const fB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F474 B ${sufixo}` } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `F474 Produto ${sufixo}`, sku: `F474-${sufixo}`, custo: 2, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: fA.id, produtoId: produto.id, quantidade: 100, valorTotal: 200 } });
  const perms = { create: [['estoque', 'visualizar'], ['estoque', 'criar']].map(([modulo, acao]) => ({ modulo, acao, permitido: true })) };
  const criar = (nome: string, empresaId: string, filialId: string | null) => prisma.usuario.create({
    data: { empresaId, filialId, nome, email: `f474-${nome}-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)', permissoes: perms },
  });
  const opA = await criar('opA', empresa.id, fA.id);
  const opB = await criar('opB', empresa.id, fB.id);
  const estranho = await criar('estranho', outra.id, null);
  const req = (u: { id: string; email: string; empresaId: string }, method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` }, ...(payload ? { payload: payload as any } : {}) });
  const saldo = async (filialId: string) => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId, produtoId: produto.id } } }))?.quantidade ?? 0);
  const enviar = (qtd: number) => req(opA, 'POST', '/estoque/transferir', { produtoId: produto.id, filialOrigemId: fA.id, filialDestinoId: fB.id, quantidade: qtd });

  try {
    // 1. Enviar: sai da origem, não entra no destino.
    const e1 = await enviar(10);
    assert.equal(e1.statusCode, 200, e1.body);
    assert.equal(e1.json().status, 'ENVIADA');
    assert.equal(await saldo(fA.id), 90);
    assert.equal(await saldo(fB.id), 0, 'em trânsito não aparece no destino');
    const t1 = e1.json().transferencia.id;

    // 2. Lista: os dois lados veem; só o destino pode receber, só a origem pode cancelar.
    const listaB = (await req(opB, 'GET', '/estoque/transferencias?status=ENVIADA')).json().transferencias;
    const itemB = listaB.find((t: any) => t.id === t1);
    assert.ok(itemB, 'destino vê a transferência em trânsito');
    assert.equal(itemB.podeReceber, true);
    assert.equal(itemB.podeCancelar, false);
    assert.equal(itemB.quantidade, 10);
    assert.equal(itemB.produto.nome, produto.nome);
    const itemA = (await req(opA, 'GET', '/estoque/transferencias')).json().transferencias.find((t: any) => t.id === t1);
    assert.equal(itemA.podeReceber, false);
    assert.equal(itemA.podeCancelar, true);

    // 3. Só quem é do destino recebe; outra empresa não acha.
    assert.equal((await req(opA, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 10 })).statusCode, 403);
    assert.equal((await req(estranho, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 10 })).statusCode, 404);
    assert.equal((await req(estranho, 'GET', '/estoque/transferencias')).json().transferencias.length, 0);

    // 4. Divergência sem observação é recusada; com observação entra só o que chegou.
    assert.equal((await req(opB, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 8 })).statusCode, 400);
    assert.equal((await req(opB, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 11, observacao: 'x' })).statusCode, 400, 'não recebe mais do que foi enviado');
    const r1 = await req(opB, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 8, observacao: '2 caixas amassadas' });
    assert.equal(r1.statusCode, 200, r1.body);
    assert.equal(r1.json().divergencia, 2);
    assert.equal(await saldo(fB.id), 8);
    assert.equal(await saldo(fA.id), 90, 'a origem não muda no recebimento');
    const salva = await prisma.transferenciaEstoque.findUniqueOrThrow({ where: { id: t1 } });
    assert.equal(salva.status, 'RECEBIDA');
    assert.equal(Number(salva.quantidadeRecebida), 8);
    assert.equal(salva.recebidoPorId, opB.id);
    const linhas = await prisma.estoqueMovimentacao.findMany({ where: { documento: salva.documento } });
    assert.deepEqual(linhas.map((l) => Number(l.quantidade)).sort((a, b) => a - b), [-10, 8]);
    assert.equal((await req(opB, 'POST', `/estoque/transferencias/${t1}/receber`, { quantidadeRecebida: 8, observacao: 'de novo' })).statusCode, 409, 'não recebe duas vezes');
    assert.equal((await req(opA, 'POST', `/estoque/transferencias/${t1}/cancelar`, {})).statusCode, 409, 'recebida não cancela');

    // 5. Cancelar: só a origem, e a quantidade volta.
    const t2 = (await enviar(5)).json().transferencia.id;
    assert.equal(await saldo(fA.id), 85);
    assert.equal((await req(opB, 'POST', `/estoque/transferencias/${t2}/cancelar`, {})).statusCode, 403);
    const c2 = await req(opA, 'POST', `/estoque/transferencias/${t2}/cancelar`, { motivo: 'pedido errado' });
    assert.equal(c2.statusCode, 200, c2.body);
    assert.equal(await saldo(fA.id), 90);
    assert.equal(await saldo(fB.id), 8);
    assert.equal((await req(opB, 'POST', `/estoque/transferencias/${t2}/receber`, { quantidadeRecebida: 5 })).statusCode, 409, 'cancelada não recebe');

    // 6. Duas confirmações ao mesmo tempo: só uma entra no estoque.
    const t3 = (await enviar(7)).json().transferencia.id;
    const [x, y] = await Promise.all([
      req(opB, 'POST', `/estoque/transferencias/${t3}/receber`, { quantidadeRecebida: 7 }),
      req(opB, 'POST', `/estoque/transferencias/${t3}/receber`, { quantidadeRecebida: 7 }),
    ]);
    assert.deepEqual([x.statusCode, y.statusCode].sort(), [200, 409]);
    assert.equal(await saldo(fB.id), 15);
    assert.equal(await saldo(fA.id), 83);
  } finally {
    await prisma.transferenciaEstoque.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: { in: [empresa.id, outra.id] } } } }).catch(() => {});
    await app.close();
  }
});
