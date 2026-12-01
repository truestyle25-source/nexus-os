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
): Promise<{ membro: boolean; promocoes: PromocaoClubePdv[] }> {
  let membro = false;
  if (p.clienteId) {
    const [m, clube] = await Promise.all([
      tx.membroClube.findFirst({ where: { empresaId: p.empresaId, clienteId: p.clienteId, status: 'ATIVO' }, select: { id: true } }),
      tx.clubeConfig.findUnique({ where: { empresaId: p.empresaId }, select: { ativo: true } }),
    ]);
    membro = !!m && !!clube?.ativo;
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
