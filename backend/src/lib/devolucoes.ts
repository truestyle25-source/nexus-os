/**
 * Devoluções e trocas nos indicadores de venda.
 *
 * Devolver um item não altera a venda original (ela continua FINALIZADA pelo valor cheio). Sem
 * descontar a devolução, a troca paga com vale contava duas vezes no faturamento (a venda antiga
 * e a nova) e o custo da peça que voltou para a prateleira continuava no CMV.
 *
 * Regra única, usada por todas as telas e relatórios:
 *  - a devolução reduz faturamento e custo no DIA EM QUE FOI FEITA, não no dia da venda;
 *  - vale para qualquer destino (vale-troca, dinheiro, PIX ou abatimento da dívida no crediário);
 *  - quantidade de vendas e ticket médio continuam sobre as vendas feitas, sem desconto.
 * É calculado na leitura, então o histórico já gravado também aparece certo.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';

export interface ItemDevolvido {
  produtoId: string;
  quantidade: number;
  valor: number;
  custo: number;
}

export interface DevolucaoApurada {
  createdAt: Date;
  destino: string;
  valeTrocaId: string | null;
  motivo: string;
  valor: number;
  custo: number;
  filialId: string;
  funcionarioId: string | null;
  itens: ItemDevolvido[];
}

type FiltroData = { gte?: Date; lte?: Date; lt?: Date };

/**
 * Devoluções feitas no período. `whereVenda` limita pelas vendas de origem (filial, setor,
 * vendedor...). Custo = custo gravado na venda de origem × quantidade devolvida.
 */
