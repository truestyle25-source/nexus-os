/**
 * 26/12/2026 — conferência dos indicadores em todas as telas:
 *  - troca com vale e devolução em dinheiro não inflam faturamento, custo, lucro nem caixa;
 *  - meta de receita soma as vendas do mês, cada loja e cada pessoa com as suas;
 *  - meta pequena não impede a venda de ser gravada;
 *  - ruptura não conta serviço nem produto inativo;
 *  - rotatividade é a mesma no RH, no relatório pronto e no Radar.
 */
// O mesmo primeiro import do server.ts: as contas de "hoje" usam o fuso da loja também quando a máquina do teste está em UTC.
import '../src/lib/fuso-processo.js';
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
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { dashboardRealRoutes } from '../src/modules/dashboard/dashboard.routes.js';
import { estoqueRoutes } from '../src/modules/estoque/estoque.routes.js';
import { importacaoRoutes } from '../src/modules/importacao/importacao.routes.js';
import { rhRoutes } from '../src/modules/rh/rh.routes.js';
import { painelDoDono } from '../src/modules/gestao/painel-dono.service.js';
import { getRentabilidade, getRH } from '../src/modules/relatorios/relatorios-prontos.js';
import { getVendas } from '../src/modules/relatorios/relatorios.service.js';
import { resultadoPeriodo, resumoFinanceiro } from '../src/modules/nexus-ai/ferramentas/financeiro.js';
import { margemPorProduto, resumoVendas } from '../src/modules/nexus-ai/ferramentas/comercial.js';
import { coletarRadar } from '../src/modules/radar/radar.regras.js';
import { rotatividadeDoPeriodo } from '../src/modules/rh/rotatividade.service.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { dataNoFuso } from '../src/lib/fuso.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const pular = !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test';
const DIA = 86_400_000;

async function montar() {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, roupasRoutes, gestaoRoutes, estoqueRoutes, importacaoRoutes, rhRoutes]) await app.register(r);
  await app.register(dashboardRealRoutes, { prefix: '/dashboard' });
  await app.ready();

  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Indicadores ${s}`, cnpj: generateRandomValidCnpj() } });
  const loja1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 1' } });
  const loja2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 2' } });
  const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestor', email: `g-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: gestor.id, modulo: m, acao: a, permitido: true }))) });
  const token = app.jwt.sign({ id: gestor.id, empresaId: empresa.id, email: gestor.email, jti: randomUUID(), emitidoEmMs: Date.now() });
  const chamar = async (method: string, url: string, payload?: any) => {
    const r = await app.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}` }, payload });
    const corpo = r.json() as any;
    assert.ok(r.statusCode < 300, `${method} ${url} -> ${r.statusCode} ${r.body.slice(0, 300)}`);
    return corpo;
  };
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Camiseta ${s}`, unidade: 'UN', custo: 80, precoVenda: 200 } });
  for (const filial of [loja1, loja2]) {
    await prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, usuarioId: gestor.id, tipo: 'ENTRADA', quantidade: 100, origem: 'MANUAL' }));
  }
  const vender = async (filialId: string, vale?: string) => {
    const pagamentos = vale ? [{ forma: 'OUTRO', valor: 200, referencia: vale }] : undefined;
    const v = await chamar('POST', '/vendas', { filialId, formaPagamento: vale ? 'OUTRO' : 'DINHEIRO', itens: [{ produtoId: produto.id, quantidade: 1 }], ...(pagamentos ? { pagamentos } : {}) });
    return v.venda.id as string;
  };
  const devolver = (vendaId: string, destino?: string) => chamar('POST', `/vendas/${vendaId}/devolucao`, { itens: [{ produtoId: produto.id, quantidade: 1 }], motivo: 'Tamanho errado', ...(destino ? { destino } : {}) });

  const hoje = dataNoFuso(new Date());
  /** O mesmo dia visto por todas as telas que mostram faturamento, custo ou lucro. */
  const telas = async () => {
    const [de, ate] = [new Date(Date.now() - DIA), new Date(Date.now() + DIA)];
    const janela = `periodoInicio=${de.toISOString()}&periodoFim=${ate.toISOString()}`;
    const ctx = { empresaId: empresa.id, usuarioId: gestor.id, filialLimite: null } as any;
    const [stats, serie, dre, fluxo, vendas, relatorio] = await Promise.all([
      chamar('GET', '/dashboard/stats'), chamar('GET', `/dashboard/serie?${janela}`), chamar('GET', `/dre?${janela}`), chamar('GET', `/fluxo-caixa?${janela}`),
      chamar('GET', '/vendas/dashboard?dias=1'), chamar('GET', `/relatorios/vendas?dataInicio=${hoje}&dataFim=${hoje}`),
    ]);
    const painel = await painelDoDono(empresa.id, { de, ate });
    const pronto = await getVendas({ empresaId: empresa.id, de: hoje, ate: hoje });
    const rentabilidade = await getRentabilidade({ empresaId: empresa.id, de: hoje, ate: hoje });
    const ia = await resumoVendas.executar(ctx, { dias: 1 }) as any;
    const iaMargem = await margemPorProduto.executar(ctx, { dias: 1, limite: 10, ordem: 'MAIOR_MARGEM' }) as any;
    const iaResultado = await resultadoPeriodo.executar(ctx, { dias: 1, comparar: false }) as any;
    const iaCaixa = await resumoFinanceiro.executar(ctx, { dias: 1 }) as any;
    return {
      faturamento: {
        inicio: stats.faturamentoMes, grafico: serie.totais.faturamento, vendas: vendas.faturamentoHoje, vendasPeriodo: vendas.faturamentoPeriodo, relatorio: relatorio.faturamento,
        painel: painel.vendas.total, painelLojas: painel.porFilial.reduce((t, f) => t + f.total, 0), pronto: pronto.faturamento, rentabilidade: rentabilidade.faturamento,
        dreLiquida: dre.detalhes.receitaLiquida, ia: ia.atual.faturamento, iaMargem: iaMargem.faturamentoTotal, iaResultado: iaResultado.atual.receita,
      },
      lucro: { grafico: serie.totais.lucroBruto, dre: dre.detalhes.lucroPrejuizo, painel: painel.vendas.margemBruta, ia: iaMargem.lucroBrutoTotal, iaResultado: iaResultado.atual.resultado },
      caixa: { fluxo: fluxo.resumo.saldo, ia: iaCaixa.realizado.saldo },
      ticket: { grafico: serie.totais.ticketMedio, vendas: vendas.ticketMedioPeriodo, relatorio: relatorio.ticketMedio, painel: painel.vendas.ticketMedio, ia: ia.atual.ticketMedio },
    };
  };
  const conferir = async (momento: string, esperado: { faturamento: number; lucro: number; caixa: number; ticket: number }) => {
    const visto = await telas();
    for (const grupo of ['faturamento', 'lucro', 'caixa', 'ticket'] as const) {
      for (const [tela, valor] of Object.entries(visto[grupo])) assert.equal(valor, esperado[grupo], `${momento}: ${grupo} em ${tela}`);
    }
  };
  return { app, empresa, loja1, loja2, gestor, produto, chamar, vender, devolver, conferir };
}

