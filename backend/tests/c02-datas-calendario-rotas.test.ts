/**
 * C-02 (Master Stress Lab): vencimento "2027-02-31" era aceito e gravado como 03/03/2027.
 * Agora as rotas recusam dia que não existe no calendário, sem gravar nada.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { rhRoutes } from '../src/modules/rh/rh.routes.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('C-02: rotas recusam 31/02 e aceitam datas reais', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(gestaoRoutes);
  await app.register(rhRoutes);
  await app.ready();
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `C02 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresaId = empresa.id;
  try {
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const u = await prisma.usuario.create({ data: { empresaId, nome: 'Dono', email: `c02-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const inj = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId, email: u.email })}` }, payload });
    const titulo = { tipo: 'DESPESA', categoria: 'fornecedores', descricao: 'Teste C-02', valor: 100, status: 'PENDENTE' };

    // Financeiro: vencimento.
    const ruim = await inj('POST', '/financeiro', { ...titulo, vencimento: '2027-02-31' });
    assert.equal(ruim.statusCode, 400, ruim.body);
    assert.match(ruim.body, /vencimento/i);
    assert.equal(await prisma.financeiro.count({ where: { empresaId } }), 0, 'nada gravado');
    for (const v of ['2027-02-30', '2027-02-29', '2027-04-31', '2027-02-31T03:00:00.000Z']) assert.equal((await inj('POST', '/financeiro', { ...titulo, vencimento: v })).statusCode, 400, v);
    const ok = await inj('POST', '/financeiro', { ...titulo, vencimento: '2028-02-29' });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(String(ok.json().vencimento).slice(0, 10), '2028-02-29', 'ano bissexto: 29/02 existe e fica no dia certo');

    // Baixa com dia inexistente.
    assert.equal((await inj('POST', `/financeiro/${ok.json().id}/baixa`, { dataPagamento: '2026-11-31' })).statusCode, 400);

    // Fluxo de caixa: período com dia inexistente.
    assert.equal((await inj('GET', '/fluxo-caixa?periodoInicio=2027-02-31')).statusCode, 400);

    // RH: admissão 31/02 não vira 03/03 em silêncio.
    const f = await inj('POST', '/funcionarios', { nome: 'Teste C-02', salario: 2000, dataAdmissao: '2027-02-31' });
    assert.equal(f.statusCode, 422, f.body);
    assert.equal(await prisma.funcionario.count({ where: { empresaId } }), 0);
    const f2 = await inj('POST', '/funcionarios', { nome: 'Teste C-02', salario: 2000, dataAdmissao: '2026-03-02' });
    assert.ok([200, 201].includes(f2.statusCode), f2.body);
  } finally {
    await app.close();
    for (const del of [
      () => prisma.financeiro.deleteMany({ where: { empresaId } }), () => prisma.funcionario.deleteMany({ where: { empresaId } }),
      () => prisma.auditoria.deleteMany({ where: { empresaId } }), () => prisma.departamento.deleteMany({ where: { empresaId } }), () => prisma.cargo.deleteMany({ where: { empresaId } }),
      () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
      () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
    ]) await del().catch(() => undefined);
  }
});
