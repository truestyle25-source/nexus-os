import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj, normalizeCnpj } from '../src/domain/cnpj.js';
import { formatCpf, generateRandomValidCpf } from '../src/domain/cpf.js';

// P9 — Documento do cliente validado (CPF ou CNPJ) e busca por documento.

test('P9: CPF/CNPJ do cliente validado e busca pelo documento', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(comprasRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P9 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `P9 outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const perm = { create: ['visualizar', 'criar', 'editar'].map((acao) => ({ modulo: 'clientes', acao, permitido: true })) };
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'P9', email: `p9-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm } });
  const h = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };
  const criar = (corpo: Record<string, unknown>) => app.inject({ method: 'POST', url: '/clientes', headers: h, payload: { nome: `Cliente ${sufixo}`, ...corpo } });
  const buscar = async (t: string) => ((await app.inject({ method: 'GET', url: `/clientes?search=${encodeURIComponent(t)}`, headers: h })).json() as any[]).map((c) => c.id);

  const cpf = generateRandomValidCpf().replace(/\D/g, '');
  const cnpj = normalizeCnpj(generateRandomValidCnpj());
  try {
    // Inválidos → 400
    for (const doc of ['12345678900', '11111111111', '1234567890', '12345678000100', 'abc']) {
      const r = await criar({ documento: doc });
      assert.equal(r.statusCode, 400, `${doc}: ${r.body}`);
      assert.match(r.json().erro ?? r.json().message ?? r.body, /CPF\/CNPJ inválido/);
    }
    // Válidos, com pontuação → gravados só com dígitos
    const a = await criar({ nome: `Ana ${sufixo}`, documento: formatCpf(cpf) });
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(a.json().documento, cpf);
    const b = await criar({ nome: `Bar ${sufixo}`, documento: cnpj });
    assert.equal(b.json().documento, cnpj);
    assert.equal((await criar({ documento: '' })).statusCode, 200, 'sem documento continua permitido');

    // Duplicado, inclusive cadastro antigo gravado com pontuação
    assert.equal((await criar({ documento: cpf })).statusCode, 409);
    const cpfAntigo = generateRandomValidCpf().replace(/\D/g, '');
    const antigo = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `Antigo ${sufixo}`, documento: formatCpf(cpfAntigo) } });
    assert.equal((await criar({ documento: cpfAntigo })).statusCode, 409, 'duplicado na forma com pontuação');

    // PUT: documento inválido → 400; cadastro antigo inválido sem mudar o documento → 200
    for (const doc of ['12345678900', 'abc']) {
      assert.equal((await app.inject({ method: 'PUT', url: `/clientes/${a.json().id}`, headers: h, payload: { documento: doc } })).statusCode, 400, doc);
    }
    const ruim = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `Ruim ${sufixo}`, documento: '12345678900' } });
    const edit = await app.inject({ method: 'PUT', url: `/clientes/${ruim.id}`, headers: h, payload: { documento: '123.456.789-00', telefone: '11999990000' } });
    assert.equal(edit.statusCode, 200, edit.body);

    // Busca por documento: com e sem pontuação, parte, nome; cadastro antigo com pontuação
    assert.deepEqual(await buscar(cpf), [a.json().id]);
    assert.deepEqual(await buscar(formatCpf(cpf)), [a.json().id]);
    assert.deepEqual(await buscar(cpf.slice(0, 9)), [a.json().id]);
    assert.deepEqual(await buscar(`Ana ${sufixo}`), [a.json().id]);
    assert.deepEqual(await buscar(cpfAntigo), [antigo.id]);
    assert.deepEqual(await buscar(cnpj), [b.json().id]);

    // Isolamento: o mesmo CPF em outra empresa não aparece
    await prisma.cliente.create({ data: { empresaId: outra.id, nome: 'Outra', documento: cpf } });
    assert.deepEqual(await buscar(cpf), [a.json().id]);
  } finally {
    for (const id of [empresa.id, outra.id]) {
      await prisma.auditoria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.cliente.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});
