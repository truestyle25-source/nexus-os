import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../src/lib/prisma.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../src/lib/erros.js';
import { ConcorrenciaEsgotada } from '../src/lib/retry-concorrencia.js';

// P2 — idempotência e vazamento de erros. O desfecho gravado na chave é a
// mesma resposta pública do tratador global; falha interna/passageira não
// congela a chave; chave antiga congelada com 5xx é reaberta sem devolver o
// corpo interno; valores acima das colunas são recusados antes do banco.

const DETALHE_INTERNO = /invocation|ConnectorError|\.ts:\d|\/home\/|node_modules|Transaction API|prisma/i;

test('P2: classificarErro separa recusa definitiva de falha interna e nunca expõe detalhe interno', () => {
  const zod = (() => { try { z.object({ a: z.number() }).parse({ a: 'x' }); } catch (e) { return e; } })();
  assert.deepEqual([classificarErro(zod).status, classificarErro(zod).tipo], [400, 'cliente']);
  assert.deepEqual(classificarErro(new ErroDeNegocio('Estoque insuficiente', 422)), { status: 422, tipo: 'cliente', corpo: { error: 'Estoque insuficiente' } });
  assert.equal(classificarErro(new ConcorrenciaEsgotada()).tipo, 'interno');
  assert.equal(classificarErro(new ConcorrenciaEsgotada()).status, 503);
  // Plano 7.1 — "não configurado" é 503 de aviso, não erro interno; a concorrência continua interna.
  assert.deepEqual(classificarErro(new FuncionalidadeNaoConfigurada('PIX indisponível')), { status: 503, tipo: 'indisponivel', corpo: { error: 'PIX indisponível' } });
  const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed on /home/x/a.ts:1', { code: 'P2002', clientVersion: '5.22.0' });
  assert.deepEqual(classificarErro(p2002), { status: 409, tipo: 'cliente', corpo: { error: 'Registro duplicado.' } });
  const p2028 = new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: '5.22.0' });
  const sobrecarga = classificarErro(p2028, 'ref-1');
  assert.equal(sobrecarga.status, 503);
  assert.equal(sobrecarga.tipo, 'sobrecarga');
  assert.equal(sobrecarga.headers?.['Retry-After'], '2');
  assert.doesNotMatch(JSON.stringify(sobrecarga.corpo), DETALHE_INTERNO);
  const desconhecido = new Prisma.PrismaClientUnknownRequestError('\nInvalid `tx.venda.create()` invocation in\n/home/user/app/src/x.ts:511:38 ConnectorError', { clientVersion: '5.22.0' });
  const interno = classificarErro(desconhecido, 'ref-2');
  assert.deepEqual(interno, { status: 500, tipo: 'interno', corpo: { error: 'Erro interno do servidor.', referencia: 'ref-2' } });
  assert.deepEqual(classificarErro(new Error('Mensagem para o usuário')), { status: 400, tipo: 'cliente', corpo: { error: 'Mensagem para o usuário' } });
  assert.equal(classificarErro(new TypeError('x is undefined')).status, 500, 'erro de programação não vira 400');
  assert.deepEqual(classificarErro(Object.assign(new Error('Body inválido'), { statusCode: 415 })).status, 415);
});

