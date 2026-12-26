/**
 * Relatórios prontos por área (16/12/2026, pedido do Samuel).
 *
 * Antes, as abas Vendas, Financeiro, Estoque, RH, DRE e Rentabilidade da tela
 * Relatórios mostravam o mesmo cartão de exemplo: clicar não mudava nada. Agora
 * cada aba abre um relatório de verdade, calculado na hora sobre os dados da
 * empresa, no período escolhido, com KPIs, gráfico, observações e tabela, e
 * pode ser baixado em Excel ou CSV.
 *
 * Cada área usa a permissão do próprio módulo: RH pede `rh:visualizar`; DRE,
 * Financeiro e Rentabilidade pedem `financeiro:visualizar`; Vendas e Estoque
 * pedem `relatorios:visualizar` (como a exportação que já existia).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { filialDoUsuario, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';
import { devolucoesDoPeriodo, devolvidoPorProduto } from '../../lib/devolucoes.js';
import { rotatividadeDoPeriodo } from '../rh/rotatividade.service.js';
import { condicaoPeriodoVenda, filtroCreatedAt, instanteDoDiaLocal, lerLimite, lerPeriodo, STATUS_VENDA_FATURADA } from '../../lib/periodo-relatorio.js';
import { fusoDaEmpresa, getEstoque, getFinanceiro, getVendas, type FonteRelatorio } from './relatorios.service.js';

export const FONTES_PRONTAS = ['vendas', 'financeiro', 'estoque', 'rh', 'dre', 'rentabilidade'] as const;
export type FontePronta = (typeof FONTES_PRONTAS)[number];

export interface RelatorioPronto extends FonteRelatorio {
  fonte: FontePronta;
  insights: string[];
  periodo: { de: string | null; ate: string | null };
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

/* ------------------------------------------------------------------ RH -- */

export async function getRH(args: { empresaId: string; de?: string; ate?: string; filialId?: string }): Promise<FonteRelatorio & { insights: string[] }> {
  const fuso = await fusoDaEmpresa(args.empresaId);
  const p = lerPeriodo(args.de, args.ate);
  const inicio = p.de ? limiteDoDia(p.de, fuso, false) : undefined;
  const fim = p.ate ? limiteDoDia(p.ate, fuso, true) : undefined;
  const base = { empresaId: args.empresaId, ...(args.filialId ? { filialId: args.filialId } : {}) };
  const funcionarios = await prisma.funcionario.findMany({
    where: base,
    select: {
      nome: true, status: true, salario: true, dataAdmissao: true, dataDesligamento: true, tipoContrato: true,
      cargo: { select: { nome: true } }, departamento: { select: { nome: true } },
    },
    orderBy: { nome: 'asc' },
    take: 2000,
  });
  const noPeriodo = (d: Date | null) => Boolean(d && (!inicio || d >= inicio) && (!fim || d <= fim));
  const ativos = funcionarios.filter((f) => f.status !== 'DESLIGADO' && f.status !== 'INATIVO' && !String(f.status).startsWith('ARQUIV'));
  const admissoes = funcionarios.filter((f) => noPeriodo(f.dataAdmissao));
  const desligamentos = funcionarios.filter((f) => noPeriodo(f.dataDesligamento));
  const folhaBase = ativos.reduce((s, f) => s + Number(f.salario ?? 0), 0);
  const porSetor = new Map<string, number>();
  for (const f of ativos) {
    const setor = f.departamento?.nome ?? 'Sem setor';
    porSetor.set(setor, (porSetor.get(setor) ?? 0) + 1);
  }
  const setores = [...porSetor.entries()].sort((a, b) => b[1] - a[1]);
  const turnover = (await rotatividadeDoPeriodo(args.empresaId, { inicio, fim }, args.filialId)).percentual;
  const advertencias = await prisma.advertencia
    .count({ where: { empresaId: args.empresaId, ...(inicio || fim ? { data: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } } : {}) } })
    .catch(() => 0);

  const insights: string[] = [];
  if (!funcionarios.length) insights.push('Nenhum funcionário cadastrado ainda. Cadastre a equipe em RH para este relatório ganhar números.');
  else {
    insights.push(`${ativos.length} pessoa(s) na equipe hoje; ${admissoes.length} admissão(ões) e ${desligamentos.length} desligamento(s) no período.`);
    if (setores[0]) insights.push(`Maior setor: ${setores[0][0]} (${setores[0][1]} pessoa(s)).`);
    if (turnover !== null && turnover > 10) insights.push(`Rotatividade de ${pct(turnover)} no período: vale olhar o motivo dos desligamentos.`);
    if (advertencias > 0) insights.push(`${advertencias} advertência(s) registrada(s) no período.`);
  }
  return {
    titulo: 'RH: equipe e movimentação',
    total: funcionarios.length,
    totalNoPeriodo: funcionarios.length,
    faturamento: 0,
    kpis: [
      { label: 'Equipe ativa', valor: String(ativos.length), delta: `${funcionarios.length} cadastrados`, subiu: ativos.length > 0 },
      { label: 'Admissões', valor: String(admissoes.length), delta: 'no período', subiu: admissoes.length > 0 },
      { label: 'Desligamentos', valor: String(desligamentos.length), delta: 'no período', subiu: false },
      { label: 'Rotatividade', valor: pct(turnover), delta: 'média de entradas e saídas', subiu: (turnover ?? 0) <= 5 },
      { label: 'Folha base', valor: brl(folhaBase), delta: 'soma dos salários da equipe ativa', subiu: true },
    ],
    tabela: funcionarios.slice(0, 500).map((f) => ({
      funcionario: f.nome,
      cargo: f.cargo?.nome ?? '—',
      setor: f.departamento?.nome ?? '—',
      contrato: f.tipoContrato ?? '—',
      situacao: String(f.status),
      admissao: f.dataAdmissao ? f.dataAdmissao.toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '—',
    })),
    grafico: { tipo: 'doughnut', labels: setores.slice(0, 8).map(([s]) => s), values: setores.slice(0, 8).map(([, n]) => n) },
    insights,
  };
}

