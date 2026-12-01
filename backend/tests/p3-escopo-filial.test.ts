import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { estoqueRoutes } from '../src/modules/estoque/estoque.routes.js';
import { usuariosRoutes } from '../src/modules/usuarios/usuarios.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { exigirFilialPermitida, filtroDeFilial } from '../src/lib/escopo-filial.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P3 — isolamento por filial em PDV, vendas e estoque. Usuário com filial
// definida opera e enxerga só a sua filial; sem filial ("Todas") ou com
// `<módulo>:administrar`, opera em todas.

test('P3: regras puras de escopo de filial', () => {
  assert.doesNotThrow(() => exigirFilialPermitida(null, 'qualquer'));
  assert.doesNotThrow(() => exigirFilialPermitida('F1', 'F1'));
  assert.doesNotThrow(() => exigirFilialPermitida('F1', undefined));
  assert.throws(() => exigirFilialPermitida('F1', 'F2'), (e: any) => e.status === 403);
  assert.equal(filtroDeFilial(null, undefined), undefined);
  assert.equal(filtroDeFilial(null, 'F2'), 'F2');
  assert.equal(filtroDeFilial('F1', undefined), 'F1');
  assert.equal(filtroDeFilial('F1', 'F1'), 'F1');
  assert.throws(() => filtroDeFilial('F1', 'F2'), (e: any) => e.status === 403);
});

