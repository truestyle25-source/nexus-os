import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { consumidorAuthRoutes } from '../src/modules/clube/consumidor-auth.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { avisoConfiguracaoProxy } from '../src/lib/client-ip.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { generateRandomValidCpf } from '../src/domain/cpf.js';

// P13 — limites por IP: diagnóstico da cadeia de proxies (para definir
// TRUST_PROXY_HOPS sem chute), aviso quando falta a configuração e cadastro do
// Clube que não barra clientes de uma mesma loja.

const ipAleatorio = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

test('P13: aviso aparece só quando falta a configuração de proxy', () => {
  assert.match(avisoConfiguracaoProxy({}) ?? '', /forjado/);
  assert.equal(avisoConfiguracaoProxy({ TRUST_PROXY_HOPS: '1' }), null);
  assert.equal(avisoConfiguracaoProxy({ CLIENT_IP_HEADER: 'cf-connecting-ip' }), null);
});

test('P13: diagnóstico mostra o IP para 0..3 proxies e é só de administrador', async () => {
  const app = Fastify({ trustProxy: true });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.ready();
  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P13 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const criar = (nome: string, perms: Array<[string, string]>) => prisma.usuario.create({ data: { empresaId: empresa.id, nome, email: `p13-${nome}-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: perms.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) } } });
  const adm = await criar('adm', [['empresa', 'administrar']]);
  const comum = await criar('comum', [['vendas', 'visualizar']]);
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  try {
    const r = await app.inject({ method: 'GET', url: '/auth/diagnostico-ip', remoteAddress: '10.0.0.2', headers: { ...H(adm), 'x-forwarded-for': '203.0.113.9, 172.16.0.5' } });
    assert.equal(r.statusCode, 200, r.body);
    const d = r.json();
    assert.deepEqual(d.ipComProxiesConfiaveis, { 0: '10.0.0.2', 1: '172.16.0.5', 2: '203.0.113.9', 3: '203.0.113.9' });
    assert.equal(d.enderecosNoXForwardedFor, 2);
    assert.equal(d.ipUsadoHoje, '203.0.113.9');
    assert.equal(typeof d.cabecalhosDeProxy['cf-connecting-ip'], 'boolean');
    assert.equal((await app.inject({ method: 'GET', url: '/auth/diagnostico-ip', headers: H(comum) })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/auth/diagnostico-ip' })).statusCode, 401);
  } finally {
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

async function appDoClube() {
  const antes = { h: process.env.NEXUS_CLUB_HABILITADO, j: process.env.NEXUS_CLUB_JWT_SECRET, c: process.env.NEXUS_CLUB_CPF_CHAVE, r: process.env.RESEND_API_KEY };
  process.env.NEXUS_CLUB_HABILITADO = 'true';
  process.env.NEXUS_CLUB_JWT_SECRET = randomBytes(32).toString('hex');
  process.env.NEXUS_CLUB_CPF_CHAVE = randomBytes(32).toString('hex');
  delete process.env.RESEND_API_KEY; // nenhum e-mail sai do teste
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(consumidorAuthRoutes);
  await app.ready();
  const restaurar = async () => {
    for (const [k, v] of [['NEXUS_CLUB_HABILITADO', antes.h], ['NEXUS_CLUB_JWT_SECRET', antes.j], ['NEXUS_CLUB_CPF_CHAVE', antes.c], ['RESEND_API_KEY', antes.r]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await app.close();
  };
  return { app, restaurar };
}

test('P13: cadastro do Clube não barra vários clientes da mesma loja (mesmo IP)', async () => {
  const { app, restaurar } = await appDoClube();
  const sufixo = randomUUID().slice(0, 8);
  try {
    // Corpo incompleto (sem senha): passa pelo limite por IP e para na validação, sem gravar nada.
    const loja = ipAleatorio();
    for (let i = 0; i < 8; i++) {
      const r = await app.inject({ method: 'POST', url: '/club/auth/cadastro', remoteAddress: loja, payload: { nome: 'Cliente', cpf: generateRandomValidCpf(), email: `p13-loja-${i}-${sufixo}@teste.local` } });
      assert.equal(r.statusCode, 400, `cliente ${i + 1} da loja: ${r.statusCode}`);
    }
  } finally {
    await prisma.rateLimitJanela.deleteMany({ where: { chave: { startsWith: 'club:cadastro' } } }).catch(() => undefined);
    await restaurar();
  }
});

test('P13: cadastro do Clube segura repetição por CPF e e-mail, sem punir quem corrige erro de digitação', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test (publica termos)' }, async () => {
  const { app, restaurar } = await appDoClube();
  const sufixo = randomUUID().slice(0, 8);
  const ultima = async (tipo: 'TERMOS_USO' | 'POLITICA_PRIVACIDADE') => (await prisma.termoVersao.findFirst({ where: { tipo, empresaId: null }, orderBy: { versao: 'desc' } }))?.versao ?? 0;
  await prisma.termoVersao.create({ data: { tipo: 'TERMOS_USO', versao: (await ultima('TERMOS_USO')) + 1, texto: `Termos P13 ${sufixo}` } });
  await prisma.termoVersao.create({ data: { tipo: 'POLITICA_PRIVACIDADE', versao: (await ultima('POLITICA_PRIVACIDADE')) + 1, texto: `Política P13 ${sufixo}` } });
  const aceites: string[] = (await app.inject({ method: 'GET', url: '/club/termos/vigentes' })).json().termos.map((t: any) => t.id);
  const emails: string[] = [];
  const cadastro = (cpf: string, email: string, over: Record<string, unknown> = {}) => {
    emails.push(email);
    return app.inject({ method: 'POST', url: '/club/auth/cadastro', remoteAddress: ipAleatorio(), payload: { nome: 'Cliente P13', cpf, email, senha: 'SenhaForte123', celular: '(11) 99999-0000', aceites, ...over } });
  };
  try {
    // Erros de digitação não contam: 3 tentativas inválidas e depois a certa passa.
    const cpf = generateRandomValidCpf(); const email = `p13-maria-${sufixo}@teste.local`;
    assert.equal((await cadastro(cpf, email, { senha: 'fraca' })).statusCode, 400);
    assert.equal((await cadastro(cpf, email, { aceites: [] })).statusCode, 400);
    assert.equal((await cadastro(cpf, email, { senha: 'abcdefgh' })).statusCode, 400);
    assert.equal((await cadastro(cpf, email)).statusCode, 202, 'quem corrige o erro consegue se cadastrar');
    // Mesmo CPF com e-mails e IPs diferentes: 3 tentativas válidas por hora, a 4ª é bloqueada.
    const porCpf = [202];
    for (let i = 0; i < 3; i++) porCpf.push((await cadastro(cpf, `p13-outro-${i}-${sufixo}@teste.local`)).statusCode);
    assert.deepEqual(porCpf, [202, 202, 202, 429]);
    // Mesmo e-mail com CPFs e IPs diferentes: idem.
    const emailRepetido = `p13-repetido-${sufixo}@teste.local`;
    const porEmail = [];
    for (let i = 0; i < 4; i++) porEmail.push((await cadastro(generateRandomValidCpf(), emailRepetido)).statusCode);
    assert.deepEqual(porEmail, [202, 202, 202, 429]);
    // O CPF nunca fica em texto na chave do limite.
    const linhas = await prisma.rateLimitJanela.findMany({ where: { chave: { startsWith: 'club:cadastro-cpf' } }, select: { chave: true } });
    assert.ok(linhas.length > 0 && linhas.every((l) => !l.chave.includes(cpf)));
  } finally {
    const contas = await prisma.contaConsumidor.findMany({ where: { email: { in: emails } }, select: { id: true } });
    const ids = contas.map((c) => c.id);
    await prisma.termoAceite.deleteMany({ where: { consumidorId: { in: ids } } }).catch(() => undefined);
    await prisma.consumidorToken.deleteMany({ where: { consumidorId: { in: ids } } }).catch(() => undefined);
    await prisma.contaConsumidor.deleteMany({ where: { id: { in: ids } } }).catch(() => undefined);
    await prisma.rateLimitJanela.deleteMany({ where: { chave: { startsWith: 'club:cadastro' } } }).catch(() => undefined);
    await restaurar();
  }
});
