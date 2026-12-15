import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { rhRoutes } from '../src/modules/rh/rh.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { dataNoFuso } from '../src/lib/fuso.js';

// P10 — Ordem das batidas de ponto e batida repetida.

const FUSO = 'America/Sao_Paulo';
const diaRelativo = (n: number) => dataNoFuso(new Date(Date.now() + n * 86400000), FUSO);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('P10: ponto recusa sequência impossível e batida repetida do momento', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(rhRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P10 ${sufixo}`, cnpj: generateRandomValidCnpj(), fusoHorario: FUSO } });
  const outra = await prisma.empresa.create({ data: { nome: `P10 outra ${sufixo}`, cnpj: generateRandomValidCnpj(), fusoHorario: FUSO } });
  const perm = { create: ['visualizar', 'criar'].map((acao) => ({ modulo: 'ponto', acao, permitido: true })) };
  const rh = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'RH', email: `p10-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm } });
  const rhOutra = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'RH outra', email: `p10-o-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm } });
  const novoFunc = (nome: string) => prisma.funcionario.create({ data: { empresaId: empresa.id, nome, matricula: `P10-${nome}-${sufixo}`, dataAdmissao: new Date(Date.now() - 100 * 86400000), salario: 3000, status: 'ATIVO', origem: 'MANUAL' } });
  const fA = await novoFunc('A');
  const fB = await novoFunc('B');
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const bater = (funcionarioId: string, tipo: string, extra: Record<string, string> = {}, u = rh) =>
    app.inject({ method: 'POST', url: '/ponto/manual', headers: h(u), payload: { funcionarioId, tipo, ...extra } });
  const linha = (funcionarioId: string, dia: string) => prisma.ponto.findUnique({ where: { funcionarioId_data: { funcionarioId, data: new Date(`${dia}T00:00:00.000Z`) } } });

  try {
    // 1. O caso da simulação: saída 07:00 e depois entrada 09:00 no mesmo dia
    const d1 = diaRelativo(-3);
    // Auditoria P1-12: batida lançada com horário exige justificativa.
    const semMotivo = await bater(fA.id, 'SAIDA', { data: d1, hora: '07:00' });
    assert.equal(semMotivo.statusCode, 422);
    assert.match(semMotivo.json().error, /justificativa/);
    assert.equal((await bater(fA.id, 'SAIDA', { data: d1, hora: '07:00', justificativa: 'Correção de teste' })).statusCode, 200);
    const ruim = await bater(fA.id, 'ENTRADA', { data: d1, hora: '09:00', justificativa: 'Correção de teste' });
    assert.equal(ruim.statusCode, 422, ruim.body);
    assert.match(ruim.body, /saída \(07:00\) precisa ser depois da entrada \(09:00\)/);
    assert.equal((await linha(fA.id, d1))?.entrada, null, 'entrada impossível não foi gravada');

    // 2. Correção em qualquer ordem, mas sempre em ordem cronológica
    const d2 = diaRelativo(-2);
    assert.equal((await bater(fA.id, 'ENTRADA', { data: d2, hora: '08:00', justificativa: 'Correção de teste' })).statusCode, 200);
    assert.equal((await bater(fA.id, 'SAIDA_INTERVALO', { data: d2, hora: '07:30', justificativa: 'Correção de teste' })).statusCode, 422);
    assert.equal((await bater(fA.id, 'RETORNO', { data: d2, hora: '13:00', justificativa: 'Correção de teste' })).statusCode, 200, 'correção pode vir antes da saída para intervalo');
    assert.equal((await bater(fA.id, 'SAIDA_INTERVALO', { data: d2, hora: '13:30', justificativa: 'Correção de teste' })).statusCode, 422, 'intervalo depois da volta');
    assert.equal((await bater(fA.id, 'SAIDA_INTERVALO', { data: d2, hora: '12:00', justificativa: 'Correção de teste' })).statusCode, 200);
    assert.equal((await bater(fA.id, 'SAIDA', { data: d2, hora: '12:30', justificativa: 'Correção de teste' })).statusCode, 422, 'saída antes da volta do intervalo');
    assert.equal((await bater(fA.id, 'SAIDA', { data: d2, hora: '17:00', justificativa: 'Correção de teste' })).statusCode, 200);

    // 3. Correção que troca um horário: permitida, com o valor anterior na auditoria
    const troca = await bater(fA.id, 'ENTRADA', { data: d2, hora: '08:10', justificativa: 'Correção de teste' });
    assert.equal(troca.statusCode, 200, troca.body);
    const aud = await prisma.auditoria.findFirst({ where: { empresaId: empresa.id, entidade: 'Ponto', acao: 'EDITAR' }, orderBy: { createdAt: 'desc' } });
    assert.ok(aud, 'auditoria da correção');
    assert.equal(new Date((aud!.valorAnterior as any).entrada).toISOString(), new Date(`${d2}T11:00:00.000Z`).toISOString(), 'valor anterior 08:00 guardado');
    assert.match(aud!.contexto ?? '', /Correção da marcação ENTRADA \(antes 08:00\)/);
    assert.equal((await bater(fA.id, 'ENTRADA', { data: d2, hora: '12:05', justificativa: 'Correção de teste' })).statusCode, 422, 'troca que quebra a ordem');

    // 4. Batida do momento (como a tela faz): precisa da anterior e não repete
    const hoje = diaRelativo(0);
    const semEntrada = await bater(fB.id, 'SAIDA');
    assert.equal(semEntrada.statusCode, 422, semEntrada.body);
    assert.match(semEntrada.body, /Registre a entrada antes da saída/);
    assert.equal((await bater(fB.id, 'RETORNO')).statusCode, 422);
    assert.equal((await bater(fB.id, 'ENTRADA')).statusCode, 200);
    const primeira = (await linha(fB.id, hoje))!.entrada!.getTime();
    await espera(20);
    const repetida = await bater(fB.id, 'ENTRADA');
    assert.equal(repetida.statusCode, 409, repetida.body);
    assert.match(repetida.body, /Entrada já registrada hoje às/);
    assert.equal((await linha(fB.id, hoje))!.entrada!.getTime(), primeira, 'horário da primeira entrada mantido');
    await espera(20);
    assert.equal((await bater(fB.id, 'SAIDA_INTERVALO')).statusCode, 200);

    // 5. Outra empresa
    assert.equal((await bater(fB.id, 'SAIDA', {}, rhOutra)).statusCode, 404);
  } finally {
    for (const id of [empresa.id, outra.id]) {
      await prisma.auditoria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.ponto.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.funcionario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});
