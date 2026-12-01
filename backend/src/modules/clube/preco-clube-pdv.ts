/**
 * Plano 5a — preço do NEXUS CLUB no caixa (PDV e POST /vendas).
 *
 * Usa a MESMA regra da vitrine (`precoComPromocao`, preco-clube.ts): promoções PUBLICADAS e
 * vigentes que valem para a filial; as "só membros" contam só para membro ATIVO de um clube
 * ativo; vence o menor preço. Aqui ficam só a busca no banco e a divisão pelo limite por compra.
 */
import type { Prisma } from '@prisma/client';
import { precoComPromocao, type PromocaoParaPreco } from './preco-clube.js';

export interface PromocaoClubePdv extends PromocaoParaPreco {
  produtoId: string;
  limitePorCliente: number | null;
}

type Tx = Prisma.TransactionClient;

/** Promoções que podem valer agora nesta filial para estes produtos, e se o cliente é membro ativo. */
export async function carregarPromocoesClube(
  tx: Tx,
  p: { empresaId: string; filialId: string; clienteId?: string | null; produtoIds?: string[]; agora: Date },
): Promise<{ membro: boolean; promocoes: PromocaoClubePdv[]; beneficio: BeneficioClube | null }> {
  let membro = false;
  let beneficio: BeneficioClube | null = null;
  if (p.clienteId) {
    const [m, clube] = await Promise.all([
      tx.membroClube.findFirst({ where: { empresaId: p.empresaId, clienteId: p.clienteId, status: 'ATIVO' }, select: { id: true } }),
      tx.clubeConfig.findUnique({ where: { empresaId: p.empresaId }, select: { ativo: true, beneficioPercentual: true, limiteBeneficio: true } }),
    ]);
    membro = !!m && !!clube?.ativo;
    const pct = Number(clube?.beneficioPercentual ?? 0);
    if (membro && pct > 0) beneficio = { percentual: pct, limite: clube?.limiteBeneficio == null ? null : Number(clube.limiteBeneficio) || null };
  }
  const lista = await tx.promocao.findMany({
    where: {
      empresaId: p.empresaId, status: 'PUBLICADA', inicio: { lte: p.agora }, fim: { gt: p.agora },
      ...(p.produtoIds ? { produtoId: { in: p.produtoIds } } : {}),
      ...(membro ? {} : { tipo: 'TODOS' as const }),
      OR: [{ todasFiliais: true }, { filiais: { some: { filialId: p.filialId } } }],
    },
    select: { id: true, produtoId: true, tipo: true, status: true, precoPromocional: true, inicio: true, fim: true, todasFiliais: true, limitePorCliente: true, filiais: { select: { filialId: true } } },
    take: 500,
  });
  return {
    membro,
    beneficio,
    promocoes: lista.map((x) => ({
      id: x.id, produtoId: x.produtoId, tipo: x.tipo, status: x.status, precoPromocional: Number(x.precoPromocional),
      inicio: x.inicio, fim: x.fim, todasFiliais: x.todasFiliais, filiais: x.filiais.map((f) => f.filialId), limitePorCliente: x.limitePorCliente,
    })),
  };
}

const arred2 = (v: number) => Math.round(v * 100) / 100;

export interface ParteDoItem { quantidade: number; preco: number; promocaoId: string | null }

/**
 * Divide uma linha do carrinho entre o preço do Clube (até o limite por compra, contado no
 * produto inteiro da venda) e o preço normal. `usadoPorProduto` acumula entre as linhas.
 * Sem promoção do Clube melhor que `precoSemClube`, devolve a linha inteira no preço normal.
 */
export function dividirLinhaPeloClube(
  linha: { produtoId: string; quantidade: number; precoBase: number; precoSemClube: number },
  promocoes: PromocaoClubePdv[],
  ctx: { filialId: string; membro: boolean; agora: Date },
  usadoPorProduto: Map<string, number>,
): ParteDoItem[] {
  const doProduto = promocoes.filter((x) => x.produtoId === linha.produtoId);
  const { preco, promocao } = precoComPromocao(linha.precoBase, doProduto, ctx);
  const precoClube = arred2(preco);
  if (!promocao || !(precoClube < linha.precoSemClube)) return [{ quantidade: linha.quantidade, preco: linha.precoSemClube, promocaoId: null }];
  const limite = (promocao as PromocaoClubePdv).limitePorCliente;
  const usado = usadoPorProduto.get(linha.produtoId) ?? 0;
  const dentro = limite == null ? linha.quantidade : Math.max(0, Math.min(linha.quantidade, limite - usado));
  usadoPorProduto.set(linha.produtoId, usado + dentro);
  const partes: ParteDoItem[] = [];
  if (dentro > 0) partes.push({ quantidade: dentro, preco: precoClube, promocaoId: promocao.id });
  const resto = Math.round((linha.quantidade - dentro) * 1000) / 1000;
  if (resto > 0) partes.push({ quantidade: resto, preco: linha.precoSemClube, promocaoId: null });
  return partes;
}

/**
 * Fase 4 · 5b — desconto geral do membro (ClubeConfig.beneficioPercentual), por compra, até
 * `limite` reais. Vale sobre as linhas elegíveis: as sem promoção e, nas em promoção, só os
 * produtos marcados "soma com promoção" (Produto.clubeSomaPromocao).
 */
export interface BeneficioClube { percentual: number; limite: number | null }

export function valorBeneficioClube(somaElegivel: number, b: BeneficioClube | null): number {
  if (!b || !(b.percentual > 0) || !(somaElegivel > 0)) return 0;
  const bruto = arred2(somaElegivel * b.percentual / 100);
  return b.limite != null && b.limite > 0 ? Math.min(bruto, arred2(b.limite)) : bruto;
}

/** Divide o benefício entre as linhas elegíveis, proporcional ao total de cada uma (centavo a mais na última). */
export function distribuirBeneficio(totais: number[], valor: number): number[] {
  const soma = totais.reduce((a, b) => a + b, 0);
  if (!(valor > 0) || !(soma > 0)) return totais.map(() => 0);
  const partes = totais.map((t) => Math.floor((t / soma) * valor * 100) / 100);
  let resto = arred2(valor - partes.reduce((a, b) => a + b, 0));
  for (let i = totais.length - 1; i >= 0 && resto > 0; i--) {
    const cabe = arred2(totais[i] - partes[i]);
    const add = Math.min(cabe, resto);
    partes[i] = arred2(partes[i] + add);
    resto = arred2(resto - add);
  }
  return partes;
}
