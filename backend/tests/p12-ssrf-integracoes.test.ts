import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { rhRoutes } from '../src/modules/rh/rh.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { DestinoBloqueado, pedidoFixado, resolverUrlHttpPublica, exigirUrlHttpsPublica } from '../src/lib/destino-seguro.js';

// P12 — SSRF: o relógio de ponto e o cadastro de equipamento do PDV não podem
// apontar para a rede interna do servidor, e o servidor não segue redirecionamentos.

const INTERNAS = [
  'http://127.0.0.1:8080', 'http://localhost', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5',
  'http://192.168.0.10', 'http://172.16.3.4', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://0.0.0.0',
  'http://relogio.internal', 'http://100.64.0.1',
];

function servidorEspiao() {
  const recebidos: string[] = [];
  const srv = http.createServer((req, res) => {
    recebidos.push(`${req.method} ${req.url}`);
    if (req.url?.startsWith('/redir')) { res.writeHead(302, { Location: 'http://127.0.0.1:1/segundo-alvo' }); return res.end(); }
    if (req.url?.startsWith('/grande')) { res.writeHead(200); res.end(Buffer.alloc(64 * 1024, 'x')); return; }
    if (req.url?.startsWith('/lento')) return; // nunca responde
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"session":"s"}');
  });
  return new Promise<{ srv: http.Server; porta: number; recebidos: string[] }>((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, porta: (srv.address() as AddressInfo).port, recebidos })));
}

test('P12: regras de destino recusam endereços internos e URLs com credencial', async () => {
  for (const u of INTERNAS) {
    await assert.rejects(resolverUrlHttpPublica(u), DestinoBloqueado, `deveria recusar ${u}`);
    await assert.rejects(exigirUrlHttpsPublica(u.replace('http:', 'https:')), DestinoBloqueado, `deveria recusar ${u} (https)`);
  }
  await assert.rejects(resolverUrlHttpPublica('http://usuario:senha@8.8.8.8'), /usuário ou senha/);
  await assert.rejects(resolverUrlHttpPublica('ftp://8.8.8.8'), /http/);
  await assert.rejects(exigirUrlHttpsPublica('http://8.8.8.8'), /https/);
  const ok = await resolverUrlHttpPublica('http://8.8.8.8:8081/api/');
  assert.equal(ok.ip, '8.8.8.8'); assert.equal(ok.url.href, 'http://8.8.8.8:8081/api');
});

test('P12: pedido fixado não segue redirecionamento, limita resposta e tem timeout', async () => {
  const { srv, porta, recebidos } = await servidorEspiao();
  try {
    const base = (c: string) => new URL(`http://teste.exemplo:${porta}${c}`);
    const r = await pedidoFixado(base('/redir'), '127.0.0.1', { method: 'POST', corpo: '{}' });
    assert.equal(r.status, 302);
    assert.deepEqual(recebidos, ['POST /redir'], 'o segundo alvo nunca é chamado');
    await assert.rejects(pedidoFixado(base('/grande'), '127.0.0.1', { limiteBytes: 1024 }), /grande demais/);
    await assert.rejects(pedidoFixado(base('/lento'), '127.0.0.1', { timeoutMs: 300 }), /Tempo esgotado/);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('P12: relógio de ponto e PDV não alcançam a rede interna pelas rotas', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(rhRoutes);
  await app.register(pdvRoutes);
  await app.ready();
  const { srv, porta, recebidos } = await servidorEspiao();
  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P12 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const perms = [['ponto', 'criar'], ['ponto', 'editar'], ['rh', 'visualizar'], ['empresa', 'editar'], ['pdv', 'visualizar']];
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'P12', email: `p12-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: perms.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) } } });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: H, ...(payload ? { payload: payload as any } : {}) });
  try {
    for (const url of INTERNAS) {
      const p = await req('POST', '/ponto/integracao', { nome: 'Relógio', url, usuario: 'admin', senha: 'senha-do-equipamento' });
      assert.equal(p.statusCode, 422, `ponto ${url}: ${p.body}`);
      const d = await req('POST', '/pdv/integracoes', { nome: 'Balança', url: url.replace('http:', 'https:'), tipo: 'API_OFICIAL' });
      assert.equal(d.statusCode, 422, `pdv ${url}: ${d.body}`);
    }
    assert.equal((await req('POST', '/pdv/integracoes', { nome: 'Balança', url: 'http://8.8.8.8', tipo: 'API_OFICIAL' })).statusCode, 422, 'PDV exige https');
    assert.equal(await prisma.integracaoPonto.count({ where: { empresaId: empresa.id } }), 0);
    assert.equal(await prisma.integracaoPDV.count({ where: { empresaId: empresa.id } }), 0);

    // Integração antiga, gravada antes da correção, apontando para a rede interna.
    const antiga = await prisma.integracaoPonto.create({ data: { empresaId: empresa.id, nome: 'Antiga', url: `http://127.0.0.1:${porta}`, usuario: 'admin', senhaCriptografada: encryptSecret('senha-do-equipamento'), status: 'CONECTADO' } });
    const st = await req('GET', '/rh/relogio');
    assert.equal(st.statusCode, 200);
    assert.equal(st.json().status, 'ERRO');
    assert.match(st.json().detalhe, /intern|privad/i);
    const sync = await req('POST', `/ponto/sincronizar/${antiga.id}`);
    assert.equal(sync.statusCode, 502);
    assert.deepEqual(recebidos, [], 'o servidor não fez nenhuma requisição à rede interna');
  } finally {
    srv.closeAllConnections(); srv.close();
    const where = { empresaId: empresa.id };
    for (const apagar of [
      () => prisma.auditoria.deleteMany({ where }), () => prisma.integracaoPonto.deleteMany({ where }), () => prisma.integracaoPDV.deleteMany({ where }),
      () => prisma.permissao.deleteMany({ where: { usuario: where } }), () => prisma.usuario.deleteMany({ where }), () => prisma.empresa.deleteMany({ where: { id: empresa.id } }),
    ]) await apagar().catch(() => undefined);
    await app.close();
  }
});
