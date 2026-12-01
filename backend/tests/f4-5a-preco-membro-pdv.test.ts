import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { dividirLinhaPeloClube, type PromocaoClubePdv } from '../src/modules/clube/preco-clube-pdv.js';

// Fase 4, plano 5a — preço do NEXUS CLUB aplicado no PDV (POST /vendas e POST /pdv/precos-clube).

const agora = new Date();
const promo = (o: Partial<PromocaoClubePdv>): PromocaoClubePdv => ({
  id: 'p', produtoId: 'A', tipo: 'MEMBROS', status: 'PUBLICADA', precoPromocional: 7,
  inicio: new Date(agora.getTime() - 3600_000), fim: new Date(agora.getTime() + 3600_000),
  todasFiliais: true, filiais: [], limitePorCliente: null, ...o,
});

test('5a: linha dividida pelo limite por compra, contado no produto inteiro da venda', () => {
  const usado = new Map<string, number>();
  const ctx = { filialId: 'F1', membro: true, agora };
  const promos = [promo({ limitePorCliente: 3 })];
  assert.deepEqual(dividirLinhaPeloClube({ produtoId: 'A', quantidade: 2, precoBase: 10, precoSemClube: 10 }, promos, ctx, usado), [{ quantidade: 2, preco: 7, promocaoId: 'p' }]);
  assert.deepEqual(dividirLinhaPeloClube({ produtoId: 'A', quantidade: 4, precoBase: 10, precoSemClube: 10 }, promos, ctx, usado), [
    { quantidade: 1, preco: 7, promocaoId: 'p' }, { quantidade: 3, preco: 10, promocaoId: null },
  ]);
  // Não membro: promoção "só membros" não vale
  assert.deepEqual(dividirLinhaPeloClube({ produtoId: 'A', quantidade: 1, precoBase: 10, precoSemClube: 10 }, promos, { ...ctx, membro: false }, new Map()), [{ quantidade: 1, preco: 10, promocaoId: null }]);
  // Promoção simples do produto mais barata vence a do Clube
  assert.deepEqual(dividirLinhaPeloClube({ produtoId: 'A', quantidade: 1, precoBase: 10, precoSemClube: 6 }, promos, ctx, new Map()), [{ quantidade: 1, preco: 6, promocaoId: null }]);
});

