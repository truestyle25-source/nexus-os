/**
 * 10/12/2026 — Aceite dos Termos/Privacidade e exclusão automática após o cancelamento.
 *
 *  1. Linha do tempo (pura): aviso no dia 30, último aviso no dia 83, anonimização no dia 90,
 *     uma etapa por vez e nunca pulando uma.
 *  2. Cadastro com "Li e aceito" grava o aceite (versão, data, IP); sem a caixa, o gestor
 *     vê pendente e aceita no sistema; funcionário comum não aceita pela empresa.
 *  3. Exclusão: desligada não mexe em nada; ligada avisa, avisa de novo e só então anonimiza
 *     clientes e usuários, sem repetir; empresa reativada não é tocada.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { termosRoutes, VERSAO_TERMOS } from '../src/modules/termos/termos.routes.js';
import { proximaEtapa, processarExclusoes, referenciaExclusao } from '../src/modules/assinatura/exclusao-dados.service.js';
import { esquecerAcesso } from '../src/modules/assinatura/acesso.service.js';
import { classificarErro } from '../src/lib/resposta-erro.js';

const DIA = 86_400_000;

test('exclusão: linha do tempo 30 / 83 / 90 dias, uma etapa por vez', () => {
  const c = new Date('2027-01-01T12:00:00Z');
  const em = (dias: number) => new Date(c.getTime() + dias * DIA);
  assert.equal(proximaEtapa(c, [], em(29)), null);
  assert.equal(proximaEtapa(c, [], em(30)), 'AVISO_FIM_EXPORTACAO');
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO'], em(82)), null);
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO'], em(83)), 'AVISO_FINAL');
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL'], em(89)), null);
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL'], em(90)), 'ANONIMIZADA');
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL', 'ANONIMIZADA'], em(400)), null);
  // Servidor parado por meses: mesmo assim faz o primeiro aviso antes, nunca pula direto para anonimizar.
  assert.equal(proximaEtapa(c, [], em(200)), 'AVISO_FIM_EXPORTACAO');
  assert.equal(proximaEtapa(c, ['AVISO_FIM_EXPORTACAO'], em(200)), 'AVISO_FINAL');
});

test('exclusão: quem conta (cancelou ou bloqueado por atraso) e de quando', () => {
  const d = new Date('2027-01-10T12:00:00Z');
  assert.deepEqual(referenciaExclusao({ status: 'CANCELADA', canceladaEm: d, atrasadaDesde: null }), { motivo: 'CANCELADA', desde: d });
  // Atraso: conta do dia do bloqueio (atrasado desde + 3 dias de carência).
  assert.deepEqual(referenciaExclusao({ status: 'ATRASADA', canceladaEm: null, atrasadaDesde: d }), { motivo: 'ATRASADA', desde: new Date(d.getTime() + 3 * DIA) });
  assert.equal(referenciaExclusao({ status: 'ATIVA', canceladaEm: d, atrasadaDesde: null }), null, 'em dia: nunca');
  assert.equal(referenciaExclusao({ status: 'TRIAL', canceladaEm: null, atrasadaDesde: null }), null, 'teste grátis vencido: nunca');
  assert.equal(referenciaExclusao({ status: 'EXPIRADA', canceladaEm: null, atrasadaDesde: null }), null);
  assert.equal(referenciaExclusao({ status: 'ATRASADA', isenta: true, canceladaEm: null, atrasadaDesde: d }), null, 'isenta: nunca');
});

test('aceite dos termos no cadastro e no sistema; exclusão automática com avisos', async () => {
  const sufixo = randomUUID().slice(0, 8);
  const envAntes = { ...process.env };
  delete process.env.RESEND_API_KEY; // e-mails não saem de verdade (o envio volta "não enviado")
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.register(termosRoutes);
  await app.ready();

  const empresas: string[] = [];
  try {
    // 1) Cadastro com a caixa marcada: o aceite nasce junto com a empresa.
    const reg = await app.inject({
      method: 'POST', url: '/auth/register-company', remoteAddress: '198.51.100.7', headers: { 'user-agent': 'TesteNavegador/1.0' },
      payload: { nomeEmpresa: `Mercado ${sufixo}`, nome: 'Ana Gestora', email: `ana-${sufixo}@teste.local`, senha: 'senha-forte-123', aceiteTermos: true },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const empA = reg.json().usuario.empresaId as string;
    empresas.push(empA);
    const aceite = await prisma.aceiteTermosNexus.findFirst({ where: { empresaId: empA } });
    assert.ok(aceite, 'aceite gravado');
    assert.equal(aceite!.versaoTermos, VERSAO_TERMOS);
    assert.equal(aceite!.canal, 'CADASTRO');
    assert.equal(aceite!.usuarioEmail, `ana-${sufixo}@teste.local`);
    assert.equal(aceite!.userAgent, 'TesteNavegador/1.0');
    const sitA = await app.inject({ method: 'GET', url: '/termos/situacao', headers: { authorization: `Bearer ${reg.json().token}` } });
    assert.equal(sitA.statusCode, 200, sitA.body);
    assert.equal(sitA.json().aceito, true);

    // 2) Cadastro sem a caixa (cliente antigo): pendente; o gestor aceita no sistema.
    const reg2 = await app.inject({
      method: 'POST', url: '/auth/register-company',
      payload: { nomeEmpresa: `Loja ${sufixo}`, nome: 'Bruno', email: `bruno-${sufixo}@teste.local`, senha: 'senha-forte-123' },
    });
    assert.equal(reg2.statusCode, 201, reg2.body);
    const empB = reg2.json().usuario.empresaId as string;
    empresas.push(empB);
    const HB = { authorization: `Bearer ${reg2.json().token}` };
    const sitB = (await app.inject({ method: 'GET', url: '/termos/situacao', headers: HB })).json();
    assert.equal(sitB.aceito, false);
    assert.equal(sitB.podeAceitar, true);
    const ac = await app.inject({ method: 'POST', url: '/termos/aceitar', headers: HB });
    assert.equal(ac.statusCode, 200, ac.body);
    assert.equal(ac.json().jaAceito, false);
    assert.equal((await app.inject({ method: 'POST', url: '/termos/aceitar', headers: HB })).json().jaAceito, true, 'não duplica');
    assert.equal(await prisma.aceiteTermosNexus.count({ where: { empresaId: empB } }), 1);

    // Funcionário comum não aceita em nome da empresa.
    await prisma.usuario.update({ where: { id: reg2.json().usuario.id }, data: { cargo: 'CAIXA' } });
    assert.equal((await app.inject({ method: 'POST', url: '/termos/aceitar', headers: HB })).statusCode, 403);

    // 3) Exclusão automática da empresa A, cancelada há 30 dias.
    const cancelada = new Date(Date.now() - 30 * DIA - 60_000);
    await prisma.assinatura.update({ where: { empresaId: empA }, data: { status: 'CANCELADA', canceladaEm: cancelada } });
    const cliente = await prisma.cliente.create({ data: { empresaId: empA, nome: 'Carla Cliente', documento: '12345678909', telefone: '43999990000', email: 'carla@teste.local', endereco: 'Rua A, 1' } });

    // Desligada: só calcula.
    const seco = await processarExclusoes(new Date(), { executar: false });
    assert.ok(seco.plano.some((p) => p.empresaId === empA && p.etapa === 'AVISO_FIM_EXPORTACAO'));
    assert.equal(await prisma.exclusaoDados.count({ where: { empresaId: empA } }), 0, 'desligada não grava nada');

    // Dia 30: primeiro aviso (uma vez só, mesmo rodando duas vezes).
    await processarExclusoes(new Date(), { executar: true });
    await processarExclusoes(new Date(), { executar: true });
    const etapas = async () => (await prisma.exclusaoDados.findMany({ where: { empresaId: empA }, orderBy: { createdAt: 'asc' } })).map((e) => e.etapa);
    assert.deepEqual(await etapas(), ['AVISO_FIM_EXPORTACAO']);
    assert.equal((await prisma.cliente.findUnique({ where: { id: cliente.id } }))!.nome, 'Carla Cliente', 'aviso não apaga nada');

    // Dia 83 e dia 90.
    await processarExclusoes(new Date(cancelada.getTime() + 83 * DIA + 60_000), { executar: true });
    assert.deepEqual(await etapas(), ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL']);
    await processarExclusoes(new Date(cancelada.getTime() + 90 * DIA + 60_000), { executar: true });
    assert.deepEqual(await etapas(), ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL', 'ANONIMIZADA']);

    const c2 = await prisma.cliente.findUnique({ where: { id: cliente.id } });
    assert.match(c2!.nome, /^\[Titular anonimizado/);
    assert.equal(c2!.documento, null);
    assert.equal(c2!.email, null);
    const u = await prisma.usuario.findFirst({ where: { empresaId: empA } });
    assert.match(u!.email, /@anonimizado\.invalid$/);
    assert.equal(u!.status, 'INATIVO');
    const reg3 = (await prisma.exclusaoDados.findFirst({ where: { empresaId: empA, etapa: 'ANONIMIZADA' } }))!.detalhes as any;
    assert.equal(reg3.clientes, 1);
    assert.equal(reg3.usuarios, 1);
    // O login antigo não entra mais.
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: `ana-${sufixo}@teste.local`, senha: 'senha-forte-123' } });
    assert.notEqual(login.statusCode, 200);

    // Empresa B parou de pagar: bloqueada no dia 3; avisos e anonimização contam do bloqueio.
    const atrasoDesde = new Date(Date.now() - 33 * DIA - 60_000);
    await prisma.assinatura.update({ where: { empresaId: empB }, data: { status: 'ATRASADA', atrasadaDesde: atrasoDesde } });
    const bloqueio = new Date(atrasoDesde.getTime() + 3 * DIA);
    await processarExclusoes(new Date(), { executar: true });
    const eB = async () => (await prisma.exclusaoDados.findMany({ where: { empresaId: empB }, orderBy: { createdAt: 'asc' } })).map((e) => e.etapa);
    assert.deepEqual(await eB(), ['AVISO_FIM_EXPORTACAO']);
    assert.equal((await prisma.exclusaoDados.findFirst({ where: { empresaId: empB } }))!.canceladaEm.getTime(), bloqueio.getTime(), 'conta do bloqueio');
    // Pagou: sai de ATRASADA e nada mais acontece, mesmo muito depois.
    await prisma.assinatura.update({ where: { empresaId: empB }, data: { status: 'ATIVA', atrasadaDesde: null } });
    await processarExclusoes(new Date(bloqueio.getTime() + 120 * DIA), { executar: true });
    assert.deepEqual(await eB(), ['AVISO_FIM_EXPORTACAO']);
    // Atrasou de novo e não pagou: contagem nova, até a anonimização; a assinatura vira CANCELADA
    // com a mesma data de partida (sem cobrança no Asaas neste teste) e a contagem não recomeça.
    await prisma.assinatura.update({ where: { empresaId: empB }, data: { status: 'ATRASADA', atrasadaDesde: atrasoDesde, canceladaEm: null } });
    await prisma.exclusaoDados.deleteMany({ where: { empresaId: empB } });
    await processarExclusoes(new Date(), { executar: true });
    await processarExclusoes(new Date(bloqueio.getTime() + 83 * DIA + 60_000), { executar: true });
    await processarExclusoes(new Date(bloqueio.getTime() + 90 * DIA + 60_000), { executar: true });
    assert.deepEqual(await eB(), ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL', 'ANONIMIZADA']);
    const asB = await prisma.assinatura.findUnique({ where: { empresaId: empB } });
    assert.equal(asB!.status, 'CANCELADA');
    assert.equal(asB!.canceladaEm!.getTime(), bloqueio.getTime());
    await processarExclusoes(new Date(bloqueio.getTime() + 200 * DIA), { executar: true });
    assert.equal(await prisma.exclusaoDados.count({ where: { empresaId: empB } }), 3, 'não recomeça');
    assert.match((await prisma.usuario.findFirst({ where: { empresaId: empB } }))!.email, /@anonimizado\.invalid$/);
    await prisma.exclusaoDados.deleteMany({ where: { empresaId: empB } });

    // Empresa B reativada: mesmo com cancelamento antigo registrado, nada acontece.
    await prisma.assinatura.update({ where: { empresaId: empB }, data: { status: 'ATIVA', atrasadaDesde: null, canceladaEm: new Date(Date.now() - 200 * DIA) } });
    await processarExclusoes(new Date(), { executar: true });
    assert.equal(await prisma.exclusaoDados.count({ where: { empresaId: empB } }), 0);
  } finally {
    process.env = envAntes;
    esquecerAcesso();
    for (const id of empresas) {
      await prisma.exclusaoDados.deleteMany({ where: { empresaId: id } });
      await prisma.aceiteTermosNexus.deleteMany({ where: { empresaId: id } });
      await prisma.cliente.deleteMany({ where: { empresaId: id } });
      await prisma.auditoria.deleteMany({ where: { empresaId: id } });
      await prisma.assinatura.deleteMany({ where: { empresaId: id } });
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } });
      await prisma.sessaoLogin.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } });
      await prisma.categoria.deleteMany({ where: { empresaId: id } });
      await prisma.estoque.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId: id } });
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});
