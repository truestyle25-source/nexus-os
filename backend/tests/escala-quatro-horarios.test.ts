/**
 * Escala com 4 horários: entrada, saída para o intervalo, volta do intervalo e saída.
 * O intervalo passa a sair dos horários (intervaloMin = volta − saída), e o banco de horas
 * continua usando o mesmo número: 08:00 / 12:00 / 13:00 / 17:00 prevê 8h, como antes com 60 min.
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
import { fase8Routes } from '../src/modules/gestao/fase8.routes.js';
import { intervaloDosHorarios, minutosPrevistos, previstoDaJornada, validarJornada } from '../src/modules/rh/escala-banco.service.js';
import { modeloDoRamo } from '../src/modules/parametros/modelo-ramo.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('Escala 4 horários: regras puras', () => {
  assert.equal(intervaloDosHorarios('08:00', '17:00', '12:00', '13:00', 0), 60);
  assert.equal(intervaloDosHorarios('08:00', '17:00', '11:30', '13:00', 0), 90);
  assert.equal(intervaloDosHorarios('08:00', '12:00', null, null, 0), 0, 'meio período sem intervalo');
  assert.equal(intervaloDosHorarios('08:00', '17:00', '', '', 60), 60, 'jornada antiga: vale o intervaloMin');
  assert.equal(intervaloDosHorarios('22:00', '06:00', '02:00', '03:00', 0), 60, 'virada da noite');
  assert.throws(() => intervaloDosHorarios('08:00', '17:00', '12:00', null, 0), /saída e a volta/);
  assert.throws(() => intervaloDosHorarios('08:00', '17:00', '13:00', '12:00', 0), /entre a entrada e a saída/);
  assert.throws(() => intervaloDosHorarios('08:00', '17:00', '07:00', '09:00', 0), /entre a entrada e a saída/);
  assert.throws(() => intervaloDosHorarios('08:00', '17:00', '16:00', '18:00', 0), /entre a entrada e a saída/);

  // O intervalo calculado vale para os limites da CLT e para o previsto do dia.
  const dia = { dia: 1, entrada: '08:00', saidaIntervalo: '12:00', voltaIntervalo: '12:30', saida: '17:00', intervaloMin: 60 };
  assert.throws(() => validarJornada({ nome: 'x', tipo: 'SEMANAL', dias: [{ ...dia }] }), /intervalo de ao menos 1 hora/, '30 min de intervalo em 8h30 é recusado mesmo com intervaloMin 60');
  const ok = { ...dia, voltaIntervalo: '13:00', intervaloMin: 0 };
  const j = { nome: 'ok', tipo: 'SEMANAL' as const, dias: [ok] };
  validarJornada(j);
  assert.equal(j.dias[0].intervaloMin, 60);
  const pr = previstoDaJornada({ tipo: 'SEMANAL', dias: j.dias, entrada: null, saida: null, intervaloMin: 0 }, '2026-12-07');
  assert.deepEqual([pr.entrada, pr.saidaIntervalo, pr.voltaIntervalo, pr.saida], ['08:00', '12:00', '13:00', '17:00']);
  assert.equal(minutosPrevistos(pr), 480);
  const j12 = { nome: '12x36', tipo: 'DOZE_TRINTA_SEIS' as const, dias: [], entrada: '07:00', saidaIntervalo: '12:00', voltaIntervalo: '13:30', saida: '19:00' };
  validarJornada(j12);
  assert.equal((j12 as any).intervaloMin, 90);
  for (const r of ['MERCADO', 'ROUPAS', 'ALIMENTACAO']) for (const jm of modeloDoRamo(r).jornadas) {
    const dias = jm.tipo === 'SEMANAL' ? jm.dias.filter((d) => d.intervaloMin > 0) : [jm];
    for (const d of dias) assert.ok(d.saidaIntervalo && d.voltaIntervalo, `modelo ${r} já vem com os 4 horários`);
  }
});

test('Escala 4 horários com banco: jornada, escala, ajuste do dia e banco de horas', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fase8Routes);
  await app.ready();
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `E4H ${suf}`, cnpj: generateRandomValidCnpj() } });
  try {
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const dono = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Dono', email: `e4h-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const inj = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: dono.id, empresaId: empresa.id, email: dono.email })}` }, payload });
    const bia = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Bia', status: 'ATIVO' } });

    const dias = [1, 2, 3, 4, 5].map((dia) => ({ dia, entrada: '08:00', saidaIntervalo: '12:00', voltaIntervalo: '13:30', saida: '17:30' }));
    const jr = await inj('POST', '/rh/jornadas', { nome: 'Comercial 4 horários', tipo: 'SEMANAL', dias });
    assert.equal(jr.statusCode, 200, jr.body);
    assert.equal(jr.json().dias[0].intervaloMin, 90, 'intervalo calculado dos horários');
    assert.equal(jr.json().dias[0].voltaIntervalo, '13:30');
    assert.equal((await inj('POST', '/rh/jornadas', { nome: 'Ruim', tipo: 'SEMANAL', dias: [{ dia: 1, entrada: '08:00', saidaIntervalo: '12:00', saida: '17:00' }] })).statusCode, 422);
    // Jornada antiga (só intervaloMin) continua aceita.
    assert.equal((await inj('POST', '/rh/jornadas', { nome: 'Antiga', tipo: 'SEMANAL', dias: [{ dia: 1, entrada: '08:00', saida: '17:00', intervaloMin: 60 }] })).statusCode, 200);
    assert.equal((await inj('POST', '/rh/jornadas/atribuir', { jornadaId: jr.json().id, funcionarioIds: [bia.id] })).statusCode, 200);

    // Novembro/2026: ajuste manual na terça 03 com outro intervalo (11:00–12:00, saída 16:00).
    assert.equal((await inj('PUT', '/rh/escala/dia', { funcionarioId: bia.id, data: '2026-11-03', entrada: '07:00', saidaIntervalo: '11:00', voltaIntervalo: '12:00', saida: '16:00', folga: false })).statusCode, 200);
    assert.equal((await inj('PUT', '/rh/escala/dia', { funcionarioId: bia.id, data: '2026-11-04', entrada: '07:00', saidaIntervalo: '12:00', voltaIntervalo: '11:00', saida: '16:00', folga: false })).statusCode, 422, 'volta antes da saída é recusada');
    const g = (await inj('POST', '/rh/escala/gerar', { de: '2026-11-01', ate: '2026-11-30' })).json();
    assert.equal(g.ajustesMantidos, 1);
    const escala = (await inj('GET', '/rh/escala?de=2026-11-01&ate=2026-11-30')).json();
    const d02 = escala.find((e: any) => e.data === '2026-11-02');
    assert.deepEqual([d02.entrada, d02.saidaIntervalo, d02.voltaIntervalo, d02.saida, d02.intervaloMin], ['08:00', '12:00', '13:30', '17:30', 90]);
    const d03 = escala.find((e: any) => e.data === '2026-11-03');
    assert.deepEqual([d03.entrada, d03.saidaIntervalo, d03.voltaIntervalo, d03.saida, d03.intervaloMin, d03.origem], ['07:00', '11:00', '12:00', '16:00', 60, 'MANUAL']);

    // Banco de horas: só dois dias no mês para ficar fácil de conferir (o resto vira folga manual).
    for (const e of escala) if (!['2026-11-02', '2026-11-03'].includes(e.data)) await inj('PUT', '/rh/escala/dia', { funcionarioId: bia.id, data: e.data, entrada: null, saida: null, folga: true });
    const pt = (data: string, e: string, si: string, vi: string, s: string) => prisma.ponto.create({ data: { empresaId: empresa.id, funcionarioId: bia.id, data: new Date(`${data}T00:00:00Z`),
      entrada: new Date(`${data}T${e}:00-03:00`), saidaIntervalo: new Date(`${data}T${si}:00-03:00`), retornoIntervalo: new Date(`${data}T${vi}:00-03:00`), saida: new Date(`${data}T${s}:00-03:00`) } });
    await pt('2026-11-02', '08:00', '12:00', '13:30', '18:30'); // previsto 8h, trabalhou 9h → +60
    await pt('2026-11-03', '07:00', '11:00', '12:00', '16:00'); // previsto 8h, trabalhou 8h → 0
    const ap = (await inj('POST', '/rh/banco-horas/apurar', { periodo: '2026-11' })).json();
    assert.equal(ap.porPessoa.find((x: any) => x.funcionarioId === bia.id)?.minutos, 60, JSON.stringify(ap));

    // 12x36 gerada sem data de início: dia sim, dia não, e a geração seguinte continua o revezamento.
    const caio = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Caio', status: 'ATIVO' } });
    const j12 = (await inj('POST', '/rh/jornadas', { nome: '12x36', tipo: 'DOZE_TRINTA_SEIS', entrada: '07:00', saidaIntervalo: '12:00', voltaIntervalo: '13:00', saida: '19:00' })).json();
    assert.equal(j12.intervaloMin, 60);
    await inj('POST', '/rh/jornadas/atribuir', { jornadaId: j12.id, funcionarioIds: [caio.id] });
    await inj('POST', '/rh/escala/gerar', { de: '2026-12-07', ate: '2026-12-13', funcionarioIds: [caio.id] });
    await inj('POST', '/rh/escala/gerar', { de: '2026-12-14', ate: '2026-12-20', funcionarioIds: [caio.id] });
    const ec = (await inj('GET', `/rh/escala?de=2026-12-07&ate=2026-12-20&funcionarioId=${caio.id}`)).json();
    assert.deepEqual(ec.map((e: any) => (e.folga ? 'F' : 'T')).join(''), 'TFTFTFTFTFTFTF', 'revezamento contínuo entre as duas gerações');
    assert.equal(ec[0].voltaIntervalo, '13:00');

    // Férias: marcam a escala, "Gerar" não passa por cima e o banco de horas não lança falta.
    const duda = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Duda', status: 'ATIVO', jornadaTrabalhoId: jr.json().id } });
    assert.equal((await inj('POST', '/rh/escala/ferias', { funcionarioId: duda.id, de: '2026-11-09', ate: '2026-11-11' })).statusCode, 422, 'menos de 5 dias');
    const fer = await inj('POST', '/rh/escala/ferias', { funcionarioId: duda.id, de: '2026-11-09', ate: '2026-11-22' });
    assert.equal(fer.statusCode, 200, fer.body);
    assert.equal((await inj('POST', '/rh/escala/ferias', { funcionarioId: duda.id, de: '2026-11-20', ate: '2026-11-30' })).statusCode, 409, 'período sobreposto');
    await inj('POST', '/rh/escala/gerar', { de: '2026-11-01', ate: '2026-11-30', funcionarioIds: [duda.id] });
    const ed = (await inj('GET', `/rh/escala?de=2026-11-01&ate=2026-11-30&funcionarioId=${duda.id}`)).json();
    assert.equal(ed.filter((e: any) => e.origem === 'FERIAS' && e.folga).length, 14, 'os 14 dias de férias ficaram');
    assert.equal(ed.find((e: any) => e.data === '2026-11-02').entrada, '08:00', 'fora das férias a escala normal');
    assert.equal((await inj('GET', '/rh/escala/ferias?de=2026-11-01&ate=2026-11-30')).json()[0].nome, 'Duda');
    // Sem ponto nenhum: faltas só nos dias úteis fora das férias (21 úteis − 10 de férias = 11 dias × 8h).
    const apD = (await inj('POST', '/rh/banco-horas/apurar', { periodo: '2026-11', funcionarioIds: [duda.id] })).json();
    assert.equal(apD.porPessoa[0].minutos, -11 * 480, JSON.stringify(apD));
    assert.equal((await inj('DELETE', `/rh/escala/ferias/${fer.json().id}`)).statusCode, 200);
    assert.equal((await inj('GET', `/rh/escala?de=2026-11-01&ate=2026-11-30&funcionarioId=${duda.id}`)).json().filter((e: any) => e.origem === 'FERIAS').length, 0, 'cancelar tira as férias da escala');
  } finally {
    await app.close();
    const empresaId = empresa.id;
    for (const del of [
      () => prisma.bancoHorasLancamento.deleteMany({ where: { empresaId } }), () => prisma.escalaDia.deleteMany({ where: { empresaId } }), () => prisma.ponto.deleteMany({ where: { empresaId } }),
      () => prisma.ferias.deleteMany({ where: { funcionario: { empresaId } } }), () => prisma.funcionario.deleteMany({ where: { empresaId } }), () => prisma.jornadaTrabalho.deleteMany({ where: { empresaId } }),
      () => prisma.auditoria.deleteMany({ where: { empresaId } }),
      () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
      () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
    ]) await del().catch(() => undefined);
  }
});