test('5a: PDV cobra o preço do Clube do membro; offline mantém o valor recebido; empresas isoladas', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(pdvRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const contas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `5a ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const f1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const f2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F2` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `5a-g-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    // Operador sem nenhuma alçada de desconto: o preço do Clube não é desconto do caixa.
    const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Operador ${nome}`, email: `5a-o-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar', 'editar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
    return { empresa, f1, f2, gerente, operador };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });

  const produto = (nome: string, preco: number, extra: Record<string, unknown> = {}) => prisma.produto.create({ data: { empresaId: X.empresa.id, nome: `${nome} ${suf}`, sku: `5A-${nome}-${suf}`, custo: 1, precoVenda: preco, unidade: 'UN', status: 'ATIVO', ...extra } });
  const A = await produto('A', 10);
  const B = await produto('B', 20);
  const C = await produto('C', 5, { precoPromocional: 4 });
  const D = await produto('D', 8);
  for (const p of [A, B, C, D]) for (const f of [X.f1, X.f2]) await prisma.estoque.create({ data: { empresaId: X.empresa.id, filialId: f.id, produtoId: p.id, quantidade: 100, valorTotal: 100 } });

  await prisma.clubeConfig.create({ data: { empresaId: X.empresa.id, nome: `Clube X ${suf}`, ativo: true } });
  const ontem = new Date(Date.now() - 86_400_000);
  const amanha = new Date(Date.now() + 86_400_000);
  const criar = (produtoId: string, tipo: 'TODOS' | 'MEMBROS', preco: number, extra: Record<string, unknown> = {}) => prisma.promocao.create({ data: { empresaId: X.empresa.id, produtoId, tipo, precoPromocional: preco, inicio: ontem, fim: amanha, status: 'PUBLICADA', criadoPorId: X.gerente.id, ...extra } });
  const promoA = await criar(A.id, 'MEMBROS', 7, { limitePorCliente: 2 });
  const promoB = await criar(B.id, 'TODOS', 18, { todasFiliais: false, filiais: { create: [{ empresaId: X.empresa.id, filialId: X.f1.id }] } });
  await criar(C.id, 'MEMBROS', 4.5); // a promoção simples do produto (4,00) é mais barata
  await criar(D.id, 'MEMBROS', 5, { fim: new Date(Date.now() - 60_000), inicio: new Date(Date.now() - 86_400_000 * 2) }); // vencida

  const cliente = (nome: string) => prisma.cliente.create({ data: { empresaId: X.empresa.id, nome: `${nome} ${suf}` } });
  const membro = await cliente('Membro');
  const naoMembro = await cliente('Comum');
  const bloqueado = await cliente('Bloqueado');
  for (const [c, status] of [[membro, 'ATIVO'], [bloqueado, 'BLOQUEADO']] as const) {
    const conta = await prisma.contaConsumidor.create({ data: { nome: c.nome, email: `5a-${status}-${suf}@teste.local`, cpfHash: `5a-${status}-${suf}`, cpfCifrado: 'x', senhaHash: 'x', status: 'ATIVA' } });
    contas.push(conta.id);
    await prisma.membroClube.create({ data: { empresaId: X.empresa.id, consumidorId: conta.id, clienteId: c.id, status } });
  }

  // Abre um caixa por usuário (gerente na F1, operador na F2)
  const abrir = async (u: any, filialId: string) => {
    const r = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(u), payload: { filialId, fundoTroco: 0 } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json().id as string;
  };
  const caixaG = await abrir(X.gerente, X.f1.id);
  const caixaO = await abrir(X.operador, X.f2.id);
  let n = 0;
  const vender = (u: any, caixaId: string, filialId: string, itens: Array<[string, number]>, pago: number, clienteId?: string) => app.inject({
    method: 'POST', url: '/vendas', headers: { ...h(u), 'x-idempotency-key': `5a-${suf}-${++n}` },
    payload: { filialId, caixaId, clienteId, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: itens.map(([produtoId, quantidade]) => ({ produtoId, quantidade, desconto: 0 })), pagamentos: [{ forma: 'DINHEIRO', valor: pago }] },
  });
  const itensDa = async (vendaId: string) => (await prisma.vendaItem.findMany({ where: { vendaId } })).map((i) => ({ produtoId: i.produtoId, q: Number(i.quantidade), preco: Number(i.preco), total: Number(i.total), promocaoId: i.promocaoId })).sort((a, b) => a.produtoId.localeCompare(b.produtoId) || a.preco - b.preco);

  try {
    // 1) Preços para a tela: membro vê A (só membros, limite 2) e B (para todos, só F1); C e D não
    const precos = await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h(X.gerente), payload: { filialId: X.f1.id, clienteId: membro.id, produtoIds: [A.id, B.id, C.id, D.id] } });
    assert.equal(precos.statusCode, 200, precos.body);
    const pm = new Map(precos.json().precos.map((p: any) => [p.produtoId, p]));
    assert.equal(precos.json().membro, true);
    assert.deepEqual([...pm.keys()].sort(), [A.id, B.id].sort());
    assert.equal((pm.get(A.id) as any).precoClube, 7);
    assert.equal((pm.get(A.id) as any).limitePorCliente, 2);
    assert.equal((pm.get(B.id) as any).precoClube, 18);
    assert.equal(precos.body.includes('custo'), false);
    const semCliente = (await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h(X.gerente), payload: { filialId: X.f1.id, produtoIds: [A.id, B.id] } })).json();
    assert.deepEqual(semCliente.precos.map((p: any) => p.produtoId), [B.id], 'sem cliente: só a promoção para todos');

    // 2) Membro: A×3 = 7×2 + 10 (limite), B×1 = 18, C×1 = 4 (simples), D×1 = 8 (vencida) → 54
    const v1 = await vender(X.gerente, caixaG, X.f1.id, [[A.id, 3], [B.id, 1], [C.id, 1], [D.id, 1]], 54, membro.id);
    assert.equal(v1.statusCode, 201, v1.body);
    assert.equal(Number(v1.json().venda.total), 54);
    const i1 = await itensDa(v1.json().venda.id);
    assert.deepEqual(i1.filter((i) => i.produtoId === A.id).map((i) => [i.q, i.preco, i.promocaoId]), [[2, 7, promoA.id], [1, 10, null]]);
    assert.equal(i1.find((i) => i.produtoId === B.id)!.promocaoId, promoB.id);
    assert.equal(i1.find((i) => i.produtoId === C.id)!.preco, 4);
    assert.equal(i1.find((i) => i.produtoId === D.id)!.preco, 8);
    // Estoque baixado pela quantidade total (3 de A)
    assert.equal(Number((await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: X.f1.id, produtoId: A.id } } })).quantidade), 97);

    // 3) Cliente que não é membro: A pelo preço normal; tentar pagar o preço de membro é recusado
    assert.equal((await vender(X.gerente, caixaG, X.f1.id, [[A.id, 1]], 7, naoMembro.id)).statusCode, 422);
    assert.equal((await vender(X.gerente, caixaG, X.f1.id, [[A.id, 1]], 10, naoMembro.id)).statusCode, 201);
    // Membro bloqueado: preço normal
    assert.equal((await vender(X.gerente, caixaG, X.f1.id, [[A.id, 1]], 7, bloqueado.id)).statusCode, 422);

    // 4) Operador sem alçada de desconto, na F2: A de membro sai a 7; B não vale na F2 (20)
    const v4 = await vender(X.operador, caixaO, X.f2.id, [[A.id, 2], [B.id, 1]], 34, membro.id);
    assert.equal(v4.statusCode, 201, v4.body);

    // 5) Venda feita offline (caixa cobrou o preço normal): mantém o valor recebido e audita a diferença
    const v5 = await vender(X.gerente, caixaG, X.f1.id, [[A.id, 1]], 10, membro.id);
    assert.equal(v5.statusCode, 201, v5.body);
    assert.equal(Number(v5.json().venda.total), 10);
    assert.deepEqual((await itensDa(v5.json().venda.id)).map((i) => [i.preco, i.promocaoId]), [[10, null]]);
    const aud = await prisma.auditoria.findFirst({ where: { empresaId: X.empresa.id, entidade: 'Venda', entidadeId: v5.json().venda.id } });
    assert.match(aud?.contexto ?? '', /Diferença a favor do cliente: R\$ 3\.00/);
    // Valor que não bate com nenhum dos dois totais continua recusado
    assert.equal((await vender(X.gerente, caixaG, X.f1.id, [[A.id, 1]], 8, membro.id)).statusCode, 422);

    // 6) Isolamento: Y não enxerga as promoções de X nem usa o cliente de X
    const y = await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h(Y.gerente), payload: { filialId: Y.f1.id, produtoIds: [A.id, B.id] } });
    assert.equal(y.statusCode, 200, y.body);
    assert.deepEqual(y.json().precos, []);
    const yCli = await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h(Y.gerente), payload: { filialId: Y.f1.id, clienteId: membro.id, produtoIds: [A.id] } });
    assert.equal(yCli.statusCode, 404);
    const yFilial = await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h(Y.gerente), payload: { filialId: X.f1.id, produtoIds: [A.id] } });
    assert.equal(yFilial.statusCode, 404);
  } finally {
    for (const empresaId of empresas) {
      const vendas = await prisma.venda.findMany({ where: { empresaId }, select: { id: true } });
      const ids = vendas.map((v) => v.id);
      const caixas = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: caixas.map((c) => c.id) } } }).catch(() => undefined);
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.idempotencyKey.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.financeiro.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.venda.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.indicadorDiario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.caixa.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.membroClube.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.promocaoFilial.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.promocao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.clubeConfig.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.cliente.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoque.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.produto.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id: empresaId } }).catch(() => undefined);
    }
    await prisma.contaConsumidor.deleteMany({ where: { id: { in: contas } } }).catch(() => undefined);
    await app.close();
  }
});
