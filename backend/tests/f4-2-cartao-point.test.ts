/**
 * Fase 4, plano 2 — cartão no PDV pela maquininha Mercado Pago Point, com a maquininha SIMULADA
 * (nenhuma cobrança real).
 *  - a venda só fecha depois de o Mercado Pago dizer "aprovado" com o valor e o tipo certos;
 *  - recusado na maquininha não vira pagamento; cancelar tira a cobrança da maquininha;
 *  - o mesmo pagamento não serve em duas vendas; outra empresa não usa nem consulta;
 *  - empresa sem maquininha continua recebendo 503.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { cartaoRoutes } from '../src/modules/payments/cartao.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { definirProvedorCartaoDeTeste, type ProvedorCartao } from '../src/modules/payments/pagamento-cartao.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('2: cartão na maquininha Point só fecha a venda depois de aprovado no Mercado Pago', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  // Maquininha simulada: o teste decide se o cliente passou o cartão, foi recusado, etc.
  const intencoes = new Map<string, { ref: string; valor: number; resultado: null | 'aprovado' | 'recusado'; valorAprovado?: number; cancelada?: boolean }>();
  let seq = 0;
  const comMaquininha = new Set<string>();
  const simulada: ProvedorCartao = {
    deviceId: 'PAX_A910__SMARTPOS0000000000',
    async criar(p) { const id = `pi-sim-${++seq}`; intencoes.set(id, { ref: p.referencia, valor: p.valor, resultado: null }); return { idIntencao: id }; },
    async consultar({ idIntencao }) {
      const i = intencoes.get(idIntencao)!;
      if (i.cancelada) return { terminada: true, aprovado: false, valor: 0, status: 'CANCELED', idPagamento: null, referencia: null };
      if (!i.resultado) return { terminada: false, aprovado: false, valor: 0, status: 'ON_TERMINAL', idPagamento: null, referencia: null };
      return { terminada: true, aprovado: i.resultado === 'aprovado', valor: i.valorAprovado ?? i.valor, status: `FINISHED/${i.resultado === 'aprovado' ? 'approved' : 'rejected'}`, idPagamento: String(seq * 1000), referencia: i.ref };
    },
    async cancelar({ idIntencao }) { const i = intencoes.get(idIntencao)!; if (i.resultado) return false; i.cancelada = true; return true; },
  };
  definirProvedorCartaoDeTeste((empresaId) => (comMaquininha.has(empresaId) ? simulada : null));
  const passar = (id: string, resultado: 'aprovado' | 'recusado', valorAprovado?: number) => {
    for (const i of intencoes.values()) if (i.ref === `pdvcartao:${id}`) Object.assign(i, { resultado, valorAprovado });
  };

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(cartaoRoutes);
  await app.register(pdvRoutes);
  await app.register(vendasRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `2 ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `2-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café ${nome} ${suf}`, sku: `2-${nome}-${suf}`, custo: 1, precoVenda: 16.72, unidade: 'UN', status: 'ATIVO' } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, quantidade: 100, valorTotal: 100 } });
    return { empresa, filial, gerente, produto };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  const Z = await nova('Z'); // sem provedor
  comMaquininha.add(X.empresa.id);
  comMaquininha.add(Y.empresa.id);
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const caixas = new Map<string, string>();
  for (const E of [X, Y]) {
    const r = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(E.gerente), payload: { filialId: E.filial.id, fundoTroco: 0 } });
    assert.equal(r.statusCode, 200, r.body);
    caixas.set(E.empresa.id, r.json().id);
  }
  const cobrar = (u: any, amount: number, tipo: 'CREDITO' | 'DEBITO', parcelas?: number) => app.inject({ method: 'POST', url: '/api/v1/pdv/cartao/cobrar', headers: h(u), payload: { amount, tipo, parcelas } });
  const consultar = (u: any, id: string) => app.inject({ method: 'POST', url: `/api/v1/pdv/cartao/${id}/status`, headers: h(u), payload: {} });
  let n = 0;
  const vender = (E: typeof X, id: string, valor: number, forma: 'CARTAO_CREDITO' | 'CARTAO_DEBITO' = 'CARTAO_CREDITO') => app.inject({
    method: 'POST', url: '/vendas', headers: { ...h(E.gerente), 'x-idempotency-key': `2-${suf}-${++n}` },
    payload: { filialId: E.filial.id, caixaId: caixas.get(E.empresa.id), formaPagamento: forma, origem: 'PDV', itens: [{ produtoId: E.produto.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma, valor, referencia: id }] },
  });

  try {
    // Sem maquininha: "não configurado" (503), como antes, e nada é criado.
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/pdv/cartao/disponivel', headers: h(Z.gerente) })).json().disponivel, false);
    assert.equal((await cobrar(Z.gerente, 10, 'DEBITO')).statusCode, 503);
    assert.equal(await prisma.cartaoCobranca.count({ where: { empresaId: Z.empresa.id } }), 0);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/pdv/cartao/disponivel', headers: h(X.gerente) })).json().disponivel, true);

    // Envia para a maquininha: PENDENTE até o cliente passar o cartão; a venda é recusada antes disso.
    const c1 = await cobrar(X.gerente, 33.44, 'CREDITO', 2);
    assert.equal(c1.statusCode, 200, c1.body);
    const id1 = c1.json().id;
    assert.equal((await consultar(X.gerente, id1)).json().status, 'PENDENTE');
    assert.equal((await vender(X, id1, 33.44)).statusCode, 422);
    assert.equal((await consultar(Y.gerente, id1)).statusCode, 404, 'outra empresa não consulta');

    // Aprovado: a venda fecha e fica ligada à cobrança.
    passar(id1, 'aprovado');
    assert.equal((await consultar(X.gerente, id1)).json().status, 'APROVADO');
    assert.equal((await vender(X, id1, 33.44, 'CARTAO_DEBITO')).statusCode, 422, 'crédito aprovado não vira débito');
    const ok = await vender(X, id1, 33.44);
    assert.ok([200, 201].includes(ok.statusCode), ok.body);
    const linha = await prisma.cartaoCobranca.findUniqueOrThrow({ where: { id: id1 } });
    assert.ok(linha.vendaId);
    assert.equal(linha.parcelas, 2);
    // Item 5 (próxima fase): a venda grava as parcelas que a maquininha cobrou, não as da tela.
    assert.equal((await prisma.venda.findUniqueOrThrow({ where: { id: linha.vendaId! } })).parcelas, 2);
    assert.equal((await vender(X, id1, 33.44)).statusCode, 409, 'o mesmo pagamento não paga duas vendas');
    assert.equal((await vender(Y, id1, 33.44)).statusCode, 422, 'outra empresa não usa');

    // Recusado na maquininha: não vira pagamento.
    const id2 = (await cobrar(X.gerente, 33.44, 'DEBITO')).json().id;
    passar(id2, 'recusado');
    assert.equal((await consultar(X.gerente, id2)).json().status, 'RECUSADO');
    assert.equal((await vender(X, id2, 33.44, 'CARTAO_DEBITO')).statusCode, 422);

    // Valor aprovado diferente: recusado.
    const id3 = (await cobrar(X.gerente, 33.44, 'DEBITO')).json().id;
    passar(id3, 'aprovado', 3.34);
    assert.equal((await consultar(X.gerente, id3)).statusCode, 409);
    assert.equal((await prisma.cartaoCobranca.findUniqueOrThrow({ where: { id: id3 } })).status, 'PENDENTE');

    // Cancelar no caixa tira a cobrança da maquininha.
    const id4 = (await cobrar(X.gerente, 33.44, 'DEBITO')).json().id;
    const cancel = await app.inject({ method: 'POST', url: `/api/v1/pdv/cartao/${id4}/cancelar`, headers: h(X.gerente), payload: {} });
    assert.equal(cancel.json().status, 'CANCELADO');
    // ...mas uma cobrança já aprovada não é cancelada.
    const id5 = (await cobrar(X.gerente, 33.44, 'DEBITO')).json().id;
    passar(id5, 'aprovado');
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/pdv/cartao/${id5}/cancelar`, headers: h(X.gerente), payload: {} })).json().status, 'APROVADO');
  } finally {
    definirProvedorCartaoDeTeste(null);
    await app.close();
    for (const empresaId of empresas) {
      const vendas = await prisma.venda.findMany({ where: { empresaId }, select: { id: true } });
      const ids = vendas.map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      await prisma.cartaoCobranca.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }).catch(() => undefined);
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.idempotencyKey.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.financeiro.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.venda.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.indicadorDiario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.caixa.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoque.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.produto.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id: empresaId } }).catch(() => undefined);
    }
  }
});
