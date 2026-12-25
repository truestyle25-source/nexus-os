/**
 * Reposição: o cálculo ÚNICO de "quanto vende por dia, quanto dura e quanto comprar" (plano da IA, Fase 1).
 *
 * Com o parâmetro `estoque.reposicaoInteligente` ligado, Compras (/compras/sugestao e o aviso da tela),
 * Moda (reposição da grade) e as ferramentas da IA leem daqui — por isso mostram o mesmo número. Desligado
 * (padrão), cada tela continua com a conta que já tinha.
 *
 * REGRAS
 *  - Demanda = VENDA + SAIDA + CONSUMO_INSUMO − DEVOLUCAO, lida das MOVIMENTAÇÕES: a venda de um kit já é
 *    gravada nos ingredientes, então o que se repõe é o ingrediente. PERDA, AVARIA e DESCARTE ficam à parte.
 *  - Média por dia = demanda ÷ dias de venda, contados desde a primeira movimentação do produto na filial
 *    (no máximo o período pedido), sem os dias inteiros em que ele esteve zerado.
 *  - Comprar = média × cobertura + reserva − saldo − a caminho, arredondado para cima. A cobertura nunca é
 *    menor que o prazo informado do fornecedor: o estoque precisa durar pelo menos até a entrega.
 *  - A caminho = saldo dos pedidos de compra já aprovados/enviados + transferências ainda não recebidas.
 *  - Sem venda no período, nada é sugerido. Kit e fabricação própria não se compram.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { parametroBooleano } from '../parametros/parametros.service.js';

export const CHAVE_REPOSICAO = 'estoque.reposicaoInteligente';
export const reposicaoLigada = (empresaId: string) => parametroBooleano(empresaId, CHAVE_REPOSICAO);

const DIA = 86400_000;
const DEMANDA = ['VENDA', 'SAIDA', 'CONSUMO_INSUMO'];
const PERDAS = ['PERDA', 'AVARIA', 'DESCARTE'];
/** Com menos dias de venda que isto, a média ainda é um palpite: a tela mostra "poucos dados". */
export const DIAS_PARA_CONFIAR = 7;
/** Prazo usado quando nem o vínculo do produto nem o fornecedor informam um. */
export const PRAZO_PADRAO_DIAS = 7;
/**
 * Pedido vencido há mais que isto deixa de contar como "a caminho". Sem o limite, um pedido esquecido em
 * aberto (ex.: a mercadoria entrou pelo XML, que cria outra compra) esconderia a falta para sempre.
 */
const DIAS_DE_ATRASO_ACEITOS = 30;

const N = (v: unknown) => Number(v ?? 0);
const arred3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

export interface EntradaCalculo {
  demanda: number;
  /** Dias desde a primeira movimentação, já limitados ao período. */
  diasHistorico: number;
  diasSemEstoque: number;
}

/** Média diária de uma filial. Devolução maior que a venda do período não vira demanda negativa. */
export function mediaPorDia(e: EntradaCalculo): { media: number; diasDeVenda: number } {
  const historico = Math.max(1, e.diasHistorico);
  const diasDeVenda = Math.max(1, historico - Math.max(0, e.diasSemEstoque));
  return { media: Math.max(0, e.demanda) / diasDeVenda, diasDeVenda };
}

/** Dias que um saldo dura, em dias inteiros (null = não vende; saldo zerado ou negativo = 0). */
export const diasQueDura = (saldo: number, media: number) => (media > 0 ? Math.floor(arred3(Math.max(0, saldo) / media)) : null);

/** Quanto repor. O saldo negativo entra na conta: o que falta também precisa ser reposto. */
export function quantoRepor(p: { media: number; coberturaDias: number; reserva: number; saldo: number; aCaminho: number }) {
  if (p.media <= 0) return 0;
  // arred3 antes do ceil: 0,1 × 30 em ponto flutuante passa de 3 e viraria 4.
  return Math.max(0, Math.ceil(arred3(p.media * p.coberturaDias + p.reserva - p.saldo - p.aCaminho)));
}

