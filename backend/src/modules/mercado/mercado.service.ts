/**
 * Etapa C (mercados): validade e lote, etiquetas de gôndola, curva ABC, sugestão de
 * compra e balança.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { aplicarMovimento } from '../estoque/estoque.service.js';
import { calcularReposicao, reposicaoLigada, type ItemReposicao } from '../compras/reposicao.service.js';

const DIA = 86_400_000;
const arred3 = (n: number) => Math.round(n * 1000) / 1000;
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// ---------------------------------------------------------------------------
// Lote e validade
// ---------------------------------------------------------------------------

export interface LoteBase { id: string; validade: Date; quantidade: number; createdAt: Date }

/**
 * "Vence primeiro, sai primeiro": o estoque atual fica nos lotes que vencem por ÚLTIMO.
 * Devolve quanto de cada lote ainda está na prateleira.
 */
export function distribuirFefo<T extends LoteBase>(estoqueAtual: number, lotes: T[]): Array<T & { saldo: number }> {
  let resta = Math.max(0, estoqueAtual);
  const ordem = [...lotes].sort((a, b) => b.validade.getTime() - a.validade.getTime() || b.createdAt.getTime() - a.createdAt.getTime());
  const saldo = new Map<string, number>();
  for (const l of ordem) {
    const s = Math.min(l.quantidade, resta);
    saldo.set(l.id, arred3(s));
    resta = arred3(resta - s);
  }
  return lotes.map((l) => ({ ...l, saldo: saldo.get(l.id) ?? 0 }));
}

export async function registrarLote(p: {
  empresaId: string; usuarioId: string; filialId: string; produtoId: string; numero?: string | null;
  fabricacao?: Date | null; validade: Date; quantidade: number; origem?: string; compraId?: string | null; notaChave?: string | null;
}, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const produto = await db.produto.findFirst({ where: { id: p.produtoId, empresaId: p.empresaId }, select: { id: true } });
  if (!produto) throw NaoEncontrado('Produto não encontrado.');
  const filial = await db.filial.findFirst({ where: { id: p.filialId, empresaId: p.empresaId }, select: { id: true } });
  if (!filial) throw NaoEncontrado('Filial inválida.');
  if (!(p.quantidade > 0)) throw new ErroDeNegocio('Informe a quantidade do lote.', 400);
  return db.estoqueLote.create({
    data: {
      empresaId: p.empresaId, filialId: p.filialId, produtoId: p.produtoId, numero: p.numero?.slice(0, 40) || null,
      fabricacao: p.fabricacao ?? null, validade: p.validade, quantidade: arred3(p.quantidade), origem: p.origem ?? 'MANUAL',
      compraId: p.compraId ?? null, notaChave: p.notaChave ?? null, usuarioId: p.usuarioId,
    },
  });
}