test('P3: usuário limitado à filial não opera nem consulta outra filial; gestor e "todas" seguem livres', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(pdvRoutes);
  await app.register(estoqueRoutes);
  await app.register(usuariosRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P3 Filial ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const fA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `P3 A ${sufixo}` } });
  const fB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `P3 B ${sufixo}` } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `P3 Produto ${sufixo}`, sku: `P3-${sufixo}`, custo: 1, precoVenda: 10, unidade: 'UN', status: 'ATIVO' } });
  for (const f of [fA, fB]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f.id, produtoId: produto.id, quantidade: 100, valorTotal: 100 } });
  const perms = (lista: Array<[string, string]>) => ({ create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) });
  const operacional: Array<[string, string]> = [['pdv', 'criar'], ['pdv', 'visualizar'], ['pdv', 'editar'], ['vendas', 'visualizar'], ['estoque', 'visualizar'], ['estoque', 'criar']];
  const criar = (nome: string, filialId: string | null, lista: Array<[string, string]>) => prisma.usuario.create({
    data: { empresaId: empresa.id, filialId, nome, email: `p3-${nome}-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)', permissoes: perms(lista) },
  });
  const opA = await criar('opA', fA.id, operacional);
  const livre = await criar('livre', null, operacional);
  const gestor = await criar('gestor', fA.id, [...operacional, ['pdv', 'administrar'], ['estoque', 'administrar'], ['usuarios', 'editar']]);
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const req = (u: { id: string; email: string }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H(u), 'x-idempotency-key': randomUUID() }, ...(payload ? { payload: payload as any } : {}) });
  const venda = (filialId: string, caixaId?: string) => ({ filialId, ...(caixaId ? { caixaId } : {}), formaPagamento: 'DINHEIRO', itens: [{ produtoId: produto.id, quantidade: 1, desconto: 0 }] });

  try {
    // Operador limitado à filial A
    assert.equal((await req(opA, 'POST', '/pdv/caixa/abrir', { filialId: fB.id, fundoTroco: 0 })).statusCode, 403);
    assert.equal((await req(opA, 'GET', `/pdv/catalogo?filialId=${fB.id}`)).statusCode, 403);
    assert.equal((await req(opA, 'GET', `/pdv/catalogo?filialId=${fA.id}`)).statusCode, 200);
    const caixa = await req(opA, 'POST', '/pdv/caixa/abrir', { filialId: fA.id, fundoTroco: 0 });
    assert.equal(caixa.statusCode, 200, caixa.body);
    assert.equal((await req(opA, 'POST', '/vendas', venda(fB.id))).statusCode, 403);
    assert.equal((await req(opA, 'POST', '/vendas', venda(fB.id, caixa.json().id))).statusCode, 403);
    const vA = await req(opA, 'POST', '/vendas', venda(fA.id, caixa.json().id));
    assert.equal(vA.statusCode, 201, vA.body);
    assert.equal((await req(opA, 'POST', '/estoque/movimentar', { produtoId: produto.id, filialId: fB.id, quantidade: 1, tipo: 'SAIDA' })).statusCode, 403);
    assert.equal((await req(opA, 'POST', '/estoque/transferir', { produtoId: produto.id, filialOrigemId: fB.id, filialDestinoId: fA.id, quantidade: 1 })).statusCode, 403);
    assert.equal((await req(opA, 'POST', '/estoque/transferir', { produtoId: produto.id, filialOrigemId: fA.id, filialDestinoId: fB.id, quantidade: 1 })).statusCode, 200);
    assert.equal((await req(opA, 'GET', `/estoque?filialId=${fB.id}`)).statusCode, 403);
    const estA = await req(opA, 'GET', '/estoque');
    assert.equal(estA.statusCode, 200);
    assert.deepEqual([...new Set(estA.json().estoques.map((e: any) => e.filialId))], [fA.id]);
    const movA = await req(opA, 'GET', '/estoque/movimentacoes');
    assert.ok(movA.json().movimentacoes.every((m: any) => m.filialId === fA.id));

    // Venda feita na filial B (por quem pode) fica invisível para o operador da A
    const vB = await req(livre, 'POST', '/vendas', venda(fB.id));
    assert.equal(vB.statusCode, 201, vB.body);
    assert.equal((await req(opA, 'GET', `/vendas?filialId=${fB.id}`)).statusCode, 403);
    const listaA = await req(opA, 'GET', '/vendas');
    assert.ok(listaA.json().vendas.length >= 1 && listaA.json().vendas.every((v: any) => v.filialId === fA.id));
    assert.equal((await req(opA, 'GET', `/vendas/${vB.json().venda.id}`)).statusCode, 404);

    // Usuário sem filial ("Todas") e gestor operam em qualquer filial
    assert.equal((await req(livre, 'POST', '/estoque/movimentar', { produtoId: produto.id, filialId: fA.id, quantidade: 1, tipo: 'ENTRADA' })).statusCode, 200);
    assert.equal((await req(gestor, 'POST', '/estoque/movimentar', { produtoId: produto.id, filialId: fB.id, quantidade: 1, tipo: 'ENTRADA' })).statusCode, 200);
    assert.equal((await req(gestor, 'GET', `/vendas?filialId=${fB.id}`)).statusCode, 200);

    // Gestor muda a filial do operador: passa a valer imediatamente
    assert.equal((await req(gestor, 'PUT', `/usuarios/${opA.id}/filial`, { filialId: null })).statusCode, 200);
    assert.equal((await req(opA, 'GET', `/vendas?filialId=${fB.id}`)).statusCode, 200);
    assert.equal((await req(gestor, 'PUT', `/usuarios/${opA.id}/filial`, { filialId: fA.id })).statusCode, 200);
    assert.equal((await req(opA, 'GET', `/vendas?filialId=${fB.id}`)).statusCode, 403);
    assert.equal((await req(gestor, 'PUT', `/usuarios/${gestor.id}/filial`, { filialId: null })).statusCode, 403, 'não troca a própria filial');

    // Nenhuma venda/caixa do operador limitado fora da filial dele
    assert.ok(await prisma.venda.count({ where: { empresaId: empresa.id, funcionarioId: opA.id, filialId: fA.id } }) >= 1);
    assert.equal(await prisma.venda.count({ where: { empresaId: empresa.id, funcionarioId: opA.id, NOT: { filialId: fA.id } } }), 0);
    assert.equal(await prisma.caixa.count({ where: { empresaId: empresa.id, usuarioId: opA.id, NOT: { filialId: fA.id } } }), 0);
  } finally {
    // Limpeza do que este teste criou (empresa isolada).
    const where = { empresaId: empresa.id };
    for (const apagar of [
      () => prisma.auditoria.deleteMany({ where }),
      () => prisma.idempotencyKey.deleteMany({ where }),
      () => prisma.financeiro.deleteMany({ where }),
      () => prisma.vendaPagamento.deleteMany({ where: { venda: where } }),
      () => prisma.vendaItem.deleteMany({ where: { venda: where } }),
      () => prisma.venda.deleteMany({ where }),
      () => prisma.movimentacaoCaixa.deleteMany({ where: { caixa: where } }),
      () => prisma.caixa.deleteMany({ where }),
      () => prisma.indicadorDiario.deleteMany({ where }),
      () => prisma.transferenciaEstoque.deleteMany({ where }),
      () => prisma.estoqueMovimentacao.deleteMany({ where }),
      () => prisma.estoque.deleteMany({ where }),
      () => prisma.produto.deleteMany({ where }),
      () => prisma.permissao.deleteMany({ where: { usuario: where } }),
      () => prisma.usuario.deleteMany({ where }),
      () => prisma.filial.deleteMany({ where }),
      () => prisma.empresa.deleteMany({ where: { id: empresa.id } }),
    ]) {
      await apagar().catch(() => undefined);
    }
    await app.close();
  }
});
