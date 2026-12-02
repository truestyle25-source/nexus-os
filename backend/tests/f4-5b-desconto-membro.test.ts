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
import { distribuirBeneficio, valorBeneficioClube } from '../src/modules/clube/preco-clube-pdv.js';

// Fase 4 · 5b — desconto geral do membro do NEXUS CLUB, por compra, até o limite do clube;
// soma (ou não) com a promoção, escolhido em cada produto.

test('5b: valor e divisão do benefício', () => {
  assert.equal(valorBeneficioClube(28, { percentual: 10, limite: 5 }), 2.8);
  assert.equal(valorBeneficioClube(100, { percentual: 10, limite: 5 }), 5);
  assert.equal(valorBeneficioClube(100, { percentual: 10, limite: null }), 10);
  assert.equal(valorBeneficioClube(0, { percentual: 10, limite: null }), 0);
  assert.equal(valorBeneficioClube(50, null), 0);
  const partes = distribuirBeneficio([10, 10, 10], 1);
  assert.equal(Math.round(partes.reduce((a, b) => a + b, 0) * 100) / 100, 1);
  assert.ok(partes.every((p) => p >= 0.33 && p <= 0.34));
});

test('5b: PDV aplica o desconto de membro com as regras do produto; offline mantém o valor recebido', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(pdvRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `5b ${suf}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `5b F ${suf}` } });
  // Operador sem nenhuma alçada de desconto: o desconto de membro é regra do clube, não do caixa.
  const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Op 5b', email: `5b-op-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar', 'editar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
  const h = { authorization: `Bearer ${app.jwt.sign({ id: operador.id, empresaId: empresa.id, email: operador.email })}` };
  const ontem = new Date(Date.now() - 86_400_000);
  const amanha = new Date(Date.now() + 86_400_000);
  const produto = (nome: string, preco: number, extra: Record<string, unknown> = {}) => prisma.produto.create({ data: { empresaId: empresa.id, nome: `${nome} ${suf}`, sku: `5B-${nome}-${suf}`, custo: 1, precoVenda: preco, unidade: 'UN', status: 'ATIVO', ...extra } });
  const N = await produto('Normal', 10);
  const P = await produto('PromoNaoSoma', 10, { precoPromocional: 8, promocaoInicio: ontem, promocaoFim: amanha });
  const S = await produto('PromoSoma', 10, { precoPromocional: 8, promocaoInicio: ontem, promocaoFim: amanha, clubeSomaPromocao: true });
  const M = await produto('PromoClube', 20);
  for (const p of [N, P, S, M]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: p.id, quantidade: 100, valorTotal: 100 } });
  await prisma.clubeConfig.create({ data: { empresaId: empresa.id, nome: `Clube 5b ${suf}`, ativo: true, beneficioPercentual: 10, limiteBeneficio: 5 } });
  await prisma.promocao.create({ data: { empresaId: empresa.id, produtoId: M.id, tipo: 'MEMBROS', precoPromocional: 15, inicio: ontem, fim: amanha, status: 'PUBLICADA', criadoPorId: operador.id } });

  const membro = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `Membro 5b ${suf}` } });
  const comum = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `Comum 5b ${suf}` } });
  const conta = await prisma.contaConsumidor.create({ data: { nome: 'M', email: `5b-${suf}@teste.local`, cpfHash: `5b-${suf}`, cpfCifrado: 'x', senhaHash: 'x', status: 'ATIVA' } });
  await prisma.membroClube.create({ data: { empresaId: empresa.id, consumidorId: conta.id, clienteId: membro.id, status: 'ATIVO' } });

  const caixa = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h, payload: { filialId: filial.id, fundoTroco: 0 } });
  assert.equal(caixa.statusCode, 200, caixa.body);
  let n = 0;
  const vender = (itens: Array<[string, number]>, pago: number, clienteId?: string) => app.inject({
    method: 'POST', url: '/vendas', headers: { ...h, 'x-idempotency-key': `5b-${suf}-${++n}` },
    payload: { filialId: filial.id, caixaId: caixa.json().id, clienteId, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: itens.map(([produtoId, quantidade]) => ({ produtoId, quantidade, desconto: 0 })), pagamentos: [{ forma: 'DINHEIRO', valor: pago }] },
  });

  try {
    // Regras para a tela
    const r = await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h, payload: { filialId: filial.id, clienteId: membro.id, produtoIds: [N.id, P.id, S.id, M.id] } });
    assert.equal(r.statusCode, 200, r.body);
    const b = r.json().beneficio;
    assert.equal(b.percentual, 10);
    assert.equal(b.limite, 5);
    const flags = new Map(b.produtos.map((p: any) => [p.produtoId, p]));
    assert.deepEqual([(flags.get(P.id) as any).emPromocao, (flags.get(P.id) as any).somaComPromocao], [true, false]);
    assert.deepEqual([(flags.get(S.id) as any).emPromocao, (flags.get(S.id) as any).somaComPromocao], [true, true]);
    assert.equal((await app.inject({ method: 'POST', url: '/pdv/precos-clube', headers: h, payload: { filialId: filial.id, clienteId: comum.id, produtoIds: [N.id] } })).json().beneficio, null);

    // N×2 (20) + P (8, promo, não soma) + S (8, promo, soma) + M (15, Clube, não soma) = 51.
    // Elegível: 20 + 8 = 28 → 10% = 2,80 → total 48,20.
    const v1 = await vender([[N.id, 2], [P.id, 1], [S.id, 1], [M.id, 1]], 48.2, membro.id);
    assert.equal(v1.statusCode, 201, v1.body);
    assert.equal(Number(v1.json().venda.total), 48.2);
    const itens = await prisma.vendaItem.findMany({ where: { vendaId: v1.json().venda.id } });
    const desc = (id: string) => Number(itens.find((i) => i.produtoId === id)!.desconto);
    assert.equal(desc(P.id), 0, 'promoção que não soma fica fora');
    assert.equal(desc(M.id), 0, 'preço do Clube que não soma fica fora');
    assert.equal(Math.round((desc(N.id) + desc(S.id)) * 100) / 100, 2.8);

    // Limite por compra: N×10 = 100 → 10% = 10, limitado a 5 → 95
    const v2 = await vender([[N.id, 10]], 95, membro.id);
    assert.equal(v2.statusCode, 201, v2.body);
    assert.equal(Number(v2.json().venda.total), 95);

    // Caixa cobrou sem o desconto (offline): mantém o valor recebido e registra a diferença
    const v3 = await vender([[N.id, 2]], 20, membro.id);
    assert.equal(v3.statusCode, 201, v3.body);
    assert.equal(Number(v3.json().venda.total), 20);
    // Valor que não bate com nenhum dos dois: recusado
    assert.equal((await vender([[N.id, 2]], 19, membro.id)).statusCode, 422);

    // Quem não é membro não ganha
    const v4 = await vender([[N.id, 2]], 20, comum.id);
    assert.equal(v4.statusCode, 201, v4.body);
    assert.equal((await vender([[N.id, 2]], 18, comum.id)).statusCode, 422);
  } finally {
    await app.close();
  }
});
