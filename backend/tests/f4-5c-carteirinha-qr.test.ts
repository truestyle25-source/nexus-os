import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { codigoVigente, novoCodigoCarteirinha, pareceCarteirinha, VALIDADE_HORAS } from '../src/modules/clube/carteirinha-qr.js';

// Fase 4 · 5c — o caixa lê o QR da carteirinha do NEXUS CLUB (POST /pdv/carteirinha).

test('5c: formato do código', () => {
  const c = novoCodigoCarteirinha();
  assert.ok(pareceCarteirinha(c), c);
  assert.notEqual(novoCodigoCarteirinha(), c);
  assert.equal(pareceCarteirinha('7891234567890'), false, 'código de barras de produto não é carteirinha');
});

test('5c: PDV identifica o membro pela carteirinha; vencida, de outra loja ou bloqueada é recusada', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(pdvRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `5c ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Op ${nome}`, email: `5c-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
    return { empresa, operador };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const ler = (u: any, codigo: string) => app.inject({ method: 'POST', url: '/pdv/carteirinha', headers: h(u), payload: { codigo } });

  const cliente = await prisma.cliente.create({ data: { empresaId: X.empresa.id, nome: `Ana 5c ${suf}` } });
  const conta = await prisma.contaConsumidor.create({ data: { nome: 'Ana', email: `5c-ana-${suf}@teste.local`, cpfHash: `5c-${suf}`, cpfCifrado: 'x', senhaHash: 'x', status: 'ATIVA' } });
  const membro = await prisma.membroClube.create({ data: { empresaId: X.empresa.id, consumidorId: conta.id, clienteId: cliente.id, status: 'ATIVO' } });

  const { codigo } = await codigoVigente(membro.id);
  const ok = await ler(X.operador, codigo.toLowerCase());
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json(), { clienteId: cliente.id, nome: cliente.nome });

  assert.equal((await ler(Y.operador, codigo)).statusCode, 404, 'outra loja não reconhece');
  assert.equal((await ler(X.operador, novoCodigoCarteirinha())).statusCode, 404, 'código que não existe');
  assert.equal((await ler(X.operador, '7891234567890')).statusCode, 400);

  // Vencido: o print antigo deixa de valer; abrir a carteirinha de novo gera outro código.
  await prisma.membroClube.update({ where: { id: membro.id }, data: { codigoQrGeradoEm: new Date(Date.now() - (VALIDADE_HORAS + 1) * 3600_000) } });
  assert.equal((await ler(X.operador, codigo)).statusCode, 409);
  const novo = await codigoVigente(membro.id);
  assert.notEqual(novo.codigo, codigo);
  assert.equal((await ler(X.operador, novo.codigo)).statusCode, 200);

  // Bloqueado pela loja: não vale.
  await prisma.membroClube.update({ where: { id: membro.id }, data: { status: 'BLOQUEADO' } });
  assert.equal((await ler(X.operador, novo.codigo)).statusCode, 409);
  await assert.rejects(codigoVigente(membro.id), (e: any) => e.status === 409);

  await app.close();
});
