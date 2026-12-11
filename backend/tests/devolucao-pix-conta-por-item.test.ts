/**
 * 10/12/2026 — devolução de PIX, troca com devolução em dinheiro e conta da mesa por item.
 * O provedor de PIX é SIMULADO (nenhum dinheiro real):
 *  - cancelar venda com PIX devolve o PIX pelo provedor (operador com supervisor, no PDV);
 *  - nova tentativa não devolve duas vezes; provedor recusando deixa a venda como estava;
 *  - PIX sem provedor só cancela com o gestor confirmando "devolvido por fora";
 *  - devolver itens em dinheiro (sai da gaveta como estorno) e em PIX (parcial);
 *  - operador sem supervisor não devolve dinheiro/PIX;
 *  - mesa dividida por item: cada parte vira uma venda, a mesa só fica paga no fim,
 *    item pago não é cobrado de novo, e cancelar a venda de uma parte devolve os itens à conta.
 */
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
import { pixRoutes } from '../src/modules/payments/pix.routes.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';
import { definirProvedorPixDeTeste, type ProvedorPix } from '../src/modules/payments/pix-dinamico.js';
import { totaisDaConta } from '../src/modules/comandas/comandas.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const pular = !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test';

/** Provedor simulado: cobra, o teste "paga", e registra cada devolução pedida. */
function provedorSimulado() {
  const cobrancas = new Map<string, { valor: number; ref: string; pago: boolean; devolvido: number }>();
  const pedidos: Array<{ idProvedor: string; valor: number; chave: string }> = [];
  let recusar = false;
  let seq = 0;
  const prefixo = randomUUID().slice(0, 8);
  const p: ProvedorPix = {
    id: 'asaas',
    async criar(x) { const id = `pay_dev_${prefixo}_${++seq}`; cobrancas.set(id, { valor: x.valor, ref: `pdvpix:${x.txid}`, pago: false, devolvido: 0 }); return { idProvedor: id, copiaECola: `SIM${id}`, qrCodeBase64: 'data:image/png;base64,AA' }; },
    async consultar({ idProvedor }) { const c = cobrancas.get(idProvedor)!; return { pago: c.pago, valor: c.valor, status: c.pago ? 'RECEIVED' : 'PENDING', pagoEm: c.pago ? new Date() : null, referencia: c.ref }; },
    async devolver({ idProvedor, valor, chave }) {
      if (recusar) throw new (await import('../src/lib/erros.js')).ErroDeNegocio('Asaas recusou a devolução do PIX: saldo insuficiente', 502);
      const c = cobrancas.get(idProvedor)!;
      if (c.devolvido + valor > c.valor + 0.001) throw new Error('devolveu mais que o pago');
      c.devolvido += valor;
      pedidos.push({ idProvedor, valor, chave });
      return { status: 'CONCLUIDA', idDevolucao: `ref_${pedidos.length}`, statusProvedor: 'REFUNDED' };
    },
  };
  return { p, pedidos, recusar: (v: boolean) => { recusar = v; }, pagar: (txid: string) => { for (const c of cobrancas.values()) if (c.ref === `pdvpix:${txid}`) c.pago = true; } };
}

async function montar() {
  const sim = provedorSimulado();
  const comProvedor = new Set<string>();
  definirProvedorPixDeTeste((empresaId) => (comProvedor.has(empresaId) ? sim.p : null));
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, pixRoutes, roupasRoutes, comandasRoutes]) await app.register(r);
  await app.ready();

  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Devolucao ${s}`, cnpj: generateRandomValidCnpj() } });
  comProvedor.add(empresa.id);
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 1' } });
  const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestor', email: `g-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: gestor.id, modulo: m, acao: a, permitido: true }))) });
  // Operador de caixa: vende, troca e cancela no PDV, mas não é gestor nem supervisor.
  const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Operador', email: `o-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: [['pdv', 'visualizar'], ['pdv', 'criar'], ['pdv', 'editar'], ['pdv', 'cancelar'], ['vendas', 'visualizar'], ['vendas', 'criar']].map(([modulo, acao]) => ({ usuarioId: operador.id, modulo, acao, permitido: true })) });
  const token = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` });
  const como = (u: { id: string; email: string }) => async (method: string, url: string, payload?: any, headers?: Record<string, string>) => {
    const r = await app.inject({ method: method as any, url, headers: { ...token(u), ...(headers ?? {}) }, payload });
    return { s: r.statusCode, b: r.json() as any };
  };
  const G = como(gestor);
  const O = como(operador);
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Camiseta ${s}`, unidade: 'UN', custo: 20, precoVenda: 50 } });
  await prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, usuarioId: gestor.id, tipo: 'ENTRADA', quantidade: 100, origem: 'MANUAL' }));
  /** Venda de `qtd` camisetas paga com PIX pelo provedor simulado (já pago). */
  const vendaPix = async (quem: typeof G, qtd: number, caixaId?: string) => {
    const valor = 50 * qtd;
    const g = await quem('POST', '/api/v1/pdv/pix/generate', { amount: valor });
    assert.equal(g.s, 200, JSON.stringify(g.b));
    sim.pagar(g.b.txid);
    const v = await quem('POST', '/vendas', { filialId: filial.id, formaPagamento: 'PIX', ...(caixaId ? { caixaId, origem: 'PDV' } : {}), itens: [{ produtoId: produto.id, quantidade: qtd }], pagamentos: [{ forma: 'PIX', valor, referencia: g.b.txid }] });
    assert.equal(v.s, 201, JSON.stringify(v.b));
    return v.b.venda.id as string;
  };
  const supervisor = async () => {
    // Autorização no balcão: o próprio gestor (supervisor) digita a senha. Aqui o token é assinado direto.
    const aut = app.jwt.sign({ tipo: 'autorizacao-supervisor', acao: 'CANCELAMENTO', empresaId: empresa.id, operadorId: operador.id, supervisorId: gestor.id, supervisorNome: gestor.nome, jti: randomUUID() } as any, { expiresIn: '2m' });
    return { 'x-autorizacao-supervisor': aut };
  };
  return { app, sim, empresa, filial, gestor, operador, G, O, produto, vendaPix, supervisor };
}

