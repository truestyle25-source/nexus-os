import { prisma } from '../../lib/prisma.js';
import { valorDevolvido } from '../../lib/devolucoes.js';
import {
  centavos,
  condicaoPeriodoVenda,
  filtroCreatedAt,
  lerPeriodo,
  STATUS_VENDA_FATURADA,
  STATUS_VENDA_SEM_RECEITA,
  type PeriodoLido,
} from '../../lib/periodo-relatorio.js';

export type TipoRelatorio = 'vendas' | 'financeiro' | 'estoque' | 'geral';
export type AgrupamentoRelatorio = 'porForma' | 'porProduto' | 'porDia' | 'lista';
export type TipoGrafico = 'line' | 'bar' | 'doughnut';

export interface PeriodoRelatorio {
  de?: Date;
  ate?: Date;
}

/**
 * Fuso da empresa (Empresa.fusoHorario). Usado para converter "dia" em
 * instante quando o registro não tem dia operacional próprio.
 */
export async function fusoDaEmpresa(empresaId: string): Promise<string> {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { fusoHorario: true } });
  return e?.fusoHorario || 'America/Sao_Paulo';
}

export interface LinhaTabela { [coluna: string]: string | number; }
export interface KpiRelatorio { label: string; valor: string; delta: string; subiu: boolean; }
export interface SugestaoGrafico { tipo: TipoGrafico; labels: string[]; values: number[]; }

export interface FonteRelatorio {
  titulo: string;
  total: number;
  faturamento: number;
  kpis: KpiRelatorio[];
  tabela: LinhaTabela[];
  grafico: SugestaoGrafico;
  /**
   * Quantos registros existem no período, antes de truncar em `LIMITE_REGISTROS`.
   * Existe para o texto do relatório poder dizer "N de M" — sem isso, uma empresa
   * com 900 vendas veria "Faturamento: R$ X" sem nenhuma pista de que X soma só
   * as 500 mais recentes, e trataria um recorte como se fosse o total.
   */
  totalNoPeriodo: number;
}

/**
 * Teto de registros lidos por fonte.
 *
 * Existe para o relatório não carregar a tabela inteira na memória, mas É UM
 * RECORTE SILENCIOSO: qualquer agregação feita sobre esses registros descreve
 * só a fatia mais recente, não o período. Por isso todo consumidor precisa ter
 * `totalNoPeriodo` à mão para poder declarar isso na tela.
 */
export const LIMITE_REGISTROS = 500;

/** WHERE de vendas da empresa no período (regra única de `lib/periodo-relatorio`). */
export async function whereVendasPeriodo(args: { empresaId: string; de?: string; ate?: string; filialId?: string }): Promise<Record<string, unknown>> {
  const p = lerPeriodo(args.de, args.ate);
  const cond = condicaoPeriodoVenda(p, p.de || p.ate ? await fusoDaEmpresa(args.empresaId) : null);
  // Escopo de filial (P3): quem está limitado a uma filial só vê a sua.
  const base: Record<string, unknown> = { empresaId: args.empresaId, ...(args.filialId ? { filialId: args.filialId } : {}) };
  return cond ? { ...base, AND: [cond] } : base;
}

/**
 * Totais do PERÍODO INTEIRO, calculados no banco.
 * Faturamento, ticket e quantidade contam só vendas FINALIZADAS; canceladas,
 * estornadas e devolvidas vêm à parte. Antes somava a fatia das 500 mais
 * recentes, com canceladas dentro.
 *
 * O faturamento desconta as devoluções FEITAS no período; o ticket médio e a
 * quantidade continuam sobre as vendas. `base` são os filtros sem o período
 * (a devolução é de um dia, a venda dela pode ser de outro).
 */