export interface ItemReposicao {
  produtoId: string; nome: string; sku: string | null; unidade: string; custo: number;
  fornecedorId: string | null; fornecedor: string | null; prazoEntregaDias: number; prazoInformado: boolean;
  /** Vendido/consumido no período, já sem cancelamentos e devoluções. */
  demanda: number;
  perdas: number;
  mediaDia: number; diasDeVenda: number; diasSemEstoque: number; poucosDados: boolean;
  saldo: number; aCaminho: number; reserva: number;
  diasDeEstoque: number | null;
  /** Dias de estoque somando o que está a caminho. */
  diasComPedidos: number | null;
  /** O que o cálculo manda repor; em `acao` diz se é comprar ou produzir. */
  repor: number;
  acao: 'COMPRAR' | 'PRODUZIR' | null;
}

type LinhaMov = { filialId: string; produtoId: string; demanda: number; perdas: number; diasHistorico: number; diasSemEstoque: number };

/**
 * Resumo das movimentações por filial e produto. "Dia sem estoque" é cada dia INTEIRO entre o saldo chegar a
 * zero e o próximo movimento; se o próximo movimento já é uma venda, havia produto na prateleira (saldo
 * desatualizado) e o intervalo não conta.
 */
async function resumoDasMovimentacoes(empresaId: string, p: { desde: Date; agora: Date; dias: number; filialId?: string | null; produtoIds?: string[] }) {
  const agora = Prisma.sql`${p.agora.getTime() / 1000}::float8`;
  const vende = Prisma.sql`(${Prisma.join(DEMANDA)})`;
  return prisma.$queryRaw<LinhaMov[]>(Prisma.sql`
    WITH m AS (
      SELECT "filialId", "produtoId", "tipo"::text AS tipo, "quantidade", "saldoAnterior", "saldoPosterior",
        EXTRACT(EPOCH FROM "createdAt")::float8 AS t,
        EXTRACT(EPOCH FROM LEAD("createdAt") OVER w)::float8 AS prox_t, LEAD("tipo"::text) OVER w AS prox_tipo, ROW_NUMBER() OVER w AS rn
      FROM "EstoqueMovimentacao"
      WHERE "empresaId" = ${empresaId} AND "createdAt" >= ${p.desde} AND "createdAt" <= ${p.agora}
        ${p.filialId ? Prisma.sql`AND "filialId" = ${p.filialId}` : Prisma.empty}
        ${p.produtoIds ? Prisma.sql`AND "produtoId" = ANY(${p.produtoIds}::text[])` : Prisma.empty}
      WINDOW w AS (PARTITION BY "filialId", "produtoId" ORDER BY "createdAt", "id")
    ), g AS (
      SELECT "filialId", "produtoId", MIN(t) AS primeira,
        SUM(CASE WHEN tipo = 'DEVOLUCAO' THEN -ABS("quantidade") WHEN tipo IN ${vende} THEN ABS("quantidade") ELSE 0 END)::float8 AS demanda,
        COALESCE(SUM(ABS("quantidade")) FILTER (WHERE tipo IN (${Prisma.join(PERDAS)})), 0)::float8 AS perdas,
        COALESCE(SUM(FLOOR((COALESCE(prox_t, ${agora}) - t) / 86400)) FILTER (WHERE "saldoPosterior" <= 0 AND (prox_tipo IS NULL OR prox_tipo NOT IN ${vende})), 0)::float8 AS zerado,
        COALESCE(MAX(FLOOR((t - ${p.desde.getTime() / 1000}::float8) / 86400)) FILTER (WHERE rn = 1 AND "saldoAnterior" <= 0 AND tipo NOT IN ${vende}), 0)::float8 AS zerado_antes
      FROM m GROUP BY 1, 2
    )
    SELECT g."filialId", g."produtoId", g.demanda, g.perdas,
      CASE WHEN antigo.existe THEN ${p.dias}::float8 ELSE LEAST(${p.dias}::float8, GREATEST(1, CEIL((${agora} - g.primeira) / 86400))) END::float8 AS "diasHistorico",
      -- Antes da primeira movimentação o produto novo nem existia: só o antigo podia estar zerado ali.
      (g.zerado + CASE WHEN antigo.existe THEN g.zerado_antes ELSE 0 END)::float8 AS "diasSemEstoque"
    FROM g CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT 1 FROM "EstoqueMovimentacao" a WHERE a."empresaId" = ${empresaId} AND a."produtoId" = g."produtoId" AND a."filialId" = g."filialId" AND a."createdAt" < ${p.desde}) AS existe
    ) antigo
    WHERE g.demanda > 0`);
}

