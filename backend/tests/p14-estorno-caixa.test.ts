import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { resumoDoCaixa } from '../src/modules/pdv/pdv.service.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';

// P14 — A devolução em dinheiro do cancelamento é ESTORNO, não SANGRIA.

const caixaBase = { id: 'c', fundoTroco: 100, saldo: 0, abertoEm: new Date() };

test('P14: resumo do caixa separa sangria manual, estorno novo e estorno antigo', () => {
  const r = resumoDoCaixa(caixaBase, [{ formaPagamento: 'DINHEIRO', total: 50, status: 'CANCELADA' }], [
    { tipo: 'SANGRIA', valor: 30, origem: 'MANUAL' },
    { tipo: 'SANGRIA', valor: 7 }, // registro antigo sem origem = manual
    { tipo: 'ESTORNO', valor: 20, origem: 'AUTOMATICO' },
    { tipo: 'SANGRIA', valor: 15, origem: 'AUTOMATICO' }, // estorno gravado antes do P14
    { tipo: 'SUPRIMENTO', valor: 10, origem: 'MANUAL' },
  ]);
  assert.equal(r.sangrias, 37);
  assert.equal(r.estornos, 35);
  assert.equal(r.dinheiroEsperado, 100 + 10 + 50 - 37 - 35);
});

test('P14: cancelar venda em dinheiro grava ESTORNO no caixa, e o fechamento não muda', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(pdvRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P14 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P14 F1' } });
  const permissoes = { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) };
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente P14', email: `p14-${sufixo}@teste.local`, senhaHash: 'x', permissoes } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `P14 ${sufixo}`, sku: `P14-${sufixo}`, custo: 4, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, quantidade: 10, valorTotal: 40 } });
  const h = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown, extra: Record<string, string> = {}) => app.inject({ method, url, headers: { ...h, ...extra }, payload });

  try {
    const abertura = await req('POST', '/pdv/caixa/abrir', { filialId: filial.id, fundoTroco: 50 });
    assert.equal(abertura.statusCode, 200, abertura.body);
    const caixaId = abertura.json().id as string;
    const venda = await req('POST', '/vendas', {
      filialId: filial.id, caixaId, formaPagamento: 'DINHEIRO',
      itens: [{ produtoId: produto.id, quantidade: 3, desconto: 0 }],
      pagamentos: [{ forma: 'DINHEIRO', valor: 30 }],
    }, { 'x-idempotency-key': `p14-${sufixo}` });
    assert.equal(venda.statusCode, 201, venda.body);
    const vendaId = venda.json().venda.id as string;

    const cancel = await req('POST', `/vendas/${vendaId}/cancelar`, { motivo: 'Cliente desistiu da compra' });
    assert.equal(cancel.statusCode, 200, cancel.body);

    const movs = await prisma.movimentacaoCaixa.findMany({ where: { caixaId, vendaId } });
    assert.equal(movs.length, 1);
    assert.equal(movs[0].tipo, 'ESTORNO', 'devolução gravada como ESTORNO');
    assert.equal(movs[0].origem, 'AUTOMATICO');
    assert.equal(Number(movs[0].valor), 30);
    assert.equal(await prisma.movimentacaoCaixa.count({ where: { caixaId, tipo: 'SANGRIA' } }), 0, 'nenhuma sangria criada');
    assert.equal(Number((await prisma.caixa.findUniqueOrThrow({ where: { id: caixaId } })).saldo), 50);

    const resumo = (await req('GET', '/pdv/caixa/resumo')).json();
    assert.equal(resumo.estornos, 30);
    assert.equal(resumo.sangrias, 0);
    assert.equal(resumo.dinheiroEsperado, 50);

    const fechar = await req('POST', '/pdv/caixa/fechar', { valorContado: 50, observacao: 'Fechamento P14' });
    assert.equal(fechar.statusCode, 200, fechar.body);
    assert.equal(Number(fechar.json().caixa.diferenca), 0);
  } finally {
    const caixas = await prisma.caixa.findMany({ where: { empresaId: empresa.id }, select: { id: true } });
    const vendas = await prisma.venda.findMany({ where: { empresaId: empresa.id }, select: { id: true } });
    const ids = vendas.map((v) => v.id);
    await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: caixas.map((c) => c.id) } } }).catch(() => undefined);
    await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
    await prisma.idempotencyKey.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.financeiro.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.estoqueMovimentacao.deleteMany({ where: { produtoId: produto.id } }).catch(() => undefined);
    await prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
    await prisma.venda.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.indicadorDiario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.caixa.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
