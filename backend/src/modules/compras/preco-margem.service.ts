/**
 * Fase 3 (IA de compras) — preço novo quando o custo sobe.
 *
 * Depois de uma entrada, lista os produtos (e os kits que usam o produto) cujo custo subiu e o
 * preço que mantém a mesma margem de antes. É conta fixa, sem IA. Nenhum preço muda sozinho:
 * só o que a pessoa marcar, e só se o preço ainda for o que ela viu na tela.
 *
 * O antes e o depois do custo vêm do histórico que o recebimento já grava (origem COMPRA).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarHistoricoPrecos } from '../produtos/produto-campos.js';
import { numeroExibido } from './compra.service.js';

const margem = (preco: number, custo: number) => Math.round(((preco - custo) / preco) * 10_000) / 100;

/** Preço que mantém a margem, arredondado para cima no centavo. null = antes já não havia margem para manter. */
export function precoParaManterMargem(preco: number, custoAntes: number, custoAgora: number): number | null {
  if (!(preco > 0) || !(custoAntes > 0) || preco <= custoAntes || !(custoAgora > custoAntes)) return null;
  return Math.ceil((preco * custoAgora * 100) / custoAntes - 1e-6) / 100;
}

export interface PrecoSugerido {
  produtoId: string; nome: string; kit: boolean; filialId: string | null; filial: string | null;
  custoAntes: number; custoAgora: number; preco: number; margemAntes: number; margemAgora: number; precoSugerido: number | null;
}

/** `limiteFilial`: usuário preso a uma filial não vê o preço próprio das outras. */
export async function precosParaRever(empresaId: string, compraId: string, limiteFilial: string | null): Promise<PrecoSugerido[]> {
  const itens = await prisma.compraItem.findMany({ where: { compraId, compra: { empresaId } }, select: { produtoId: true }, distinct: ['produtoId'] });
  const comprados = itens.map((i) => i.produtoId);
  if (!comprados.length) return [];
  const kits = await prisma.produto.findMany({ where: { empresaId, tipoProduto: { codigo: 'KIT' }, composicaoComoKit: { some: { ingredienteProdutoId: { in: comprados } } } }, select: { id: true } });
  const historico = await prisma.produtoPrecoHistorico.findMany({
    where: { empresaId, produtoId: { in: [...comprados, ...kits.map((k) => k.id)] }, campo: 'CUSTO', origem: 'COMPRA', justificativa: { in: [`Recebimento da compra ${compraId}`, `Componente atualizado no recebimento da compra ${compraId}`] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { produtoId: true, valorAnterior: true, createdAt: true },
  });
  if (!historico.length) return [];
  const ids = [...new Set(historico.map((h) => h.produtoId))];
  const [produtos, porFilial, mudancas] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId, id: { in: ids }, status: 'ATIVO' }, select: { id: true, nome: true, custo: true, precoVenda: true, tipoProduto: { select: { codigo: true } } } }),
    prisma.produtoFilial.findMany({ where: { empresaId, produtoId: { in: ids }, ativo: true, precoVenda: { not: null }, ...(limiteFilial ? { filialId: limiteFilial } : {}) }, select: { produtoId: true, filialId: true, precoVenda: true, filial: { select: { nome: true } } } }),
    prisma.produtoPrecoHistorico.findMany({ where: { empresaId, produtoId: { in: ids }, campo: { in: ['PRECO_VENDA', 'PRECO_FILIAL'] }, createdAt: { gte: historico[0].createdAt } }, select: { produtoId: true, filialId: true, campo: true, createdAt: true } }),
  ]);
  const linhas: PrecoSugerido[] = [];
  for (const p of produtos) {
    // Ingrediente e material de uso não têm preço de prateleira para rever; o kit que os usa, sim.
    if (['INSUMO', 'MATERIA_PRIMA', 'USO_INTERNO'].includes(p.tipoProduto?.codigo ?? '')) continue;
    const alvos = [
      { filialId: null as string | null, filial: null as string | null, preco: Number(p.precoVenda) },
      ...porFilial.filter((f) => f.produtoId === p.id).map((f) => ({ filialId: f.filialId as string | null, filial: f.filial.nome as string | null, preco: Number(f.precoVenda) })),
    ];
    for (const a of alvos) {
      // Preço mexido depois da entrada já foi revisto: só conta o aumento de custo que veio depois dele.
      const ultima = mudancas
        .filter((m) => m.produtoId === p.id && (a.filialId ? m.campo === 'PRECO_FILIAL' && m.filialId === a.filialId : m.campo === 'PRECO_VENDA'))
        .reduce((t, m) => Math.max(t, m.createdAt.getTime()), 0);
      const base = historico.find((h) => h.produtoId === p.id && h.createdAt.getTime() > ultima);
      const custoAntes = Number(base?.valorAnterior ?? 0);
      const custoAgora = Number(p.custo);
      if (!(custoAntes > 0) || !(a.preco > 0) || custoAgora <= custoAntes) continue;
      const precoSugerido = precoParaManterMargem(a.preco, custoAntes, custoAgora);
      if (precoSugerido != null && precoSugerido <= a.preco) continue;
      linhas.push({
        produtoId: p.id, nome: p.nome, kit: p.tipoProduto?.codigo === 'KIT', filialId: a.filialId, filial: a.filial, custoAntes, custoAgora, preco: a.preco,
        margemAntes: margem(a.preco, custoAntes), margemAgora: margem(a.preco, custoAgora), precoSugerido,
      });
    }
  }
  return linhas.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || (a.filial ?? '').localeCompare(b.filial ?? '', 'pt-BR'));
}

