import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P15 — Número do caixa: sequência por filial, um número por turno.

test('P15: caixa recebe número sequencial por filial, sem repetir em aberturas simultâneas', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(pdvRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P15 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const f1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P15 F1' } });
  const f2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P15 F2' } });
  const perm = { create: ['visualizar', 'criar', 'editar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) };
  const operadores = await Promise.all(Array.from({ length: 7 }, (_, i) => prisma.usuario.create({
    data: { empresaId: empresa.id, nome: `Op ${i}`, email: `p15-${i}-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm },
  })));
  const h = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const abrir = (u: { id: string; email: string }, filialId: string) => app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(u), payload: { filialId, fundoTroco: 0 } });
  const fechar = (u: { id: string; email: string }) => app.inject({ method: 'POST', url: '/pdv/caixa/fechar', headers: h(u), payload: { valorContado: 0, observacao: 'Fechamento P15' } });

  try {
    // Sequência na F1: o mesmo operador abre e fecha 3 turnos → 1, 2, 3
    const [op0, op1, ...outros] = operadores;
    const numeros: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await abrir(op0, f1.id);
      assert.equal(r.statusCode, 200, r.body);
      numeros.push(r.json().numero);
      assert.equal((await fechar(op0)).statusCode, 200);
    }
    assert.deepEqual(numeros, [1, 2, 3]);

    // Outra filial começa do 1
    const outraFilial = await abrir(op1, f2.id);
    assert.equal(outraFilial.json().numero, 1);

    // 5 aberturas simultâneas na F1: números 4 a 8, sem repetir e sem erro
    const simultaneas = await Promise.all(outros.map((u) => abrir(u, f1.id)));
    for (const r of simultaneas) assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(simultaneas.map((r) => r.json().numero).sort((a, b) => a - b), [4, 5, 6, 7, 8]);

    // O número aparece no banco e no relatório do turno
    const banco = await prisma.caixa.findMany({ where: { filialId: f1.id }, select: { numero: true } });
    assert.equal(banco.filter((c) => c.numero === null).length, 0);
    const relatorio = await app.inject({ method: 'GET', url: `/pdv/caixa/${simultaneas[0].json().id}/relatorio`, headers: h(outros[0]) });
    assert.equal(relatorio.statusCode, 200, relatorio.body);
    assert.equal(typeof relatorio.json().numero, 'number');
  } finally {
    const caixas = await prisma.caixa.findMany({ where: { empresaId: empresa.id }, select: { id: true } });
    await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: caixas.map((c) => c.id) } } }).catch(() => undefined);
    await prisma.turnoCaixa.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.conferenciaCaixa.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.divergenciaCaixa.deleteMany({ where: { caixaId: { in: caixas.map((c) => c.id) } } }).catch(() => undefined);
    await prisma.caixa.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
