import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comRetryDeConcorrencia, ConcorrenciaEsgotada, ehFalhaDeConcorrencia } from '../src/lib/retry-concorrencia.js';

// P1 (deadlock no PDV) — vendas simultâneas da mesma filial com os mesmos
// produtos em ORDEM INVERTIDA. Antes da correção, cada venda travava as linhas
// de Estoque na ordem do carrinho e o PostgreSQL abortava uma delas (40P01),
// devolvendo 500. Agora as linhas são travadas numa ordem fixa.

test('P1: retry de concorrência reconhece 40P01/40001 e não repete outros erros', async () => {
  assert.equal(ehFalhaDeConcorrencia({ code: 'P2034' }), true);
  assert.equal(ehFalhaDeConcorrencia({ meta: { code: '40P01' } }), true);
  assert.equal(ehFalhaDeConcorrencia({ message: 'ConnectorError ... code: "40P01", message: "deadlock detected"' }), true);
  assert.equal(ehFalhaDeConcorrencia({ message: 'could not serialize access due to concurrent update' }), true);
  assert.equal(ehFalhaDeConcorrencia({ message: 'Estoque insuficiente' }), false);
  assert.equal(ehFalhaDeConcorrencia(null), false);

  let chamadas = 0;
  const ok = await comRetryDeConcorrencia(async () => {
    chamadas += 1;
    if (chamadas < 3) throw Object.assign(new Error('deadlock detected'), { meta: { code: '40P01' } });
    return 'feito';
  }, { esperaBaseMs: 1 });
  assert.equal(ok, 'feito');
  assert.equal(chamadas, 3);

  chamadas = 0;
  await assert.rejects(
    comRetryDeConcorrencia(async () => { chamadas += 1; throw new Error('deadlock detected'); }, { esperaBaseMs: 1 }),
    (e: unknown) => e instanceof ConcorrenciaEsgotada && (e as ConcorrenciaEsgotada).status === 503 && !/deadlock|prisma|\.ts/i.test((e as Error).message),
  );
  assert.equal(chamadas, 4, '1 tentativa original + 3 novas tentativas');

  chamadas = 0;
  await assert.rejects(comRetryDeConcorrencia(async () => { chamadas += 1; throw new Error('regra de negócio'); }, { esperaBaseMs: 1 }), /regra de negócio/);
  assert.equal(chamadas, 1, 'erro que não é de concorrência não é repetido');
});

