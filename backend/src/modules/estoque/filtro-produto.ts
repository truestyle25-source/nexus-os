import { prisma } from '../../lib/prisma.js';
import { expandirGrupos, SEM_GRUPO } from '../rh/inventario.js';

/**
 * Filtro de produto por GRUPO (categoria de nível 0, com os subgrupos) e por
 * TIPO de produto (Mercadoria, Insumo…), usado nas abas Movimentações,
 * Transferências e Curva ABC.
 *
 * Devolve `null` quando não há filtro, e a lista de ids de produto da empresa
 * que passam quando há — a lista pode vir vazia, e aí a consulta não deve
 * trazer nada.
 */
export async function produtosDoFiltro(
  empresaId: string,
  f: { grupoId?: string | null; tipoProdutoId?: string | null },
): Promise<string[] | null> {
  if (!f.grupoId && !f.tipoProdutoId) return null;
  let categoriaIds: string[] | null = null;
  if (f.grupoId && f.grupoId !== SEM_GRUPO) {
    const categorias = await prisma.categoria.findMany({ where: { empresaId }, select: { id: true, nome: true, categoriaPaiId: true } });
    categoriaIds = [...expandirGrupos(categorias, [f.grupoId])];
  }
  const produtos = await prisma.produto.findMany({
    where: {
      empresaId,
      ...(f.grupoId === SEM_GRUPO ? { categoriaId: null } : categoriaIds ? { categoriaId: { in: categoriaIds } } : {}),
      ...(f.tipoProdutoId ? { tipoProdutoId: f.tipoProdutoId } : {}),
    },
    select: { id: true },
  });
  return produtos.map((p) => p.id);
}

/** Início do dia `de` e fim do dia `ate` (AAAA-MM-DD), no fuso do servidor. */
export function intervaloDeDatas(de?: string | null, ate?: string | null): { gte?: Date; lte?: Date } | undefined {
  const r: { gte?: Date; lte?: Date } = {};
  if (de) r.gte = new Date(`${de}T00:00:00`);
  if (ate) r.lte = new Date(`${ate}T23:59:59.999`);
  return r.gte || r.lte ? r : undefined;
}
