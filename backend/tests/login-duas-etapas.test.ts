import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { hashSenha } from '../src/lib/auth.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { base32Codificar, base32Decodificar, codigoNoPasso, passoAtual, verificarCodigo, hashCodigoRecuperacao } from '../src/lib/totp.js';

test('TOTP: vetor oficial da RFC 6238 (SHA1) e janela de ±30 s', () => {
  // Segredo "12345678901234567890" da RFC; em 59 s o código de 8 dígitos é 94287082 → 6 dígitos: 287082.
  const segredo = base32Codificar(Buffer.from('12345678901234567890'));
  assert.equal(base32Decodificar(segredo).toString(), '12345678901234567890');
  assert.equal(codigoNoPasso(segredo, Math.floor(59 / 30)), '287082');
  assert.equal(codigoNoPasso(segredo, Math.floor(1111111109 / 30)), '081804');
  const agora = 1_700_000_000_000;
  const codigo = codigoNoPasso(segredo, passoAtual(agora) - 1);
  assert.equal(verificarCodigo(segredo, codigo, { agoraMs: agora }), passoAtual(agora) - 1, 'aceita o código de 30 s atrás');
  assert.equal(verificarCodigo(segredo, codigoNoPasso(segredo, passoAtual(agora) - 3), { agoraMs: agora }), null, 'recusa código velho');
  assert.equal(verificarCodigo(segredo, codigo, { agoraMs: agora, ultimoPassoUsado: passoAtual(agora) - 1 }), null, 'não aceita o mesmo código duas vezes');
  assert.equal(verificarCodigo(segredo, 'abcdef', { agoraMs: agora }), null);
});

