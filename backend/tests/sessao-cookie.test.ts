/**
 * 11/12/2026 — Sessão em cookie HttpOnly (plano nota 10, etapa 0.8).
 *
 *  1. Funções puras: marcador sem assinatura, escolha do token, CSRF.
 *  2. Com SESSAO_COOKIE=1: o login grava o cookie HttpOnly, o corpo
 *     leva só o marcador, o marcador sozinho NÃO entra, o cookie entra, POST pelo
 *     cookie sem `x-nexus-app` é recusado e o logout apaga o cookie e revoga a sessão.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import cookie from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aplicarSessaoNaResposta, ehMarcador, marcadorDoToken, pareceCsrf, tokenDaRequisicao,
} from '../src/lib/sessao-cookie.js';

const JWT_FALSO = 'aaa.bbb.ccc';

test('marcador: JWT sem a assinatura não vale como sessão', () => {
  assert.equal(marcadorDoToken(JWT_FALSO), 'aaa.bbb.');
  assert.equal(ehMarcador('aaa.bbb.'), true);
  assert.equal(ehMarcador(JWT_FALSO), false);
  assert.equal(ehMarcador(''), true);
  assert.equal(ehMarcador(undefined), true);
});

test('token da requisição: cabeçalho completo primeiro, senão cookie', () => {
  assert.deepEqual(tokenDaRequisicao(`Bearer ${JWT_FALSO}`, 'x.y.z'), { token: JWT_FALSO, origem: 'cabecalho' });
  assert.deepEqual(tokenDaRequisicao('Bearer aaa.bbb.', 'x.y.z'), { token: 'x.y.z', origem: 'cookie' });
  assert.deepEqual(tokenDaRequisicao(undefined, 'x.y.z'), { token: 'x.y.z', origem: 'cookie' });
  assert.equal(tokenDaRequisicao('Bearer aaa.bbb.', undefined), null);
  assert.equal(tokenDaRequisicao(undefined, 'x.y.'), null);
});

test('CSRF: só sessão pelo cookie em método que muda dados precisa do cabeçalho do app', () => {
  assert.equal(pareceCsrf('POST', 'cookie', undefined), true);
  assert.equal(pareceCsrf('POST', 'cookie', '1'), false);
  assert.equal(pareceCsrf('GET', 'cookie', undefined), false);
  assert.equal(pareceCsrf('DELETE', 'cabecalho', undefined), false);
});

test('resposta de login: troca o token pelo marcador e grava o cookie', () => {
  let gravado = '';
  const corpo = aplicarSessaoNaResposta('/auth/login', 200, JSON.stringify({ token: JWT_FALSO, usuario: { id: 'u' } }), (v) => { gravado = v; });
  assert.equal(gravado, JWT_FALSO);
  const dados = JSON.parse(corpo);
  assert.equal(dados.token, 'aaa.bbb.');
  assert.equal(dados.sessaoCookie, true);
  assert.equal(dados.usuario.id, 'u');
  // O cadastro da empresa e o login em duas etapas também entregam a sessão no cookie.
  for (const rota of ['/auth/register-company', '/auth/login/dois-fatores']) {
    let g = '';
    aplicarSessaoNaResposta(rota, 201, JSON.stringify({ token: JWT_FALSO }), (v) => { g = v; });
    assert.equal(g, JWT_FALSO, rota);
  }
  // Outras rotas, erro e desafio de duas etapas (sem token) ficam como estão.
  const outro = JSON.stringify({ token: JWT_FALSO });
  assert.equal(aplicarSessaoNaResposta('/produtos', 200, outro, () => assert.fail('não grava')), outro);
  assert.equal(aplicarSessaoNaResposta('/auth/login', 401, outro, () => assert.fail('não grava')), outro);
  const desafio = JSON.stringify({ precisaDoisFatores: true, desafio: 'x' });
  assert.equal(aplicarSessaoNaResposta('/auth/login', 200, desafio, () => assert.fail('não grava')), desafio);
});

test('com SESSAO_COOKIE=1: login, cookie, CSRF e logout de ponta a ponta', {
  skip: process.env.RUN_PDV_DB_TEST !== '1',
}, async () => {
  process.env.SESSAO_COOKIE = '1';
  const { prisma } = await import('../src/lib/prisma.js');
  const { registerAuthentication } = await import('../src/middlewares/auth.js');
  const { authRoutes } = await import('../src/modules/auth/auth.routes.js');
  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-sessao-cookie-0123456789' });
  await app.register(registerAuthentication);
  await app.register(authRoutes);
  app.get('/teste/eu', { preHandler: [(app as any).authenticate] }, async (req: any) => ({ id: req.user.id }));
  app.post('/teste/muda', { preHandler: [(app as any).authenticate] }, async () => ({ ok: true }));
  await app.ready();

  const email = `sessao-${randomUUID()}@nexus.test`;
  let empresaId = '';
  try {
    // Empresa e usuário criados direto no banco (o cadastro pela API tem limite por IP
    // e outros testes da suíte já usam esse limite).
    const { hashSenha } = await import('../src/lib/auth.js');
    const empresa = await prisma.empresa.create({ data: { nome: 'Loja Sessão Cookie' } as any });
    empresaId = empresa.id;
    const filial = await prisma.filial.create({ data: { empresaId, nome: 'Loja Sessão Cookie', status: 'ATIVO' } as any });
    await prisma.usuario.create({ data: { empresaId, filialId: filial.id, nome: 'Dona Teste', email, senhaHash: await hashSenha('senha-forte-123'), cargo: 'GESTOR', status: 'ATIVO' } as any });

    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, senha: 'senha-forte-123' } });
    assert.equal(login.statusCode, 200, login.body);
    const marcador = login.json().token as string;
    assert.ok(ehMarcador(marcador));
    assert.equal(login.json().sessaoCookie, true);
    const cookieSessao = login.cookies.find((c) => c.name === 'nexus_sessao');
    assert.ok(cookieSessao, 'grava o cookie nexus_sessao');
    assert.equal(cookieSessao.httpOnly, true, 'HttpOnly');
    assert.equal(cookieSessao.sameSite, 'Lax');
    assert.ok(!ehMarcador(cookieSessao.value), 'o cookie leva o JWT completo');

    // O marcador sozinho (o que um script da página consegue ler) não entra.
    const soMarcador = await app.inject({ method: 'GET', url: '/teste/eu', headers: { authorization: `Bearer ${marcador}` } });
    assert.equal(soMarcador.statusCode, 401);

    const pelaSessao = await app.inject({
      method: 'GET', url: '/teste/eu',
      headers: { authorization: `Bearer ${marcador}` }, cookies: { nexus_sessao: cookieSessao.value },
    });
    assert.equal(pelaSessao.statusCode, 200, pelaSessao.body);
    assert.equal(pelaSessao.json().id, login.json().usuario.id);

    const semCabecalhoApp = await app.inject({ method: 'POST', url: '/teste/muda', cookies: { nexus_sessao: cookieSessao.value } });
    assert.equal(semCabecalhoApp.statusCode, 403, 'POST pelo cookie sem x-nexus-app é recusado (CSRF)');
    const comCabecalhoApp = await app.inject({ method: 'POST', url: '/teste/muda', cookies: { nexus_sessao: cookieSessao.value }, headers: { 'x-nexus-app': '1' } });
    assert.equal(comCabecalhoApp.statusCode, 200, comCabecalhoApp.body);

    const sair = await app.inject({ method: 'POST', url: '/auth/logout', cookies: { nexus_sessao: cookieSessao.value }, headers: { 'x-nexus-app': '1' } });
    assert.equal(sair.statusCode, 200, sair.body);
    const apagado = sair.cookies.find((c) => c.name === 'nexus_sessao');
    assert.ok(apagado && (apagado.value === '' || (apagado.maxAge ?? 1) <= 0 || (apagado.expires && apagado.expires.getTime() < Date.now())), 'o logout apaga o cookie');
    const depois = await app.inject({ method: 'GET', url: '/teste/eu', cookies: { nexus_sessao: cookieSessao.value } });
    assert.equal(depois.statusCode, 401, 'a sessão revogada não entra mais');
  } finally {
    delete process.env.SESSAO_COOKIE;
    if (empresaId) {
      const usuarios = await prisma.usuario.findMany({ where: { empresaId }, select: { id: true } });
      const ids = usuarios.map((u) => u.id);
      await prisma.sessaoLogin.deleteMany({ where: { usuarioId: { in: ids } } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId } }).catch(() => undefined);
    }
    await app.close();
    await prisma.$disconnect();
  }
});