const chave = (filialId: string, produtoId: string) => `${filialId}|${produtoId}`;

/** Quanto já foi pedido (compra aprovada/enviada) ou transferido e ainda não entrou, por filial e produto. */
async function quantidadesACaminho(empresaId: string, p: { agora: Date; filialId?: string | null; produtoIds: string[] }) {
  const limite = new Date(p.agora.getTime() - DIAS_DE_ATRASO_ACEITOS * DIA);
  const [compras, transferencias] = await Promise.all([
    prisma.$queryRaw<Array<{ filialId: string; produtoId: string; q: number }>>(Prisma.sql`
      SELECT c."filialId", i."produtoId",
        SUM(GREATEST(0, i."quantidade" - i."quantidadeRecebida") * COALESCE(i."quantidadeBase" / NULLIF(i."quantidade", 0), i."fatorAplicado", 1))::float8 AS q
      FROM "CompraItem" i JOIN "Compra" c ON c."id" = i."compraId"
      WHERE c."empresaId" = ${empresaId} AND c."status"::text IN ('APROVADA', 'ENVIADA', 'PEDIDO', 'PARCIAL')
        AND COALESCE(c."previsaoEntrega", c."enviadoEm", c."dataCompra") >= ${limite}
        AND i."produtoId" = ANY(${p.produtoIds}::text[])
        ${p.filialId ? Prisma.sql`AND c."filialId" = ${p.filialId}` : Prisma.empty}
      GROUP BY 1, 2`),
    prisma.transferenciaEstoque.groupBy({
      by: ['filialDestinoId', 'produtoId'], _sum: { quantidade: true },
      where: { empresaId, status: 'ENVIADA', enviadoEm: { gte: limite }, produtoId: { in: p.produtoIds }, ...(p.filialId ? { filialDestinoId: p.filialId } : {}) },
    }),
  ]);
  const m = new Map<string, number>();
  const soma = (f: string, prod: string, q: number) => m.set(chave(f, prod), (m.get(chave(f, prod)) ?? 0) + q);
  for (const c of compras) soma(c.filialId, c.produtoId, N(c.q));
  for (const t of transferencias) soma(t.filialDestinoId, t.produtoId, N(t._sum.quantidade));
  return m;
}

interface Parametros { dias: number; coberturaDias: number; filialId?: string | null; produtoIds?: string[]; agora?: Date }