test('totais da conta separam o que já foi pago', () => {
  const t = totaisDaConta([
    { quantidade: 2, precoUnit: 30, canceladoEm: null, vendaId: 'v1' },
    { quantidade: 1, precoUnit: 40, canceladoEm: null, vendaId: null },
    { quantidade: 1, precoUnit: 99, canceladoEm: new Date(), vendaId: null },
  ], 10, 2);
  assert.deepEqual(t, { subtotal: 100, taxaServico: 10, total: 110, porPessoa: 22, pago: 60, subtotalRestante: 40, taxaRestante: 4, restante: 44, acrescimos: 0, descontoHorario: 0 });
});

test('cancelar venda com PIX devolve pelo provedor; devolução de itens em dinheiro e PIX', { skip: pular }, async () => {
  const T = await montar();
  try {
    const supHeaders = await T.supervisor();
    const ab = await T.O('POST', '/pdv/caixa/abrir', { filialId: T.filial.id, fundoTroco: 200 });
    assert.equal(ab.s, 200, JSON.stringify(ab.b));
    const caixaId = ab.b.id ?? ab.b.caixa?.id;

    // 1) Operador cancela venda PIX do dia com o supervisor: o PIX volta pelo provedor.
    const v1 = await T.vendaPix(T.O, 2, caixaId);
    const semSup = await T.O('POST', `/vendas/${v1}/cancelar`, { motivo: 'Cliente desistiu da compra' });
    assert.equal(semSup.s, 403, JSON.stringify(semSup.b));
    // Provedor recusa: a venda continua finalizada e nada é marcado como devolvido.
    T.sim.recusar(true);
    const recusada = await T.O('POST', `/vendas/${v1}/cancelar`, { motivo: 'Cliente desistiu da compra' }, await T.supervisor());
    assert.equal(recusada.s, 502, JSON.stringify(recusada.b));
    assert.equal((await prisma.venda.findUniqueOrThrow({ where: { id: v1 } })).status, 'FINALIZADA');
    assert.equal(await prisma.pixDevolucao.count({ where: { vendaId: v1, status: { not: 'FALHOU' } } }), 0);
    T.sim.recusar(false);
    const c1 = await T.O('POST', `/vendas/${v1}/cancelar`, { motivo: 'Cliente desistiu da compra' }, supHeaders);
    assert.equal(c1.s, 200, JSON.stringify(c1.b));
    assert.equal(c1.b.estorno.pix.valor, 100);
    assert.equal(c1.b.estorno.pix.modo, 'AUTOMATICA');
    assert.equal(T.sim.pedidos.filter((p) => p.valor === 100).length, 1);
    // Cancelar de novo não devolve outra vez.
    const de2 = await T.G('POST', `/vendas/${v1}/cancelar`, { motivo: 'Repetindo o cancelamento' });
    assert.equal(de2.s, 409);
    assert.equal(T.sim.pedidos.length, 1, 'o PIX foi devolvido uma vez só');

    // 2) PIX recebido fora do provedor (venda antiga): só o gestor, confirmando que devolveu.
    const antiga = await prisma.venda.create({ data: { empresaId: T.empresa.id, filialId: T.filial.id, funcionarioId: T.gestor.id, formaPagamento: 'PIX', subtotal: 50, total: 50, status: 'FINALIZADA', itens: { create: [{ produtoId: T.produto.id, quantidade: 1, preco: 50, custoUnitario: 20, total: 50 }] } } });
    const semConfirmar = await T.G('POST', `/vendas/${antiga.id}/cancelar`, { motivo: 'Venda antiga com PIX' });
    assert.equal(semConfirmar.s, 422);
    assert.match(semConfirmar.b.error, /devolvido por fora/);
    const operadorManual = await T.O('POST', `/vendas/${antiga.id}/cancelar`, { motivo: 'Venda antiga com PIX', pixDevolvidoManualmente: true }, await T.supervisor());
    assert.equal(operadorManual.s, 403);
    const manual = await T.G('POST', `/vendas/${antiga.id}/cancelar`, { motivo: 'Venda antiga com PIX', pixDevolvidoManualmente: true });
    assert.equal(manual.s, 200, JSON.stringify(manual.b));
    assert.equal(manual.b.estorno.pix.modo, 'MANUAL');

    // 3) Devolução de itens em DINHEIRO: sai da gaveta como estorno e vai para o financeiro.
    const vDin = await T.O('POST', '/vendas', { filialId: T.filial.id, formaPagamento: 'DINHEIRO', caixaId, origem: 'PDV', itens: [{ produtoId: T.produto.id, quantidade: 3 }], pagamentos: [{ forma: 'DINHEIRO', valor: 150, valorRecebido: 150 }] });
    assert.equal(vDin.s, 201, JSON.stringify(vDin.b));
    const saldoAntes = Number((await prisma.caixa.findUniqueOrThrow({ where: { id: caixaId } })).saldo);
    const semAut = await T.O('POST', `/vendas/${vDin.b.venda.id}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 1 }], motivo: 'Defeito', destino: 'DINHEIRO' });
    assert.equal(semAut.s, 403, JSON.stringify(semAut.b));
    const din = await T.O('POST', `/vendas/${vDin.b.venda.id}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 1 }], motivo: 'Defeito', destino: 'DINHEIRO' }, await T.supervisor());
    assert.equal(din.s, 201, JSON.stringify(din.b));
    assert.deepEqual([din.b.valor, din.b.destino, din.b.vale], [50, 'DINHEIRO', null]);
    assert.equal(Number((await prisma.caixa.findUniqueOrThrow({ where: { id: caixaId } })).saldo), saldoAntes - 50);
    const mov = await prisma.movimentacaoCaixa.findFirstOrThrow({ where: { caixaId, vendaId: vDin.b.venda.id, tipo: 'ESTORNO' } });
    assert.equal(mov.autorizadoPorId, T.gestor.id);
    assert.equal(await prisma.financeiro.count({ where: { vendaId: vDin.b.venda.id, tipo: 'DESPESA', categoria: 'devolucoes' } }), 1);
    // Mais do que a gaveta tem: recusado e nada volta ao estoque.
    const grande = await T.vendaPix(T.G, 10);
    const estAntes = Number((await prisma.estoque.findFirstOrThrow({ where: { filialId: T.filial.id, produtoId: T.produto.id } })).quantidade);
    const semDinheiro = await T.O('POST', `/vendas/${grande}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 10 }], motivo: 'Teste gaveta', destino: 'DINHEIRO' }, await T.supervisor());
    assert.equal(semDinheiro.s, 422, JSON.stringify(semDinheiro.b));
    assert.equal(Number((await prisma.estoque.findFirstOrThrow({ where: { filialId: T.filial.id, produtoId: T.produto.id } })).quantidade), estAntes);

    // 4) Devolução de itens em PIX (parcial): devolve só o valor dos itens, duas vezes seguidas.
    const dv = await T.G('GET', `/vendas/${grande}/devolvivel`);
    assert.deepEqual(dv.b.pix, { recebido: 500, devolvido: 0, devolvivel: 500, semProvedor: 0 });
    const p1 = await T.G('POST', `/vendas/${grande}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 2 }], motivo: 'Não serviu', destino: 'PIX' });
    assert.equal(p1.s, 201, JSON.stringify(p1.b));
    const p2 = await T.G('POST', `/vendas/${grande}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 2 }], motivo: 'Não serviu de novo', destino: 'PIX' });
    assert.equal(p2.s, 201, JSON.stringify(p2.b));
    assert.deepEqual(T.sim.pedidos.slice(-2).map((p) => p.valor), [100, 100]);
    const devs = await prisma.pixDevolucao.findMany({ where: { vendaId: grande } });
    assert.equal(devs.length, 2);
    assert.ok(devs.every((d) => d.devolucaoVendaId && d.status === 'CONCLUIDA'));
    assert.deepEqual((await T.G('GET', `/vendas/${grande}/devolvivel`)).b.pix.devolvivel, 300);
    // Venda em dinheiro não devolve em PIX.
    const pixEmDinheiro = await T.G('POST', `/vendas/${vDin.b.venda.id}/devolucao`, { itens: [{ produtoId: T.produto.id, quantidade: 1 }], motivo: 'Teste', destino: 'PIX' });
    assert.equal(pixEmDinheiro.s, 422, JSON.stringify(pixEmDinheiro.b));
  } finally {
    definirProvedorPixDeTeste(null);
    await T.app.close();
  }
});

test('mesa dividida por item: cada parte vira uma venda e a mesa só fica paga no fim', { skip: pular }, async () => {
  const T = await montar();
  try {
    const cerveja = await prisma.produto.create({ data: { empresaId: T.empresa.id, nome: 'Cerveja', unidade: 'UN', custo: 4, precoVenda: 12, controlaEstoque: false } });
    const prato = await prisma.produto.create({ data: { empresaId: T.empresa.id, nome: 'Parmegiana', unidade: 'UN', custo: 20, precoVenda: 60, controlaEstoque: false } });
    const mesa = await T.G('POST', '/comandas', { filialId: T.filial.id, tipo: 'MESA', identificacao: '9', pessoas: 3, taxaServicoPct: 10 });
    assert.equal(mesa.s, 201);
    const cid = mesa.b.id;
    const ic = await T.G('POST', `/comandas/${cid}/itens`, { produtoId: cerveja.id, quantidade: 3 });
    const ip = await T.G('POST', `/comandas/${cid}/itens`, { produtoId: prato.id, quantidade: 1 });

    // Pessoa A paga 1 cerveja + o prato. A linha das cervejas é separada (1 de 3).
    const parteA = await T.G('POST', `/comandas/${cid}/fechar`, { itens: [{ itemId: ic.b.id, quantidade: 1 }, { itemId: ip.b.id }] });
    assert.equal(parteA.s, 200, JSON.stringify(parteA.b));
    assert.equal(parteA.b.parcial, true);
    assert.deepEqual(parteA.b.totais, { subtotal: 72, taxaServico: 7.2, total: 79.2, acrescimos: 0, descontoHorario: 0 });
    assert.equal((await prisma.comanda.findUniqueOrThrow({ where: { id: cid } })).status, 'ABERTA', 'a mesa continua aberta');
    const vA = await T.G('POST', '/vendas', { filialId: T.filial.id, formaPagamento: 'DINHEIRO', comandaId: cid, comandaItemIds: parteA.b.itemIds, itens: parteA.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 79.2 }] });
    assert.equal(vA.s, 201, JSON.stringify(vA.b));
    // A mesma parte não paga duas vezes.
    const repete = await T.G('POST', '/vendas', { filialId: T.filial.id, formaPagamento: 'DINHEIRO', comandaId: cid, comandaItemIds: parteA.b.itemIds, itens: parteA.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 79.2 }] });
    assert.equal(repete.s, 409, JSON.stringify(repete.b));
    let conta = await T.G('GET', `/comandas/${cid}`);
    assert.equal(conta.b.status, 'ABERTA');
    assert.deepEqual([conta.b.totais.pago, conta.b.totais.restante, conta.b.totais.porPessoa], [72, 26.4, 8.8]);
    // Item pago não pode ser cancelado nem trocado de mesa.
    const pagoId = parteA.b.itemIds.find((x: string) => x !== ip.b.id);
    assert.equal((await T.G('POST', `/comandas/itens/${ip.b.id}/cancelar`, { motivo: 'teste' })).s, 409);
    void pagoId;

    // Pessoa B: o resto, pela conta inteira (só o que falta). Sem taxa (o cliente recusou).
    const resto = await T.G('POST', `/comandas/${cid}/fechar`, {});
    assert.deepEqual(resto.b.itens, [{ produtoId: cerveja.id, quantidade: 2 }]);
    const vB = await T.G('POST', '/vendas', { filialId: T.filial.id, formaPagamento: 'DINHEIRO', comandaId: cid, cobrarTaxaServico: false, itens: resto.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 24 }] });
    assert.equal(vB.s, 201, JSON.stringify(vB.b));
    conta = await T.G('GET', `/comandas/${cid}`);
    assert.equal(conta.b.status, 'PAGA');
    assert.equal(conta.b.totais.restante, 0);

    // Cancelar a venda da pessoa A: os itens dela voltam a ficar a pagar e a mesa volta ao caixa.
    const canc = await T.G('POST', `/vendas/${vA.b.venda.id}/cancelar`, { motivo: 'Cobrado errado' });
    assert.equal(canc.s, 200, JSON.stringify(canc.b));
    conta = await T.G('GET', `/comandas/${cid}`);
    assert.equal(conta.b.status, 'FECHANDO');
    assert.equal(conta.b.totais.restante, 79.2);
  } finally {
    definirProvedorPixDeTeste(null);
    await T.app.close();
  }
});
