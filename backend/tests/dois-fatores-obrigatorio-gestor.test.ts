/**
 * Decisão do dono (03/12/2026): gerente precisa do login em duas etapas.
 * Sem ele, só as rotas de /auth (onde liga o 2FA), /suporte e /health respondem.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication, precisaLigarDoisFatores, exigenciaDoisFatoresLigada } from '../src/middlewares/auth.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

test('regra: quem precisa ligar o login em duas etapas', () => {
  const prod = { NODE_ENV: 'production' } as any;
  assert.equal(exigenciaDoisFatoresLigada(prod), true);
  assert.equal(exigenciaDoisFatoresLigada({ NODE_ENV: 'production', EXIGIR_2FA_GESTORES: '0' } as any), false);
  assert.equal(exigenciaDoisFatoresLigada({ NODE_ENV: 'test' } as any), false);
  assert.equal(precisaLigarDoisFatores({ cargo: 'GESTOR', doisFatores: false }, '/vendas', prod), true);
  assert.equal(precisaLigarDoisFatores({ cargo: 'gerente', doisFatores: false }, '/produtos?x=1', prod), true);
  assert.equal(precisaLigarDoisFatores({ cargo: 'GESTOR', doisFatores: true }, '/vendas', prod), false);
  assert.equal(precisaLigarDoisFatores({ cargo: 'CAIXA', doisFatores: false }, '/vendas', prod), false);
  assert.equal(precisaLigarDoisFatores({ cargo: null, doisFatores: false }, '/vendas', prod), false);
  assert.equal(precisaLigarDoisFatores({ cargo: 'GESTOR', doisFatores: false }, '/auth/dois-fatores/iniciar', prod), false);
  assert.equal(precisaLigarDoisFatores({ cargo: 'GESTOR', doisFatores: false }, '/suporte/chamados', prod), false);
  assert.equal(precisaLigarDoisFatores({ cargo: 'GESTOR', doisFatores: false }, '/authX', prod), true);
});

test('gerente sem 2FA recebe 403 EXIGE_DOIS_FATORES; caixa segue normal', async () => {
  const antes = process.env.EXIGIR_2FA_GESTORES;
  process.env.EXIGIR_2FA_GESTORES = '1';
  const app = Fastify();
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  app.get('/qualquer', { preHandler: [(app as any).authenticate] }, async () => ({ ok: true }));
  app.get('/auth/dois-fatores', { preHandler: [(app as any).authenticate] }, async () => ({ ativo: false }));
  await app.ready();
  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `2FA ${s}`, cnpj: generateRandomValidCnpj() } });
  try {
    const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestor', email: `g2fa-${s}@teste.local`, senhaHash: 'x', cargo: 'GESTOR' } });
    const caixa = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Caixa', email: `c2fa-${s}@teste.local`, senhaHash: 'x', cargo: 'CAIXA' } });
    const tk = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` });
    const r = await app.inject({ method: 'GET', url: '/qualquer', headers: tk(gestor) });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().codigo, 'EXIGE_DOIS_FATORES');
    assert.equal((await app.inject({ method: 'GET', url: '/auth/dois-fatores', headers: tk(gestor) })).statusCode, 200, 'consegue abrir a tela para ligar');
    assert.equal((await app.inject({ method: 'GET', url: '/qualquer', headers: tk(caixa) })).statusCode, 200);
    await prisma.usuario.update({ where: { id: gestor.id }, data: { doisFatoresAtivoEm: new Date() } });
    assert.equal((await app.inject({ method: 'GET', url: '/qualquer', headers: tk(gestor) })).statusCode, 200, 'com 2FA ligado, entra');
  } finally {
    if (antes === undefined) delete process.env.EXIGIR_2FA_GESTORES; else process.env.EXIGIR_2FA_GESTORES = antes;
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } });
    await app.close();
  }
});