export async function totaisVendas(empresaId: string, base: Record<string, unknown>, periodo: PeriodoLido, fuso: string | null): Promise<{
  faturamento: number;
  devolucoes: number;
  quantidade: number;
  ticketMedio: number;
  canceladas: { quantidade: number; valor: number };
}> {
  const cond = condicaoPeriodoVenda(periodo, fuso);
  const where = { AND: [{ empresaId }, base, ...(cond ? [cond] : [])] };
  const [fat, canc, devolvido] = await Promise.all([
    prisma.venda.aggregate({ where: { AND: [where, { status: STATUS_VENDA_FATURADA }] } as never, _sum: { total: true }, _count: { _all: true } }),
    prisma.venda.aggregate({ where: { AND: [where, { status: { in: [...STATUS_VENDA_SEM_RECEITA] } }] } as never, _sum: { total: true }, _count: { _all: true } }),
    valorDevolvido(empresaId, filtroCreatedAt(periodo, fuso), base as never),
  ]);
  const vendido = centavos(fat._sum.total);
  const quantidade = fat._count._all;
  return {
    faturamento: centavos(vendido - devolvido),
    devolucoes: centavos(devolvido),
    quantidade,
    ticketMedio: quantidade ? centavos(vendido / quantidade) : 0,
    canceladas: { quantidade: canc._count._all, valor: centavos(canc._sum.total) },
  };
}