/** Lotes ainda na prateleira, com dias para vencer. `dias` = só os que vencem até lá (vencidos incluídos). */
export async function painelValidade(empresaId: string, opcoes: { filialId?: string; dias?: number; agora?: Date } = {}) {
  const agora = opcoes.agora ?? new Date();
  const lotes = await prisma.estoqueLote.findMany({
    where: { empresaId, baixadoEm: null, ...(opcoes.filialId ? { filialId: opcoes.filialId } : {}) },
    select: { id: true, filialId: true, produtoId: true, numero: true, validade: true, quantidade: true, createdAt: true, origem: true },
  });
  if (!lotes.length) return { itens: [], resumo: { vencidos: 0, ate7: 0, ate30: 0, valorEmRisco: 0 } };
  const pares = [...new Map(lotes.map((l) => [`${l.filialId}:${l.produtoId}`, { filialId: l.filialId, produtoId: l.produtoId }])).values()];
  const [estoques, produtos, filiais] = await Promise.all([
    prisma.estoque.findMany({ where: { empresaId, OR: pares }, select: { filialId: true, produtoId: true, quantidade: true } }),
    prisma.produto.findMany({ where: { empresaId, id: { in: pares.map((p) => p.produtoId) } }, select: { id: true, nome: true, codigoBarras: true, custo: true, precoVenda: true } }),
    prisma.filial.findMany({ where: { empresaId }, select: { id: true, nome: true } }),
  ]);
  const est = new Map(estoques.map((e) => [`${e.filialId}:${e.produtoId}`, Number(e.quantidade)]));
  const prod = new Map(produtos.map((p) => [p.id, p]));
  const fil = new Map(filiais.map((f) => [f.id, f.nome]));
  const grupos = new Map<string, typeof lotes>();
  for (const l of lotes) {
    const k = `${l.filialId}:${l.produtoId}`;
    grupos.set(k, [...(grupos.get(k) ?? []), l]);
  }
  const itens: Array<Record<string, unknown> & { diasParaVencer: number; saldo: number; valorCusto: number }> = [];
  for (const [k, ls] of grupos) {
    for (const l of distribuirFefo(est.get(k) ?? 0, ls.map((x) => ({ ...x, quantidade: Number(x.quantidade) })))) {
      if (l.saldo <= 0) continue;
      const diasParaVencer = Math.floor((l.validade.getTime() - agora.getTime()) / DIA);
      if (opcoes.dias != null && diasParaVencer > opcoes.dias) continue;
      const p = prod.get(l.produtoId);
      itens.push({
        loteId: l.id, filialId: l.filialId, filial: fil.get(l.filialId) ?? '—', produtoId: l.produtoId, produto: p?.nome ?? '—', codigoBarras: p?.codigoBarras ?? null,
        numero: l.numero, validade: l.validade, origem: l.origem, saldo: l.saldo, diasParaVencer,
        valorCusto: arred2(l.saldo * Number(p?.custo ?? 0)), precoVenda: Number(p?.precoVenda ?? 0),
      });
    }
  }
  itens.sort((a, b) => a.diasParaVencer - b.diasParaVencer);
  return {
    itens,
    resumo: {
      vencidos: itens.filter((i) => i.diasParaVencer < 0).length,
      ate7: itens.filter((i) => i.diasParaVencer >= 0 && i.diasParaVencer <= 7).length,
      ate30: itens.filter((i) => i.diasParaVencer > 7 && i.diasParaVencer <= 30).length,
      valorEmRisco: arred2(itens.filter((i) => i.diasParaVencer <= 7).reduce((s, i) => s + i.valorCusto, 0)),
    },
  };
}

/** Retira um lote (vencido/estragado): baixa o saldo dele do estoque como DESCARTE e registra a perda. */
export async function descartarLote(p: { empresaId: string; usuarioId: string; loteId: string; motivo: string }) {
  return prisma.$transaction(async (tx) => {
    const lote = await tx.estoqueLote.findFirst({ where: { id: p.loteId, empresaId: p.empresaId, baixadoEm: null } });
    if (!lote) throw NaoEncontrado('Lote não encontrado ou já retirado.');
    const outros = await tx.estoqueLote.findMany({ where: { empresaId: p.empresaId, filialId: lote.filialId, produtoId: lote.produtoId, baixadoEm: null }, select: { id: true, validade: true, quantidade: true, createdAt: true } });
    const est = await tx.estoque.findFirst({ where: { filialId: lote.filialId, produtoId: lote.produtoId }, select: { quantidade: true } });
    const saldo = distribuirFefo(Number(est?.quantidade ?? 0), outros.map((o) => ({ ...o, quantidade: Number(o.quantidade) }))).find((o) => o.id === lote.id)?.saldo ?? 0;
    if (saldo > 0) {
      await aplicarMovimento(tx, {
        empresaId: p.empresaId, filialId: lote.filialId, produtoId: lote.produtoId, usuarioId: p.usuarioId, tipo: 'DESCARTE', quantidade: saldo,
        motivo: `Lote ${lote.numero ?? 's/ número'} (validade ${lote.validade.toISOString().slice(0, 10)}): ${p.motivo}`.slice(0, 300), origem: 'MANUAL',
      });
    }
    await tx.estoqueLote.update({ where: { id: lote.id }, data: { baixadoEm: new Date(), baixaMotivo: p.motivo.slice(0, 200) } });
    return { descartado: saldo };
  });
}

// ---------------------------------------------------------------------------
// Etiquetas de gôndola: o que mudou de preço
// ---------------------------------------------------------------------------