export interface PrecoAceito { produtoId: string; filialId?: string | null; precoAtual: number; precoNovo: number }

/** Grava só os preços aceitos, todos ou nenhum. */
export async function aplicarPrecos(p: { empresaId: string; usuarioId: string; compraId: string; limiteFilial: string | null; itens: PrecoAceito[] }) {
  const compra = await prisma.compra.findFirst({ where: { id: p.compraId, empresaId: p.empresaId }, select: { numero: true } });
  if (!compra) throw NaoEncontrado('Compra não encontrada nesta empresa.');
  const chave = (i: { produtoId: string; filialId?: string | null }) => `${i.produtoId}:${i.filialId ?? ''}`;
  if (new Set(p.itens.map(chave)).size !== p.itens.length) throw new ErroDeNegocio('Cada preço aparece uma vez.', 400);
  const sugeridos = new Map((await precosParaRever(p.empresaId, p.compraId, p.limiteFilial)).map((s) => [chave(s), s]));
  const justificativa = `Preço revisto na entrada da compra ${numeroExibido(compra.numero) ?? p.compraId}: o custo subiu.`;
  return prisma.$transaction(async (tx) => {
    const feitos: Array<{ produtoId: string; nome: string; filialId: string | null; de: number; para: number }> = [];
    for (const i of [...p.itens].sort((a, b) => chave(a).localeCompare(chave(b)))) {
      const s = sugeridos.get(chave(i));
      if (!s) throw Conflito('Um dos preços já foi revisto ou não faz parte desta entrada. Abra a lista de novo.');
      const [atual] = await tx.$queryRaw<Array<{ custo: Prisma.Decimal; precoVenda: Prisma.Decimal; precoPromocional: Prisma.Decimal | null }>>`
        SELECT "custo", "precoVenda", "precoPromocional" FROM "Produto" WHERE "id" = ${i.produtoId} AND "empresaId" = ${p.empresaId} FOR UPDATE`;
      const doLocal = i.filialId ? await tx.produtoFilial.findFirst({ where: { empresaId: p.empresaId, produtoId: i.produtoId, filialId: i.filialId }, select: { id: true, precoVenda: true } }) : null;
      const antes = Number(i.filialId ? doLocal?.precoVenda ?? NaN : atual?.precoVenda ?? NaN);
      if (antes !== i.precoAtual) throw Conflito(`O preço de ${s.nome} mudou enquanto a lista estava aberta. Abra a lista de novo.`);
      const novo = Math.round(i.precoNovo * 100) / 100;
      if (novo <= Number(atual.custo)) throw new ErroDeNegocio(`O preço de ${s.nome} ficaria igual ou abaixo do custo.`, 422);
      if (novo < antes) throw new ErroDeNegocio(`O preço novo de ${s.nome} é menor que o atual. Para baixar preço, use a ficha do produto.`, 422);
      if (novo === antes) continue;
      if (doLocal) {
        await tx.produtoFilial.update({ where: { id: doLocal.id }, data: { precoVenda: novo } });
        await tx.produtoPrecoHistorico.create({ data: { empresaId: p.empresaId, produtoId: i.produtoId, filialId: i.filialId, campo: 'PRECO_FILIAL', valorAnterior: antes, valorNovo: novo, usuarioId: p.usuarioId, justificativa } });
      } else {
        await tx.produto.update({ where: { id: i.produtoId }, data: { precoVenda: novo, margem: margem(novo, Number(atual.custo)), updatedAt: new Date() } });
        await registrarHistoricoPrecos(tx, { empresaId: p.empresaId, produtoId: i.produtoId, usuarioId: p.usuarioId, anterior: { precoVenda: atual.precoVenda }, novo: { precoVenda: novo }, justificativa });
      }
      feitos.push({ produtoId: i.produtoId, nome: s.nome, filialId: i.filialId ?? null, de: antes, para: novo });
    }
    return feitos;
  });
}
