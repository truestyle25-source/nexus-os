/**
 * Fase 1 (17/12/2026): os cenários de RH aprovados pelo Samuel, rodando o
 * fechamento de verdade contra o banco de teste (docs/auditoria/FASE1_RH_CENARIOS_E_COMPATIBILIDADE.md).
 * Regras puras (escala, jornada, feriado, virada de ano) estão em ponto-fechamento-obrigacao.test.ts.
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
import { rhRoutes } from '../src/modules/rh/rh.routes.js';
import { fecharExpediente, somaDias, diaDaSemana, JANELA_AUTOMATICA_DIAS } from '../src/modules/rh/ponto-fechamento.service.js';
import { parametroBooleano } from '../src/modules/parametros/parametros.service.js';
import { PARAMETRO_POR_CHAVE } from '../src/modules/parametros/catalogo.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const D = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const instante = (iso: string, hh = 8) => new Date(`${iso}T${String(hh + 3).padStart(2, '0')}:00:00.000Z`); // 08:00 em Brasília

// Referência fixa: quinta 2026-12-17. Janela automática = 10/12 a 16/12 (7 dias).
const HOJE = '2026-12-17';
const JANELA = Array.from({ length: JANELA_AUTOMATICA_DIAS }, (_, i) => somaDias(HOJE, -JANELA_AUTOMATICA_DIAS + i));
const UTEIS = JANELA.filter((d) => ![0, 6].includes(diaDaSemana(d))); // 10,11,14,15,16

test('parâmetro rh.faltaAutomatica existe e vem desligado (cenário 1)', () => {
  const def = PARAMETRO_POR_CHAVE.get('rh.faltaAutomatica');
  assert.ok(def && def.tipo === 'booleano');
  assert.equal(def.padrao, false);
  assert.deepEqual(JANELA, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']);
});

test('Fechamento de expediente: cenários aprovados com banco', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(rhRoutes);
  await app.ready();
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `FECH ${suf}`, cnpj: generateRandomValidCnpj(), fusoHorario: 'America/Sao_Paulo' } });
  const empresaId = empresa.id;
  try {
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const rh = await prisma.usuario.create({ data: { empresaId, nome: 'RH', email: `fech-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const inj = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: rh.id, empresaId, email: rh.email })}` }, payload });
    const adm = D('2026-01-05');
    const novo = (nome: string, extra: Record<string, unknown> = {}) => prisma.funcionario.create({ data: { empresaId, nome, status: 'ATIVO', dataAdmissao: adm, ...extra } });
    // Batida real do NEXUS (origem PONTO) num dia antigo: marca o início do controle.
    const batida = (funcionarioId: string, dia: string, extra: Record<string, unknown> = {}) =>
      prisma.ponto.create({ data: { empresaId, funcionarioId, data: D(dia), entrada: instante(dia), saida: instante(dia, 17), origem: 'PONTO', ...extra } });

    const ana = await novo('Ana NEXUS');            // 2: usa o ponto do NEXUS
    await batida(ana.id, '2026-12-01');
    const bruno = await novo('Bruno férias');       // 3
    await batida(bruno.id, '2026-12-01');
    await prisma.ferias.create({ data: { funcionarioId: bruno.id, inicio: D('2026-12-09'), fim: D('2026-12-28'), status: 'EM_ANDAMENTO' } });
    const caio = await novo('Caio afastado', { status: 'AFASTADO' }); // 4
    await batida(caio.id, '2026-12-01');
    const dani = await novo('Dani suspensa');       // 5
    await batida(dani.id, '2026-12-01');
    await prisma.suspensao.create({ data: { empresaId, funcionarioId: dani.id, inicio: D('2026-12-14'), fim: D('2026-12-16'), motivo: 'Teste de suspensão', dias: 3 } as any });
    const edu = await novo('Edu folga');            // 6 e 7: escala com folga na quinta e trabalho no sábado
    await batida(edu.id, '2026-12-01');
    for (const d of JANELA) await prisma.escalaDia.create({ data: { empresaId, funcionarioId: edu.id, data: d, folga: d === '2026-12-11' || d === '2026-12-13', entrada: '08:00', saida: '17:00', intervaloMin: 60, origem: 'GERADA' } as any });
    const fabi = await novo('Fabi nunca bateu');    // 10
    const gil = await novo('Gil começou dia 15');   // 11
    await batida(gil.id, '2026-12-15');
    const hugo = await novo('Hugo relógio');        // 12 e 13
    await batida(hugo.id, '2026-12-01', { idExterno: 'log-1' });
    const ivo = await novo('Ivo só manual');        // 14
    await batida(ivo.id, '2026-12-01', { origem: 'MANUAL' });
    const jade = await novo('Jade sem saída');      // 15
    await batida(jade.id, '2026-12-01');
    for (const d of UTEIS) await prisma.ponto.create({ data: { empresaId, funcionarioId: jade.id, data: D(d), entrada: instante(d), origem: 'PONTO' } });
    const lu = await novo('Lu admitida dia 15', { dataAdmissao: D('2026-12-15') }); // 21
    await batida(lu.id, '2026-12-15');
    const mel = await novo('Mel desligada dia 14', { dataDesligamento: D('2026-12-14') });
    await batida(mel.id, '2026-12-01');

    // Cenário 1: parâmetro desligado (padrão) — nenhuma falta, mas a saída esquecida é anotada.
    assert.equal(await parametroBooleano(empresaId, 'rh.faltaAutomatica'), false);
    const desligado = await fecharExpediente(empresaId, HOJE, undefined, { marcarFaltas: false });
    assert.equal(desligado.faltasMarcadas, 0);
    assert.equal(desligado.faltaAutomatica, false);
    assert.equal(desligado.saidasNaoRegistradas, UTEIS.length, 'cenário 15: entrada sem saída vira anotação');
    assert.equal(await prisma.ponto.count({ where: { empresaId, falta: true } }), 0);

    // Ligado: relógio sincronizou no dia 15 às 10h (cobre até o dia 14).
    await prisma.integracaoPonto.create({ data: { empresaId, nome: 'Relógio', url: 'https://relogio.teste.local', usuario: 'x', status: 'CONECTADO', ultimaSincronizacao: new Date('2026-12-15T13:00:00Z') } });
    const r = await fecharExpediente(empresaId, HOJE, undefined, { marcarFaltas: true });
    assert.equal(r.de, '2026-12-10');
    assert.equal(r.ate, '2026-12-16');
    const faltasDe = async (id: string) => (await prisma.ponto.findMany({ where: { funcionarioId: id, falta: true }, select: { data: true, origem: true, inconsistencia: true }, orderBy: { data: 'asc' } }));
    const dias = async (id: string) => (await faltasDe(id)).map((x) => x.data.toISOString().slice(0, 10));

    const fa = await faltasDe(ana.id);
    assert.deepEqual(fa.map((x) => x.data.toISOString().slice(0, 10)), UTEIS, 'cenário 2');
    assert.ok(fa.every((x) => x.origem === 'AUTOMATICO' && /padrao-seg-sex/.test(x.inconsistencia ?? '') && /ponto do NEXUS/.test(x.inconsistencia ?? '')));
    assert.deepEqual(await dias(bruno.id), [], 'cenário 3: férias');
    assert.deepEqual(await dias(caio.id), [], 'cenário 4: afastado');
    assert.deepEqual(await dias(dani.id), ['2026-12-10', '2026-12-11'], 'cenário 5: só fora da suspensão');
    assert.deepEqual(await dias(edu.id), ['2026-12-10', '2026-12-12', '2026-12-14', '2026-12-15', '2026-12-16'], 'cenários 6 e 7: folga na quinta não; sábado escalado sim');
    assert.deepEqual(await dias(fabi.id), [], 'cenário 10: nunca bateu ponto');
    assert.deepEqual(await dias(gil.id), ['2026-12-16'], 'cenário 11: só depois do início (15 teve batida)');
    assert.deepEqual(await dias(hugo.id), ['2026-12-10', '2026-12-11', '2026-12-14'], 'cenários 12 e 13: 15 e 16 pendentes do relógio');
    assert.equal(r.diasPendentesRelogio, 2);
    assert.deepEqual(await dias(ivo.id), [], 'cenário 14: só lançamento manual');
    assert.deepEqual(await dias(jade.id), [], 'cenário 15: entrada sem saída não é falta');
    assert.deepEqual(await dias(lu.id), ['2026-12-16'], 'cenário 21: nada antes da admissão');
    assert.deepEqual(await dias(mel.id), ['2026-12-10', '2026-12-11'], 'cenário 21: nada no dia do desligamento');

    // Cenário 19: rodar de novo não duplica.
    const total = await prisma.ponto.count({ where: { empresaId, falta: true } });
    const r2 = await fecharExpediente(empresaId, HOJE, undefined, { marcarFaltas: true });
    assert.equal(await prisma.ponto.count({ where: { empresaId, falta: true } }), total);
    assert.equal(r2.faltasMarcadas, 0, 'dias já apurados não geram nova linha');

    // Cenário 20: nada antes da janela de 7 dias (dia 09 é quarta útil e Ana não bateu).
    assert.equal(await prisma.ponto.count({ where: { funcionarioId: ana.id, data: { lt: D('2026-12-10') }, falta: true } }), 0);

    // Cenário 5 (rota): batida em dia de suspensão é recusada.
    const susp = await inj('POST', '/ponto/manual', { funcionarioId: dani.id, tipo: 'ENTRADA', data: '2026-12-15', hora: '08:00', justificativa: 'Teste de suspensão' });
    assert.equal(susp.statusCode, 409, susp.body);
    assert.match(susp.body, /suspensão/);
    const fer = await inj('POST', '/ponto/manual', { funcionarioId: bruno.id, tipo: 'ENTRADA', data: '2026-12-15', hora: '08:00', justificativa: 'Teste de férias' });
    assert.equal(fer.statusCode, 409, fer.body);

    // Cenário 16: correção autorizada num dia de falta tira a falta e grava MANUAL.
    const corr = await inj('POST', '/ponto/manual', { funcionarioId: ana.id, tipo: 'ENTRADA', data: '2026-12-15', hora: '08:00', justificativa: 'Esqueceu de bater, confirmado pelo gerente' });
    assert.equal(corr.statusCode, 200, corr.body);
    const dia15 = await prisma.ponto.findUnique({ where: { funcionarioId_data: { funcionarioId: ana.id, data: D('2026-12-15') } } });
    assert.equal(dia15!.falta, false);
    assert.equal(dia15!.inconsistencia, null);
    assert.equal(dia15!.origem, 'MANUAL');

    // Período antigo só pela rota manual, com justificativa e auditoria.
    const semJust = await inj('POST', '/ponto/fechar-expediente', { data: HOJE, ate: '2026-12-05' });
    assert.equal(semJust.statusCode, 422, semJust.body);
    const comJust = await inj('POST', '/ponto/fechar-expediente', { data: HOJE, ate: '2026-12-05', justificativa: 'Fechamento de novembro esquecido, pedido do RH' });
    assert.equal(comJust.statusCode, 200, comJust.body);
    const aud = await prisma.auditoria.findFirst({ where: { empresaId, entidade: 'Ponto', contexto: { contains: 'Justificativa: Fechamento de novembro' } } });
    assert.ok(aud, 'justificativa na auditoria');
    assert.equal(await prisma.ponto.count({ where: { funcionarioId: ana.id, data: { lt: D('2026-12-01') }, falta: true } }), 0, 'nada antes do início do controle (01/12)');
    assert.deepEqual((await dias(ana.id)).filter((d) => d < '2026-12-10'), ['2026-12-02', '2026-12-03', '2026-12-04'], 'de 01/12 a 05/12: 01 teve batida, 05 é sábado');
  } finally {
    await app.close();
    for (const del of [
      () => prisma.ponto.deleteMany({ where: { empresaId } }), () => prisma.escalaDia.deleteMany({ where: { empresaId } }),
      () => prisma.suspensao.deleteMany({ where: { empresaId } }), () => prisma.integracaoPonto.deleteMany({ where: { empresaId } }),
      () => prisma.ferias.deleteMany({ where: { funcionario: { empresaId } } }), () => prisma.funcionario.deleteMany({ where: { empresaId } }),
      () => prisma.auditoria.deleteMany({ where: { empresaId } }),
      () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
      () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
    ]) await del().catch(() => undefined);
  }
});