test('Login em duas etapas: ligar, entrar com código, recuperação, bloqueio e desligar', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `2FA ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const senha = 'senha-certa-2fa';
  const email = `dono-2fa-${sufixo}@teste.local`;
  const dono = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Dono', email, senhaHash: await hashSenha(senha), cargo: 'GESTOR' } });
  let ip = 0;
  const novoIp = () => `198.51.100.${(ip++ % 200) + 1}`;
  const login = () => app.inject({ method: 'POST', url: '/auth/login', remoteAddress: novoIp(), payload: { email, senha } });
  const passo2 = (desafio: string, codigo: string) => app.inject({ method: 'POST', url: '/auth/login/dois-fatores', remoteAddress: novoIp(), payload: { desafio, codigo } });

  try {
    // Sem as duas etapas: login normal.
    const normal = await login();
    assert.equal(normal.statusCode, 200, normal.body);
    const H = { authorization: `Bearer ${normal.json().token}` };
    const status0 = await app.inject({ method: 'GET', url: '/auth/dois-fatores', headers: H });
    assert.deepEqual({ ativo: status0.json().ativo, recomendado: status0.json().recomendado }, { ativo: false, recomendado: true });

    // Configurar exige a senha.
    assert.equal((await app.inject({ method: 'POST', url: '/auth/dois-fatores/iniciar', headers: H, payload: { senhaAtual: 'errada' } })).statusCode, 401);
    const ini = await app.inject({ method: 'POST', url: '/auth/dois-fatores/iniciar', headers: H, payload: { senhaAtual: senha } });
    assert.equal(ini.statusCode, 200, ini.body);
    assert.match(ini.json().qrCode, /^data:image\/png;base64,/);
    assert.match(ini.json().otpauth, /^otpauth:\/\/totp\/NEXUS%20OS/);
    const segredo = ini.json().segredo.replace(/\s/g, '');
    const gravado = await prisma.usuario.findUniqueOrThrow({ where: { id: dono.id } });
    assert.ok(gravado.doisFatoresSegredo && !gravado.doisFatoresSegredo.includes(segredo), 'segredo cifrado no banco');
    assert.equal(gravado.doisFatoresAtivoEm, null, 'só liga depois de confirmar');
    // Ainda não ligado: login continua normal.
    assert.ok((await login()).json().token);

    assert.equal((await app.inject({ method: 'POST', url: '/auth/dois-fatores/confirmar', headers: H, payload: { codigo: '000000' } })).statusCode, 400);
    const pConf = passoAtual() - 1;
    const conf = await app.inject({ method: 'POST', url: '/auth/dois-fatores/confirmar', headers: H, payload: { codigo: codigoNoPasso(segredo, pConf) } });
    assert.equal(conf.statusCode, 200, conf.body);
    const recuperacao: string[] = conf.json().codigosRecuperacao;
    assert.equal(recuperacao.length, 10);
    assert.deepEqual((await prisma.usuario.findUniqueOrThrow({ where: { id: dono.id } })).doisFatoresRecuperacao, recuperacao.map(hashCodigoRecuperacao), 'só os hashes ficam no banco');

    // Agora a senha sozinha não abre a sessão.
    const l1 = await login();
    assert.equal(l1.statusCode, 200, l1.body);
    assert.equal(l1.json().token, undefined);
    assert.equal(l1.json().precisaDoisFatores, true);
    const desafio = l1.json().desafio as string;
    // O desafio não serve como sessão.
    assert.equal((await app.inject({ method: 'GET', url: '/auth/dois-fatores', headers: { authorization: `Bearer ${desafio}` } })).statusCode, 401);

    // O código já usado na confirmação não entra de novo; o atual entra.
    assert.equal((await passo2(desafio, codigoNoPasso(segredo, pConf))).statusCode, 401);
    const pOk = Math.max(passoAtual(), pConf + 1);
    const ok = await passo2(desafio, codigoNoPasso(segredo, pOk));
    assert.equal(ok.statusCode, 200, ok.body);
    assert.ok(ok.json().token);
    assert.equal((await app.inject({ method: 'GET', url: '/auth/dois-fatores', headers: { authorization: `Bearer ${ok.json().token}` } })).json().ativo, true);
    // Repetir o mesmo código (outra aba, alguém olhando): recusado.
    assert.equal((await passo2(desafio, codigoNoPasso(segredo, pOk))).statusCode, 401);

    // Código de recuperação vale uma vez.
    const l2 = await login();
    const rec = await passo2(l2.json().desafio, recuperacao[0].toLowerCase());
    assert.equal(rec.statusCode, 200, rec.body);
    assert.equal(rec.json().codigosRecuperacaoRestantes, 9);
    assert.equal((await passo2((await login()).json().desafio, recuperacao[0])).statusCode, 401);

    // Desafio falso / adulterado.
    assert.equal((await passo2(app.jwt.sign({ tipo: 'DESAFIO_2FA', usuarioDesafio: 'outro' } as any), '123456')).statusCode, 401);
    assert.equal((await passo2(app.jwt.sign({ id: dono.id, empresaId: empresa.id } as any), '123456')).statusCode, 401);

    // Bloqueio: 5 erros em 15 min (já houve 3 acima) → 429, mesmo com o código certo.
    const d3 = (await login()).json().desafio;
    for (let i = 0; i < 2; i++) assert.equal((await passo2(d3, "111111")).statusCode, 401);
    assert.equal((await passo2(d3, codigoNoPasso(segredo, passoAtual() + 1))).statusCode, 429);
    await prisma.loginAttempt.deleteMany({ where: { email: `2fa:${email}` } });

    // Desligar exige senha e código.
    const H2 = { authorization: `Bearer ${ok.json().token}` };
    assert.equal((await app.inject({ method: 'POST', url: '/auth/dois-fatores/desativar', headers: H2, payload: { senhaAtual: senha, codigo: '222222' } })).statusCode, 400);
    const des = await app.inject({ method: 'POST', url: '/auth/dois-fatores/desativar', headers: H2, payload: { senhaAtual: senha, codigo: recuperacao[1] } });
    assert.equal(des.statusCode, 200, des.body);
    const fim = await prisma.usuario.findUniqueOrThrow({ where: { id: dono.id } });
    assert.equal(fim.doisFatoresAtivoEm, null);
    assert.equal(fim.doisFatoresSegredo, null);
    assert.ok((await login()).json().token, 'sem as duas etapas, login normal de novo');
  } finally {
    await prisma.loginAttempt.deleteMany({ where: { email: { in: [email, `2fa:${email}`] } } });
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } });
    await app.close();
  }
});

test('Login em duas etapas: administrador desliga para quem perdeu o celular', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.ready();
  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `2FA adm ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `2FA outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const admin = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Adm', email: `adm-${sufixo}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.create({ data: { usuarioId: admin.id, modulo: 'usuarios', acao: 'editar', permitido: true } });
  const alvo = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Alvo', email: `alvo-${sufixo}@teste.local`, senhaHash: 'x', doisFatoresSegredo: 'cifrado', doisFatoresAtivoEm: new Date(), doisFatoresRecuperacao: ['h'] } });
  const deFora = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Fora', email: `fora-${sufixo}@teste.local`, senhaHash: 'x', doisFatoresAtivoEm: new Date() } });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: admin.id, empresaId: empresa.id, email: admin.email, jti: randomUUID() })}` };
  try {
    assert.equal((await app.inject({ method: 'POST', url: `/usuarios/${deFora.id}/dois-fatores/desligar`, headers: H })).statusCode, 404, 'não mexe em outra empresa');
    assert.equal((await app.inject({ method: 'POST', url: `/usuarios/${admin.id}/dois-fatores/desligar`, headers: H })).statusCode, 400);
    const r = await app.inject({ method: 'POST', url: `/usuarios/${alvo.id}/dois-fatores/desligar`, headers: H });
    assert.equal(r.statusCode, 200, r.body);
    const depois = await prisma.usuario.findUniqueOrThrow({ where: { id: alvo.id } });
    assert.equal(depois.doisFatoresAtivoEm, null);
    assert.ok(depois.sessoesValidasDesde, 'encerra as sessões abertas da pessoa');
    assert.ok((await prisma.usuario.findUniqueOrThrow({ where: { id: deFora.id } })).doisFatoresAtivoEm);
  } finally {
    await prisma.auditoria.deleteMany({ where: { empresaId: { in: [empresa.id, outra.id] } } });
    await prisma.permissao.deleteMany({ where: { usuarioId: admin.id } });
    await prisma.usuario.deleteMany({ where: { empresaId: { in: [empresa.id, outra.id] } } });
    await prisma.empresa.deleteMany({ where: { id: { in: [empresa.id, outra.id] } } });
    await app.close();
  }
});