test('P1: vendas simultâneas com itens em ordem invertida não geram deadlock nem 500', {
  skip: process.env.RUN_PDV_DB_TEST !== '1',
}, async () => {
  const usuarios = await prisma.usuario.findMany({ where: { status: 'ATIVO' }, select: { id: true, empresaId: true, email: true } });
  let usuario: (typeof usuarios)[number] | undefined;
  for (const candidato of usuarios) {
    const perms = await prisma.permissao.findMany({ where: { usuarioId: candidato.id, permitido: true, modulo: { in: ['vendas', 'pdv'] }, acao: 'criar' }, select: { id: true } });
    const filiais = await prisma.filial.count({ where: { empresaId: candidato.empresaId, status: 'ATIVO' } });
    if (perms.length && filiais > 0) { usuario = candidato; break; }
  }
  assert.ok(usuario, 'PostgreSQL precisa conter um usuário ativo com vendas/pdv:criar e uma filial ativa.');
  const filial = await prisma.filial.findFirst({ where: { empresaId: usuario.empresaId, status: 'ATIVO' }, select: { id: true } });
  assert.ok(filial);

  const app = Fastify();
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'secret' });
  await app.register(registerAuthentication);
  await app.register(vendasRoutes);
  await app.ready();
  const token = app.jwt.sign({ id: usuario.id, empresaId: usuario.empresaId, email: usuario.email }, { expiresIn: '1h' });

  const runId = randomUUID();
  const custo = 2.5;
  const saldoInicial = 1000;
  const produtoIds = Array.from({ length: 6 }, () => randomUUID());
  const VENDAS = 40;
  const vendaIds: string[] = [];

  try {
    for (const [i, id] of produtoIds.entries()) {
      await prisma.produto.create({ data: { id, empresaId: usuario.empresaId, nome: `P1-DEADLOCK-${i}-${runId}`, sku: `P1-DL-${i}-${runId}`, custo, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
      await prisma.estoque.upsert({
        where: { filialId_produtoId: { filialId: filial.id, produtoId: id } },
        update: { quantidade: saldoInicial, valorTotal: saldoInicial * custo },
        create: { empresaId: usuario.empresaId, filialId: filial.id, produtoId: id, quantidade: saldoInicial, valorTotal: saldoInicial * custo },
      });
    }
    const crescente = [...produtoIds];
    const decrescente = [...produtoIds].reverse();
    const respostas = await Promise.all(Array.from({ length: VENDAS }, (_, i) => app.inject({
      method: 'POST', url: '/vendas',
      headers: { authorization: `Bearer ${token}`, 'x-idempotency-key': `p1-deadlock-${runId}-${i}` },
      payload: { filialId: filial.id, formaPagamento: 'DINHEIRO', itens: (i % 2 ? decrescente : crescente).map((produtoId) => ({ produtoId, quantidade: 1, desconto: 0 })) },
    })));
    const status = respostas.map((r) => r.statusCode);
    assert.ok(status.every((s) => s === 201), `Todas as vendas devem ser aceitas. Status: ${status.join(',')}`);
    for (const r of respostas) vendaIds.push(r.json().venda.id);

    for (const produtoId of produtoIds) {
      const estoque = await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: filial.id, produtoId } } });
      assert.equal(Number(estoque.quantidade), saldoInicial - VENDAS, 'saldo final = inicial − vendas');
      assert.ok(Math.abs(Number(estoque.valorTotal) - Number(estoque.quantidade) * custo) < 0.01, 'valorTotal = quantidade × custo');
      const movs = await prisma.estoqueMovimentacao.findMany({ where: { produtoId, filialId: filial.id, tipo: 'VENDA' }, select: { saldoAnterior: true, saldoPosterior: true, quantidade: true } });
      assert.equal(movs.length, VENDAS, 'uma baixa por venda');
      // Cadeia de saldos sem quebra: os saldos anteriores são exatamente
      // saldoInicial, saldoInicial−1, …, e cada posterior = anterior − 1.
      const anteriores = movs.map((m) => Number(m.saldoAnterior)).sort((a, b) => b - a);
      assert.deepEqual(anteriores, Array.from({ length: VENDAS }, (_, k) => saldoInicial - k), 'saldoAnterior sem repetição nem salto');
      assert.ok(movs.every((m) => Number(m.saldoPosterior) === Number(m.saldoAnterior) + Number(m.quantidade)), 'saldoPosterior = saldoAnterior + delta');
    }
  } finally {
    if (vendaIds.length) {
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: vendaIds } } });
      await prisma.financeiro.deleteMany({ where: { vendaId: { in: vendaIds } } });
      await prisma.auditoria.deleteMany({ where: { entidade: 'Venda', entidadeId: { in: vendaIds } } });
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: vendaIds } } });
      await prisma.venda.deleteMany({ where: { id: { in: vendaIds } } });
    }
    await prisma.idempotencyKey.deleteMany({ where: { empresaId: usuario.empresaId, key: { startsWith: `p1-deadlock-${runId}` } } });
    await prisma.estoqueMovimentacao.deleteMany({ where: { produtoId: { in: produtoIds } } });
    await prisma.estoque.deleteMany({ where: { produtoId: { in: produtoIds } } });
    await prisma.produto.deleteMany({ where: { empresaId: usuario.empresaId, id: { in: produtoIds } } });
    await app.close();
  }
});