export async function etiquetasAlteradas(empresaId: string, desde: Date, filialId?: string) {
  const hist = await prisma.produtoPrecoHistorico.findMany({
    where: { empresaId, createdAt: { gte: desde }, campo: { in: ['PRECO_VENDA', 'PRECO_FILIAL'] }, ...(filialId ? { OR: [{ filialId }, { filialId: null }] } : {}) },
    select: { produtoId: true, valorAnterior: true, createdAt: true }, orderBy: { createdAt: 'asc' },
  });
  const agora = new Date();
  const promos = await prisma.produto.findMany({
    where: { empresaId, precoPromocional: { not: null }, promocaoInicio: { gte: desde, lte: agora } },
    select: { id: true },
  });
  const ids = [...new Set([...hist.map((h) => h.produtoId), ...promos.map((p) => p.id)])];
  if (!ids.length) return [];
  const anterior = new Map<string, number | null>();
  for (const h of hist) if (!anterior.has(h.produtoId)) anterior.set(h.produtoId, h.valorAnterior == null ? null : Number(h.valorAnterior));
  const produtos = await prisma.produto.findMany({
    where: { empresaId, id: { in: ids }, status: 'ATIVO' },
    select: { id: true, nome: true, codigoBarras: true, sku: true, unidade: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, controlaBalanca: true,
      filiaisConfig: filialId ? { where: { filialId }, select: { precoVenda: true } } : false },
    orderBy: { nome: 'asc' },
  });
  return produtos.map((p) => {
    const precoBase = Number((p as any).filiaisConfig?.[0]?.precoVenda ?? p.precoVenda);
    const emPromo = p.precoPromocional != null && (!p.promocaoInicio || p.promocaoInicio <= agora) && (!p.promocaoFim || p.promocaoFim >= agora);
    return {
      produtoId: p.id, nome: p.nome, codigoBarras: p.codigoBarras, sku: p.sku, unidade: p.controlaBalanca ? 'kg' : p.unidade,
      preco: emPromo ? Number(p.precoPromocional) : precoBase, precoDe: emPromo ? precoBase : anterior.get(p.id) ?? null,
      promocao: emPromo, promocaoFim: emPromo ? p.promocaoFim : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Curva ABC e sugestão de compra
// ---------------------------------------------------------------------------

export function classificarAbc<T extends { faturamento: number }>(linhas: T[]): Array<T & { classe: 'A' | 'B' | 'C'; participacao: number; acumulado: number }> {
  const total = linhas.reduce((s, l) => s + l.faturamento, 0);
  let acc = 0;
  return [...linhas].sort((a, b) => b.faturamento - a.faturamento).map((l) => {
    const antes = acc;
    acc += l.faturamento;
    const participacao = total > 0 ? l.faturamento / total : 0;
    // Classe pelo acumulado ANTES do item: o item que cruza 80% ainda é A.
    const classe = total > 0 && antes / total < 0.8 ? 'A' : total > 0 && antes / total < 0.95 ? 'B' : 'C';
    return { ...l, classe, participacao: Math.round(participacao * 10000) / 100, acumulado: total > 0 ? Math.round((acc / total) * 10000) / 100 : 0 };
  });
}

/** Linha de "O que comprar" com os números do cálculo único. Sem demanda (kit, venda toda devolvida) não sugere nada. */
function linhaDoCalculoUnico(
  v: { produtoId: string; quantidade: number; faturamento: number; custo: number },
  pr: { nome: string; codigoBarras: string | null; fornecedor: { nome: string } | null } | undefined, i: ItemReposicao | undefined, saldo: number, custos: boolean,
) {
  const sugerido = i?.acao === 'COMPRAR' ? i.repor : 0;
  return {
    produtoId: v.produtoId, nome: pr?.nome ?? '—', codigoBarras: pr?.codigoBarras ?? null, fornecedor: pr?.fornecedor?.nome ?? null,
    quantidadeVendida: arred3(v.quantidade), faturamento: arred2(v.faturamento), margem: custos ? arred2(v.faturamento - v.custo) : null,
    estoque: i?.saldo ?? saldo, mediaDia: i?.mediaDia ?? 0, diasDeEstoque: i?.diasDeEstoque ?? null,
    sugeridoComprar: sugerido, custoSugerido: custos ? arred2(sugerido * (i?.custo ?? 0)) : null,
    ...(i ? { consumo: i.demanda, perdas: i.perdas, aCaminho: i.aCaminho, diasDeVenda: i.diasDeVenda, poucosDados: i.poucosDados, acao: i.acao } : {}),
  };
}

export async function curvaAbcESugestao(empresaId: string, p: { dias: number; filialId?: string; coberturaDias: number; agora?: Date; podeVerCustos?: boolean }) {
  // Sem custos:visualizar, custo e margem saem nulos (mesma regra da ficha do produto e dos kits).
  const custos = p.podeVerCustos !== false;
  const agora = p.agora ?? new Date();
  const desde = new Date(agora.getTime() - p.dias * DIA);
  const vendidos = await prisma.$queryRaw<Array<{ produtoId: string; quantidade: number; faturamento: number; custo: number }>>(Prisma.sql`
    SELECT vi."produtoId", SUM(COALESCE(vi."quantidadeBase", vi."quantidade"))::float8 AS quantidade,
      SUM(vi."total")::float8 AS faturamento, SUM(vi."custoUnitario" * vi."quantidade")::float8 AS custo
    FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId"
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${desde}
      ${p.filialId ? Prisma.sql`AND v."filialId" = ${p.filialId}` : Prisma.empty}
    GROUP BY vi."produtoId"`);
  // Reposição inteligente ligada: a quantidade sai do cálculo único. O faturamento e a curva continuam da venda.
  const unico = (await reposicaoLigada(empresaId)) ? new Map((await calcularReposicao(empresaId, { dias: p.dias, coberturaDias: p.coberturaDias, filialId: p.filialId, agora })).map((i) => [i.produtoId, i])) : null;
  if (unico) {
    // O ingrediente consumido pelo kit não aparece na venda, mas é ele que se compra.
    const naVenda = new Set(vendidos.map((v) => v.produtoId));
    for (const id of unico.keys()) if (!naVenda.has(id)) vendidos.push({ produtoId: id, quantidade: 0, faturamento: 0, custo: 0 });
  }
  const ids = vendidos.map((v) => v.produtoId);
  const [produtos, estoques] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true, codigoBarras: true, estoqueMinimo: true, pontoPedido: true, custo: true, fornecedor: { select: { nome: true } } } }),
    prisma.estoque.groupBy({ by: ['produtoId'], where: { empresaId, produtoId: { in: ids }, ...(p.filialId ? { filialId: p.filialId } : {}) }, _sum: { quantidade: true } }),
  ]);
  const prod = new Map(produtos.map((x) => [x.id, x]));
  const est = new Map(estoques.map((e) => [e.produtoId, Number(e._sum.quantidade ?? 0)]));
  const linhas = classificarAbc(vendidos.map((v) => {
    const pr = prod.get(v.produtoId);
    if (unico) return linhaDoCalculoUnico(v, pr, unico.get(v.produtoId), arred3(est.get(v.produtoId) ?? 0), custos);
    const estoque = est.get(v.produtoId) ?? 0;
    const mediaDia = v.quantidade / p.dias;
    const minimo = Number(pr?.estoqueMinimo ?? 0);
    // Quanto pedir para cobrir os próximos `coberturaDias` sem ficar abaixo do mínimo.
    const necessario = mediaDia * p.coberturaDias + minimo;
    const sugerido = Math.max(0, Math.ceil(necessario - estoque));
    return {
      produtoId: v.produtoId, nome: pr?.nome ?? '—', codigoBarras: pr?.codigoBarras ?? null, fornecedor: pr?.fornecedor?.nome ?? null,
      quantidadeVendida: arred3(v.quantidade), faturamento: arred2(v.faturamento), margem: custos ? arred2(v.faturamento - v.custo) : null,
      estoque: arred3(estoque), mediaDia: arred3(mediaDia), diasDeEstoque: mediaDia > 0 ? Math.floor(estoque / mediaDia) : null,
      sugeridoComprar: sugerido, custoSugerido: custos ? arred2(sugerido * Number(pr?.custo ?? 0)) : null,
    };
  }));
  // Encalhados: tem estoque e não vendeu nada no período.
  const encalhados = await prisma.estoque.groupBy({
    by: ['produtoId'], where: { empresaId, quantidade: { gt: 0 }, produtoId: { notIn: ids.length ? ids : ['-'] }, ...(p.filialId ? { filialId: p.filialId } : {}) },
    _sum: { quantidade: true, valorTotal: true }, orderBy: { _sum: { valorTotal: 'desc' } }, take: 50,
  });
  const nomesEnc = await prisma.produto.findMany({ where: { empresaId, id: { in: encalhados.map((e) => e.produtoId) } }, select: { id: true, nome: true } });
  const nomeEnc = new Map(nomesEnc.map((n) => [n.id, n.nome]));
  return {
    periodoDias: p.dias, coberturaDias: p.coberturaDias,
    resumo: { A: linhas.filter((l) => l.classe === 'A').length, B: linhas.filter((l) => l.classe === 'B').length, C: linhas.filter((l) => l.classe === 'C').length,
      faturamento: arred2(linhas.reduce((s, l) => s + l.faturamento, 0)), custoSugestao: custos ? arred2(linhas.reduce((s, l) => s + (l.custoSugerido ?? 0), 0)) : null },
    itens: linhas,
    encalhados: encalhados.map((e) => ({ produtoId: e.produtoId, nome: nomeEnc.get(e.produtoId) ?? '—', estoque: Number(e._sum.quantidade ?? 0), valorParado: custos ? Number(e._sum.valorTotal ?? 0) : null })),
  };
}

