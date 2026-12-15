import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { iaRoutes } from '../src/modules/ia/ia.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Auditoria P1-8 — pendências da operação (calculadas na hora) e alerta resolver/dispensar/reabrir.

test('alertas: pendências da operação e PATCH /alertas/:id', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(iaRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Pend ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `Pend outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const perm = (acoes: string[]) => ({ create: acoes.map((acao) => ({ modulo: 'alertas', acao, permitido: true })) });
  const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestor', email: `pend-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'editar']) } });
  const leitor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Leitor', email: `pend-l-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar']) } });
  const deOutra = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outra', email: `pend-o-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'editar']) } });
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });

  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja' } });
  const zerado = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Zerado', unidade: 'UN', custo: 1, precoVenda: 2, estoqueMinimo: 5 } });
  const baixo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Baixo', unidade: 'UN', custo: 1, precoVenda: 2, estoqueMinimo: 5 } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: zerado.id, quantidade: 0 } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: baixo.id, quantidade: 2 } });
  await prisma.meta.create({ data: { empresaId: empresa.id, tipo: 'VENDAS', periodo: '2020-01', metaValor: 100, percentual: 40 } });
  const alerta = await prisma.alerta.create({ data: { empresaId: empresa.id, tipo: 'ESTOQUE_ZERADO', titulo: 'Estoque zerado: Zerado', descricao: 'teste' } });

  try {
    const r = await app.inject({ method: 'GET', url: '/alertas/pendencias', headers: h(gestor) });
    assert.equal(r.statusCode, 200);
    const chaves = Object.fromEntries((r.json().itens as Array<{ chave: string; quantidade: number; link: string }>).map((i) => [i.chave, i]));
    assert.equal(chaves.estoque_zerado?.quantidade, 1);
    assert.equal(chaves.estoque_zerado?.link, '/estoque?status=RUPTURA');
    assert.equal(chaves.estoque_baixo?.quantidade, 1);
    assert.equal(chaves.meta_vencida?.quantidade, 1);
    assert.equal(chaves.caixa_aberto, undefined);

    // A outra empresa não enxerga nada desta.
    const o = await app.inject({ method: 'GET', url: '/alertas/pendencias', headers: h(deOutra) });
    assert.deepEqual(o.json().itens, []);

    // Resolver / dispensar / reabrir
    assert.equal((await app.inject({ method: 'PATCH', url: `/alertas/${alerta.id}`, headers: h(leitor), payload: { status: 'RESOLVIDO' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'PATCH', url: `/alertas/${alerta.id}`, headers: h(deOutra), payload: { status: 'RESOLVIDO' } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'PATCH', url: `/alertas/${alerta.id}`, headers: h(gestor), payload: { status: 'APAGADO' } })).statusCode, 400);
    const ok = await app.inject({ method: 'PATCH', url: `/alertas/${alerta.id}`, headers: h(gestor), payload: { status: 'RESOLVIDO' } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().status, 'RESOLVIDO');
    assert.equal((await app.inject({ method: 'PATCH', url: `/alertas/${alerta.id}`, headers: h(gestor), payload: { status: 'ABERTO' } })).json().status, 'ABERTO');
  } finally {
    await prisma.alerta.deleteMany({ where: { empresaId: { in: [empresa.id, outra.id] } } });
    await prisma.meta.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.permissao.deleteMany({ where: { usuarioId: { in: [gestor.id, leitor.id, deOutra.id] } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { id: { in: [gestor.id, leitor.id, deOutra.id] } } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: { in: [empresa.id, outra.id] } } }).catch(() => undefined);
    await app.close();
  }
});
