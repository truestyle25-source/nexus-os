/**
 * Fase 3 (IA de compras) — preço novo quando o custo sobe.
 *
 * Depois de uma entrada, lista os produtos (e o que é feito com eles) cujo custo subiu e o preço que
 * mantém a mesma margem de antes. É conta fixa, sem IA. Nenhum preço muda sozinho:
 * só o que a pessoa marcar, e só se o preço ainda for o que ela viu na tela.
 *
 * O antes e o depois do custo vêm do histórico que o recebimento já grava (origem COMPRA). O produto
 * feito em fornada (pão, bolo) só muda de custo ao produzir; aqui ele aparece com o custo da próxima
 * fornada: a receita pelos ingredientes de agora. O custo do cadastro não é tocado.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { TIPOS_FORNADA } from '../produtos/kit.service.js';
import { registrarHistoricoPrecos } from '../produtos/produto-campos.js';
import { numeroExibido } from './compra.service.js';

const margem = (preco: number, custo: number) => Math.round(((preco - custo) / preco) * 10_000) / 100;

/** Preço que mantém a margem, arredondado para cima no centavo. null = antes já não havia margem para manter. */
export function precoParaManterMargem(preco: number, custoAntes: number, custoAgora: number): number | null {
  if (!(preco > 0) || !(custoAntes > 0) || preco <= custoAntes || !(custoAgora > custoAntes)) return null;
  return Math.ceil((preco * custoAgora * 100) / custoAntes - 1e-6) / 100;
}

export interface PrecoSugerido {
  produtoId: string; nome: string; kit: boolean; /** Feito em fornada: o custo é o da próxima. */ fornada: boolean; filialId: string | null; filial: string | null;
  custoAntes: number; custoAgora: number; preco: number; margemAntes: number; margemAgora: number; precoSugerido: number | null;
}

/** `limiteFilial`: usuário preso a uma filial não vê o preço próprio das outras. */
export async function precosParaRever(empresaId: string, compraId: string, limiteFilial: string | null): Promise<PrecoSugerido[]> {
  const itens = await prisma.compraItem.findMany({ where: { compraId, compra: { empresaId } }, select: { produtoId: true }, distinct: ['produtoId'] });
  const comprados = itens.map((i) => i.produtoId);
  if (!comprados.length) return [];
  const receita = { id: true, rendimentoReceita: true, tipoProduto: { select: { codigo: true } }, composicaoComoKit: { select: { ingredienteProdutoId: true, quantidadePorKit: true, ingredienteProduto: { select: { custo: true } } } } } as const;
  const usa = (ids: string[]) => ({ composicaoComoKit: { some: { ingredienteProdutoId: { in: ids } } } });
  const fornadas = await prisma.produto.findMany({ where: { empresaId, status: 'ATIVO', ehKit: true, id: { notIn: comprados }, tipoProduto: { codigo: { in: TIPOS_FORNADA } }, ...usa(comprados) }, select: receita });
  const kits = await prisma.produto.findMany({ where: { empresaId, tipoProduto: { codigo: 'KIT' }, ...usa([...comprados, ...fornadas.map((f) => f.id)]) }, select: receita });
  const historico = await prisma.produtoPrecoHistorico.findMany({
    where: { empresaId, produtoId: { in: [...comprados, ...kits.map((k) => k.id)] }, campo: 'CUSTO', origem: 'COMPRA', justificativa: { in: [`Recebimento da compra ${compraId}`, `Componente atualizado no recebimento da compra ${compraId}`] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { produtoId: true, valorAnterior: true, createdAt: true },
  });
  if (!historico.length) return [];
  const ids = [...new Set([...historico.map((h) => h.produtoId), ...fornadas.map((f) => f.id), ...kits.map((k) => k.id)])];
  const [produtos, porFilial, mudancas] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId, id: { in: ids }, status: 'ATIVO' }, select: { id: true, nome: true, custo: true, precoVenda: true, tipoProduto: { select: { codigo: true } } } }),
    prisma.produtoFilial.findMany({ where: { empresaId, produtoId: { in: ids }, ativo: true, precoVenda: { not: null }, ...(limiteFilial ? { filialId: limiteFilial } : {}) }, select: { produtoId: true, filialId: true, precoVenda: true, filial: { select: { nome: true } } } }),
    prisma.produtoPrecoHistorico.findMany({ where: { empresaId, produtoId: { in: ids }, campo: { in: ['PRECO_VENDA', 'PRECO_FILIAL'] }, createdAt: { gte: historico[0].createdAt } }, select: { produtoId: true, filialId: true, campo: true, createdAt: true } }),
  ]);
  const receitas = new Map([...fornadas, ...kits].map((x) => [x.id, x]));
  const daFornada = new Set(fornadas.map((f) => f.id));
  const antesDaCompra = (id: string, desde: number) => { const h = historico.find((x) => x.produtoId === id && x.createdAt.getTime() > desde); return h ? Number(h.valorAnterior ?? 0) : null; };
  /** Custo da receita antes desta entrada (contando só o que subiu depois de `desde`) e agora. null = um ingrediente não tinha custo: não há margem para comparar. */
  const custoDaReceita = (id: string, desde: number): { antes: number; agora: number } | null => {
    const x = receitas.get(id)!;
    let antes = 0; let agora = 0;
    for (const c of x.composicaoComoKit) {
      const doMeio = daFornada.has(c.ingredienteProdutoId) ? custoDaReceita(c.ingredienteProdutoId, desde) : undefined;
      if (doMeio === null) return null;
      const novo = doMeio?.agora ?? Number(c.ingredienteProduto.custo);
      const velho = doMeio?.antes ?? antesDaCompra(c.ingredienteProdutoId, desde) ?? novo;
      if (velho <= 0 && novo > 0) return null;
      antes += velho * Number(c.quantidadePorKit); agora += novo * Number(c.quantidadePorKit);
    }
    // As mesmas casas que a produção e o kit gravam.
    const casas = daFornada.has(id) && Number(x.rendimentoReceita ?? 1) === 1 ? 100 : 1e4;
    const arred = (n: number) => Math.round((n + Number.EPSILON) * casas) / casas;
    return { antes: arred(antes), agora: arred(agora) };
  };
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
      const custo = receitas.has(p.id) ? custoDaReceita(p.id, ultima) : { antes: antesDaCompra(p.id, ultima) ?? 0, agora: Number(p.custo) };
      const custoAntes = custo?.antes ?? 0;
      const custoAgora = custo?.agora ?? 0;
      if (!(custoAntes > 0) || !(a.preco > 0) || custoAgora <= custoAntes) continue;
      const precoSugerido = precoParaManterMargem(a.preco, custoAntes, custoAgora);
      if (precoSugerido != null && precoSugerido <= a.preco) continue;
      linhas.push({
        produtoId: p.id, nome: p.nome, kit: p.tipoProduto?.codigo === 'KIT', fornada: daFornada.has(p.id), filialId: a.filialId, filial: a.filial, custoAntes, custoAgora, preco: a.preco,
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
      if (novo <= Math.max(Number(atual.custo), s.custoAgora)) throw new ErroDeNegocio(`O preço de ${s.nome} ficaria igual ou abaixo do custo.`, 422);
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
