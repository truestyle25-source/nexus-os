/**
 * Fase 4, plano 1 — PIX dinâmico no PDV, com o provedor SIMULADO (nenhum dinheiro real).
 *  - gerar, consultar e fechar a venda só depois de o provedor dizer "pago";
 *  - valor pago diferente é recusado;
 *  - PIX de outra empresa não serve; o mesmo PIX não paga duas vendas;
 *  - aviso (webhook) repetido não duplica;
 *  - empresa sem provedor continua recebendo 503.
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
import { pixRoutes } from '../src/modules/payments/pix.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { aplicarAvisoPixPdv, definirProvedorPixDeTeste, type ProvedorPix } from '../src/modules/payments/pix-dinamico.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('1: PIX dinâmico do PDV confere no provedor antes de fechar a venda', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  // Provedor simulado: guarda as cobranças em memória; o teste decide quando "o cliente pagou".
  const cobrancas = new Map<string, { valor: number; ref: string; pago: number | null }>();
  let seq = 0;
  const comProvedor = new Set<string>();
  const simulado: ProvedorPix = {
    id: 'asaas',
    async criar(p) {
      const id = `pay_sim_${++seq}`;
      cobrancas.set(id, { valor: p.valor, ref: `pdvpix:${p.txid}`, pago: null });
      return { idProvedor: id, copiaECola: `00020126SIMULADO${id}`, qrCodeBase64: 'data:image/png;base64,AAAA' };
    },
    async consultar({ idProvedor }) {
      const c = cobrancas.get(idProvedor)!;
      return { pago: c.pago != null, valor: c.pago ?? c.valor, status: c.pago != null ? 'RECEIVED' : 'PENDING', pagoEm: c.pago != null ? new Date() : null, referencia: c.ref };
    },
  };
  definirProvedorPixDeTeste((empresaId) => (comProvedor.has(empresaId) ? simulado : null));
  const pagar = (txid: string, valor?: number) => {
    for (const c of cobrancas.values()) if (c.ref === `pdvpix:${txid}`) c.pago = valor ?? c.valor;
  };

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(pixRoutes);
  await app.register(pdvRoutes);
  await app.register(vendasRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `1 ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `1-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café ${nome} ${suf}`, sku: `1-${nome}-${suf}`, custo: 1, precoVenda: 16.72, unidade: 'UN', status: 'ATIVO' } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, quantidade: 100, valorTotal: 100 } });
    return { empresa, filial, gerente, produto };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  const Z = await nova('Z'); // sem provedor
  comProvedor.add(X.empresa.id);
  comProvedor.add(Y.empresa.id);
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const gerar = (u: any, amount: number) => app.inject({ method: 'POST', url: '/api/v1/pdv/pix/generate', headers: h(u), payload: { amount } });
  const consultar = (u: any, txid: string) => app.inject({ method: 'POST', url: `/api/v1/pdv/pix/${txid}/status`, headers: h(u), payload: {} });
  const caixas = new Map<string, string>();
  for (const E of [X, Y]) {
    const r = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(E.gerente), payload: { filialId: E.filial.id, fundoTroco: 0 } });
    assert.equal(r.statusCode, 200, r.body);
    caixas.set(E.empresa.id, r.json().id);
  }
  let n = 0;
  const vender = (E: typeof X, txid: string, valor: number) => app.inject({
    method: 'POST', url: '/vendas', headers: { ...h(E.gerente), 'x-idempotency-key': `1-${suf}-${++n}` },
    payload: { filialId: E.filial.id, caixaId: caixas.get(E.empresa.id), formaPagamento: 'PIX', origem: 'PDV', itens: [{ produtoId: E.produto.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma: 'PIX', valor, referencia: txid }] },
  });

  try {
    // Empresa sem provedor: 503 como antes, e nenhuma cobrança criada.
    assert.equal((await gerar(Z.gerente, 10)).statusCode, 503);
    assert.equal((await consultar(Z.gerente, 'qualquer')).statusCode, 503);
    assert.equal(await prisma.pixCobranca.count({ where: { empresaId: Z.empresa.id } }), 0);

    // Gerar: devolve o que o modal já usa (QR, copia e cola, txid, validade).
    const g = await gerar(X.gerente, 33.44);
    assert.equal(g.statusCode, 200, g.body);
    const qr = g.json();
    assert.ok(qr.txid && qr.copiaECola && qr.qrCodeBase64.startsWith('data:image/png;base64,') && qr.expiraEm);
    assert.equal(qr.valor, 33.44);

    // Antes de pagar: PENDENTE, e a venda é recusada.
    assert.equal((await consultar(X.gerente, qr.txid)).json().status, 'PENDENTE');
    const cedo = await vender(X, qr.txid, 33.44);
    assert.equal(cedo.statusCode, 422, cedo.body);

    // Outra empresa não consulta nem usa o PIX da X.
    assert.equal((await consultar(Y.gerente, qr.txid)).statusCode, 404);

    // O cliente paga: a consulta no provedor marca PAGO e a venda fecha.
    pagar(qr.txid);
    assert.equal((await consultar(X.gerente, qr.txid)).json().status, 'PAGO');
    const ok = await vender(X, qr.txid, 33.44);
    assert.ok([200, 201].includes(ok.statusCode), ok.body);
    const vendaId = ok.json().id ?? ok.json().venda?.id;
    const linha = await prisma.pixCobranca.findFirstOrThrow({ where: { txid: qr.txid } });
    assert.equal(linha.vendaId, vendaId);
    assert.equal(linha.status, 'PAGO');
    assert.equal(Number(linha.valorPago), 33.44);

    // O mesmo PIX não paga outra venda; e a Y não usa o PIX da X.
    const dup = await vender(X, qr.txid, 33.44);
    assert.equal(dup.statusCode, 409, dup.body);
    const outra = await vender(Y, qr.txid, 33.44);
    assert.equal(outra.statusCode, 422, outra.body);

    // Valor pago diferente: recusado na consulta e na venda.
    const g2 = (await gerar(X.gerente, 33.44)).json();
    pagar(g2.txid, 30);
    assert.equal((await consultar(X.gerente, g2.txid)).statusCode, 409);
    assert.equal((await vender(X, g2.txid, 33.44)).statusCode, 409);
    assert.equal((await prisma.pixCobranca.findFirstOrThrow({ where: { txid: g2.txid } })).status, 'PENDENTE');

    // Parcela com valor diferente da cobrança paga: recusada.
    const g3 = (await gerar(X.gerente, 20)).json();
    pagar(g3.txid);
    assert.equal((await vender(X, g3.txid, 33.44)).statusCode, 422);

    // Aviso (webhook) já conferido no provedor: marca PAGO uma vez; repetido não muda nada.
    const g4 = (await gerar(X.gerente, 33.44)).json();
    const aviso = { pago: true, valor: 33.44, status: 'RECEIVED', pagoEm: new Date(), referencia: `pdvpix:${g4.txid}` };
    assert.equal(await aplicarAvisoPixPdv(X.empresa.id, `pdvpix:${g4.txid}`, aviso), 'PAGO');
    const pagoEm = (await prisma.pixCobranca.findFirstOrThrow({ where: { txid: g4.txid } })).pagoEm;
    assert.equal(await aplicarAvisoPixPdv(X.empresa.id, `pdvpix:${g4.txid}`, { ...aviso, pagoEm: new Date(Date.now() + 60_000) }), 'PAGO');
    assert.equal((await prisma.pixCobranca.findFirstOrThrow({ where: { txid: g4.txid } })).pagoEm?.getTime(), pagoEm?.getTime());
    // Aviso com a empresa errada não acha a cobrança.
    assert.equal(await aplicarAvisoPixPdv(Y.empresa.id, `pdvpix:${g4.txid}`, aviso), 'NAO_ENCONTRADO');
  } finally {
    definirProvedorPixDeTeste(null);
    await app.close();
    for (const empresaId of empresas) {
      const vendas = await prisma.venda.findMany({ where: { empresaId }, select: { id: true } });
      const ids = vendas.map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      await prisma.pixCobranca.deleteMany({ where: { empresaId } }).catch(() => undefined);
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