export async function devolucoesDoPeriodo(
  empresaId: string,
  createdAt: FiltroData | undefined,
  whereVenda: Prisma.VendaWhereInput = {},
): Promise<DevolucaoApurada[]> {
  const devolucoes = await prisma.devolucaoVenda.findMany({
    where: { empresaId, ...(createdAt ? { createdAt } : {}) },
    select: { vendaId: true, createdAt: true, destino: true, valeTrocaId: true, motivo: true, valor: true, itens: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!devolucoes.length) return [];

  const ids = [...new Set(devolucoes.map((d) => d.vendaId))];
  const vendas = new Map<string, { filialId: string; funcionarioId: string | null; custoMedio: Map<string, number> }>();
  // Em blocos: o Postgres aceita no máximo 32.767 parâmetros por consulta.
  for (let i = 0; i < ids.length; i += 5000) {
    const bloco = await prisma.venda.findMany({
      where: { AND: [{ empresaId, status: 'FINALIZADA', id: { in: ids.slice(i, i + 5000) } }, whereVenda] },
      select: { id: true, filialId: true, funcionarioId: true, itens: { select: { produtoId: true, quantidade: true, custoUnitario: true } } },
    });
    for (const v of bloco) {
      // O mesmo produto pode aparecer em mais de uma linha: vale o custo médio delas.
      const soma = new Map<string, { quantidade: number; custo: number }>();
      for (const item of v.itens) {
        const s = soma.get(item.produtoId) ?? { quantidade: 0, custo: 0 };
        s.quantidade += Number(item.quantidade);
        s.custo += Number(item.custoUnitario) * Number(item.quantidade);
        soma.set(item.produtoId, s);
      }
      vendas.set(v.id, {
        filialId: v.filialId,
        funcionarioId: v.funcionarioId,
        custoMedio: new Map([...soma].map(([id, s]) => [id, s.quantidade > 0 ? s.custo / s.quantidade : 0])),
      });
    }
  }

  const resultado: DevolucaoApurada[] = [];
  for (const d of devolucoes) {
    const venda = vendas.get(d.vendaId);
    if (!venda) continue;
    const itens = (d.itens as unknown as Array<{ produtoId: string; quantidade: number; valor: number }>).map((i) => ({
      produtoId: i.produtoId,
      quantidade: Number(i.quantidade),
      valor: Number(i.valor),
      custo: (venda.custoMedio.get(i.produtoId) ?? 0) * Number(i.quantidade),
    }));
    resultado.push({
      createdAt: d.createdAt,
      destino: d.destino,
      valeTrocaId: d.valeTrocaId,
      motivo: d.motivo,
      valor: Number(d.valor),
      custo: itens.reduce((s, i) => s + i.custo, 0),
      filialId: venda.filialId,
      funcionarioId: venda.funcionarioId,
      itens,
    });
  }
  return resultado;
}

/** Soma de valor e custo devolvidos. */
export function totalDevolvido(lista: DevolucaoApurada[]): { valor: number; custo: number } {
  return lista.reduce((s, d) => ({ valor: s.valor + d.valor, custo: s.custo + d.custo }), { valor: 0, custo: 0 });
}

/** Valor devolvido agrupado (por filial, por dia, por vendedor...). */
export function devolvidoPor(lista: DevolucaoApurada[], chave: (d: DevolucaoApurada) => string): Map<string, number> {
  const mapa = new Map<string, number>();
  for (const d of lista) mapa.set(chave(d), (mapa.get(chave(d)) ?? 0) + d.valor);
  return mapa;
}

/** Quantidade, valor e custo devolvidos de cada produto. */
export function devolvidoPorProduto(lista: DevolucaoApurada[]): Map<string, { quantidade: number; valor: number; custo: number }> {
  const mapa = new Map<string, { quantidade: number; valor: number; custo: number }>();
  for (const d of lista) {
    for (const i of d.itens) {
      const s = mapa.get(i.produtoId) ?? { quantidade: 0, valor: 0, custo: 0 };
      s.quantidade += i.quantidade;
      s.valor += i.valor;
      s.custo += i.custo;
      mapa.set(i.produtoId, s);
    }
  }
  return mapa;
}

/** Só o valor devolvido no período (atalho para quem mostra apenas o faturamento). */
export async function valorDevolvido(empresaId: string, createdAt: FiltroData | undefined, whereVenda?: Prisma.VendaWhereInput): Promise<number> {
  return totalDevolvido(await devolucoesDoPeriodo(empresaId, createdAt, whereVenda)).valor;
}

/**
 * Tira dos recebimentos a parte paga com vale-troca: o vale não é dinheiro que entrou, é crédito
 * de uma venda anterior que já tinha entrado no caixa. O lançamento da venda guarda o valor cheio
 * porque o DRE precisa dele (lá a devolução já aparece nas deduções).
 */
export async function descontarValesRecebidos<
  T extends { tipo: string; categoria: string; vendaId: string | null; createdAt: Date; valor: unknown },
>(empresaId: string, lancamentos: T[]): Promise<T[]> {
  const deVenda = (l: T) => l.tipo === 'RECEITA' && l.categoria === 'vendas' && Boolean(l.vendaId);
  let de = Infinity;
  let ate = -Infinity;
  for (const l of lancamentos) {
    if (!deVenda(l)) continue;
    de = Math.min(de, l.createdAt.getTime());
    ate = Math.max(ate, l.createdAt.getTime());
  }
  if (de === Infinity) return lancamentos;
  // A venda e o lançamento dela nascem juntos; um dia de folga cobre qualquer diferença de relógio.
  const pagos = await prisma.vendaPagamento.findMany({
    where: {
      empresaId, forma: 'OUTRO', referencia: { startsWith: 'VT-', mode: 'insensitive' },
      venda: { createdAt: { gte: new Date(de - 86_400_000), lte: new Date(ate + 86_400_000) } },
    },
    select: { vendaId: true, valor: true },
  });
  if (!pagos.length) return lancamentos;
  const vales = new Map<string, number>();
  for (const p of pagos) vales.set(p.vendaId, (vales.get(p.vendaId) ?? 0) + Number(p.valor));
  return lancamentos.map((l) => {
    const vale = deVenda(l) ? vales.get(l.vendaId!) : undefined;
    return vale ? { ...l, valor: Math.max(0, Math.round((Number(l.valor) - vale) * 100) / 100) } : l;
  });
}
