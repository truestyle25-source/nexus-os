import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';
import { garantirFixturePdv } from './helpers/fixture-pdv.js';

// 05/12 — botão Desativar / Reativar em Configurações › Usuários.
test('usuários: desativar derruba o acesso, reativar devolve; travas de segurança', { skip: process.env.RUN_PDV_DB_TEST !== '1' }, async () => {
  await garantirFixturePdv();
  const { prisma } = await import('../src/lib/prisma.js');
  const { usuariosRoutes } = await import('../src/modules/usuarios/usuarios.routes.js');
  const { registerAuthentication } = await import('../src/middlewares/auth.js');
  const empresaId = 'pdv-audit-test-empresa';
  const runId = randomUUID();
  const gestorId = `st-gestor-${runId}`;
  const gestor2Id = `st-gestor2-${runId}`;
  const opId = `st-op-${runId}`;
  const app = Fastify();
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'secret' });
  await registerAuthentication(app);
  await app.register(usuariosRoutes);
  await app.ready();
  const ids = [gestorId, gestor2Id, opId];
  // A empresa de teste pode ter outros gestores ativos de outros testes: guarda e desliga para testar a trava.
  const outros = await prisma.usuario.findMany({ where: { empresaId, status: 'ATIVO', cargo: 'GESTOR' }, select: { id: true } });
  try {
    if (outros.length) await prisma.usuario.updateMany({ where: { id: { in: outros.map((o) => o.id) } }, data: { status: 'INATIVO' } });
    for (const [id, cargo] of [[gestorId, 'GESTOR'], [gestor2Id, 'GESTOR'], [opId, 'OPERADOR']] as const) {
      await prisma.usuario.create({ data: { id, empresaId, nome: id, email: `${id}@nexus.test`, senhaHash: 'x', status: 'ATIVO', cargo } as any });
      await prisma.permissao.createMany({ data: permissoesDoCargo(cargo).map((p) => ({ usuarioId: id, ...p, permitido: true })) as any });
    }
    const tok = (id: string) => app.jwt.sign({ id, empresaId, email: `${id}@nexus.test` }, { expiresIn: '1h' });
    const put = (quem: string, alvo: string, status: string) =>
      app.inject({ method: 'PUT', url: `/usuarios/${alvo}/status`, headers: { authorization: `Bearer ${tok(quem)}`, 'x-confirmar-valor-extra': '1' }, payload: { status } });

    // Operador sem usuarios:editar não desativa ninguém.
    assert.equal((await put(opId, gestor2Id, 'INATIVO')).statusCode, 403);
    // Ninguém desativa a si mesmo.
    assert.equal((await put(gestorId, gestorId, 'INATIVO')).statusCode, 403);

    // Desativa o operador: o login dele cai na hora.
    const des = await put(gestorId, opId, 'INATIVO');
    assert.equal(des.statusCode, 200, des.body);
    assert.equal((await prisma.usuario.findUnique({ where: { id: opId } }))?.status, 'INATIVO');
    assert.notEqual((await app.inject({ method: 'GET', url: '/usuarios', headers: { authorization: `Bearer ${tok(opId)}` } })).statusCode, 200, 'token antigo do desativado é recusado');
    const aud = await prisma.auditoria.findFirst({ where: { entidadeId: opId, entidade: 'Usuario' }, orderBy: { createdAt: 'desc' } as any });
    assert.ok(aud, 'auditoria registrada');

    // Reativa: volta a ATIVO.
    const rea = await put(gestorId, opId, 'ATIVO');
    assert.equal(rea.statusCode, 200, rea.body);
    assert.equal((await prisma.usuario.findUnique({ where: { id: opId } }))?.status, 'ATIVO');

    // Excluir (ARQUIVADO): sai da lista ativa, sessões caem, histórico fica; não reativa direto; restaurar volta INATIVO.
    const exc = await put(gestorId, opId, 'ARQUIVADO');
    assert.equal(exc.statusCode, 200, exc.body);
    assert.equal((await prisma.usuario.findUnique({ where: { id: opId } }))?.status, 'ARQUIVADO');
    assert.notEqual((await app.inject({ method: 'GET', url: '/usuarios', headers: { authorization: `Bearer ${tok(opId)}` } })).statusCode, 200, 'excluído não entra');
    assert.equal((await put(gestorId, opId, 'ATIVO')).statusCode, 422, 'excluído precisa ser restaurado antes');
    const res = await put(gestorId, opId, 'INATIVO');
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await prisma.usuario.findUnique({ where: { id: opId } }))?.status, 'INATIVO');
    assert.equal((await put(gestorId, opId, 'ATIVO')).statusCode, 200);

    // Último gestor ativo não pode ser desativado.
    assert.equal((await put(gestorId, gestor2Id, 'INATIVO')).statusCode, 200);
    const ultimo = await put(gestor2Id, gestorId, 'INATIVO');
    assert.notEqual(ultimo.statusCode, 200, 'gestor2 inativo não consegue agir');
    await prisma.usuario.update({ where: { id: gestor2Id }, data: { status: 'ATIVO', sessoesValidasDesde: null } });
    await prisma.usuario.update({ where: { id: gestorId }, data: { cargo: 'OPERADOR' } });
    const so = await put(gestorId, gestor2Id, 'INATIVO');
    assert.equal(so.statusCode, 422, so.body);
    assert.match(so.json().message ?? so.json().error, /único gestor/);
    assert.equal((await put(gestorId, gestor2Id, 'ARQUIVADO')).statusCode, 422, 'nem excluir o único gestor');

    // Outra empresa: não encontra.
    assert.equal((await put(gestorId, 'nao-existe-' + runId, 'INATIVO')).statusCode, 404);
  } finally {
    await prisma.auditoria.deleteMany({ where: { OR: [{ usuarioId: { in: ids } }, { entidadeId: { in: ids } }] } });
    await prisma.sessaoLogin.deleteMany({ where: { usuarioId: { in: ids } } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuarioId: { in: ids } } });
    await prisma.usuario.deleteMany({ where: { id: { in: ids } } });
    if (outros.length) await prisma.usuario.updateMany({ where: { id: { in: outros.map((o) => o.id) } }, data: { status: 'ATIVO' } });
    await app.close();
    await prisma.$disconnect();
  }
});