/** Lê tudo uma vez e devolve um montador: por filial ou somando todas as filiais. */
async function lerReposicao(empresaId: string, p: Parametros) {
  const agora = p.agora ?? new Date();
  if (p.produtoIds && !p.produtoIds.length) return null;
  const movs = await resumoDasMovimentacoes(empresaId, { desde: new Date(agora.getTime() - p.dias * DIA), agora, dias: p.dias, filialId: p.filialId, produtoIds: p.produtoIds });
  if (!movs.length) return null;
  const porProduto = new Map<string, LinhaMov[]>();
  for (const m of movs) porProduto.set(m.produtoId, [...(porProduto.get(m.produtoId) ?? []), m]);
  const ids = [...porProduto.keys()];
  const naFilial = p.filialId ? { filialId: p.filialId } : {};
  const [produtos, estoques, porFilial, vinculos, aCaminho] = await Promise.all([
    prisma.produto.findMany({
      where: { empresaId, id: { in: ids } },
      select: {
        id: true, nome: true, sku: true, unidade: true, custo: true, status: true, controlaEstoque: true, permiteEstoqueNegativo: true, ehKit: true, gradePaiId: true, estoqueMinimo: true, estoqueSeguranca: true,
        fornecedorId: true, fornecedor: { select: { nome: true, nomeFantasia: true, prazoEntregaDias: true } }, tipoProduto: { select: { codigo: true } },
      },
    }),
    prisma.estoque.findMany({ where: { empresaId, produtoId: { in: ids }, ...naFilial }, select: { filialId: true, produtoId: true, quantidade: true } }),
    prisma.produtoFilial.findMany({ where: { empresaId, produtoId: { in: ids }, ...naFilial }, select: { filialId: true, produtoId: true, estoqueMinimo: true, ativo: true } }),
    prisma.fornecedorProduto.findMany({ where: { empresaId, produtoId: { in: ids }, status: 'ATIVO', prazoEntregaDias: { not: null } }, select: { produtoId: true, fornecedorId: true, prazoEntregaDias: true } }),
    quantidadesACaminho(empresaId, { agora, filialId: p.filialId, produtoIds: ids }),
  ]);
  const prod = new Map(produtos.map((x) => [x.id, x]));
  const saldo = new Map(estoques.map((e) => [chave(e.filialId, e.produtoId), N(e.quantidade)]));
  const minimo = new Map(porFilial.filter((m) => m.estoqueMinimo != null).map((m) => [chave(m.filialId, m.produtoId), N(m.estoqueMinimo)]));
  const foraDaFilial = new Set(porFilial.filter((m) => !m.ativo).map((m) => chave(m.filialId, m.produtoId)));
  const prazo = new Map(vinculos.map((v) => [`${v.fornecedorId}|${v.produtoId}`, v.prazoEntregaDias]));

  /** Monta o item de um produto somando as filiais recebidas (uma ou todas). */
  const montar = (produtoId: string, linhas: LinhaMov[], filiais: string[]): ItemReposicao | null => {
    const pr = prod.get(produtoId);
    if (!pr) return null;
    // Produto que vende com saldo negativo não fica "sem estoque": o saldo zerado não impede a venda.
    const medias = linhas.map((x) => { const l = pr.permiteEstoqueNegativo ? { ...x, diasSemEstoque: 0 } : x; return { l, ...mediaPorDia(l) }; });
    const media = medias.reduce((s, m) => s + m.media, 0);
    // Os dias mostrados são os da filial que mais vende: é ela que manda na média.
    const principal = medias.reduce((a, b) => (b.media > a.media ? b : a));
    const saldoTotal = arred3(filiais.reduce((s, f) => s + (saldo.get(chave(f, produtoId)) ?? 0), 0));
    const pedido = arred3(filiais.reduce((s, f) => s + (aCaminho.get(chave(f, produtoId)) ?? 0), 0));
    // Variação de grade nasce com o mínimo padrão do cadastro (5) em cada tamanho e cor, sem ninguém ter
    // escolhido: nela só valem o mínimo da filial e o estoque de segurança.
    const minCadastro = pr.gradePaiId ? 0 : N(pr.estoqueMinimo);
    const comMinimoProprio = filiais.map((f) => minimo.get(chave(f, produtoId))).filter((x): x is number => x != null);
    const reserva = Math.max(N(pr.estoqueSeguranca), comMinimoProprio.length ? comMinimoProprio.reduce((a, b) => a + b, 0) : minCadastro);
    const acao = pr.status !== 'ATIVO' || !pr.controlaEstoque ? null : pr.ehKit || pr.tipoProduto?.codigo === 'FABRICADO' ? 'PRODUZIR' as const : 'COMPRAR' as const;
    const prazoCadastrado = (pr.fornecedorId ? prazo.get(`${pr.fornecedorId}|${produtoId}`) : null) ?? pr.fornecedor?.prazoEntregaDias ?? null;
    return {
      produtoId, nome: pr.nome, sku: pr.sku, unidade: pr.unidade, custo: N(pr.custo),
      fornecedorId: pr.fornecedorId, fornecedor: pr.fornecedor ? pr.fornecedor.nomeFantasia ?? pr.fornecedor.nome : null,
      prazoEntregaDias: prazoCadastrado ?? PRAZO_PADRAO_DIAS, prazoInformado: prazoCadastrado != null,
      demanda: arred3(linhas.reduce((s, l) => s + l.demanda, 0)), perdas: arred3(linhas.reduce((s, l) => s + l.perdas, 0)),
      mediaDia: arred3(media), diasDeVenda: principal.diasDeVenda, diasSemEstoque: principal.l.diasSemEstoque, poucosDados: principal.diasDeVenda < DIAS_PARA_CONFIAR,
      saldo: saldoTotal, aCaminho: pedido, reserva,
      diasDeEstoque: diasQueDura(saldoTotal, media), diasComPedidos: diasQueDura(saldoTotal + pedido, media),
      repor: acao ? quantoRepor({ media, coberturaDias: Math.max(p.coberturaDias, prazoCadastrado ?? 0), reserva, saldo: saldoTotal, aCaminho: pedido }) : 0,
      acao,
    };
  };
  // Todas as filiais que têm saldo do produto (inclusive as que não venderam) entram na soma da empresa.
  const filiais = new Map<string, Set<string>>();
  for (const x of [...estoques, ...movs]) filiais.set(x.produtoId, (filiais.get(x.produtoId) ?? new Set()).add(x.filialId));
  return { movs, porProduto, montar, filiais, foraDaFilial };
}

