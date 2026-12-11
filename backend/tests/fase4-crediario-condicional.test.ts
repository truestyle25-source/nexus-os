/**
 * Fase 4 com banco: crediário (análise só financeira, limite, venda CRED-n, parcelas no Financeiro,
 * recebimento parcial/total no caixa com idempotência, multa/juros, bloqueio por atraso, estorno,
 * cancelamento, carteira, carnê e isolamento) e venda condicional (retirada, devolução, troca,
 * compra pelo POST /vendas e compensação quando a venda falha).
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
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { crediarioCondicionalRoutes } from '../src/modules/roupas/crediario-condicional.routes.js';
import { encargos, enviarAvisosCrediario, tabelaPrice, vencimentos } from '../src/modules/roupas/crediario.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('crediário: tabela Price, vencimentos e encargos (CDC: multa até 2%)', () => {
  assert.deepEqual(tabelaPrice(300, 3, 0), [100, 100, 100]);
  assert.deepEqual(tabelaPrice(100, 3, 0), [33.33, 33.33, 33.34]);
  const price = tabelaPrice(1000, 4, 3); // 269,03 × 4
  assert.equal(price[0], 269.03); assert.equal(Math.round(price.reduce((a, b) => a + b, 0) * 100) / 100, 1076.12);
  const v = vencimentos(new Date('2026-01-31T15:00:00Z'), 3, 30); // 02/03, 02/04, 02/05
  assert.deepEqual(v.map((d) => d.toISOString().slice(0, 10)), ['2026-03-02', '2026-04-02', '2026-05-02']);
  const e = encargos(100, new Date('2026-03-01T15:00:00Z'), new Date('2026-03-21T15:00:00Z'), 10, 1);
  assert.deepEqual(e, { diasAtraso: 20, multa: 2, juros: 0.67 }, 'multa travada em 2% mesmo se o parâmetro disser mais');
  assert.deepEqual(encargos(100, new Date('2026-03-01T15:00:00Z'), new Date('2026-03-01T20:00:00Z'), 2, 1).diasAtraso, 0);
});

test('Fase 4 com banco: crediário e condicional', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, crediarioCondicionalRoutes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F4 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F4 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const loja = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja' } });
  const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
  const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `f4-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f4-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const cliente = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: 'Maria Cliente', telefone: '43999990000' } });
  const camisa = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Camisa ${suf}`, sku: `f4c-${suf}`, custo: 40, precoVenda: 100, unidade: 'UN', status: 'ATIVO' } });
  const calca = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Calça ${suf}`, sku: `f4k-${suf}`, custo: 80, precoVenda: 200, unidade: 'UN', status: 'ATIVO' } });
  for (const p of [camisa.id, calca.id]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: loja.id, produtoId: p, quantidade: 10, valorTotal: 0 } });
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const estoque = async (produtoId: string) => Number((await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: loja.id, produtoId } } })).quantidade);
  let n = 0;
  const vender = (payload: any) => app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f4-${suf}-${++n}` }, payload: { filialId: loja.id, origem: 'PDV', ...payload } });

  try {
    const cx = (await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(gerente), payload: { filialId: loja.id, fundoTroco: 0 } })).json();
    const vendaCred = (valorCred: number, parcelas: number, itens: any[], dinheiro = 0) => vender({ caixaId: cx.id, clienteId: cliente.id, formaPagamento: 'OUTRO', itens, pagamentos: [...(dinheiro ? [{ forma: 'DINHEIRO', valor: dinheiro }] : []), { forma: 'OUTRO', valor: valorCred, referencia: `CRED-${parcelas}` }] });

    // Sem cadastro aprovado: recusa.
    assert.equal((await vendaCred(100, 1, [{ produtoId: camisa.id, quantidade: 1, desconto: 0 }])).statusCode, 422);
    // Análise só com dados financeiros e explicada.
    const an = (await app.inject({ method: 'POST', url: `/crediario/clientes/${cliente.id}/analise`, headers: h(gerente), payload: { rendaInformada: 2000 } })).json();
    assert.equal(an.limiteSugerido, 600);
    assert.doesNotMatch(JSON.stringify(an.criterios), /idade|sexo|cep|bairro|estado civil/i);
    assert.equal((await app.inject({ method: 'PUT', url: `/crediario/clientes/${cliente.id}`, headers: h(gerente), payload: { limite: 300, rendaInformada: 2000, aceitaAvisos: true } })).statusCode, 200);

    // Venda de 300: 100 em dinheiro + 200 em 2x no crediário.
    const v1 = await vendaCred(200, 2, [{ produtoId: camisa.id, quantidade: 3, desconto: 0 }], 100);
    assert.equal(v1.statusCode, 201, v1.body);
    const vendaId = v1.json().id ?? v1.json().venda?.id;
    const contrato = await prisma.crediarioContrato.findFirstOrThrow({ where: { vendaId }, include: { itens: { orderBy: { numero: 'asc' } } } });
    assert.equal(contrato.itens.length, 2); assert.equal(Number(contrato.itens[0].valor), 100);
    const fins = await prisma.financeiro.findMany({ where: { vendaId }, orderBy: { valor: 'asc' } });
    assert.deepEqual(fins.map((f) => [Number(f.valor), f.status]).sort(), [[100, 'PAGO'], [100, 'PENDENTE'], [100, 'PENDENTE']].sort());
    // Passa do limite (disponível 100).
    const v2 = await vendaCred(150, 1, [{ produtoId: calca.id, quantidade: 1, desconto: 0 }], 50);
    assert.equal(v2.statusCode, 409, v2.body);

    // Recebimento parcial e total no caixa, com idempotência.
    const p1 = contrato.itens[0];
    const rec = (valor: number, chave: string, forma = 'DINHEIRO', extra: any = {}) => app.inject({ method: 'POST', url: `/crediario/parcelas/${p1.id}/receber`, headers: { ...h(gerente), 'x-idempotency-key': chave }, payload: { valor, forma, ...extra } });
    const r1 = await rec(60, `r1-${suf}`); assert.equal(r1.statusCode, 200, r1.body);
    assert.equal((await rec(60, `r1-${suf}`)).json().duplicado, true);
    const r2 = await rec(40, `r2-${suf}`); assert.equal(r2.json().quitou, true);
    assert.equal((await prisma.financeiro.findUniqueOrThrow({ where: { id: p1.financeiroId! } })).status, 'PAGO');
    const resumo = (await app.inject({ method: 'GET', url: '/pdv/caixa/resumo', headers: h(gerente) })).json();
    assert.equal(resumo.recebimentosCrediario, 100); assert.equal(resumo.dinheiroEsperado, 200, 'venda 100 + recebimentos 100');
    assert.equal((await rec(10, `r3-${suf}`)).statusCode, 409, 'parcela paga não recebe de novo');

    // Atraso: parcela 2 venceu há 20 dias → bloqueia nova venda e cobra multa 2% + mora.
    const p2 = contrato.itens[1];
    await prisma.crediarioParcela.update({ where: { id: p2.id }, data: { vencimento: new Date(Date.now() - 20 * 86_400_000) } });
    assert.equal((await vendaCred(50, 1, [{ produtoId: calca.id, quantidade: 1, desconto: 0 }], 150)).statusCode, 409, 'atraso > 15 dias bloqueia');
    const extrato = (await app.inject({ method: 'GET', url: `/crediario/clientes/${cliente.id}`, headers: h(gerente) })).json();
    const linha2 = extrato.contratos[0].itens.find((i: any) => i.id === p2.id);
    assert.equal(linha2.encargosHoje.multa, 2); assert.equal(linha2.encargosHoje.juros, 0.67); assert.equal(linha2.devidoHoje, 102.67);
    const carteira = (await app.inject({ method: 'GET', url: '/crediario/carteira', headers: h(gerente) })).json();
    assert.equal(carteira.vencido, 100); assert.equal(carteira.faixas['1-30'], 100); assert.equal(carteira.recebidoNoPeriodo, 100);
    const rPix = await app.inject({ method: 'POST', url: `/crediario/parcelas/${p2.id}/receber`, headers: { ...h(gerente), 'x-idempotency-key': `r4-${suf}` }, payload: { valor: 102.67, forma: 'PIX' } });
    assert.equal(rPix.json().quitou, true, rPix.body);
    assert.equal((await prisma.crediarioContrato.findUniqueOrThrow({ where: { id: contrato.id } })).status, 'QUITADO');
    const encargosFin = await prisma.financeiro.findFirstOrThrow({ where: { empresaId: empresa.id, categoria: 'crediario-encargos' } });
    assert.equal(Number(encargosFin.valor), 2.67);

    // Estorno e cancelamento da venda.
    const est = await app.inject({ method: 'POST', url: `/crediario/recebimentos/${rPix.json().recebimento.id}/estornar`, headers: h(gerente), payload: { motivo: 'PIX devolvido pelo banco' } });
    assert.equal(est.statusCode, 200, est.body);
    assert.equal((await prisma.crediarioParcela.findUniqueOrThrow({ where: { id: p2.id } })).status, 'ABERTA');
    assert.equal((await prisma.financeiro.findUniqueOrThrow({ where: { id: encargosFin.id } })).status, 'CANCELADO');
    const canc = await app.inject({ method: 'POST', url: `/vendas/${vendaId}/cancelar`, headers: h(gerente), payload: { motivo: 'Cliente desistiu da compra' } });
    assert.equal(canc.statusCode, 409, 'com parcela recebida, estorna antes');
    const carne = (await app.inject({ method: 'GET', url: `/crediario/contratos/${contrato.id}/carne`, headers: h(gerente) })).json();
    assert.equal(Buffer.from(carne.base64, 'base64').subarray(0, 4).toString(), '%PDF');
    // Isolamento.
    assert.equal((await app.inject({ method: 'GET', url: `/crediario/clientes/${cliente.id}`, headers: h(outroUser) })).json().contratos.length, 0);
    assert.equal((await app.inject({ method: 'POST', url: `/crediario/parcelas/${p2.id}/receber`, headers: { ...h(outroUser), 'x-idempotency-key': `x-${suf}` }, payload: { valor: 1, forma: 'PIX' } })).statusCode, 404);
    // Avisos: sem WhatsApp/modelo configurado, nada é enviado.
    const envios: any[] = [];
    const av = await enviarAvisosCrediario(new Date(), async (...a) => { envios.push(a); });
    assert.equal(envios.length, 0); assert.ok(av.pulados >= 1);

    // ---------------- condicional ----------------
    const camisaAntes = await estoque(camisa.id);
    const sem = await app.inject({ method: 'POST', url: '/condicionais', headers: h(gerente), payload: { filialId: loja.id, clienteId: cliente.id, prazoDias: 3, termoAceito: false, itens: [{ produtoId: camisa.id, quantidade: 1 }] } });
    assert.equal(sem.statusCode, 400, 'sem termo de responsabilidade não abre');
    assert.equal((await app.inject({ method: 'POST', url: '/condicionais', headers: h(gerente), payload: { filialId: loja.id, clienteId: cliente.id, prazoDias: 20, termoAceito: true, itens: [{ produtoId: camisa.id, quantidade: 1 }] } })).statusCode, 422, 'prazo acima do máximo');
    const c = await app.inject({ method: 'POST', url: '/condicionais', headers: h(gerente), payload: { filialId: loja.id, clienteId: cliente.id, prazoDias: 3, termoAceito: true, itens: [{ produtoId: camisa.id, quantidade: 2 }, { produtoId: calca.id, quantidade: 1 }] } });
    assert.equal(c.statusCode, 201, c.body);
    const cond = c.json();
    assert.equal(await estoque(camisa.id), camisaAntes - 2, 'peças saem da loja');
    const itCamisa = cond.itens.find((i: any) => i.produtoId === camisa.id); const itCalca = cond.itens.find((i: any) => i.produtoId === calca.id);
    // Devolve 1 camisa.
    assert.equal((await app.inject({ method: 'POST', url: `/condicionais/${cond.id}/devolver`, headers: h(gerente), payload: { devolver: [{ itemId: itCamisa.id, quantidade: 1 }] } })).statusCode, 200);
    assert.equal(await estoque(camisa.id), camisaAntes - 1);
    // Compra com pagamento errado: venda recusada e a peça segue com o cliente.
    const calcaAntes = await estoque(calca.id);
    const errada = await app.inject({ method: 'POST', url: `/condicionais/${cond.id}/comprar`, headers: { ...h(gerente), 'x-idempotency-key': `c1-${suf}` }, payload: { caixaId: cx.id, formaPagamento: 'DINHEIRO', itens: [{ itemId: itCalca.id, quantidade: 1 }], pagamentos: [{ forma: 'DINHEIRO', valor: 1 }] } });
    assert.equal(errada.statusCode, 422, errada.body);
    assert.equal(await estoque(calca.id), calcaAntes);
    assert.equal(Number((await prisma.condicionalItem.findUniqueOrThrow({ where: { id: itCalca.id } })).vendida), 0);
    // Compra certa: calça e a camisa que ficou.
    const ok = await app.inject({ method: 'POST', url: `/condicionais/${cond.id}/comprar`, headers: { ...h(gerente), 'x-idempotency-key': `c2-${suf}` }, payload: { caixaId: cx.id, formaPagamento: 'DINHEIRO', itens: [{ itemId: itCalca.id, quantidade: 1 }, { itemId: itCamisa.id, quantidade: 1 }], pagamentos: [{ forma: 'DINHEIRO', valor: 300 }] } });
    assert.equal(ok.statusCode, 201, ok.body);
    assert.equal(await estoque(calca.id), calcaAntes, 'volta e sai pela venda: estoque certo');
    const fim = await prisma.condicional.findUniqueOrThrow({ where: { id: cond.id } });
    assert.equal(fim.status, 'ENCERRADA'); assert.equal(fim.vendaIds.length, 1);
    assert.equal((await app.inject({ method: 'GET', url: '/condicionais', headers: h(outroUser) })).json().length, 0, 'outra empresa não vê');
  } finally {
    await app.close();
    for (const empresaId of empresas) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      for (const del of [
        () => prisma.crediarioRecebimento.deleteMany({ where: { empresaId } }), () => prisma.crediarioContrato.deleteMany({ where: { empresaId } }),
        () => prisma.crediarioCliente.deleteMany({ where: { empresaId } }), () => prisma.condicional.deleteMany({ where: { empresaId } }),
        () => prisma.financeiroMovimento.deleteMany({ where: { empresaId } }), () => prisma.financeiro.deleteMany({ where: { empresaId } }),
        () => prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }), () => prisma.divergenciaCaixa.deleteMany({ where: { empresaId } }),
        () => prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.idempotencyKey.deleteMany({ where: { empresaId } }),
        () => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }), () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }),
        () => prisma.venda.deleteMany({ where: { empresaId } }), () => prisma.indicadorDiario.deleteMany({ where: { empresaId } }),
        () => prisma.caixa.deleteMany({ where: { empresaId } }), () => prisma.estoque.deleteMany({ where: { empresaId } }),
        () => prisma.produto.deleteMany({ where: { empresaId } }), () => prisma.cliente.deleteMany({ where: { empresaId } }),
        () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
