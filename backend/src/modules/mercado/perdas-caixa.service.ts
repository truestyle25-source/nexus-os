/**
 * Fase 3 · 3.3/3.4 — indicadores do mercado que faltavam, lidos das movimentações reais:
 * - painel de perdas (perda, avaria, descarte/vencido e ajustes para menos) em R$ e % do
 *   faturamento, por grupo de produtos e por filial, comparado com a meta (MetaPerda);
 * - quebra de caixa por operador (faltas/sobras dos fechamentos e divergências abertas).
 * Nada é estimado: valor = quantidade × custo gravado na movimentação (ou custo atual se a linha é antiga).
 */
import { prisma } from '../../lib/prisma.js';
import { valorDevolvido } from '../../lib/devolucoes.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
export const TIPOS_PERDA = ['PERDA', 'AVARIA', 'DESCARTE'] as const;

export type PeriodoFiltro = { de: Date; ate: Date; filialId?: string | null };

/**
 * Agrupamento do painel. O tipo escolhido no lançamento manda: avaria é sempre avaria e
 * perda nunca vira avaria. O motivo livre só detalha a perda ou o ajuste (vencido ou furto).
 */
export function classificarPerda(tipo: string, motivo: string | null | undefined): 'VENCIDO' | 'AVARIA' | 'FURTO' | 'AJUSTE' | 'PERDA' {
  if (tipo === 'AVARIA') return 'AVARIA';
  if (tipo === 'DESCARTE') return 'VENCIDO';
  const m = (motivo ?? '').toLowerCase();
  if (/venc|validade/.test(m)) return 'VENCIDO';
  if (/furt|roub/.test(m)) return 'FURTO';
  if (tipo === 'AJUSTE' || tipo === 'INVENTARIO') return 'AJUSTE';
  return 'PERDA';
}

export async function painelPerdas(empresaId: string, f: PeriodoFiltro) {
  const movs = await prisma.estoqueMovimentacao.findMany({
    where: {
      empresaId, createdAt: { gte: f.de, lt: f.ate }, ...(f.filialId ? { filialId: f.filialId } : {}),
      OR: [{ tipo: { in: [...TIPOS_PERDA] } }, { tipo: { in: ['AJUSTE', 'INVENTARIO'] }, quantidade: { lt: 0 } }],
    },
    select: { produtoId: true, filialId: true, quantidade: true, tipo: true, motivo: true, custoUnitario: true, createdAt: true, produto: { select: { nome: true, custo: true, categoriaId: true, categoria: { select: { nome: true } } } } },
    take: 50_000,
  });
  const vendas = await prisma.venda.aggregate({ where: { empresaId, status: 'FINALIZADA', createdAt: { gte: f.de, lt: f.ate }, ...(f.filialId ? { filialId: f.filialId } : {}) }, _sum: { total: true } });
  const devolvido = await valorDevolvido(empresaId, { gte: f.de, lt: f.ate }, f.filialId ? { filialId: f.filialId } : {});
  const faturamento = Number(vendas._sum.total ?? 0) - devolvido;
  const porGrupo = new Map<string, { categoriaId: string | null; grupo: string; valor: number; quantidade: number }>();
  const porTipo = new Map<string, number>();
  const porProduto = new Map<string, { produtoId: string; nome: string; valor: number; quantidade: number }>();
  let total = 0;
  for (const m of movs) {
    const q = Math.abs(Number(m.quantidade));
    const custo = m.custoUnitario != null ? Number(m.custoUnitario) : Number(m.produto.custo);
    const valor = q * custo;
    total += valor;
    const chave = m.produto.categoriaId ?? 'SEM_GRUPO';
    const g = porGrupo.get(chave) ?? { categoriaId: m.produto.categoriaId, grupo: m.produto.categoria?.nome ?? 'Sem grupo', valor: 0, quantidade: 0 };
    g.valor += valor; g.quantidade += q; porGrupo.set(chave, g);
    const t = classificarPerda(m.tipo, m.motivo);
    porTipo.set(t, (porTipo.get(t) ?? 0) + valor);
    const p = porProduto.get(m.produtoId) ?? { produtoId: m.produtoId, nome: m.produto.nome, valor: 0, quantidade: 0 };
    p.valor += valor; p.quantidade += q; porProduto.set(m.produtoId, p);
  }
  const metas = await prisma.metaPerda.findMany({ where: { empresaId } });
  const metaDe = (categoriaId: string | null) => {
    const exata = metas.find((x) => x.categoriaId === categoriaId && x.filialId === (f.filialId ?? null))
      ?? metas.find((x) => x.categoriaId === categoriaId && x.filialId == null);
    return exata ? Number(exata.percentualMaximo) : null;
  };
  const pct = (v: number) => (faturamento > 0 ? r2((v / faturamento) * 100) : null);
  const metaGeral = metaDe(null);
  return {
    periodo: { de: f.de, ate: f.ate }, filialId: f.filialId ?? null, faturamento: r2(faturamento),
    total: r2(total), percentual: pct(total), metaPercentual: metaGeral, acimaDaMeta: metaGeral != null && (pct(total) ?? 0) > metaGeral,
    porTipo: [...porTipo.entries()].map(([tipo, valor]) => ({ tipo, valor: r2(valor), percentual: pct(valor) })).sort((a, b) => b.valor - a.valor),
    porGrupo: [...porGrupo.values()].map((g) => { const meta = metaDe(g.categoriaId); const p = pct(g.valor); return { ...g, valor: r2(g.valor), percentual: p, metaPercentual: meta, acimaDaMeta: meta != null && (p ?? 0) > meta }; }).sort((a, b) => b.valor - a.valor),
    maioresProdutos: [...porProduto.values()].sort((a, b) => b.valor - a.valor).slice(0, 20).map((p) => ({ ...p, valor: r2(p.valor) })),
    movimentacoes: movs.length,
  };
}

