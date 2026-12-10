/**
 * 10/12/2026 — Política de Cancelamento e Reembolso (plano anual, texto do advogado).
 *
 *  1. Cancelada com período já pago: acesso completo até o fim dele; depois, só consulta.
 *  2. Cancelar uma assinatura em dia: não renova, o acesso segue até o fim do período pago
 *     (12 meses no anual), e a contagem da exclusão (30/83/90) só começa depois disso.
 *  3. Contratar o anual sem aceitar as condições é recusado (item 8 da política).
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
import { assinaturaRoutes } from '../src/modules/assinatura/assinatura.routes.js';
import { nivelDeAcesso } from '../src/modules/assinatura/planos.js';
import { processarExclusoes } from '../src/modules/assinatura/exclusao-dados.service.js';
import { esquecerAcesso, acessoDaEmpresa } from '../src/modules/assinatura/acesso.service.js';
import { classificarErro } from '../src/lib/resposta-erro.js';

const DIA = 86_400_000;

test('cancelada: acesso completo até o fim do período pago, depois só consulta', () => {
  const agora = new Date('2027-03-01T12:00:00Z');
  const base = { status: 'CANCELADA', trialFim: new Date('2027-01-01T00:00:00Z') };
  assert.equal(nivelDeAcesso({ ...base, canceladaEm: new Date('2027-12-01T12:00:00Z') }, agora).nivel, 'LIVRE');
  assert.match(nivelDeAcesso({ ...base, canceladaEm: new Date('2027-12-01T12:00:00Z') }, agora).motivo, /até 01\/12\/2027/);
  assert.equal(nivelDeAcesso({ ...base, canceladaEm: new Date('2027-02-01T12:00:00Z') }, agora).nivel, 'SOMENTE_LEITURA');
  assert.equal(nivelDeAcesso({ ...base, canceladaEm: null }, agora).nivel, 'SOMENTE_LEITURA');
});

test('cancelar o anual: não renova, acesso até o fim dos 12 meses; anual exige aceite', async () => {
  const sufixo = randomUUID().slice(0, 8);
  const envAntes = { ...process.env };
  delete process.env.RESEND_API_KEY;
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.register(assinaturaRoutes);
  await app.ready();

  let empresaId: string | null = null;
  try {
    const reg = await app.inject({
      method: 'POST', url: '/auth/register-company', remoteAddress: '198.51.100.9',
      payload: { nomeEmpresa: `Mercado Anual ${sufixo}`, nome: 'Carla', email: `carla-${sufixo}@teste.local`, senha: 'senha-forte-123', aceiteTermos: true },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    empresaId = reg.json().usuario.empresaId as string;
    const H = { authorization: `Bearer ${reg.json().token}` };

    // Anual sem marcar "Li e aceito as condições": recusado antes de qualquer cobrança.
    const semAceite = await app.inject({ method: 'POST', url: '/assinatura/contratar', headers: H, payload: { plano: 'ESSENCIAL', forma: 'PIX', ciclo: 'ANUAL' } });
    assert.equal(semAceite.statusCode, 400, semAceite.body);
    assert.match(semAceite.body, /condições do plano anual/);

    // Assinatura anual em dia, paga há 2 meses.
    const pagoEm = new Date(Date.now() - 60 * DIA);
    const a = await prisma.assinatura.update({ where: { empresaId }, data: { status: 'ATIVA', ciclo: 'ANUAL', plano: 'ESSENCIAL', trialFim: new Date(Date.now() - 70 * DIA) } });
    await prisma.pagamento.create({ data: { assinaturaId: a.id, valor: 1499, status: 'PAGO', vencimento: pagoEm, pagoEm } });
    esquecerAcesso(empresaId);

    const c = await app.inject({ method: 'POST', url: '/assinatura/cancelar', headers: H });
    assert.equal(c.statusCode, 200, c.body);
    const fim = new Date(pagoEm); fim.setUTCMonth(fim.getUTCMonth() + 12);
    assert.equal(new Date(c.json().acessoAte).getTime(), fim.getTime(), 'acesso até 12 meses depois do pagamento');
    const depois = await prisma.assinatura.findUnique({ where: { empresaId } });
    assert.equal(depois!.status, 'CANCELADA');
    assert.equal(depois!.canceladaEm!.getTime(), fim.getTime());

    esquecerAcesso(empresaId);
    assert.equal((await acessoDaEmpresa(empresaId)).nivel, 'LIVRE', 'segue usando normalmente');
    const tela = (await app.inject({ method: 'GET', url: '/assinatura', headers: H })).json();
    assert.equal(tela.temCobrancaRecorrente, false, 'não oferece cancelar de novo');

    // Exclusão ligada: nada acontece durante o período pago; a contagem começa no fim dele.
    process.env.EXCLUSAO_AUTOMATICA = '1';
    await processarExclusoes(new Date(Date.now() + 100 * DIA), { executar: true });
    assert.equal(await prisma.exclusaoDados.count({ where: { empresaId } }), 0, 'não conta durante o período pago');
    await processarExclusoes(new Date(fim.getTime() + 30 * DIA), { executar: true });
    assert.equal(await prisma.exclusaoDados.count({ where: { empresaId } }), 1, '1º aviso 30 dias depois do fim');

    // Teste grátis cancelado: termina na hora (não há período pago).
    await prisma.exclusaoDados.deleteMany({ where: { empresaId } });
    await prisma.assinatura.update({ where: { empresaId }, data: { status: 'TRIAL', canceladaEm: null } });
    const t = await app.inject({ method: 'POST', url: '/assinatura/cancelar', headers: H });
    assert.ok(Math.abs(new Date(t.json().acessoAte).getTime() - Date.now()) < 60_000);
  } finally {
    process.env = envAntes;
    esquecerAcesso();
    if (empresaId) {
      const id = empresaId;
      await prisma.exclusaoDados.deleteMany({ where: { empresaId: id } });
      await prisma.aceiteTermosNexus.deleteMany({ where: { empresaId: id } });
      await prisma.cliente.deleteMany({ where: { empresaId: id } });
      await prisma.auditoria.deleteMany({ where: { empresaId: id } });
      await prisma.pagamento.deleteMany({ where: { assinatura: { empresaId: id } } });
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
