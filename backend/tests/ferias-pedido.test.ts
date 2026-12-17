/**
 * Pedido, aprovação e recusa de férias (17/12/2026).
 * Regras puras (avisos) e fluxo completo com banco: pedido do próprio funcionário e do RH,
 * 5 a 30 dias, choque de períodos, aprovação marca a escala, ninguém decide o próprio pedido,
 * recusa exige motivo, desistência e permissões.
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
import { avisosDoPedido } from '../src/modules/rh/ferias-pedido.service.js';
import { hojeDaEmpresa } from '../src/modules/rh/escala-banco.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

const somaDias = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('Férias: avisos do pedido (CLT 135 e 130)', () => {
  assert.deepEqual(avisosDoPedido({ de: '2027-03-01', hoje: '2027-01-01', admissao: '2025-01-10' }), [], '59 dias de aviso e mais de 1 ano: sem aviso');
  const curto = avisosDoPedido({ de: '2027-01-11', hoje: '2027-01-01', admissao: '2025-01-10' });
  assert.equal(curto.length, 1);
  assert.match(curto[0], /10 dia\(s\) de antecedência/);
  const novato = avisosDoPedido({ de: '2027-03-01', hoje: '2027-01-01', admissao: '2026-06-01' });
  assert.equal(novato.length, 1);
  assert.match(novato[0], /01\/06\/2027/);
  assert.equal(avisosDoPedido({ de: '2027-03-01', hoje: '2027-01-01', admissao: null }).length, 0, 'sem admissão: não avisa o período aquisitivo');
});

test('Férias: pedido, aprovação e recusa com banco', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fase8Routes);
  await app.ready();
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `FERP ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `FERP2 ${suf}`, cnpj: generateRandomValidCnpj() } });
  try {
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestora RH', email: `ferp-g-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    // Operador sem nenhuma permissão de RH, ligado ao próprio cadastro.
    const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Caio', email: `ferp-o-${suf}@teste.local`, senhaHash: 'x' } });
    const alheio = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `ferp-x-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const caio = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Caio', status: 'ATIVO', usuarioId: operador.id, dataAdmissao: new Date('2024-02-01T00:00:00Z') } });
    const gestoraCad = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Gestora RH', status: 'ATIVO', usuarioId: gestor.id, dataAdmissao: new Date('2023-02-01T00:00:00Z') } });
    const lia = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Lia', status: 'ATIVO', dataAdmissao: new Date('2026-10-01T00:00:00Z') } });
    const desligado = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Rui', status: 'DESLIGADO' } });

    const como = (u: { id: string; empresaId: string; email: string }) => (method: any, url: string, payload?: any) =>
      app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` }, payload });
    const rh = como(gestor); const op = como(operador); const fora = como(alheio);

    const hoje = await hojeDaEmpresa(empresa.id); // dia no fuso da empresa (Brasília), não em UTC
    const de = somaDias(hoje, 60); const ate = somaDias(hoje, 74); // 15 dias

    // 1) O próprio funcionário pede (sem permissão de RH).
    const p1 = await op('POST', '/ferias/meus-pedidos', { de, ate, observacao: 'Viagem em família' });
    assert.equal(p1.statusCode, 201, p1.body);
    assert.equal(p1.json().status, 'SOLICITADA');
    assert.equal(p1.json().dias, 15);
    assert.deepEqual(p1.json().avisos, [], 'mais de 30 dias de aviso e mais de 1 ano de casa');
    const meus = await op('GET', '/ferias/meus-pedidos');
    assert.equal(meus.statusCode, 200);
    assert.equal(meus.json().funcionario.nome, 'Caio');
    assert.equal(meus.json().pedidos.length, 1);
    assert.equal(meus.json().pedidos[0].observacao, 'Viagem em família');

    // 2) Regras do período.
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: somaDias(ate, -3), ate: somaDias(ate, 10) })).statusCode, 409, 'choque com o próprio pedido pendente');
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: somaDias(hoje, 100), ate: somaDias(hoje, 103) })).statusCode, 422, '4 dias é pouco');
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: somaDias(hoje, 100), ate: somaDias(hoje, 130) })).statusCode, 422, '31 dias é demais');
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: hoje, ate: somaDias(hoje, 10) })).statusCode, 422, 'não começa hoje');
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: somaDias(hoje, 110), ate: somaDias(hoje, 100) })).statusCode, 422, 'fim antes do início');

    // 3) Operador não vê nem decide pelo RH.
    assert.equal((await op('GET', '/rh/ferias/pedidos')).statusCode, 403);
    assert.equal((await op('POST', `/rh/ferias/pedidos/${p1.json().id}/aprovar`)).statusCode, 403);
    // Outra empresa não enxerga nem decide.
    assert.equal((await fora('POST', `/rh/ferias/pedidos/${p1.json().id}/aprovar`)).statusCode, 404);
    assert.equal((await fora('GET', '/rh/ferias/pedidos')).json().length, 0);

    // 4) RH pede em nome de Lia (menos de 1 ano de casa e pouco aviso: avisa, não bloqueia).
    const p2 = await rh('POST', '/rh/ferias/pedidos', { funcionarioId: lia.id, de: somaDias(hoje, 10), ate: somaDias(hoje, 19) });
    assert.equal(p2.statusCode, 201, p2.body);
    assert.equal(p2.json().avisos.length, 2, JSON.stringify(p2.json().avisos));
    assert.equal((await rh('POST', '/rh/ferias/pedidos', { funcionarioId: desligado.id, de, ate })).statusCode, 409, 'desligado não pede');

    // 5) Lista do RH: pendentes primeiro.
    const lista = (await rh('GET', '/rh/ferias/pedidos')).json();
    assert.equal(lista.length, 2);
    assert.ok(lista.every((x: any) => x.status === 'SOLICITADA'));

    // 6) Ninguém decide o próprio pedido.
    const p3 = await rh('POST', '/ferias/meus-pedidos', { de, ate });
    assert.equal(p3.statusCode, 201, p3.body);
    assert.equal((await rh('POST', `/rh/ferias/pedidos/${p3.json().id}/aprovar`)).statusCode, 403);
    assert.equal((await rh('POST', `/rh/ferias/pedidos/${p3.json().id}/recusar`, { motivo: 'Teste de autodecisão' })).statusCode, 403);
    assert.equal((await rh('POST', `/ferias/meus-pedidos/${p3.json().id}/desistir`)).statusCode, 200, 'mas pode desistir do próprio');
    assert.equal((await prisma.ferias.findUnique({ where: { id: p3.json().id } }))!.status, 'CANCELADA');

    // 7) Aprovação: vira AGENDADA, marca a escala; dois cliques aprovam uma vez.
    const [a1, a2] = await Promise.all([rh('POST', `/rh/ferias/pedidos/${p1.json().id}/aprovar`), rh('POST', `/rh/ferias/pedidos/${p1.json().id}/aprovar`)]);
    assert.deepEqual([a1.statusCode, a2.statusCode].sort(), [200, 409], `${a1.body} | ${a2.body}`);
    const aprovado = await prisma.ferias.findUnique({ where: { id: p1.json().id } });
    assert.equal(aprovado!.status, 'AGENDADA');
    assert.equal(aprovado!.decididoPorId, gestor.id);
    const marcados = await prisma.escalaDia.count({ where: { funcionarioId: caio.id, origem: 'FERIAS', data: { gte: de, lte: ate } } });
    assert.equal(marcados, 15, 'os 15 dias entram na escala como férias');
    assert.equal((await rh('GET', `/rh/escala/ferias?de=${de}&ate=${ate}`)).json().some((f: any) => f.id === p1.json().id), true, 'aparece nas férias lançadas');
    assert.equal((await op('POST', `/ferias/meus-pedidos/${p1.json().id}/desistir`)).statusCode, 409, 'aprovado não se retira por aqui');
    assert.equal((await op('POST', '/ferias/meus-pedidos', { de: somaDias(de, 2), ate: somaDias(de, 8) })).statusCode, 409, 'não pede em cima de férias aprovadas');

    // 8) Recusa exige motivo; recusado não marca escala e libera o período.
    assert.equal((await rh('POST', `/rh/ferias/pedidos/${p2.json().id}/recusar`, { motivo: 'não' })).statusCode, 422);
    const rc = await rh('POST', `/rh/ferias/pedidos/${p2.json().id}/recusar`, { motivo: 'Período de inventário na loja' });
    assert.equal(rc.statusCode, 200, rc.body);
    const recusado = await prisma.ferias.findUnique({ where: { id: p2.json().id } });
    assert.equal(recusado!.status, 'RECUSADA');
    assert.equal(recusado!.motivoRecusa, 'Período de inventário na loja');
    assert.equal(await prisma.escalaDia.count({ where: { funcionarioId: lia.id, origem: 'FERIAS' } }), 0);
    assert.equal((await rh('POST', `/rh/ferias/pedidos/${p2.json().id}/aprovar`)).statusCode, 409, 'recusado não se aprova depois');
    assert.equal((await rh('POST', '/rh/ferias/pedidos', { funcionarioId: lia.id, de: somaDias(hoje, 10), ate: somaDias(hoje, 19) })).statusCode, 201, 'período recusado fica livre');
    assert.equal((await rh('GET', `/rh/escala/ferias?de=${somaDias(hoje, 10)}&ate=${somaDias(hoje, 19)}`)).json().filter((f: any) => f.funcionarioId === lia.id).length, 0, 'pedido pendente/recusado não aparece como férias lançadas');

    // 9) Auditoria registra pedido, aprovação, recusa e desistência.
    const aud = await prisma.auditoria.findMany({ where: { empresaId: empresa.id, entidade: 'Ferias' }, select: { contexto: true } });
    const ctx = aud.map((a) => a.contexto ?? '');
    assert.ok(ctx.filter((c) => c === 'Pedido de férias').length >= 4);
    assert.ok(ctx.some((c) => c.startsWith('Férias aprovadas')));
    assert.ok(ctx.some((c) => c.startsWith('Férias recusadas')));
    assert.ok(ctx.some((c) => c.includes('retirado pelo funcionário')));

    // Usuário sem cadastro de funcionário recebe orientação clara.
    const semCad = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Sem cadastro', email: `ferp-s-${suf}@teste.local`, senhaHash: 'x' } });
    const sc = await como(semCad)('POST', '/ferias/meus-pedidos', { de, ate });
    assert.equal(sc.statusCode, 404);
    assert.match(sc.json().mensagem ?? sc.json().message ?? sc.body, /ligado a um cadastro/);
    assert.deepEqual((await como(semCad)('GET', '/ferias/meus-pedidos')).json(), { funcionario: null, pedidos: [] });
    void gestoraCad;
  } finally {
    await app.close();
    for (const empresaId of [empresa.id, outra.id]) {
      for (const del of [
        () => prisma.escalaDia.deleteMany({ where: { empresaId } }),
        () => prisma.ferias.deleteMany({ where: { funcionario: { empresaId } } }), () => prisma.funcionario.deleteMany({ where: { empresaId } }),
        () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
