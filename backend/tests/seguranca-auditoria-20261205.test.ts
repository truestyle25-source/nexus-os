/**
 * Auditoria de segurança de 05/12/2026 — testes das correções que não dependem do banco.
 *  - conteúdo do upload confere com a extensão (magic bytes);
 *  - assinatura do aviso do Mercado Pago (x-signature);
 *  - limite geral de requisições por IP.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { validaConteudo } from '../src/lib/storage.js';
import { assinaturaMercadoPagoValida } from '../src/modules/integracoes/central/central.routes.js';
import { criarLimiteGeralPorIp } from '../src/middlewares/rateLimiter.js';

test('upload: aceita o arquivo de verdade e recusa o renomeado', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const pdf = Buffer.from('%PDF-1.7\n...');
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  const exe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00');
  assert.doesNotThrow(() => validaConteudo(png, 'foto.png'));
  assert.doesNotThrow(() => validaConteudo(pdf, 'contrato.PDF'));
  assert.doesNotThrow(() => validaConteudo(zip, 'planilha.xlsx'));
  assert.doesNotThrow(() => validaConteudo(Buffer.from('nome;valor\nA;1\n'), 'dados.csv'));
  assert.doesNotThrow(() => validaConteudo(Buffer.from('﻿<?xml version="1.0"?><nfeProc/>'), 'nota.xml'));
  assert.throws(() => validaConteudo(html, 'foto.png'), /não é um \.png/);
  assert.throws(() => validaConteudo(exe, 'contrato.pdf'), /não é um \.pdf/);
  assert.throws(() => validaConteudo(html, 'lista.csv'), /não é um \.csv/);
  assert.throws(() => validaConteudo(Buffer.from([0, 1, 2]), 'texto.txt'), /não é um \.txt/);
  assert.throws(() => validaConteudo(exe, 'programa.exe'), /não permitido/);
});

test('Mercado Pago: só aceita aviso com a assinatura certa', () => {
  const segredo = 'segredo-de-teste-' + Math.random().toString(36).slice(2);
  const ts = String(Math.floor(Date.now() / 1000));
  const assinar = (texto: string, s = segredo) => createHmac('sha256', s).update(texto).digest('hex');
  const v1 = assinar(`id:123456;request-id:req-1;ts:${ts};`);
  assert.equal(assinaturaMercadoPagoValida({ assinatura: `ts=${ts},v1=${v1}`, requestId: 'req-1', dataId: '123456', segredo }), true);
  // id alfanumérico vai em minúsculas no texto assinado
  const v1b = assinar(`id:abc123;ts:${ts};`);
  assert.equal(assinaturaMercadoPagoValida({ assinatura: `ts=${ts},v1=${v1b}`, requestId: undefined, dataId: 'ABC123', segredo }), true);
  assert.equal(assinaturaMercadoPagoValida({ assinatura: `ts=${ts},v1=${v1}`, requestId: 'req-1', dataId: '999999', segredo }), false, 'outro pagamento');
  assert.equal(assinaturaMercadoPagoValida({ assinatura: `ts=${ts},v1=${assinar(`id:123456;request-id:req-1;ts:${ts};`, 'chute')}`, requestId: 'req-1', dataId: '123456', segredo }), false, 'segredo errado');
  assert.equal(assinaturaMercadoPagoValida({ assinatura: undefined, requestId: 'req-1', dataId: '123456', segredo }), false, 'sem cabeçalho');
  assert.equal(assinaturaMercadoPagoValida({ assinatura: 'lixo', requestId: 'req-1', dataId: '123456', segredo }), false, 'cabeçalho inválido');
});

test('limite geral por IP: barra o excesso, libera na janela seguinte e ignora /health e webhooks', async () => {
  let agora = 1_000_000;
  const limite = criarLimiteGeralPorIp({ API_LIMITE_IP_MINUTO: '3' } as any, () => agora);
  const req = (url: string, ip = '203.0.113.9') => ({ method: 'GET', url, ip, headers: {}, socket: { remoteAddress: ip }, log: { warn() {} } }) as any;
  const resp = () => { const r: any = { status: 0, headers: {} as Record<string, string> }; r.header = (k: string, v: string) => { r.headers[k] = v; return r; }; r.status = (s: number) => { r.codigo = s; return r; }; r.send = () => r; return r; };
  const codigos: number[] = [];
  for (let i = 0; i < 5; i++) { const r = resp(); await limite(req('/produtos'), r); codigos.push(r.codigo ?? 200); }
  assert.deepEqual(codigos, [200, 200, 200, 429, 429]);
  { const r = resp(); await limite(req('/produtos', '203.0.113.10'), r); assert.equal(r.codigo ?? 200, 200, 'outro IP tem a própria conta'); }
  { const r = resp(); await limite(req('/health'), r); assert.equal(r.codigo ?? 200, 200); }
  { const r = resp(); await limite(req('/integracoes/asaas/webhook/abc'), r); assert.equal(r.codigo ?? 200, 200); }
  agora += 60_001;
  { const r = resp(); await limite(req('/produtos'), r); assert.equal(r.codigo ?? 200, 200, 'janela nova'); }
  const desligado = criarLimiteGeralPorIp({ API_LIMITE_IP_MINUTO: '0' } as any, () => agora);
  for (let i = 0; i < 10; i++) { const r = resp(); await desligado(req('/produtos'), r); assert.equal(r.codigo ?? 200, 200); }
});

// ---------------------------------------------------------------------------
// Login: acerto não conta como erro, limite por hora, aviso de login suspeito e
// links antigos de troca de senha invalidados. Só no banco de teste local.
// ---------------------------------------------------------------------------
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { hashSenha } from '../src/lib/auth.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { LIMITE_FALHAS_LOGIN_HORA } from '../src/middlewares/rateLimiter.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('login: acerto não vira "senha errada", trava por hora, avisa login suspeito e invalida links antigos', { skip: !BANCO_DE_TESTE && 'só no banco de teste local' }, async () => {
  const app = Fastify({ trustProxy: true });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.ready();
  const sufixo = randomUUID().slice(0, 8);
  const senha = 'Senha-Certa-' + sufixo;
  const empresa = await prisma.empresa.create({ data: { nome: `SEG ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const usuario = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Seg', email: `seg-${sufixo}@teste.local`, senhaHash: await hashSenha(senha), cargo: 'OPERADOR' } });
  const ip = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const login = (s: string) => app.inject({ method: 'POST', url: '/auth/login', remoteAddress: ip(), payload: { email: usuario.email, senha: s } });
  try {
    // 1) 12 logins certos seguidos: nenhum bloqueio e nenhuma "falha" registrada.
    for (let i = 0; i < 12; i++) assert.equal((await login(senha)).statusCode, 200, `login certo ${i + 1}`);
    assert.equal(await prisma.loginAttempt.count({ where: { email: usuario.email, sucesso: false } }), 0, 'acerto não pode contar como erro');

    // 2) 6 senhas erradas e depois a certa: login suspeito na auditoria.
    for (let i = 0; i < 6; i++) assert.equal((await login('errada-' + i)).statusCode, 401);
    assert.equal((await login(senha)).statusCode, 200);
    const suspeito = await prisma.auditoria.findFirst({ where: { usuarioId: usuario.id, contexto: { startsWith: 'LOGIN SUSPEITO' } } });
    assert.ok(suspeito, 'login depois de várias senhas erradas fica na auditoria');

    // 3) Limite por hora: com LIMITE_FALHAS_LOGIN_HORA falhas na última hora, nem a senha certa entra (429).
    const antigas = Array.from({ length: LIMITE_FALHAS_LOGIN_HORA }, (_, i) => ({ ip: '198.51.100.1', email: usuario.email, sucesso: false, createdAt: new Date(Date.now() - 5 * 60_000 - i * 1000) }));
    await prisma.loginAttempt.createMany({ data: antigas });
    assert.equal((await login(senha)).statusCode, 429);
    await prisma.loginAttempt.deleteMany({ where: { email: usuario.email } });

    // 4) Troca de senha pelo link: os outros links pedidos antes deixam de valer.
    const brutos = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
    for (const b of brutos) await prisma.tokenRecuperacaoSenha.create({ data: { usuarioId: usuario.id, tokenHash: createHash('sha256').update(b).digest('hex'), expiraEm: new Date(Date.now() + 3_600_000) } });
    const r1 = await app.inject({ method: 'POST', url: '/auth/redefinir-senha', remoteAddress: ip(), payload: { token: brutos[0], novaSenha: 'Nova-Senha-' + sufixo } });
    assert.equal(r1.statusCode, 200, r1.body);
    const r2 = await app.inject({ method: 'POST', url: '/auth/redefinir-senha', remoteAddress: ip(), payload: { token: brutos[1], novaSenha: 'Outra-Senha-' + sufixo } });
    assert.equal(r2.statusCode, 400, 'link antigo não pode trocar a senha de novo');
  } finally {
    await prisma.loginAttempt.deleteMany({ where: { email: usuario.email } }).catch(() => undefined);
    await prisma.tokenRecuperacaoSenha.deleteMany({ where: { usuarioId: usuario.id } }).catch(() => undefined);
    await prisma.sessaoLogin.deleteMany({ where: { usuarioId: usuario.id } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { usuarioId: usuario.id } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { id: usuario.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