// ---------------------------------------------------------------------------
// Balança
// ---------------------------------------------------------------------------

export interface ConfigBalanca { prefixos: string[]; digitosCodigo: 4 | 5 | 6; valor: 'PRECO' | 'PESO' }
export const BALANCA_PADRAO: ConfigBalanca = { prefixos: ['2'], digitosCodigo: 4, valor: 'PRECO' };

export function normalizarConfigBalanca(v: unknown): ConfigBalanca {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const prefixos = Array.isArray(o.prefixos) ? o.prefixos.map(String).filter((x) => /^\d{1,2}$/.test(x)) : BALANCA_PADRAO.prefixos;
  const digitos = [4, 5, 6].includes(Number(o.digitosCodigo)) ? (Number(o.digitosCodigo) as 4 | 5 | 6) : BALANCA_PADRAO.digitosCodigo;
  const valor = o.valor === 'PESO' ? 'PESO' : 'PRECO';
  return { prefixos: prefixos.length ? prefixos : BALANCA_PADRAO.prefixos, digitosCodigo: digitos, valor };
}

/**
 * Arquivo para carregar os produtos de balança no programa da balança (Toledo MGV,
 * Filizola, Urano aceitam importar planilha). Colunas: código, descrição, preço por kg,
 * validade em dias e tipo (P = pesado, U = unitário).
 */