test('troca com vale e devolução em dinheiro: todas as telas com o mesmo número', { skip: pular }, async () => {
  const { app, loja1, vender, devolver, conferir, chamar, empresa, produto } = await montar();
  try {
    const primeira = await vender(loja1.id);
    const segunda = await vender(loja1.id);
    await conferir('duas vendas', { faturamento: 400, lucro: 240, caixa: 400, ticket: 200 });

    const troca = await devolver(primeira);
    await conferir('peça devolvida com vale', { faturamento: 200, lucro: 120, caixa: 400, ticket: 200 });

    await vender(loja1.id, troca.vale.codigo);
    // O vale virou outra camiseta: o mesmo que ter vendido duas, sem dinheiro novo no caixa.
    await conferir('vale usado em outra venda', { faturamento: 400, lucro: 240, caixa: 400, ticket: 200 });

    await chamar('POST', '/pdv/caixa/abrir', { filialId: loja1.id, fundoTroco: 500 });
    await devolver(segunda, 'DINHEIRO');
    await conferir('devolução em dinheiro', { faturamento: 200, lucro: 120, caixa: 200, ticket: 200 });

    const rent = await getRentabilidade({ empresaId: empresa.id });
    const linha = rent.tabela.find((l) => l.produto === produto.nome)!;
    assert.deepEqual([linha.quantidade, linha.receita, linha.custo], [1, 200, 80], 'rentabilidade do produto');
  } finally { await app.close(); }
});

