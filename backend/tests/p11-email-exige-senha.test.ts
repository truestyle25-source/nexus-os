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

// P11 — trocar o e-mail da conta (chave da recuperação de senha) exige a
// senha atual. Só o token da sessão não basta. Trocar só o nome segue livre.

test('P11: troca de e-mail exige a senha atual, com limite de tentativas pela conta', async () => {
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
  const empresa = await prisma.empresa.create({ data: { nome: `P11 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const senha = 'senha-certa-123';
  const criar = (nome: string) => prisma.usuario.create({ data: { empresaId: empresa.id, nome, email: `p11-${nome}-${sufixo}@teste.local`, senhaHash: '' } });
  const hash = await hashSenha(senha);
  const dono = await prisma.usuario.update({ where: { id: (await criar('dono')).id }, data: { senhaHash: hash } });
  const outro = await prisma.usuario.update({ where: { id: (await criar('outro')).id }, data: { senhaHash: hash } });
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const put = (payload: unknown, ip = '198.51.100.11', u = dono) => app.inject({ method: 'PUT', url: '/auth/me', headers: H(u), remoteAddress: ip, payload: payload as any });
  const emailNovo = `p11-novo-${sufixo}@teste.local`;
  const emailDoDono = async () => (await prisma.usuario.findUniqueOrThrow({ where: { id: dono.id } })).email;

  try {
    // Só o token: recusado, e-mail intacto.
    const semSenha = await put({ email: emailNovo });
    assert.equal(semSenha.statusCode, 400, semSenha.body);
    assert.match(semSenha.json().error, /senha atual/i);
    assert.equal(await emailDoDono(), dono.email);

    // Senha errada: 401, e-mail intacto, tentativa auditada (sem a senha).
    const errada = await put({ email: emailNovo, senhaAtual: 'chute-errado' });
    assert.equal(errada.statusCode, 401, errada.body);
    assert.equal(await emailDoDono(), dono.email);
    const aud = await prisma.auditoria.findFirst({ where: { empresaId: empresa.id, entidadeId: dono.id, contexto: { contains: 'senha atual incorreta' } } });
    assert.ok(aud, 'tentativa recusada fica na auditoria');
    assert.ok(!JSON.stringify(aud).includes('chute-errado'), 'a senha nunca é gravada');

    // E-mail já usado: a senha é conferida antes, então quem não sabe a senha não descobre se o e-mail existe.
    assert.equal((await put({ email: outro.email, senhaAtual: 'chute-errado' })).statusCode, 401);
    assert.equal((await put({ email: outro.email, senhaAtual: senha })).statusCode, 409);

    // Só o nome: continua sem senha.
    const nome = await put({ nome: 'Dono Renomeado' });
    assert.equal(nome.statusCode, 200, nome.body);
    assert.equal(nome.json().nome, 'Dono Renomeado');

    // Mesmo e-mail (só caixa diferente) não é troca: não pede senha.
    assert.equal((await put({ email: dono.email.toUpperCase() })).statusCode, 200);

    // Senha certa: troca.
    const certa = await put({ email: emailNovo, senhaAtual: senha });
    assert.equal(certa.statusCode, 200, certa.body);
    assert.equal(certa.json().email, emailNovo);
    assert.equal(await emailDoDono(), emailNovo);
    assert.ok(!('senhaHash' in certa.json()), 'a resposta não devolve o hash');

    // Limite: senhas erradas contam pela CONTA (e-mail atual), não pelo e-mail do corpo nem pelo IP.
    for (let i = 0; i < 10; i++) {
      const r = await put({ email: `p11-chute-${i}-${sufixo}@teste.local`, senhaAtual: `errada-${i}` }, `198.51.100.${100 + i}`);
      assert.equal(r.statusCode, 401, `tentativa ${i}: ${r.body}`);
    }
    const bloqueada = await put({ email: `p11-chute-x-${sufixo}@teste.local`, senhaAtual: senha }, '198.51.100.250');
    assert.equal(bloqueada.statusCode, 429, bloqueada.body);
    assert.equal(await emailDoDono(), emailNovo, 'bloqueado mesmo com a senha certa enquanto durar a janela');
    // Outra conta não é afetada pelo bloqueio da primeira.
    assert.equal((await put({ email: `p11-outro-novo-${sufixo}@teste.local`, senhaAtual: senha }, '198.51.100.11', outro)).statusCode, 200);
  } finally {
    const emails = [dono.email, outro.email, emailNovo, `p11-outro-novo-${sufixo}@teste.local`];
    await prisma.loginAttempt.deleteMany({ where: { email: { in: emails } } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