/** Reposição dos produtos que tiveram saída no período, na filial pedida ou somando todas. */
export async function calcularReposicao(empresaId: string, p: Parametros): Promise<ItemReposicao[]> {
  const r = await lerReposicao(empresaId, p);
  if (!r) return [];
  return [...r.porProduto].map(([id, linhas]) => r.montar(id, linhas, p.filialId ? [p.filialId] : [...r.filiais.get(id)!])).filter((x): x is ItemReposicao => !!x);
}

export interface AvisoReposicao {
  produtoId: string; nome: string; sku: string | null; unidade: string; filialId: string; filial: string;
  dias: number; prazoEntregaDias: number; prazoInformado: boolean; saldo: number; aCaminho: number; mediaDia: number; sugerido: number; poucosDados: boolean; fornecedor: string | null;
}

/**
 * Aviso ao abrir Compras: o que acaba ANTES de o fornecedor conseguir entregar, contando o que já está a
 * caminho. Sai um aviso por produto; se falta em mais de uma filial, vale a que acaba primeiro.
 */
export async function avisosDeReposicao(empresaId: string, p: { filialId?: string | null; dias?: number; coberturaDias?: number; agora?: Date }): Promise<AvisoReposicao[]> {
  const [r, filiais] = await Promise.all([
    lerReposicao(empresaId, { dias: p.dias ?? 30, coberturaDias: p.coberturaDias ?? 15, filialId: p.filialId, agora: p.agora }),
    prisma.filial.findMany({ where: { empresaId, status: 'ATIVO', ...(p.filialId ? { id: p.filialId } : {}) }, select: { id: true, nome: true } }),
  ]);
  if (!r) return [];
  const nome = new Map(filiais.map((f) => [f.id, f.nome]));
  const porProduto = new Map<string, AvisoReposicao>();
  for (const m of r.movs) {
    if (!nome.has(m.filialId) || r.foraDaFilial.has(chave(m.filialId, m.produtoId))) continue;
    const i = r.montar(m.produtoId, [m], [m.filialId]);
    if (!i || i.acao !== 'COMPRAR' || i.diasDeEstoque == null || i.diasComPedidos! >= i.prazoEntregaDias) continue;
    const a: AvisoReposicao = {
      produtoId: i.produtoId, nome: i.nome, sku: i.sku, unidade: i.unidade, filialId: m.filialId, filial: nome.get(m.filialId)!, dias: i.diasDeEstoque,
      prazoEntregaDias: i.prazoEntregaDias, prazoInformado: i.prazoInformado, saldo: i.saldo, aCaminho: i.aCaminho, mediaDia: i.mediaDia, sugerido: i.repor, poucosDados: i.poucosDados, fornecedor: i.fornecedor,
    };
    const atual = porProduto.get(i.produtoId);
    if (!atual || a.dias < atual.dias || (a.dias === atual.dias && a.mediaDia > atual.mediaDia)) porProduto.set(i.produtoId, a);
  }
  return [...porProduto.values()].sort((a, b) => a.dias - b.dias || b.mediaDia - a.mediaDia);
}
