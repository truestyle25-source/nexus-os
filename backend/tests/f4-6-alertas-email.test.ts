import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { enviarResumosDeAlertas, montarResumo } from '../src/modules/ia/alertas-email.js';

// Fase 4 · plano 6 — resumo dos alertas por e-mail, só para quem pediu em Minha conta.

test('6: resumo escapa HTML e diz como parar', () => {
  const m = montarResumo('Ana', 'Loja <X>', [{ titulo: 'Estoque <b>baixo</b>', mensagem: 'Café: 2 un.', prioridade: 'ALTA', createdAt: new Date() }]);
  assert.match(m.assunto, /1 alerta novo/);
  assert.ok(!m.html.includes('<b>baixo</b>'));
  assert.match(m.html, /&lt;b&gt;baixo/);
  assert.match(m.texto, /Minha conta/);
});

test('6: preferência em Minha conta e envio do resumo (enviado, falhou, sem canal)', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F46 email ${suf}`, cnpj: generateRandomValidCnpj() } });
  const ana = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Ana', email: `f46-ana-${suf}@teste.local`, senhaHash: 'x' } });
  const beto = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Beto', email: `f46-beto-${suf}@teste.local`, senhaHash: 'x' } });
  const h = { authorization: `Bearer ${app.jwt.sign({ id: ana.id, empresaId: empresa.id, email: ana.email })}` };

  const fetchOriginal = globalThis.fetch;
  const chaveOriginal = process.env.RESEND_API_KEY;
  const enviados: any[] = [];
  let respostaResend = 200;
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).includes('api.resend.com')) {
      enviados.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: respostaResend });
    }
    return fetchOriginal(url, init);
  }) as typeof fetch;

  try {
    // Preferência: desligada por padrão; a própria pessoa liga
    assert.equal((await app.inject({ method: 'GET', url: '/auth/me/alertas-email', headers: h })).json().alertasPorEmail, false);
    const liga = await app.inject({ method: 'PUT', url: '/auth/me/alertas-email', headers: h, payload: { alertasPorEmail: true } });
    assert.equal(liga.statusCode, 200, liga.body);
    assert.equal(liga.json().alertasPorEmail, true);

    const alerta = (usuarioId: string, titulo: string) => prisma.notificacao.create({ data: { empresaId: empresa.id, usuarioId, tipo: 'ESTOQUE_BAIXO', prioridade: 'ALTA', titulo, mensagem: 'Repor' } });
    await alerta(ana.id, `A1 ${suf}`);
    await alerta(ana.id, `A2 ${suf}`);
    await alerta(beto.id, `B1 ${suf}`);
    const minhas = () => prisma.notificacao.findMany({ where: { empresaId: empresa.id, usuarioId: ana.id } });

    // Sem canal de e-mail: não envia, não conta tentativa, registra o motivo
    delete process.env.RESEND_API_KEY;
    await enviarResumosDeAlertas();
    assert.equal(enviados.length, 0);
    assert.ok((await minhas()).every((n) => n.emailEnviadoEm === null && n.emailTentativas === 0 && /configurado/.test(n.emailErro ?? '')));

    // Provedor recusou: falhou, conta tentativa, não marca como enviado
    process.env.RESEND_API_KEY = 'chave-de-teste';
    respostaResend = 500;
    await enviarResumosDeAlertas();
    const paraAna = () => enviados.filter((e) => e.to[0] === ana.email);
    assert.equal(paraAna().length, 1);
    assert.ok((await minhas()).every((n) => n.emailEnviadoEm === null && n.emailTentativas === 1 && n.emailErro));

    // Enviado: UM e-mail com os 2 alertas, só para quem pediu
    respostaResend = 200;
    await enviarResumosDeAlertas();
    assert.equal(paraAna().length, 2);
    assert.match(paraAna()[1].subject, /2 alertas novos/);
    assert.ok(paraAna()[1].text.includes(`A1 ${suf}`) && paraAna()[1].text.includes(`A2 ${suf}`));
    assert.equal(enviados.filter((e) => e.to[0] === beto.email).length, 0, 'Beto não pediu');
    assert.ok((await minhas()).every((n) => n.emailEnviadoEm !== null && n.emailErro === null));

    // Nada novo: não manda de novo
    await enviarResumosDeAlertas();
    assert.equal(paraAna().length, 2);

    // Desligou: não recebe mais
    await app.inject({ method: 'PUT', url: '/auth/me/alertas-email', headers: h, payload: { alertasPorEmail: false } });
    await alerta(ana.id, `A3 ${suf}`);
    await enviarResumosDeAlertas();
    assert.equal(paraAna().length, 2);
  } finally {
    globalThis.fetch = fetchOriginal;
    if (chaveOriginal === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = chaveOriginal;
    await prisma.usuario.updateMany({ where: { empresaId: empresa.id }, data: { alertasPorEmail: false } });
    await app.close();
  }
});
