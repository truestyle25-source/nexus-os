/**
 * Tela Indicadores › Meu ramo e seletor de loja: cada número é conferido com contas feitas à mão
 * sobre um mês fechado (novembro/2026) e, para comparar, o mês anterior.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { indicadoresRoutes } from '../src/modules/indicadores/indicadores.routes.js';
import { indicadoresDoRamo } from '../src/modules/indicadores/indicadores-ramo.service.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { empresaRoutes } from '../src/modules/empresa/empresa.routes.js';
import { estoqueRoutes } from '../src/modules/estoque/estoque.routes.js';
import { dashboardRealRoutes } from '../src/modules/dashboard/dashboard.routes.js';
import { modulosDoPlano, rotaNoPlano } from '../src/modules/assinatura/planos.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const pular = !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test';
const MES = '2026-11';
/** Dia e hora no relógio de São Paulo. */
const em = (dia: string, hora = '10:00') => new Date(`${dia}T${hora}:00-03:00`);
const HOJE = em('2026-12-20', '12:00');

async function montar(ramo: string | null) {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  for (const r of [indicadoresRoutes, gestaoRoutes, empresaRoutes, estoqueRoutes]) await app.register(r);
  await app.register(dashboardRealRoutes, { prefix: '/dashboard' });
  await app.ready();
  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Ramo ${s}`, cnpj: generateRandomValidCnpj(), ramo } });
  const empresaId = empresa.id;
  const loja1 = await prisma.filial.create({ data: { empresaId, nome: 'Loja 1' } });
  const loja2 = await prisma.filial.create({ data: { empresaId, nome: 'Loja 2' } });
  const pessoa = async (dados: { filialId?: string; cargo?: string; sem?: string[] } = {}) => {
    const u = await prisma.usuario.create({ data: { empresaId, nome: 'Pessoa', email: `p-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x', filialId: dados.filialId, ...(dados.cargo ? { cargo: dados.cargo as any } : {}) } });
    await prisma.permissao.createMany({ data: MODULOS.filter((m) => !dados.sem?.includes(m)).flatMap((m) => ACOES.map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
    const token = app.jwt.sign({ id: u.id, empresaId, email: u.email, jti: randomUUID(), emitidoEmMs: Date.now() });
    return (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
  };
  const produto = (dados: Record<string, unknown> = {}) => prisma.produto.create({ data: { empresaId, nome: `Produto ${randomUUID().slice(0, 6)}`, unidade: 'UN', custo: 6, precoVenda: 10, createdAt: em('2026-01-05'), ...dados } as any });
  /** Venda gravada direto no dia pedido: [produto, quantidade, preço, custo]. */
  const vender = (quando: Date, filialId: string, itens: Array<[string, number, number, number]>, desconto = 0) => {
    const subtotal = itens.reduce((t, [, q, p]) => t + q * p, 0);
    return prisma.venda.create({ data: { empresaId, filialId, status: 'FINALIZADA', subtotal, desconto, total: subtotal - desconto, createdAt: quando, itens: { create: itens.map(([produtoId, quantidade, preco, custoUnitario]) => ({ produtoId, quantidade, preco, custoUnitario, total: quantidade * preco })) } } });
  };
  const mover = (produtoId: string, filialId: string, tipo: string, quantidade: number, quando: Date) =>
    prisma.estoqueMovimentacao.create({ data: { empresaId, filialId, produtoId, tipo: tipo as any, quantidade, origem: 'MANUAL', custoUnitario: 6, createdAt: quando } });
  const saldo = (produtoId: string, filialId: string, quantidade: number) =>
    prisma.estoque.upsert({ where: { filialId_produtoId: { filialId, produtoId } }, create: { empresaId, filialId, produtoId, quantidade }, update: { quantidade } });
  const ver = async (extra: Partial<Parameters<typeof indicadoresDoRamo>[0]> = {}, agora = HOJE) => {
    const r = await indicadoresDoRamo({ empresaId, mes: MES, verCustos: true, verFinanceiro: true, ...extra }, agora);
    const cartoes = new Map([...r.saude, ...r.secoes.flatMap((x) => x.cartoes)].map((c) => [c.id, c]));
    return { r, c: (id: string) => { const x = cartoes.get(id); assert.ok(x, `falta o cartão ${id}`); return x; }, barras: r.secoes[0].grafico.barras };
  };
  return { app, empresaId, loja1, loja2, pessoa, produto, vender, mover, saldo, ver };
}

test('mercado: equilíbrio, inadimplência, produtividade, itens, perdas, ruptura, hora e margem', { skip: pular }, async () => {
  const { app, empresaId, loja1, loja2, produto, vender, mover, saldo, ver } = await montar('MERCADO');
  try {
    const raiz = await prisma.categoria.create({ data: { empresaId, nome: 'Bebidas' } });
    const filha = await prisma.categoria.create({ data: { empresaId, nome: 'Sucos', categoriaPaiId: raiz.id } });
    const hortifruti = await prisma.categoria.create({ data: { empresaId, nome: 'Hortifruti' } });
    const suco = await produto({ categoriaId: filha.id });
    const banana = await produto({ categoriaId: hortifruti.id, unidade: 'KG' });
    // Loja 1: 10h e 12h do dia 3 (3 horas abertas); loja 2: uma venda às 23h30 do dia 30 (1 hora).
    const primeira = await vender(em('2026-11-03', '10:15'), loja1.id, [[suco.id, 10, 10, 6]]);
    await vender(em('2026-11-03', '12:40'), loja1.id, [[suco.id, 4, 10, 6], [banana.id, 0.5, 20, 18]], 10); // R$ 40 no total
    await vender(em('2026-11-30', '23:30'), loja2.id, [[suco.id, 20, 10, 6]]);
    await vender(em('2026-10-10'), loja1.id, [[suco.id, 5, 10, 6]]);
    // Madrugada de 1º de dezembro, no relógio da loja, já é outro mês.
    await vender(em('2026-12-01', '00:10'), loja1.id, [[suco.id, 99, 10, 6]]);
    await prisma.devolucaoVenda.create({ data: { empresaId, vendaId: primeira.id, itens: [{ produtoId: suco.id, nome: 'Suco', quantidade: 2, valor: 20 }], valor: 20, motivo: 'Vencido', usuarioId: 'x', createdAt: em('2026-11-04') } });
    // Vendido 340 - devolvido 20 = 320. Custo 60 + 24 + 9 + 120 - 12 = 201. Margem 37,2%.
    await prisma.financeiro.createMany({ data: [
      { empresaId, filialId: loja1.id, tipo: 'RECEITA', categoria: 'vendas', descricao: 'v', valor: 100, status: 'PAGO', vendaId: primeira.id, createdAt: em('2026-11-03') },
      { empresaId, filialId: loja1.id, tipo: 'RECEITA', categoria: 'vendas', descricao: 'v', valor: 40, status: 'PAGO', vendaId: 'v2', createdAt: em('2026-11-03') },
      { empresaId, filialId: loja2.id, tipo: 'RECEITA', categoria: 'vendas', descricao: 'v', valor: 200, status: 'PAGO', vendaId: 'v3', createdAt: em('2026-11-30') },
      { empresaId, filialId: loja1.id, tipo: 'DESPESA', categoria: 'aluguel', descricao: 'a', valor: 37.1875, status: 'PENDENTE', vencimento: em('2026-11-30') },
      { empresaId, filialId: loja1.id, tipo: 'RECEITA', categoria: 'convenio', descricao: 'c', valor: 30, status: 'PENDENTE', vencimento: em('2026-12-10') },
      { empresaId, filialId: loja1.id, tipo: 'RECEITA', categoria: 'convenio', descricao: 'c', valor: 90, status: 'PENDENTE', vencimento: em('2027-01-10') },
      { empresaId, filialId: loja1.id, tipo: 'RECEITA', categoria: 'convenio', descricao: 'c', valor: 500, status: 'CANCELADO', vencimento: em('2026-12-01') },
    ] });
    await prisma.funcionario.createMany({ data: [
      { empresaId, nome: 'A', filialId: loja1.id, dataAdmissao: em('2026-01-01') }, { empresaId, nome: 'B', filialId: loja2.id, dataAdmissao: em('2026-01-01') },
      { empresaId, nome: 'C', filialId: loja1.id, dataAdmissao: em('2026-12-05') },
      { empresaId, nome: 'D', filialId: loja1.id, dataAdmissao: em('2026-01-01'), dataDesligamento: em('2026-09-01'), status: 'DESLIGADO' },
    ] });
    await mover(suco.id, loja1.id, 'PERDA', -1, em('2026-11-10'));
    await prisma.metaPerda.create({ data: { empresaId, percentualMaximo: 1 } });
    await saldo(suco.id, loja1.id, 0); await saldo(suco.id, loja2.id, 8); await saldo(banana.id, loja1.id, 5); await saldo(banana.id, loja2.id, 5);
    const servico = await produto({ controlaEstoque: false }); await saldo(servico.id, loja1.id, 0);
    const semana = new Date(HOJE.getTime() - 7 * 86_400_000); semana.setUTCHours(0, 0, 0, 0);
    await prisma.estoqueSnapshotDiario.create({ data: { empresaId, filialId: loja1.id, produtoId: suco.id, data: semana, quantidade: 3, custoUnitario: 6, valorTotal: 18 } });

    const { r, c, barras } = await ver();
    assert.equal(r.secoes.length, 1);
    assert.equal(r.secoes[0].nome, 'Mercado');
    // 37,19 de despesa ÷ 37,1875% de margem = R$ 100: as vendas chegaram lá no dia 3.
    assert.ok(Math.abs(c('pontoEquilibrio').valor! - 100) < 0.05, String(c('pontoEquilibrio').valor));
    assert.equal(c('pontoEquilibrio').nota, 'atingido no dia 3');
    assert.deepEqual([c('inadimplencia').valor, c('inadimplencia').nota, c('inadimplencia').tom], [25, '1 conta em atraso hoje', 'RUIM']);
    assert.deepEqual([c('produtividade').valor, c('produtividade').detalhe], [160, 'vendidos por pessoa (2 na equipe)']);
    assert.equal(c('produtividade').nota, '+540% que em outubro');
    // 10 + (4 sucos + banana por quilo = 1) + 20 = 35 itens em 3 vendas.
    assert.deepEqual([c('itensPorCupom').valor, c('itensPorCupom').nota], [11.7, '+6,7 que em outubro']);
    assert.deepEqual([c('perdas').valor, c('perdas').nota, c('perdas').tom], [1.88, 'meta: até 1,0%', 'RUIM']);
    assert.deepEqual([c('ruptura').valor, c('ruptura').detalhe, c('ruptura').nota], [25, '1 de 4 produtos sem saldo, somando as lojas', '+1 produto na semana']);
    assert.deepEqual([c('vendaPorHora').valor, c('vendaPorHora').nota], [80, 'pico: segunda, 23h às 24h']);
    assert.equal(c('conversao').valor, null);
    // Bebidas: 100 + 32 + 200 - 20 = 312, custo 60 + 24 + 120 - 12 = 192. Hortifruti: 8 - 9.
    assert.deepEqual(barras, [{ rotulo: 'Bebidas', valor: 38.5 }, { rotulo: 'Hortifruti', valor: -12.5 }]);

    const so2 = await ver({ filialId: loja2.id });
    assert.deepEqual([so2.c('itensPorCupom').valor, so2.c('ruptura').valor, so2.c('vendaPorHora').valor, so2.c('produtividade').valor], [20, 0, 200, 200]);
    assert.equal(so2.c('pontoEquilibrio').valor, null, 'a despesa é da loja 1');
    assert.equal(so2.c('inadimplencia').valor, null);

    // Mês em andamento: compara só com os mesmos dias do mês anterior.
    const parcial = await ver({ mes: '2026-12' });
    assert.match(parcial.c('itensPorCupom').nota!, /que em novembro até o dia 20$/);
    await assert.rejects(ver({ mes: '2027-01' }), /ainda não começou/);

    const semCusto = await ver({ verCustos: false, verFinanceiro: false });
    for (const id of ['pontoEquilibrio', 'inadimplencia', 'perdas']) assert.deepEqual([semCusto.c(id).valor, semCusto.c(id).nota], [null, null], id);
    assert.deepEqual(semCusto.barras, []);
  } finally { await app.close(); }
});

test('roupas: sell-through, peças por atendimento, trocas e estoque parado', { skip: pular }, async () => {
  const { app, empresaId, loja1, produto, vender, mover, saldo, ver } = await montar('ROUPAS');
  try {
    const pai = await produto({ nome: 'Vestido', colecao: 'Verão 2027' });
    const p = await produto({ gradePaiId: pai.id });
    const encalhado = await produto({ colecao: 'Inverno 2026' });
    const novo = await produto({ createdAt: em('2026-12-10') });
    await mover(p.id, loja1.id, 'COMPRA', 10, em('2026-10-05'));
    await mover(p.id, loja1.id, 'VENDA', -2, em('2026-10-20'));
    const v = await vender(em('2026-11-05'), loja1.id, [[p.id, 4, 100, 50]]);
    await mover(p.id, loja1.id, 'VENDA', -4, em('2026-11-05'));
    await mover(p.id, loja1.id, 'DEVOLUCAO', 1, em('2026-11-07'));
    await mover(p.id, loja1.id, 'VENDA', -3, em('2026-12-02')); // depois do mês pedido
    await saldo(p.id, loja1.id, 2); await saldo(encalhado.id, loja1.id, 5); await saldo(novo.id, loja1.id, 1);
    await prisma.devolucaoVenda.createMany({ data: [['Tamanho', 100], ['tamanho.', 20], ['Defeito', 20]].map(([motivo, valor]) => ({ empresaId, vendaId: v.id, itens: [{ produtoId: p.id, nome: 'x', quantidade: 0.2, valor }], valor: Number(valor), motivo: String(motivo), usuarioId: 'x', createdAt: em('2026-11-07') })) });

    const { r, c, barras } = await ver();
    assert.equal(r.secoes[0].nome, 'Roupas');
    // Vendidas em novembro: 4 - 1 = 3. No fim do mês sobravam 5 do vestido, 5 encalhadas e 1 nova: 3 ÷ 14.
    assert.deepEqual([c('sellThrough').valor, c('sellThrough').detalhe], [21.4, '3 vendidas ÷ 14 na loja no mês']);
    // Outubro: 2 vendidas; sobravam 8 + 5 + 1.
    assert.equal(c('sellThrough').nota, '+8,9 p.p. que em outubro');
    assert.equal(c('pecasPorAtendimento').valor, 4);
    assert.deepEqual([c('trocas').valor, c('trocas').nota], [35, 'motivo mais comum: tamanho']);
    // Parado: 5 × R$ 6; o produto novo não conta. Estoque: (2 + 5 + 1) × 6 = 48.
    assert.deepEqual([c('estoqueParado').valor, c('estoqueParado').nota], [30, '63% do estoque de hoje']);
    // Desde a chegada, até o fim de novembro: 5 vendidas de 10.
    assert.deepEqual(barras, [{ rotulo: 'Verão 2027', valor: 50 }, { rotulo: 'Inverno 2026', valor: 0 }]);
  } finally { await app.close(); }
});

test('alimentação: preparo, giro de mesas, gasto por pessoa e custo dos ingredientes', { skip: pular }, async () => {
  const { app, empresaId, loja1, produto, vender, ver } = await montar('ALIMENTACAO');
  try {
    const prato = await produto();
    const conta = (mesa: string, dia: string, pessoas: number | null, itens: Array<{ hora: string; min: number | null; preco: number; cancelado?: boolean; acrescimo?: string }>) => prisma.comanda.create({ data: {
      empresaId, filialId: loja1.id, tipo: 'MESA', identificacao: mesa, status: 'PAGA', pessoas, taxaServicoPct: 10, abertaPorId: 'x', abertaEm: em(dia, '12:00'), fechadaEm: em(dia, '14:00'),
      itens: { create: itens.map((i) => ({ empresaId, produtoId: prato.id, nome: 'Prato', quantidade: 1, precoUnit: i.preco, lancadoPorId: 'x', acrescimo: i.acrescimo, lancadoEm: em(dia, i.hora), prontoEm: i.min == null ? null : new Date(em(dia, i.hora).getTime() + i.min * 60_000), canceladoEm: i.cancelado ? em(dia, '13:00') : null })) },
    } });
    await conta('1', '2026-11-03', 2, [{ hora: '12:10', min: 10, preco: 50 }, { hora: '12:20', min: 20, preco: 50 }, { hora: '12:20', min: 90, preco: 999, cancelado: true }]);
    await conta('1', '2026-11-03', null, [{ hora: '13:05', min: 24, preco: 80 }]);
    await conta('2', '2026-11-04', 1, [{ hora: '13:10', min: 600, preco: 40 }, { hora: '13:10', min: null, preco: 6, acrescimo: 'COUVERT' }]);
    await conta('1', '2026-10-04', 2, [{ hora: '12:10', min: 20, preco: 60 }]);
    await vender(em('2026-11-03'), loja1.id, [[prato.id, 1, 200, 62]]);

    const { r, c, barras } = await ver();
    assert.equal(r.secoes[0].nome, 'Alimentação');
    // 10, 20 e 24 min; o cancelado e o esquecido por 10 horas não contam.
    assert.deepEqual([c('tempoPreparo').valor, c('tempoPreparo').nota, c('tempoPreparo').tom], [18, '2 min mais rápido que em outubro', 'BOM']);
    // 3 contas ÷ (2 mesas × 2 dias).
    assert.deepEqual([c('giroMesas').valor, c('giroMesas').nota], [0.8, '-0,2 que em outubro']);
    // (100 + 10% + 40 + 10% + couvert 6) ÷ 3 pessoas.
    assert.deepEqual([c('gastoPorPessoa').valor, c('gastoPorPessoa').nota], [53.33, '+R$ 20,33 que em outubro']);
    assert.equal(c('custoIngredientes').valor, 31);
    assert.deepEqual(barras, [{ rotulo: '12h', valor: 15 }, { rotulo: '13h', valor: 24 }]);
  } finally { await app.close(); }
});

test('empresa sem nenhum dado: tudo em branco, sem número inventado', { skip: pular }, async () => {
  for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO', null]) {
    const { app, ver } = await montar(ramo);
    try {
      const { r } = await ver();
      for (const x of [...r.saude, ...r.secoes.flatMap((s) => s.cartoes)]) assert.equal(x.valor, null, `${ramo}: ${x.id}`);
      assert.ok(r.secoes.length === 1 && r.secoes[0].grafico.barras.length === 0);
      if (!ramo) assert.equal(r.secoes[0].nome, 'Varejo');
    } finally { await app.close(); }
  }
});

test('seletor de loja: cada loja com os seus números, e ninguém vê a loja dos outros', { skip: pular }, async () => {
  const { app, empresaId, loja1, loja2, pessoa, produto, vender, saldo } = await montar('MERCADO');
  try {
    const p = await produto();
    await saldo(p.id, loja1.id, 0); await saldo(p.id, loja2.id, 9);
    const servico = await produto({ controlaEstoque: false }); await saldo(servico.id, loja1.id, 0);
    const agora = new Date();
    const a = await vender(agora, loja1.id, [[p.id, 1, 100, 60]]);
    const b = await vender(agora, loja2.id, [[p.id, 1, 300, 60]]);
    await prisma.financeiro.createMany({ data: [[loja1.id, 100, a.id], [loja2.id, 300, b.id]].map(([filialId, valor, vendaId]) => ({ empresaId, filialId: String(filialId), tipo: 'RECEITA' as const, categoria: 'vendas', descricao: 'v', valor: Number(valor), status: 'PAGO' as const, vendaId: String(vendaId) })) });
    const dono = await pessoa();
    const json = async (r: Promise<any>) => { const x = await r; assert.equal(x.statusCode, 200, x.body); return x.json(); };
    const janela = `periodoInicio=${new Date(Date.now() - 3_600_000).toISOString()}&periodoFim=${new Date(Date.now() + 3_600_000).toISOString()}`;
    for (const [filial, valor] of [['', 400], [loja1.id, 100], [loja2.id, 300]] as Array<[string, number]>) {
      const f = filial ? `&filialId=${filial}` : '';
      assert.equal((await json(dono(`/dashboard/stats?x=1${f}`))).faturamentoMes, valor);
      assert.equal((await json(dono(`/dashboard/serie?x=1${f}`))).totais.faturamento, valor);
      assert.equal((await json(dono(`/dre?${janela}${f}`))).detalhes.receitaBruta, valor);
      assert.equal((await json(dono(`/fluxo-caixa?${janela}${f}`))).resumo.totalEntradas, valor);
    }
    // Serviço não entra na ruptura do Dashboard, como já não entrava na tela Estoque.
    assert.equal((await json(dono('/estoque?resumo=1'))).indicadores.qtdSemEstoque, 1);
    assert.equal((await json(dono('/filiais?consulta=true'))).total, 2);

    const gerente = await pessoa({ filialId: loja1.id, cargo: 'GERENTE' });
    assert.deepEqual((await json(gerente('/filiais?consulta=true'))).filiais.map((f: any) => f.nome), ['Loja 1']);
    assert.equal((await json(gerente('/indicadores/ramo'))).filialId, loja1.id);
    for (const url of ['/dashboard/stats?x=1', '/dashboard/serie?x=1', `/dre?${janela}`, `/fluxo-caixa?${janela}`, '/indicadores/ramo?x=1']) {
      assert.equal((await gerente(`${url}&filialId=${loja2.id}`)).statusCode, 403, url);
    }
    const outra = await montar('MERCADO');
    try {
      const estranho = await json((await outra.pessoa())(`/indicadores/ramo?filialId=${loja1.id}`));
      assert.equal(estranho.secoes[0].cartoes[0].valor, null, 'loja de outra empresa não traz número');
    } finally { await outra.app.close(); }

    const semVerFinanceiro = await json((await pessoa({ sem: ['financeiro', 'custos'] }))('/indicadores/ramo'));
    assert.equal(semVerFinanceiro.saude[0].detalhe, 'Exige a permissão de ver o Financeiro.');
    assert.equal((await (await pessoa({ sem: ['dashboard'] }))('/indicadores/ramo')).statusCode, 403);
    assert.equal((await dono('/indicadores/ramo?mes=2026-13')).statusCode >= 400, true);
    assert.equal(rotaNoPlano(modulosDoPlano('ESSENCIAL', 'MERCADO'), '/indicadores/ramo'), false);
    assert.equal(rotaNoPlano(modulosDoPlano('COMPLETO', 'MERCADO'), '/indicadores/ramo'), true);
  } finally { await app.close(); }
});
