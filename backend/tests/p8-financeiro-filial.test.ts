import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P8 — Lançamento manual com filial (opcional; vazio = "Geral da empresa"),
// escopo do P3 no lançamento, filtro por filial e "geral" à parte no DRE.

test('P8: filial no lançamento manual e DRE por filial com o geral à parte', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(gestaoRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P8 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `P8 outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const f1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P8 F1' } });
  const f2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P8 F2' } });
  const fOutra = await prisma.filial.create({ data: { empresaId: outra.id, nome: 'P8 F outra' } });
  const perm = (acoes: string[]) => ({ create: acoes.map((acao) => ({ modulo: 'financeiro', acao, permitido: true })) });
  const ger = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `p8-ger-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'criar']) } });
  const loja = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: f2.id, nome: 'Loja F2', email: `p8-loja-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'criar']) } });
  const admF = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: f2.id, nome: 'Adm fin', email: `p8-adm-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'criar', 'administrar']) } });
  const h = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const venc = '2031-07-10T12:00:00-03:00';
  const lancar = (u: any, corpo: Record<string, unknown>) => app.inject({ method: 'POST', url: '/financeiro', headers: h(u), payload: { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'P8', valor: 100, vencimento: venc, ...corpo } });

  try {
    // Com filial, sem filial (geral) e com filial de outra empresa
    const comF1 = await lancar(ger, { filialId: f1.id, valor: 300 });
    assert.equal(comF1.statusCode, 200, comF1.body);
    assert.equal(comF1.json().filialId, f1.id);
    const geral = await lancar(ger, { valor: 50 });
    assert.equal(geral.json().filialId, null, 'sem filial = Geral da empresa');
    await lancar(ger, { tipo: 'RECEITA', categoria: 'servicos', valor: 20 });
    assert.equal((await lancar(ger, { filialId: fOutra.id })).statusCode, 404, 'filial de outra empresa');

    // Usuário limitado à F2: lança sempre na F2; pedir a F1 → 403
    const daLoja = await lancar(loja, { valor: 70 });
    assert.equal(daLoja.json().filialId, f2.id, 'filial do usuário aplicada');
    assert.equal((await lancar(loja, { filialId: f1.id })).statusCode, 403);
    // Com financeiro:administrar escolhe livremente, inclusive o geral
    assert.equal((await lancar(admF, { filialId: f1.id, valor: 1 })).json().filialId, f1.id);
    assert.equal((await lancar(admF, { valor: 1 })).json().filialId, null);

    // Filtro por filial na lista
    const lista = async (q: string) => (await app.inject({ method: 'GET', url: `/financeiro?${q}`, headers: h(ger) })).json().lancamentos;
    assert.deepEqual((await lista(`filialId=${f2.id}`)).map((l: any) => Number(l.valor)), [70]);
    assert.equal((await lista('filialId=GERAL')).length, 3);

    // DRE: soma das filiais + geral = empresa
    const q = 'periodoInicio=2031-07-01T00:00:00-03:00&periodoFim=2031-07-31T23:59:59-03:00';
    const dre = async (f?: string) => (await app.inject({ method: 'GET', url: `/dre?${q}${f ? `&filialId=${f}` : ''}`, headers: h(ger) })).json();
    const emp = await dre();
    const d1 = await dre(f1.id);
    const d2 = await dre(f2.id);
    assert.equal(emp.detalhes.despesas, 422);
    assert.equal(d1.detalhes.despesas, 301);
    assert.equal(d2.detalhes.despesas, 70);
    assert.deepEqual(d1.geralDaEmpresa, { receitas: 20, deducoes: 0, despesas: 51 });
    assert.equal(d1.detalhes.despesas + d2.detalhes.despesas + d1.geralDaEmpresa.despesas, emp.detalhes.despesas);
    assert.equal(d1.detalhes.receitaBruta + d2.detalhes.receitaBruta + d1.geralDaEmpresa.receitas, emp.detalhes.receitaBruta);
    assert.equal(emp.geralDaEmpresa, undefined, 'DRE da empresa não muda de formato');
  } finally {
    for (const id of [empresa.id, outra.id]) {
      await prisma.financeiro.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});