/** Início ou fim de um dia (AAAA-MM-DD) no fuso da empresa. */
function limiteDoDia(l: NonNullable<ReturnType<typeof lerLimite>>, fuso: string, fim: boolean): Date {
  return 'instante' in l ? l.instante : instanteDoDiaLocal(l.dia, fuso, fim);
}

/* ------------------------------------------------------- Rentabilidade -- */

export async function getRentabilidade(args: { empresaId: string; de?: string; ate?: string; filialId?: string }): Promise<FonteRelatorio & { insights: string[] }> {
  const p = lerPeriodo(args.de, args.ate);
  const fuso = p.de || p.ate ? await fusoDaEmpresa(args.empresaId) : null;
  const condicao = condicaoPeriodoVenda(p, fuso);
  const whereVenda = {
    AND: [
      { empresaId: args.empresaId, status: STATUS_VENDA_FATURADA, ...(args.filialId ? { filialId: args.filialId } : {}) },
      ...(condicao ? [condicao] : []),
    ],
  };
  const grupos = await prisma.vendaItem.groupBy({
    by: ['produtoId'],
    where: { venda: whereVenda as never },
    _sum: { total: true, quantidade: true },
  });
  // Custo = custoUnitario × quantidade de cada linha (groupBy não multiplica).
  const itens = await prisma.vendaItem.findMany({
    where: { venda: whereVenda as never },
    select: { produtoId: true, custoUnitario: true, quantidade: true },
  });
  const custoPorProduto = new Map<string, number>();
  for (const i of itens) custoPorProduto.set(i.produtoId, (custoPorProduto.get(i.produtoId) ?? 0) + Number(i.custoUnitario) * Number(i.quantidade));
  // O que foi devolvido no período sai da receita, do custo e da quantidade do produto.
  const devolvido = devolvidoPorProduto(await devolucoesDoPeriodo(args.empresaId, filtroCreatedAt(p, fuso), args.filialId ? { filialId: args.filialId } : {}));
  const vendido = new Map(grupos.map((g) => [g.produtoId, g._sum]));
  const idsProdutos = [...new Set([...vendido.keys(), ...devolvido.keys()])];
  const produtos = await prisma.produto.findMany({
    where: { id: { in: idsProdutos } },
    select: { id: true, nome: true, categoria: { select: { nome: true } } },
  });
  const nomes = new Map(produtos.map((x) => [x.id, { nome: x.nome, categoria: x.categoria?.nome ?? 'Sem categoria' }]));
  const linhas = idsProdutos.map((produtoId) => {
    const volta = devolvido.get(produtoId);
    const receita = Math.round((Number(vendido.get(produtoId)?.total ?? 0) - (volta?.valor ?? 0)) * 100) / 100;
    const custo = Math.round(((custoPorProduto.get(produtoId) ?? 0) - (volta?.custo ?? 0)) * 100) / 100;
    const lucro = Math.round((receita - custo) * 100) / 100;
    return {
      produto: nomes.get(produtoId)?.nome ?? produtoId,
      categoria: nomes.get(produtoId)?.categoria ?? '—',
      quantidade: Number(vendido.get(produtoId)?.quantidade ?? 0) - (volta?.quantidade ?? 0),
      receita,
      custo,
      lucro,
      margem: receita > 0 ? Math.round((lucro / receita) * 1000) / 10 : 0,
    };
  }).sort((a, b) => b.lucro - a.lucro);
  const receita = linhas.reduce((s, l) => s + l.receita, 0);
  const custo = linhas.reduce((s, l) => s + l.custo, 0);
  const lucro = receita - custo;
  const margem = receita > 0 ? (lucro / receita) * 100 : null;
  const semCusto = linhas.filter((l) => l.custo === 0 && l.receita > 0).length;
  const prejuizo = linhas.filter((l) => l.lucro < 0);

  const insights: string[] = [];
  if (!linhas.length) insights.push('Nenhuma venda finalizada no período. Escolha outro período ou faça vendas no PDV.');
  else {
    insights.push(`Margem bruta de ${pct(margem)} sobre ${brl(receita)} vendidos.`);
    if (linhas[0]) insights.push(`Produto que mais deu lucro: ${linhas[0].produto} (${brl(linhas[0].lucro)}).`);
    if (prejuizo.length) insights.push(`${prejuizo.length} produto(s) venderam abaixo do custo: confira o preço de ${prejuizo[0].produto}.`);
    if (semCusto) insights.push(`${semCusto} produto(s) sem custo cadastrado: a margem deles aparece como 100%. Cadastre o custo para o número ficar certo.`);
  }
  const top = linhas.slice(0, 10);
  return {
    titulo: 'Rentabilidade por produto',
    total: linhas.length,
    totalNoPeriodo: linhas.length,
    faturamento: receita,
    kpis: [
      { label: 'Receita', valor: brl(receita), delta: `${linhas.length} produto(s) vendidos`, subiu: receita > 0 },
      { label: 'Custo (CMV)', valor: brl(custo), delta: 'custo dos produtos vendidos', subiu: false },
      { label: 'Lucro bruto', valor: brl(lucro), delta: 'receita menos custo', subiu: lucro >= 0 },
      { label: 'Margem bruta', valor: pct(margem), delta: prejuizo.length ? `${prejuizo.length} abaixo do custo` : 'nenhum abaixo do custo', subiu: (margem ?? 0) >= 0 },
    ],
    tabela: linhas.slice(0, 500).map((l) => ({ ...l, margem: `${l.margem.toLocaleString('pt-BR')}%` })),
    grafico: { tipo: 'bar', labels: top.map((l) => l.produto.slice(0, 16)), values: top.map((l) => l.lucro) },
    insights,
  };
}