/** Dia da venda para exibir: o dia operacional; sem ele, o dia em São Paulo. */
function diaDaVenda(v: { dataOperacional: Date | null; createdAt: Date }): string {
  return v.dataOperacional
    ? new Date(v.dataOperacional).toLocaleDateString('pt-BR', { timeZone: 'UTC' })
    : new Date(v.createdAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export async function getVendas(args: { empresaId: string; de?: string; ate?: string; filialId?: string }): Promise<FonteRelatorio> {
  const where = await whereVendasPeriodo(args);
  const periodo = lerPeriodo(args.de, args.ate);
  const fuso = periodo.de || periodo.ate ? await fusoDaEmpresa(args.empresaId) : null;
  const [vendas, t] = await Promise.all([
    prisma.venda.findMany({
      where: where as never,
      include: { itens: true, cliente: { select: { nome: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    totaisVendas(args.empresaId, args.filialId ? { filialId: args.filialId } : {}, periodo, fuso),
  ]);
  // Os KPIs vêm do período inteiro (agregado no banco), então não há recorte:
  // total e totalNoPeriodo descrevem as vendas FINALIZADAS do período.
  const finalizadas = vendas.filter((v) => v.status === STATUS_VENDA_FATURADA);
  const fora = t.canceladas.quantidade
    ? `${t.canceladas.quantidade} canceladas/estornadas fora (R$ ${t.canceladas.valor.toFixed(2)})`
    : 'vendas finalizadas';
  return {
    titulo: 'Vendas',
    total: t.quantidade,
    totalNoPeriodo: t.quantidade,
    faturamento: t.faturamento,
    kpis: [
      { label: 'Faturamento', valor: `R$ ${t.faturamento.toFixed(2)}`, delta: t.devolucoes ? `já sem R$ ${t.devolucoes.toFixed(2)} de devoluções` : `${t.quantidade} vendas finalizadas`, subiu: t.quantidade > 0 },
      { label: 'Ticket médio', valor: `R$ ${t.ticketMedio.toFixed(2)}`, delta: 'vendas finalizadas', subiu: t.ticketMedio > 0 },
      { label: 'Qtd vendas', valor: String(t.quantidade), delta: fora, subiu: t.quantidade > 0 },
    ],
    tabela: vendas.map((v) => ({
      data: diaDaVenda(v),
      pagamento: String(v.formaPagamento),
      total: Number(v.total),
      status: String(v.status),
    })),
    grafico: {
      tipo: 'line',
      labels: finalizadas.slice(0, 20).reverse().map(diaDaVenda),
      values: finalizadas.slice(0, 20).reverse().map((v) => Number(v.total)),
    },
  };
}


export async function getFinanceiro(args: { empresaId: string; de?: string; ate?: string; filialId?: string }): Promise<FonteRelatorio> {
  // P5: só a regra de período muda aqui (fim do dia no fuso da empresa).
  const p = lerPeriodo(args.de, args.ate);
  const createdAt = filtroCreatedAt(p, p.de || p.ate ? await fusoDaEmpresa(args.empresaId) : null);
  const where = {
    empresaId: args.empresaId,
    ...(args.filialId ? { filialId: args.filialId } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
  // Totais do período inteiro, somados no banco. Lançamento cancelado aparece na tabela com o
  // status dele, mas não é receita nem despesa.
  const [lanc, totalNoPeriodo, somas] = await Promise.all([
    prisma.financeiro.findMany({ where: where as never, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.financeiro.count({ where: where as never }),
    prisma.financeiro.groupBy({ by: ['tipo'], where: { ...where, status: { not: 'CANCELADO' } } as never, _sum: { valor: true } }),
  ]);
  const soma = (tipo: 'RECEITA' | 'DESPESA') => centavos(somas.find((x) => x.tipo === tipo)?._sum?.valor);
  const receitas = soma('RECEITA');
  const despesas = soma('DESPESA');
  return {
    titulo: 'Financeiro',
    total: totalNoPeriodo,
    totalNoPeriodo,
    faturamento: receitas - despesas,
    kpis: [
      { label: 'Receitas', valor: `R$ ${receitas.toFixed(2)}`, delta: 'entradas', subiu: receitas > 0 },
      { label: 'Despesas', valor: `R$ ${despesas.toFixed(2)}`, delta: 'saídas', subiu: false },
      { label: 'Resultado', valor: `R$ ${(receitas - despesas).toFixed(2)}`, delta: 'no período', subiu: receitas - despesas >= 0 },
    ],
    tabela: lanc.map((l) => ({
      data: new Date(l.createdAt).toLocaleDateString('pt-BR'),
      tipo: String(l.tipo),
      categoria: String(l.categoria),
      valor: Number(l.valor),
      status: String(l.status),
    })),
    grafico: { tipo: 'bar', labels: ['Receitas', 'Despesas'], values: [receitas, despesas] },
  };
}

export async function getEstoque(args: { empresaId: string; filialId?: string }): Promise<FonteRelatorio> {
  const whereEstoque = { empresaId: args.empresaId, ...(args.filialId ? { filialId: args.filialId } : {}) };
  const [itens, totais, criticos] = await Promise.all([
    prisma.estoque.findMany({ where: whereEstoque, include: { produto: { select: { nome: true } } }, take: 50 }),
    prisma.estoque.aggregate({ where: whereEstoque, _count: { _all: true }, _sum: { quantidade: true } }),
    prisma.estoque.count({ where: { ...whereEstoque, quantidade: { lte: 5 } } }),
  ]);
  const totalNoPeriodo = totais._count._all;
  return {
    titulo: 'Estoque',
    total: totalNoPeriodo,
    totalNoPeriodo,
    faturamento: 0,
    kpis: [
      { label: 'Itens monitorados', valor: String(totalNoPeriodo), delta: 'linhas', subiu: totalNoPeriodo > 0 },
      { label: 'Estoque crítico', valor: String(criticos), delta: '<= 5 un', subiu: false },
      { label: 'Qtd total', valor: String(Number(totais._sum.quantidade ?? 0)), delta: 'unidades', subiu: true },
    ],
    tabela: itens.map((e) => ({
      produto: e.produto?.nome ?? e.produtoId,
      quantidade: Number(e.quantidade),
      valorTotal: Number(e.valorTotal),
    })),
    grafico: {
      tipo: 'bar',
      labels: itens.slice(0, 10).map((e) => (e.produto?.nome ?? e.produtoId).slice(0, 14)),
      values: itens.slice(0, 10).map((e) => Number(e.quantidade)),
    },
  };
}