export async function arquivoCargaBalanca(empresaId: string, filialId?: string) {
  const produtos = await prisma.produto.findMany({
    where: { empresaId, controlaBalanca: true, status: 'ATIVO' },
    select: { id: true, nome: true, sku: true, precoVenda: true, diasValidade: true, unidade: true, codigosBarras: { select: { codigo: true } },
      filiaisConfig: filialId ? { where: { filialId }, select: { precoVenda: true } } : false },
    orderBy: { nome: 'asc' },
  });
  const linhas = ['codigo;descricao;preco_kg;validade_dias;tipo'];
  const semCodigo: string[] = [];
  for (const p of produtos) {
    const codigo = p.codigosBarras.map((c) => c.codigo).find((c) => /^\d{1,6}$/.test(c)) ?? (p.sku && /^\d{1,6}$/.test(p.sku) ? p.sku : null);
    if (!codigo) { semCodigo.push(p.nome); continue; }
    const preco = Number((p as any).filiaisConfig?.[0]?.precoVenda ?? p.precoVenda);
    const nome = p.nome.replace(/[;\r\n]/g, ' ').slice(0, 50);
    linhas.push(`${codigo};${nome};${preco.toFixed(2).replace('.', ',')};${p.diasValidade ?? 0};${String(p.unidade).toUpperCase() === 'KG' ? 'P' : 'U'}`);
  }
  return { csv: linhas.join('\r\n') + '\r\n', total: linhas.length - 1, semCodigo };
}