test('metas: receita soma as vendas do mês, por loja e por pessoa', { skip: pular }, async () => {
  const { app, empresa, loja1, loja2, gestor, chamar, vender, devolver } = await montar();
  try {
    const periodo = dataNoFuso(new Date()).slice(0, 7);
    const vendedor = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Vendedor', usuarioId: gestor.id } });
    const outro = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Sem vendas' } });
    const criar = async (dados: object) => (await chamar('POST', '/metas', { tipo: 'RECEITA', periodo, metaValor: 1000, ...dados })).id as string;
    const geral = await criar({ realizado: 50 });
    const antes = (await chamar('GET', '/metas')).metas.find((m: any) => m.id === geral);
    assert.equal(Number(antes.realizado), 50, 'sem venda no mês, vale o valor digitado');

    const ids = {
      geral, vendas: await criar({ tipo: 'VENDAS' }), loja1: await criar({ filialId: loja1.id }), loja2: await criar({ filialId: loja2.id }),
      vendedor: await criar({ funcionarioId: vendedor.id }), outro: await criar({ funcionarioId: outro.id }),
      quantidade: await criar({ tipo: 'QUANTIDADE', realizado: 7 }), mesPassado: await criar({ periodo: '2020-01', realizado: 9 }),
      // Antes, uma meta batida mais de dez vezes estourava o percentual e a venda era recusada.
      pequena: await criar({ tipo: 'VENDAS', metaValor: 1 }),
    };
    const vendaLoja1 = await vender(loja1.id);
    await vender(loja1.id);
    await vender(loja2.id);
    const ler = async () => {
      const { metas } = await chamar('GET', '/metas');
      return Object.fromEntries(Object.entries(ids).map(([nome, id]) => [nome, Number(metas.find((m: any) => m.id === id).realizado)]));
    };
    assert.deepEqual(await ler(), { geral: 600, vendas: 600, loja1: 400, loja2: 200, vendedor: 600, outro: 0, quantidade: 7, mesPassado: 9, pequena: 600 });

    await devolver(vendaLoja1);
    assert.deepEqual(await ler(), { geral: 400, vendas: 400, loja1: 200, loja2: 200, vendedor: 400, outro: 0, quantidade: 7, mesPassado: 9, pequena: 400 });

    const { metas } = await chamar('GET', `/metas?status=ATINGIDA`);
    assert.deepEqual(metas.map((m: any) => m.id), [ids.pequena], 'filtro pela situação já apurada');
    await assert.rejects(chamar('PATCH', `/metas/${geral}/progresso`, { novoValor: 5 }), /422/, 'realizado das vendas não se digita');
  } finally { await app.close(); }
});

test('ruptura: só produto ativo que controla estoque, igual no Estoque e no Painel', { skip: pular }, async () => {
  const { app, empresa, loja1, chamar } = await montar();
  try {
    const zerado = async (nome: string, dados: object) => {
      const p = await prisma.produto.create({ data: { empresaId: empresa.id, nome, unidade: 'UN', custo: 1, precoVenda: 2, ...dados } });
      await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: loja1.id, produtoId: p.id, quantidade: 0 } });
    };
    await zerado('Em falta', {});
    await zerado('Fora de linha', { status: 'INATIVO' });
    await zerado('Serviço', { controlaEstoque: false });
    const estoque = await chamar('GET', '/estoque');
    const painel = await painelDoDono(empresa.id, { de: new Date(Date.now() - DIA), ate: new Date() });
    assert.equal(estoque.indicadores.qtdSemEstoque, 1);
    assert.equal(painel.estoque.semEstoque, 1);
  } finally { await app.close(); }
});

test('rotatividade: a mesma conta no RH, no relatório pronto e no Radar', { skip: pular }, async () => {
  const { app, empresa, chamar } = await montar();
  try {
    const agora = new Date();
    const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1);
    const antigo = new Date(agora.getTime() - 400 * DIA);
    await prisma.funcionario.createMany({ data: Array.from({ length: 9 }, (_, i) => ({ empresaId: empresa.id, nome: `Antigo ${i}`, dataAdmissao: antigo })) });
    await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Novo', dataAdmissao: inicioMes } });
    await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Saiu', dataAdmissao: antigo, dataDesligamento: inicioMes, status: 'DESLIGADO' } });

    const periodo = { inicio: inicioMes, fim: agora };
    // 10 no início, 10 no fim, 1 entrou e 1 saiu: 1 / 10 = 10%.
    assert.deepEqual(await rotatividadeDoPeriodo(empresa.id, periodo), { admissoes: 1, desligamentos: 1, quadroInicio: 10, quadroFim: 10, percentual: 10 });
    assert.equal((await chamar('GET', '/rh/indicadores')).turnover, 10);
    const relatorio = await getRH({ empresaId: empresa.id, de: dataNoFuso(inicioMes), ate: dataNoFuso(agora) });
    assert.equal(relatorio.kpis.find((k) => k.label === 'Rotatividade')!.valor, '10%');
    const radar = await coletarRadar(empresa.id, { ...periodo, diasUteis: 20 } as any);
    assert.equal(radar.rotatividade, 10);
    // Antes de qualquer admissão não há equipe: sem base, sem percentual.
    assert.equal((await rotatividadeDoPeriodo(empresa.id, { inicio: new Date(0), fim: new Date(DIA) })).percentual, null);
  } finally { await app.close(); }
});
