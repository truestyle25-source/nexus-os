/**
 * Fase 8: jornadas (limites da CLT), escala gerada sem apagar ajuste manual, banco de horas
 * (tolerância, falta, compensação, idempotência, folha fechada), exportação para a folha
 * (CSV sem fórmula), painel do dono (período anterior, filial limitada, envio agendado com
 * remetente dublê) e modelo por ramo que não sobrescreve nada. Isolamento entre empresas.
 * Auditoria geral: toda tabela com empresaId tem RLS ligada no banco de teste.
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
import { csvFolha, minutosPrevistos, previstoDaJornada, saldoDoDia, validarJornada } from '../src/modules/rh/escala-banco.service.js';
import { deveEnviar, enviarPainel, periodoDoEnvio } from '../src/modules/gestao/painel-dono.service.js';
import { modeloDoRamo } from '../src/modules/parametros/modelo-ramo.service.js';
import { moduloDaRota } from '../src/modules/assinatura/planos.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('Fase 8: regras puras de jornada, banco de horas, folha e envio', () => {
  const sem = (h: string) => [1, 2, 3, 4, 5].map((dia) => ({ dia, entrada: '08:00', saida: h, intervaloMin: 60 }));
  assert.doesNotThrow(() => validarJornada({ nome: '40h', tipo: 'SEMANAL', dias: sem('17:00') }));
  assert.throws(() => validarJornada({ nome: '50h', tipo: 'SEMANAL', dias: sem('19:00') }), /44 horas/);
  assert.throws(() => validarJornada({ nome: '11h', tipo: 'SEMANAL', dias: [{ dia: 1, entrada: '07:00', saida: '19:00', intervaloMin: 60 }] }), /10 horas/);
  assert.throws(() => validarJornada({ nome: 'sem almoço', tipo: 'SEMANAL', dias: [{ dia: 1, entrada: '08:00', saida: '16:00', intervaloMin: 15 }] }), /intervalo/);
  assert.throws(() => validarJornada({ nome: 'tol', tipo: 'SEMANAL', dias: sem('17:00'), toleranciaMin: 30 }), /Tolerância/);
  for (const r of ['MERCADO', 'ROUPAS', 'ALIMENTACAO']) for (const j of modeloDoRamo(r).jornadas) assert.doesNotThrow(() => validarJornada(j), `jornada do modelo ${r} dentro da CLT`);

  assert.equal(minutosPrevistos({ entrada: '22:00', saida: '06:00', intervaloMin: 60, folga: false }), 420, 'virada da noite');
  const j12 = { tipo: 'DOZE_TRINTA_SEIS', dias: [], entrada: '07:00', saida: '19:00', intervaloMin: 60 };
  assert.equal(previstoDaJornada(j12, '2026-12-01', '2026-12-01').folga, false);
  assert.equal(previstoDaJornada(j12, '2026-12-02', '2026-12-01').folga, true);
  assert.equal(previstoDaJornada(j12, '2026-12-03', '2026-12-01').folga, false);
  assert.equal(saldoDoDia(485, 480, 10, false), 0, 'dentro da tolerância');
  assert.equal(saldoDoDia(540, 480, 10, false), 60);
  assert.equal(saldoDoDia(0, 480, 10, true), -480, 'falta tira o dia');

  const csv = csvFolha('2026-11', [{ funcionarioId: 'x', nome: '=HYPERLINK("x")', cpf: null, matricula: '+1', diasTrabalhados: 1, faltas: 0, atrasoMin: 0, extra50Min: 90, extra100Min: 0, noturnoMin: 0, bancoSaldoMin: -30 }]);
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'nome não vira fórmula');
  assert.ok(csv.includes(";'+1;"), 'matrícula não vira fórmula');
  assert.ok(csv.includes(';01:30;') && csv.trim().endsWith('-00:30'), 'horas em HH:MM, saldo negativo mantido');

  // 11/12/2026 12:00 UTC = 09:00 sexta em São Paulo.
  const agora = new Date('2026-12-11T12:00:00Z');
  assert.equal(deveEnviar({ frequencia: 'DIARIA', hora: '08:00', diaSemana: null, ultimoEnvioEm: null }, agora), true);
  assert.equal(deveEnviar({ frequencia: 'DIARIA', hora: '10:00', diaSemana: null, ultimoEnvioEm: null }, agora), false, 'antes da hora');
  assert.equal(deveEnviar({ frequencia: 'DIARIA', hora: '08:00', diaSemana: null, ultimoEnvioEm: new Date('2026-12-11T11:05:00Z') }, agora), false, 'já foi hoje');
  assert.equal(deveEnviar({ frequencia: 'SEMANAL', hora: '08:00', diaSemana: 1, ultimoEnvioEm: null }, agora), false, 'semanal só na segunda');
  assert.equal(deveEnviar({ frequencia: 'MENSAL', hora: '08:00', diaSemana: null, ultimoEnvioEm: null }, agora), false, 'mensal só no dia 1');
  const p = periodoDoEnvio('DIARIA', agora);
  assert.deepEqual([p.de.toISOString(), p.ate.toISOString()], ['2026-12-10T03:00:00.000Z', '2026-12-11T03:00:00.000Z']);
  assert.equal(periodoDoEnvio('MENSAL', agora).de.toISOString(), '2026-11-01T03:00:00.000Z');

  assert.equal(moduloDaRota('/rh/jornadas'), 'rh'); assert.equal(moduloDaRota('/rh/folha-exportacao'), 'rh');
});

test('Fase 8: toda tabela com empresaId tem RLS ligada (auditoria geral)', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async (t) => {
  // O CI aplica prisma/seguranca/01_rls_policies.sql depois das migrações (como o "Migrar produção").
  const [base] = await prisma.$queryRaw<Array<{ rls: boolean }>>`SELECT relrowsecurity AS rls FROM pg_class WHERE relname = 'Categoria' AND relkind = 'r'`;
  if (!base?.rls) { t.skip('banco sem 01_rls_policies.sql aplicado'); return; }
  const semRls = await prisma.$queryRaw<Array<{ tabela: string }>>`
    SELECT c.relname AS tabela FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'empresaId' AND NOT a.attisdropped
    WHERE c.relkind = 'r' AND (NOT c.relrowsecurity
      OR NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname))`;
  assert.deepEqual(semRls.map((r) => r.tabela), [], 'tabelas com empresaId sem RLS/política');
});

test('Fase 8 com banco: RH, painel do dono e modelo por ramo', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fase8Routes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F8 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F8 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  try {
    const lojaA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja A' } });
    const lojaB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja B' } });
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const dono = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Dono', email: `f8-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const gerenteB = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: lojaB.id, nome: 'Gerente B', email: `f8-b-${suf}@teste.local`, senhaHash: 'x',
      permissoes: { create: [{ modulo: 'financeiro', acao: 'visualizar', permitido: true }] } } });
    const caixa = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Caixa', email: `f8-c-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: [{ modulo: 'pdv', acao: 'visualizar', permitido: true }] } } });
    const intruso = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f8-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
    const inj = (method: any, url: string, payload?: any, u: any = dono) => app.inject({ method, url, headers: h(u), payload });

    // ---------- Jornada, escala e ajuste manual ----------
    const ana = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: '=Ana', matricula: '001', status: 'ATIVO' } });
    const jr = await inj('POST', '/rh/jornadas', { nome: 'Comercial 40h', tipo: 'SEMANAL', dias: [1, 2, 3, 4, 5].map((dia) => ({ dia, entrada: '08:00', saida: '17:00', intervaloMin: 60 })) });
    assert.equal(jr.statusCode, 200, jr.body);
    assert.equal((await inj('POST', '/rh/jornadas', { nome: 'Ilegal', tipo: 'SEMANAL', dias: [{ dia: 1, entrada: '06:00', saida: '20:00', intervaloMin: 60 }] })).statusCode, 422);
    assert.equal((await inj('POST', '/rh/jornadas/atribuir', { jornadaId: jr.json().id, funcionarioIds: [ana.id] }, intruso)).statusCode, 404, 'outra empresa não usa a jornada');
    assert.equal((await inj('POST', '/rh/jornadas/atribuir', { jornadaId: jr.json().id, funcionarioIds: [ana.id] })).statusCode, 200);
    assert.equal((await inj('GET', '/rh/jornadas', undefined, caixa)).statusCode, 403, 'sem permissão de RH');

    // Novembro/2026: seg 02 … seg 30. Ajuste manual na quarta 04 (folga) antes de gerar.
    assert.equal((await inj('PUT', '/rh/escala/dia', { funcionarioId: ana.id, data: '2026-11-04', entrada: null, saida: null, intervaloMin: 0, folga: true })).statusCode, 200);
    const g = (await inj('POST', '/rh/escala/gerar', { de: '2026-11-01', ate: '2026-11-30' })).json();
    assert.deepEqual([g.pessoas, g.ajustesMantidos], [1, 1], 'ajuste manual preservado');
    const escala = (await inj('GET', '/rh/escala?de=2026-11-01&ate=2026-11-30')).json();
    assert.equal(escala.length, 30);
    assert.equal(escala.find((e: any) => e.data === '2026-11-04').folga, true);
    assert.equal(escala.filter((e: any) => !e.folga).length, 20, '21 dias úteis menos a folga');
    assert.equal((await inj('GET', '/rh/escala?de=2026-11-01&ate=2026-11-30', undefined, intruso)).json().length, 0);

    // Pontos: dia 02 = 10h (2h extra), dia 03 = 8h05 (tolerância), dia 05 falta; demais dias sem ponto = falta prevista.
    const pt = (data: string, e: string, s: string, falta = false) => prisma.ponto.create({ data: { empresaId: empresa.id, funcionarioId: ana.id, data: new Date(`${data}T00:00:00Z`), falta,
      ...(falta ? {} : { entrada: new Date(`${data}T${e}:00-03:00`), saidaIntervalo: new Date(`${data}T12:00:00-03:00`), retornoIntervalo: new Date(`${data}T13:00:00-03:00`), saida: new Date(`${data}T${s}:00-03:00`) }) } });
    await pt('2026-11-02', '08:00', '19:00'); await pt('2026-11-03', '08:00', '17:05'); await pt('2026-11-05', '', '', true);
    await pt('2026-11-08', '08:00', '12:00'); // domingo
    const ap = (await inj('POST', '/rh/banco-horas/apurar', { periodo: '2026-11' })).json();
    const minAna = ap.porPessoa.find((x: any) => x.funcionarioId === ana.id).minutos;
    // +120 (dia 2) +240 (domingo sem escala: tudo extra) − 18 dias × 480 de falta (5 + 17 sem ponto).
    assert.equal(minAna, 120 + 180 - 18 * 480, JSON.stringify(ap));
    const ap2 = (await inj('POST', '/rh/banco-horas/apurar', { periodo: '2026-11' })).json();
    assert.equal(ap2.porPessoa[0].minutos, minAna, 'apurar de novo não duplica');
    // Compensação informada em horas positivas vira débito no banco (D6 da simulação de dia inteiro).
    assert.equal((await inj('POST', '/rh/banco-horas/lancamentos', { funcionarioId: ana.id, data: '2026-11-30', minutos: 60, tipo: 'COMPENSACAO', observacao: 'folga compensada' })).statusCode, 200);
    assert.equal((await inj('POST', '/rh/banco-horas/lancamentos', { funcionarioId: ana.id, data: '2026-11-30', minutos: 0, tipo: 'AJUSTE' })).statusCode, 400, 'zero minutos é recusado');
    assert.equal((await inj('POST', '/rh/banco-horas/lancamentos', { funcionarioId: ana.id, data: '2026-11-30', minutos: 120, tipo: 'AJUSTE', observacao: 'abono atestado' })).statusCode, 200);
    const saldo = (await inj('GET', '/rh/banco-horas/saldos')).json();
    assert.equal(saldo.find((s: any) => s.funcionarioId === ana.id).saldoMin, minAna - 60 + 120);
    assert.equal((await inj('GET', '/rh/banco-horas/saldos', undefined, intruso)).json().length, 0);
    await prisma.folha.create({ data: { empresaId: empresa.id, competencia: '2026-11', status: 'FECHADA' } as any });
    assert.equal((await inj('POST', '/rh/banco-horas/apurar', { periodo: '2026-11' })).statusCode, 409, 'folha fechada trava o mês');

    const fol = (await inj('GET', '/rh/folha-exportacao?periodo=2026-11')).json();
    const la = fol.find((l: any) => l.funcionarioId === ana.id);
    assert.deepEqual([la.diasTrabalhados, la.extra50Min, la.extra100Min, la.faltas], [3, 120, 180, 18], JSON.stringify(la));
    const csv = await inj('GET', '/rh/folha-exportacao?periodo=2026-11&formato=csv');
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.ok(csv.body.includes(";'=Ana;"), 'nome com = não vira fórmula');

    // ---------- Painel do dono ----------
    const prod = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Arroz ${suf}`, sku: `F8A${suf}`, custo: 6, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
    const venda = async (filialId: string, total: number, quando: string) => {
      const v = await prisma.venda.create({ data: { empresaId: empresa.id, filialId, total, subtotal: total, status: 'FINALIZADA', createdAt: new Date(quando) } as any });
      await prisma.vendaItem.create({ data: { vendaId: v.id, produtoId: prod.id, quantidade: total / 10, preco: 10, total, custoUnitario: 6 } as any });
    };
    await venda(lojaA.id, 100, '2026-12-05T15:00:00Z'); await venda(lojaB.id, 50, '2026-12-06T15:00:00Z'); await venda(lojaA.id, 30, '2026-11-28T15:00:00Z');
    const pn = await inj('GET', '/painel-dono?de=2026-12-01&ate=2026-12-07');
    assert.equal(pn.statusCode, 200, pn.body);
    const painel = pn.json();
    assert.equal(painel.vendas.total, 150); assert.equal(painel.vendas.anterior, 30, 'compara com os 7 dias anteriores');
    assert.equal(painel.porFilial.length, 2);
    const pb = (await inj('GET', '/painel-dono?de=2026-12-01&ate=2026-12-07', undefined, gerenteB)).json();
    assert.equal(pb.vendas.total, 50, 'gerente da loja B vê só a loja B');
    assert.deepEqual(pb.porFilial.map((f: any) => f.filialId), [lojaB.id]);
    assert.equal((await inj('GET', `/painel-dono?de=2026-12-01&ate=2026-12-07&filialId=${lojaA.id}`, undefined, gerenteB)).statusCode, 403);
    assert.equal((await inj('GET', '/painel-dono?de=2026-12-01&ate=2026-12-07', undefined, intruso)).json().vendas.total, 0);
    assert.equal((await inj('GET', '/painel-dono?de=2026-12-01&ate=2026-12-07', undefined, caixa)).statusCode, 403);

    assert.equal((await inj('POST', '/painel-dono/envios', { canal: 'EMAIL', destino: 'nao-e-email', frequencia: 'DIARIA', hora: '08:00' })).statusCode, 422);
    assert.equal((await inj('POST', '/painel-dono/envios', { canal: 'WHATSAPP', destino: '(43) 99999-0000', frequencia: 'SEMANAL', hora: '08:00' })).statusCode, 422, 'semanal sem dia');
    const ev = await inj('POST', '/painel-dono/envios', { canal: 'EMAIL', destino: 'dono@teste.local', frequencia: 'DIARIA', hora: '07:30' });
    assert.equal(ev.statusCode, 200, ev.body);
    const enviados: string[] = [];
    const r = await enviarPainel(ev.json().id, empresa.id, new Date('2026-12-06T11:00:00Z'), { email: async (para, assunto, texto) => { enviados.push(`${para}|${assunto}|${texto}`); } });
    assert.equal(r.ok, true);
    assert.match(enviados[0], /^dono@teste\.local\|Resumo do negócio \(ontem\)\|/);
    assert.match(enviados[0], /100,00/, 'ontem (05/12) vendeu 100');
    const falha = await enviarPainel(ev.json().id, empresa.id, new Date(), { email: async () => { throw new Error('caixa cheia'); } });
    assert.equal(falha.ok, false);
    assert.equal((await prisma.painelEnvio.findUniqueOrThrow({ where: { id: ev.json().id } })).ultimoErro, 'caixa cheia');
    assert.equal((await inj('POST', `/painel-dono/envios/${ev.json().id}/enviar-agora`, undefined, intruso)).statusCode, 404);

    // ---------- Modelo por ramo: não sobrescreve ----------
    await prisma.categoria.create({ data: { empresaId: empresa.id, nome: 'BEBIDAS', nivel: 0 } });
    await prisma.parametro.create({ data: { empresaId: empresa.id, filialId: '', chave: 'pdv.descontoMaxOperadorPct', valor: 2 } });
    await prisma.parametro.create({ data: { empresaId: empresa.id, filialId: '', chave: 'pdv.fechamentoCego', valor: false } });
    const sim = (await inj('GET', '/parametros/modelos/MERCADO/simular')).json();
    assert.ok(sim.categorias.jaExistem.includes('Bebidas') && !sim.categorias.criar.includes('Bebidas'), 'Bebidas já existe (sem acento/caixa)');
    assert.deepEqual(sim.parametros.mantidos.map((m: any) => m.chave).sort(), ['pdv.descontoMaxOperadorPct', 'pdv.fechamentoCego']);
    assert.equal(await prisma.categoria.count({ where: { empresaId: empresa.id } }), 1, 'simular não grava');
    const apl = await inj('POST', '/parametros/modelos/MERCADO/aplicar');
    assert.equal(apl.statusCode, 200, apl.body);
    assert.equal(await prisma.categoria.count({ where: { empresaId: empresa.id, nome: { in: ['Bebidas', 'BEBIDAS'] } } }), 1, 'sem categoria duplicada');
    const vals = new Map((await prisma.parametro.findMany({ where: { empresaId: empresa.id, filialId: '' } })).map((p) => [p.chave, p.valor]));
    assert.equal(vals.get('pdv.descontoMaxOperadorPct'), 2, 'valor do cliente mantido');
    assert.equal(vals.get('pdv.fechamentoCego'), false, 'valor do cliente mantido');
    assert.equal(vals.get('mercado.rebaixaValidadeDias'), 3, 'o que faltava foi gravado');
    assert.equal(await prisma.jornadaTrabalho.count({ where: { empresaId: empresa.id, nome: 'Comercial 44h (seg–sáb)' } }), 1);
    const antes = await prisma.categoria.count({ where: { empresaId: empresa.id } });
    await inj('POST', '/parametros/modelos/MERCADO/aplicar');
    assert.equal(await prisma.categoria.count({ where: { empresaId: empresa.id } }), antes, 'aplicar de novo não duplica');
    assert.equal(await prisma.jornadaTrabalho.count({ where: { empresaId: empresa.id, nome: 'Comercial 44h (seg–sáb)' } }), 1);
    await inj('POST', '/parametros/modelos/ALIMENTACAO/aplicar');
    assert.deepEqual((await prisma.setorProducao.findMany({ where: { empresaId: empresa.id }, orderBy: { ordem: 'asc' } })).map((s) => s.nome), ['Cozinha', 'Bar']);
    assert.equal((await inj('POST', '/parametros/modelos/XYZ/aplicar')).statusCode, 404);
    assert.equal(await prisma.categoria.count({ where: { empresaId: outra.id } }), 0, 'outra empresa intacta');
  } finally {
    await app.close();
    for (const empresaId of [empresa.id, outra.id]) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      for (const del of [
        () => prisma.painelEnvio.deleteMany({ where: { empresaId } }), () => prisma.bancoHorasLancamento.deleteMany({ where: { empresaId } }),
        () => prisma.escalaDia.deleteMany({ where: { empresaId } }), () => prisma.ponto.deleteMany({ where: { empresaId } }), () => prisma.folha.deleteMany({ where: { empresaId } }),
        () => prisma.funcionario.deleteMany({ where: { empresaId } }), () => prisma.jornadaTrabalho.deleteMany({ where: { empresaId } }),
        () => prisma.setorProducao.deleteMany({ where: { empresaId } }), () => prisma.parametroHistorico.deleteMany({ where: { empresaId } }), () => prisma.parametro.deleteMany({ where: { empresaId } }),
        () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.venda.deleteMany({ where: { empresaId } }),
        () => prisma.produto.deleteMany({ where: { empresaId } }), () => prisma.tipoProduto.deleteMany({ where: { empresaId } }),
        () => prisma.unidade.deleteMany({ where: { empresaId } }), () => prisma.dimensao.deleteMany({ where: { empresaId } }), () => prisma.categoria.deleteMany({ where: { empresaId } }),
        () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
