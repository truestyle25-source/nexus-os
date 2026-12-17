import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { usuariosRoutes } from '../src/modules/usuarios/usuarios.routes.js';
import { dashboardRealRoutes } from '../src/modules/dashboard/dashboard.routes.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { produtoFichaRoutes } from '../src/modules/produtos/produto-ficha.routes.js';
import { inventarioRoutes } from '../src/modules/rh/inventario.routes.js';
import { permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Decisões do dono (17/12/2026), depois da Fase 4:
//  (1) "Gerente de filial" (cargo GERENTE) vê e opera só a filial dele, mesmo com `administrar`;
//      o Gestor com filial (o dono, no cadastro inicial) continua vendo a rede inteira.
//  (2) Histórico de cliente (compras) e de produto (movimentos) só da filial de quem está preso a uma.
//  Junto: F4-02 (painel do início somava a rede para quem está preso a uma filial) e
//  F4-03 (inventário abria, contava e fechava em qualquer filial).

test('Gerente de filial: só a filial dele; Gestor com filial vê a rede; históricos por filial', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(usuariosRoutes);
  await app.register(dashboardRealRoutes, { prefix: '/dashboard' });
  await app.register(comprasRoutes);
  await app.register(produtoFichaRoutes);
  await app.register(inventarioRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F4 Gerente ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const fA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F4 A ${sufixo}` } });
  const fB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F4 B ${sufixo}` } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `F4 Produto ${sufixo}`, sku: `F4G-${sufixo}`, custo: 1, precoVenda: 2, unidade: 'UN', status: 'ATIVO' } });
  for (const f of [fA, fB]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f.id, produtoId: produto.id, quantidade: 10 } });
  const cliente = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `F4 Cliente ${sufixo}` } });
  const venda = (filialId: string, total: number) => prisma.venda.create({ data: { empresaId: empresa.id, filialId, clienteId: cliente.id, subtotal: total, total, status: 'FINALIZADA' } });
  const vA = await venda(fA.id, 30);
  const vB1 = await venda(fB.id, 50);
  await venda(fB.id, 70);
  const mov = (filialId: string) => prisma.estoqueMovimentacao.create({ data: { empresaId: empresa.id, produtoId: produto.id, filialId, quantidade: 1, tipo: 'ENTRADA', origem: 'MANUAL', motivo: 'F4 teste' } });
  const mA = await mov(fA.id);
  const mB = await mov(fB.id);

  const criar = async (nome: string, filialId: string | null, cargo: 'GERENTE' | 'GESTOR' | 'OPERADOR') => prisma.usuario.create({
    data: {
      empresaId: empresa.id, filialId, cargo, nome, email: `f4g-${nome}-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)',
      permissoes: { create: permissoesDoCargo(cargo).map((p) => ({ modulo: p.modulo, acao: p.acao, permitido: true })) },
    },
  });
  const gerente = await criar('gerente', fA.id, 'GERENTE');
  const dono = await criar('dono', fA.id, 'GESTOR'); // como o cadastro inicial: Gestor COM filial
  const caixa = await criar('caixa', fA.id, 'OPERADOR');
  const outro = await criar('outro', null, 'OPERADOR');
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const req = (u: { id: string; email: string }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H(u), 'x-idempotency-key': randomUUID() }, ...(payload ? { payload: payload as any } : {}) });

  try {
    // ---- o cargo: sem empresa inteira (financeiro, RH, usuários...), com a operação
    const mods = new Set(permissoesDoCargo('GERENTE').map((p) => p.modulo));
    for (const m of ['financeiro', 'dre', 'rh', 'usuarios', 'empresa', 'auditoria', 'integracoes']) assert.ok(!mods.has(m), `gerente não deveria ter ${m}`);
    for (const m of ['pdv', 'vendas', 'estoque', 'compras', 'clientes', 'relatorios']) assert.ok(mods.has(m), `gerente deveria ter ${m}`);
    assert.ok(permissoesDoCargo('GERENTE').some((p) => p.modulo === 'estoque' && p.acao === 'administrar'), 'o teste vale com administrar');

    // ---- gerente precisa de filial
    assert.equal((await req(dono, 'PUT', `/usuarios/${outro.id}/cargo`, { cargo: 'GERENTE' })).statusCode, 422);
    assert.equal((await req(dono, 'PUT', `/usuarios/${gerente.id}/filial`, { filialId: null })).statusCode, 422);
    assert.equal((await req(gerente, 'GET', '/usuarios')).statusCode, 403);

    // ---- painel do início (F4-02)
    const pg = await req(gerente, 'GET', '/dashboard/stats');
    assert.equal(pg.statusCode, 200, pg.body);
    assert.equal(pg.json().faturamentoMes, 30, 'gerente: só a filial A');
    assert.equal(pg.json().usuariosAtivos, 3, 'gerente: usuários da filial A (gerente, dono, caixa)');
    const pd = await req(dono, 'GET', '/dashboard/stats');
    assert.equal(pd.json().faturamentoMes, 150, 'Gestor com filial: a rede inteira');
    assert.equal(pd.json().usuariosAtivos, 4);
    const pc = await req(caixa, 'GET', '/dashboard/stats');
    if (pc.statusCode === 200) assert.equal(pc.json().faturamentoMes, 30, 'operador preso à filial A não soma a rede');

    // ---- histórico do cliente (2)
    const hg = await req(gerente, 'GET', `/clientes/${cliente.id}`);
    assert.equal(hg.statusCode, 200, hg.body);
    assert.deepEqual(hg.json().historicoVendas.map((v: any) => v.id), [vA.id]);
    assert.equal(hg.json().valorTotalComprado, 30);
    assert.equal(hg.json().frequencia, 1);
    const lg = await req(gerente, 'GET', '/clientes');
    assert.equal(lg.json().find((c: any) => c.id === cliente.id).valorTotalComprado, 30);
    const hd = await req(dono, 'GET', `/clientes/${cliente.id}`);
    assert.equal(hd.json().historicoVendas.length, 3);
    assert.equal(hd.json().valorTotalComprado, 150);
    assert.ok(!hg.body.includes(vB1.id));

    // ---- movimentos do produto (2)
    const mg = await req(gerente, 'GET', `/produtos/${produto.id}/movimentacoes`);
    assert.equal(mg.statusCode, 200, mg.body);
    assert.deepEqual(mg.json().itens.map((m: any) => m.id), [mA.id]);
    assert.equal(mg.json().total, 1);
    const md = await req(dono, 'GET', `/produtos/${produto.id}/movimentacoes`);
    assert.deepEqual(new Set(md.json().itens.map((m: any) => m.id)), new Set([mA.id, mB.id]));

    // ---- inventário (F4-03): só a própria filial, mesmo com estoque:administrar
    assert.equal((await req(gerente, 'POST', '/estoque/inventarios', { filialId: fB.id, nome: 'F4 B' })).statusCode, 403);
    assert.equal((await req(gerente, 'GET', `/estoque/inventarios/grupos?filialId=${fB.id}`)).statusCode, 403);
    const invB = await req(dono, 'POST', '/estoque/inventarios', { filialId: fB.id, nome: 'F4 B pelo dono' });
    assert.equal(invB.statusCode, 200, invB.body);
    const idB = invB.json().sessao.id as string;
    assert.equal((await req(gerente, 'GET', `/estoque/inventarios/${idB}`)).statusCode, 404);
    assert.equal((await req(gerente, 'POST', `/estoque/inventarios/${idB}/fechar`, { status: 'CANCELADA' })).statusCode, 404);
    const listaInv = await req(gerente, 'GET', '/estoque/inventarios');
    assert.ok(!listaInv.body.includes(idB), 'lista de inventários do gerente sem a folha da filial B');
    const invA = await req(gerente, 'POST', '/estoque/inventarios', { filialId: fA.id, nome: 'F4 A pelo gerente' });
    assert.equal(invA.statusCode, 200, invA.body);
    assert.equal((await prisma.sessaoInventario.findUniqueOrThrow({ where: { id: idB } })).status, 'ABERTA', 'a folha da filial B não mudou');
  } finally {
    const where = { empresaId: empresa.id };
    for (const apagar of [
      () => prisma.auditoria.deleteMany({ where }),
      () => prisma.idempotencyKey.deleteMany({ where }),
      () => prisma.contagemInventario.deleteMany({ where }),
      () => prisma.sessaoInventario.deleteMany({ where }),
      () => prisma.estoqueMovimentacao.deleteMany({ where }),
      () => prisma.venda.deleteMany({ where }),
      () => prisma.estoque.deleteMany({ where }),
      () => prisma.cliente.deleteMany({ where }),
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