/* ----------------------------------------------------------------- DRE -- */

interface RespostaDre {
  detalhes: {
    receitaBruta: number; deducoes: number; receitaLiquida: number; custos: number; despesas: number;
    resultadoOperacional: number; lucroPrejuizo: number; margemBruta: number | null; margemLiquida: number | null; qtdVendas: number;
  };
  comprasParaEstoque?: number;
}

/** Converte a resposta do GET /dre (mesma conta da tela DRE) num relatório. */
export function dreParaRelatorio(r: RespostaDre): FonteRelatorio & { insights: string[] } {
  const d = r.detalhes;
  const linhas: Array<{ linha: string; valor: number }> = [
    { linha: '(+) Receita bruta', valor: d.receitaBruta },
    { linha: '(-) Deduções (impostos e devoluções)', valor: -d.deducoes },
    { linha: '(=) Receita líquida', valor: d.receitaLiquida },
    { linha: '(-) Custo das mercadorias vendidas', valor: -d.custos },
    { linha: '(=) Lucro bruto', valor: Math.round((d.receitaLiquida - d.custos) * 100) / 100 },
    { linha: '(-) Despesas operacionais', valor: -d.despesas },
    { linha: '(=) Resultado do período', valor: d.lucroPrejuizo },
  ];
  const insights: string[] = [];
  if (!d.receitaBruta && !d.despesas && !d.custos) insights.push('Sem lançamentos no período. Escolha outro período ou lance receitas e despesas no Financeiro.');
  else {
    insights.push(d.lucroPrejuizo >= 0 ? `Lucro de ${brl(d.lucroPrejuizo)} no período.` : `Prejuízo de ${brl(-d.lucroPrejuizo)} no período.`);
    if (d.margemBruta !== null) insights.push(`Margem bruta de ${pct(d.margemBruta)} e margem líquida de ${pct(d.margemLiquida)}.`);
    if (d.receitaLiquida > 0 && d.despesas / d.receitaLiquida > 0.4) insights.push(`Despesas operacionais consomem ${pct((d.despesas / d.receitaLiquida) * 100)} da receita líquida.`);
    if (r.comprasParaEstoque) insights.push(`${brl(r.comprasParaEstoque)} em compras para estoque ficaram fora: viram custo quando o produto é vendido.`);
  }
  return {
    titulo: 'DRE: demonstração do resultado',
    total: linhas.length,
    totalNoPeriodo: linhas.length,
    faturamento: d.receitaBruta,
    kpis: [
      { label: 'Receita líquida', valor: brl(d.receitaLiquida), delta: `${d.qtdVendas} venda(s)`, subiu: d.receitaLiquida > 0 },
      { label: 'Lucro bruto', valor: brl(d.receitaLiquida - d.custos), delta: `margem ${pct(d.margemBruta)}`, subiu: d.receitaLiquida - d.custos >= 0 },
      { label: 'Despesas', valor: brl(d.despesas), delta: 'operacionais', subiu: false },
      { label: 'Resultado', valor: brl(d.lucroPrejuizo), delta: `margem líquida ${pct(d.margemLiquida)}`, subiu: d.lucroPrejuizo >= 0 },
    ],
    tabela: linhas,
    grafico: { tipo: 'bar', labels: ['Receita líquida', 'Custos', 'Despesas', 'Resultado'], values: [d.receitaLiquida, d.custos, d.despesas, d.lucroPrejuizo] },
    insights,
  };
}