export async function salvarMetaPerda(empresaId: string, d: { filialId?: string | null; categoriaId?: string | null; percentualMaximo: number }) {
  if (!(d.percentualMaximo >= 0 && d.percentualMaximo <= 100)) throw new ErroDeNegocio('Meta em % entre 0 e 100.', 422);
  if (d.filialId && !(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  if (d.categoriaId && !(await prisma.categoria.count({ where: { id: d.categoriaId, empresaId } }))) throw NaoEncontrado('Grupo não encontrado.');
  const filialId = d.filialId ?? null; const categoriaId = d.categoriaId ?? null;
  // A chave única tem colunas que podem ser nulas (NULL ≠ NULL no Postgres): procura antes de gravar.
  const atual = await prisma.metaPerda.findFirst({ where: { empresaId, filialId, categoriaId } });
  return atual
    ? prisma.metaPerda.update({ where: { id: atual.id }, data: { percentualMaximo: d.percentualMaximo } })
    : prisma.metaPerda.create({ data: { empresaId, filialId, categoriaId, percentualMaximo: d.percentualMaximo } });
}

/** Quebra de caixa por operador no período (caixas fechados). */
export async function quebraPorOperador(empresaId: string, f: PeriodoFiltro) {
  const caixas = await prisma.caixa.findMany({
    where: { empresaId, status: 'FECHADO', fechadoEm: { gte: f.de, lt: f.ate }, ...(f.filialId ? { filialId: f.filialId } : {}) },
    select: { id: true, usuarioId: true, diferenca: true, usuario: { select: { nome: true } } },
  });
  const abertas = await prisma.divergenciaCaixa.groupBy({ by: ['operadorId'], where: { empresaId, status: 'ABERTA', caixaId: { in: caixas.map((c) => c.id) } }, _count: { _all: true } });
  const mapa = new Map<string, { usuarioId: string; operador: string; caixas: number; faltas: number; sobras: number; saldo: number; maiorFalta: number; divergenciasAbertas: number }>();
  for (const c of caixas) {
    const d = Number(c.diferenca ?? 0);
    const o = mapa.get(c.usuarioId) ?? { usuarioId: c.usuarioId, operador: c.usuario.nome, caixas: 0, faltas: 0, sobras: 0, saldo: 0, maiorFalta: 0, divergenciasAbertas: 0 };
    o.caixas++; o.saldo += d;
    if (d < 0) { o.faltas += -d; o.maiorFalta = Math.max(o.maiorFalta, -d); } else o.sobras += d;
    mapa.set(c.usuarioId, o);
  }
  for (const a of abertas) { const o = a.operadorId ? mapa.get(a.operadorId) : null; if (o) o.divergenciasAbertas = a._count._all; }
  const operadores = [...mapa.values()].map((o) => ({ ...o, faltas: r2(o.faltas), sobras: r2(o.sobras), saldo: r2(o.saldo), maiorFalta: r2(o.maiorFalta) })).sort((a, b) => a.saldo - b.saldo);
  return { periodo: { de: f.de, ate: f.ate }, operadores, totalFaltas: r2(operadores.reduce((t, o) => t + o.faltas, 0)), totalSobras: r2(operadores.reduce((t, o) => t + o.sobras, 0)) };
}