test('P2: chave congelada com 5xx é reaberta, recusa 4xx tem replay fiel e valores acima das colunas são recusados', {
  skip: process.env.RUN_PDV_DB_TEST !== '1',
}, async () => {
  const usuarios = await prisma.usuario.findMany({ where: { status: 'ATIVO' }, select: { id: true, empresaId: true, email: true } });
  let usuario: (typeof usuarios)[number] | undefined;
  for (const candidato of usuarios) {
    const perms = await prisma.permissao.findMany({ where: { usuarioId: candidato.id, permitido: true, modulo: { in: ['vendas', 'pdv'] }, acao: { in: ['criar', 'visualizar'] } }, select: { modulo: true, acao: true } });
    const podeCriar = perms.some((p) => p.acao === 'criar');
    const podeConsultar = perms.some((p) => p.acao === 'visualizar') || podeCriar;
    const filiais = await prisma.filial.count({ where: { empresaId: candidato.empresaId, status: 'ATIVO' } });
    if (podeCriar && podeConsultar && filiais > 0) { usuario = candidato; break; }
  }
  assert.ok(usuario, 'PostgreSQL precisa conter um usuário ativo com vendas/pdv:criar e uma filial ativa.');
  const filial = await prisma.filial.findFirst({ where: { empresaId: usuario.empresaId, status: 'ATIVO' }, select: { id: true } });
  assert.ok(filial);

  const app = Fastify();
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'secret' });
  await app.register(registerAuthentication);
  // Mesmo tratador do servidor real (registrado ANTES das rotas, como no server.ts).
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    for (const [k, v] of Object.entries(r.headers ?? {})) reply.header(k, v);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(vendasRoutes);
  await app.ready();
  const token = app.jwt.sign({ id: usuario.id, empresaId: usuario.empresaId, email: usuario.email }, { expiresIn: '1h' });
  const headers = (key: string) => ({ authorization: `Bearer ${token}`, 'x-idempotency-key': key });

  const runId = randomUUID();
  const prefixo = `p2-idem-${runId}`;
  const produtoId = randomUUID();
  const produtoCaroId = randomUUID();
  const vendaIds: string[] = [];

  try {
    await prisma.produto.create({ data: { id: produtoId, empresaId: usuario.empresaId, nome: `P2-IDEM-${runId}`, sku: `P2-IDEM-${runId}`, custo: 1, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
    await prisma.estoque.upsert({
      where: { filialId_produtoId: { filialId: filial.id, produtoId } },
      update: { quantidade: 5, valorTotal: 5 },
      create: { empresaId: usuario.empresaId, filialId: filial.id, produtoId, quantidade: 5, valorTotal: 5 },
    });
    await prisma.produto.create({ data: { id: produtoCaroId, empresaId: usuario.empresaId, nome: `P2-CARO-${runId}`, sku: `P2-CARO-${runId}`, custo: 1, precoVenda: 1000, unidade: 'UN', status: 'ATIVO', controlaEstoque: false } });
    const corpo = (quantidade: number, id = produtoId) => ({ filialId: filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: id, quantidade, desconto: 0 }] });

    // 1) Chave antiga congelada (REJEITADA/500 com o texto interno do Prisma, como gravavam as versões anteriores).
    const chaveLegada = `${prefixo}-legada`;
    await prisma.idempotencyKey.create({
      data: {
        key: chaveLegada, empresaId: usuario.empresaId, filialId: filial.id, operadorId: usuario.id, status: 'REJEITADA', responseStatus: 500,
        responseBody: { error: '\nInvalid `tx.venda.create()` invocation in\n/home/user/nexus-os/backend/src/modules/vendas/vendas.routes.ts:511:38 ConnectorError' },
      },
    });
    const consultaLegada = await app.inject({ method: 'GET', url: `/vendas/idempotencia/${chaveLegada}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(consultaLegada.statusCode, 200);
    assert.equal(consultaLegada.json().status, 'PROCESSANDO', 'o PDV não pode desistir de uma venda que nunca foi gravada');
    // Dois reenvios simultâneos da chave legada: no máximo UMA venda.
    const [ra, rb] = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', url: '/vendas', headers: headers(chaveLegada), payload: corpo(1) })));
    for (const r of [ra, rb]) assert.doesNotMatch(r.body, DETALHE_INTERNO, 'o corpo interno gravado nunca é devolvido');
    assert.ok([ra.statusCode, rb.statusCode].includes(201), `uma das duas conclui a venda: ${ra.statusCode}/${rb.statusCode}`);
    assert.ok([ra.statusCode, rb.statusCode].every((s) => s === 201 || s === 409), `a outra só pode ser 201 (replay) ou 409 (em processamento): ${ra.statusCode}/${rb.statusCode}`);
    const vendasLegada = await prisma.venda.findMany({ where: { empresaId: usuario.empresaId, idempotencyKey: chaveLegada }, select: { id: true } });
    assert.equal(vendasLegada.length, 1, 'exatamente uma venda para a chave');
    vendaIds.push(...vendasLegada.map((v) => v.id));
    const reenvio = await app.inject({ method: 'POST', url: '/vendas', headers: headers(chaveLegada), payload: corpo(1) });
    assert.equal(reenvio.statusCode, 201);
    assert.equal(reenvio.json().venda.id, vendasLegada[0].id, 'replay devolve a mesma venda');
    const chaveDepois = await prisma.idempotencyKey.findFirstOrThrow({ where: { empresaId: usuario.empresaId, key: chaveLegada } });
    assert.equal(chaveDepois.status, 'CONFIRMADA');

    // 2) Recusa definitiva (422) tem replay fiel: mesmo status e mesma mensagem.
    const chave422 = `${prefixo}-422`;
    const r1 = await app.inject({ method: 'POST', url: '/vendas', headers: headers(chave422), payload: corpo(50) });
    const r2 = await app.inject({ method: 'POST', url: '/vendas', headers: headers(chave422), payload: corpo(50) });
    assert.equal(r1.statusCode, 422);
    assert.equal(r2.statusCode, 422);
    assert.deepEqual(r2.json(), r1.json());
    const k422 = await prisma.idempotencyKey.findFirstOrThrow({ where: { empresaId: usuario.empresaId, key: chave422 } });
    assert.equal(k422.status, 'REJEITADA');
    assert.equal(k422.responseStatus, 422);

    // 3) Valores acima das colunas: recusados antes do banco, sem 500.
    const grande = await app.inject({ method: 'POST', url: '/vendas', headers: headers(`${prefixo}-qtd`), payload: corpo(1_000_000_000, produtoCaroId) });
    assert.equal(grande.statusCode, 400, grande.body);
    const totalAlto = await app.inject({ method: 'POST', url: '/vendas', headers: headers(`${prefixo}-total`), payload: corpo(99_999_999, produtoCaroId) });
    assert.equal(totalAlto.statusCode, 422, totalAlto.body);
    assert.doesNotMatch(totalAlto.body, DETALHE_INTERNO);

    // 4) Nenhuma chave deste teste ficou REJEITADA com 5xx.
    assert.equal(await prisma.idempotencyKey.count({ where: { empresaId: usuario.empresaId, key: { startsWith: prefixo }, status: 'REJEITADA', responseStatus: { gte: 500 } } }), 0);
  } finally {
    if (vendaIds.length) {
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: vendaIds } } });
      await prisma.financeiro.deleteMany({ where: { vendaId: { in: vendaIds } } });
      await prisma.auditoria.deleteMany({ where: { entidade: 'Venda', entidadeId: { in: vendaIds } } });
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: vendaIds } } });
    }
    await prisma.idempotencyKey.deleteMany({ where: { empresaId: usuario.empresaId, key: { startsWith: prefixo } } });
    if (vendaIds.length) await prisma.venda.deleteMany({ where: { id: { in: vendaIds } } });
    await prisma.estoqueMovimentacao.deleteMany({ where: { produtoId: { in: [produtoId, produtoCaroId] } } });
    await prisma.estoque.deleteMany({ where: { produtoId: { in: [produtoId, produtoCaroId] } } });
    await prisma.produto.deleteMany({ where: { empresaId: usuario.empresaId, id: { in: [produtoId, produtoCaroId] } } });
    await app.close();
  }
});