/* ------------------------------------------- observações das 3 antigas -- */

function insightsGerais(fonte: FontePronta, r: FonteRelatorio): string[] {
  const vazio = r.totalNoPeriodo === 0;
  if (fonte === 'vendas') return vazio ? ['Nenhuma venda no período escolhido.'] : [`${r.kpis[2]?.valor ?? r.total} venda(s) finalizadas, ${r.kpis[0]?.valor ?? ''} de faturamento.`, `Ticket médio de ${r.kpis[1]?.valor ?? '—'}.`];
  if (fonte === 'financeiro') return vazio ? ['Nenhum lançamento no período escolhido.'] : [`Receitas ${r.kpis[0]?.valor}, despesas ${r.kpis[1]?.valor}.`, `Resultado de caixa ${r.kpis[2]?.valor}.`];
  return vazio ? ['Nenhum produto com estoque cadastrado.'] : [`${r.kpis[1]?.valor ?? 0} item(ns) com 5 unidades ou menos: veja a reposição em Compras.`];
}

/* ------------------------------------------------------------- rotas -- */

const dataQuery = z.string().trim().optional().refine((v) => {
  try { lerLimite(v, 'data'); return true; } catch { return false; }
}, 'Data inválida. Use AAAA-MM-DD.').transform((v) => (v ? v : undefined));
const querySchema = z.object({ de: dataQuery, ate: dataQuery, formato: z.enum(['csv', 'excel']).optional() });

export async function relatoriosProntosRoutes(app: FastifyInstance): Promise<void> {
  const permissaoPorFonte: Record<FontePronta, [string, string]> = {
    vendas: ['relatorios', 'visualizar'],
    estoque: ['relatorios', 'visualizar'],
    financeiro: ['financeiro', 'visualizar'],
    dre: ['financeiro', 'visualizar'],
    rentabilidade: ['financeiro', 'visualizar'],
    rh: ['rh', 'visualizar'],
  };
  for (const fonte of FONTES_PRONTAS) {
    const [modulo, acao] = permissaoPorFonte[fonte];
    app.get(`/relatorios/pronto/${fonte}`, { preHandler: [(app as any).authenticate, await permissaoMiddleware(modulo, acao)] }, async (req: any, reply: any) => {
      const q = querySchema.parse(req.query ?? {});
      const user = req.user;
      const limiteFilial = (await filialDoUsuario(user.id, user.empresaId, GESTAO_RELATORIOS)) ?? undefined;
      const args = { empresaId: user.empresaId, de: q.de, ate: q.ate, filialId: limiteFilial };
      let r: FonteRelatorio & { insights?: string[] };
      if (fonte === 'vendas') r = await getVendas(args);
      else if (fonte === 'financeiro') r = await getFinanceiro(args);
      else if (fonte === 'estoque') r = await getEstoque(args);
      else if (fonte === 'rh') r = await getRH(args);
      else if (fonte === 'rentabilidade') r = await getRentabilidade(args);
      else {
        // DRE: a mesma conta da tela DRE (GET /dre), com o mesmo login e permissões.
        const ps = new URLSearchParams();
        if (q.de) ps.set('periodoInicio', `${q.de}T00:00:00`);
        if (q.ate) ps.set('periodoFim', `${q.ate}T23:59:59`);
        if (!q.de) ps.set('periodoInicio', '2000-01-01T00:00:00');
        if (limiteFilial) ps.set('filialId', limiteFilial);
        const resp = await app.inject({ method: 'GET', url: `/dre?${ps.toString()}`, headers: { authorization: req.headers.authorization ?? '', cookie: req.headers.cookie ?? '', 'x-nexus-app': '1' } });
        if (resp.statusCode !== 200) return reply.status(resp.statusCode).send(resp.json());
        r = dreParaRelatorio(resp.json() as RespostaDre);
      }
      if (q.formato) {
        const { montarPlanilha } = await import('./export.service.js');
        return reply.send(await montarPlanilha({ formato: q.formato, titulo: r.titulo, kpis: r.kpis, tabela: r.tabela }));
      }
      // As fontes antigas escrevem "R$ 1234.50"; na tela fica "R$ 1.234,50".
      const kpis = r.kpis.map((k) => ({ ...k, valor: k.valor.replace(/^R\$ (-?\d+(?:\.\d+)?)$/, (_m, n) => brl(Number(n))) }));
      const pronto: RelatorioPronto = {
        ...r,
        kpis,
        fonte,
        insights: r.insights ?? insightsGerais(fonte, r),
        periodo: { de: q.de ?? null, ate: q.ate ?? null },
      };
      return reply.send(pronto);
    });
  }
}
