/**
 * Fase 6 (Roupas) — vendedores e gestão de grade no dia a dia.
 *
 * Comissão (ordem de prioridade, por item vendido):
 *   1. % do produto (Produto.comissaoPercentual);
 *   2. % da categoria (ComissaoRegra CATEGORIA);
 *   3. % da faixa atingida no mês (ComissaoRegra FAIXA: a partir de X vendido líquido, vale Y% no mês todo);
 *   4. % padrão informada no relatório (como antes).
 * Sem regras cadastradas o resultado é igual ao relatório antigo.
 * Devoluções do mês descontam a comissão pela % média do vendedor (como antes).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { transferirEstoque } from '../estoque/estoque.service.js';
import { ordenarTamanhos } from './roupas.service.js';
import { calcularReposicao, reposicaoLigada } from '../compras/reposicao.service.js';

const DIA = 86_400_000;
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface RegraComissaoEntrada { tipo: 'FAIXA' | 'CATEGORIA'; minimo?: number | null; categoriaId?: string | null; percentual: number; filialId?: string | null }

/** % da faixa: a maior faixa cujo mínimo foi alcançado; sem faixa alcançada, a padrão. */
export function percentualDaFaixa(liquido: number, faixas: Array<{ minimo: number; percentual: number }>, padrao: number): number {
  let pct = padrao; let melhor = -1;
  for (const f of faixas) if (liquido >= f.minimo && f.minimo > melhor) { melhor = f.minimo; pct = f.percentual; }
  return pct;
}

/** % de um item: produto → categoria → faixa. */
export function percentualDoItem(item: { produtoPct: number | null; categoriaId: string | null }, categorias: Map<string, number>, faixaPct: number): number {
  if (item.produtoPct != null) return item.produtoPct;
  if (item.categoriaId && categorias.has(item.categoriaId)) return categorias.get(item.categoriaId)!;
  return faixaPct;
}

export async function listarRegras(empresaId: string) {
  const rs = await prisma.comissaoRegra.findMany({ where: { empresaId, ativo: true }, orderBy: [{ tipo: 'asc' }, { minimo: 'asc' }] });
  return rs.map((r) => ({ id: r.id, tipo: r.tipo, minimo: r.minimo == null ? null : Number(r.minimo), categoriaId: r.categoriaId, percentual: Number(r.percentual), filialId: r.filialId }));
}

/** Troca o conjunto de regras (as antigas ficam inativas, para o histórico). */
export async function salvarRegras(empresaId: string, usuarioId: string, regras: RegraComissaoEntrada[]) {
  for (const r of regras) {
    if (!(r.percentual >= 0 && r.percentual <= 50)) throw new ErroDeNegocio('Comissão entre 0% e 50%.', 422);
    if (r.tipo === 'FAIXA' && !(Number(r.minimo) >= 0)) throw new ErroDeNegocio('Informe a partir de quanto vendido vale a faixa.', 422);
    if (r.tipo === 'CATEGORIA' && !r.categoriaId) throw new ErroDeNegocio('Escolha a categoria da regra.', 422);
  }
  const catIds = [...new Set(regras.filter((r) => r.categoriaId).map((r) => r.categoriaId!))];
  if (catIds.length && (await prisma.categoria.count({ where: { empresaId, id: { in: catIds } } })) !== catIds.length) throw NaoEncontrado('Categoria não encontrada.');
  const filIds = [...new Set(regras.filter((r) => r.filialId).map((r) => r.filialId!))];
  if (filIds.length && (await prisma.filial.count({ where: { empresaId, id: { in: filIds } } })) !== filIds.length) throw NaoEncontrado('Filial não encontrada.');
  const anteriores = await listarRegras(empresaId);
  await prisma.$transaction(async (tx) => {
    await tx.comissaoRegra.updateMany({ where: { empresaId, ativo: true }, data: { ativo: false } });
    for (const r of regras) {
      await tx.comissaoRegra.create({ data: { empresaId, tipo: r.tipo, minimo: r.tipo === 'FAIXA' ? r.minimo ?? 0 : null, categoriaId: r.tipo === 'CATEGORIA' ? r.categoriaId : null, percentual: r.percentual, filialId: r.filialId ?? null } });
    }
  });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'ALTERAR_CONFIG', entidade: 'ComissaoRegra', entidadeId: empresaId, valorAnterior: anteriores as any, valorNovo: regras as any, origem: 'MANUAL' });
  return listarRegras(empresaId);
}

export interface LinhaComissao {
  vendedorId: string; nome: string; vendas: number; totalVendido: number; devolucoes: number; comissao: number; ticketMedio: number;
  liquido: number; faixaPct: number; pecas: number;
}

/** Comissão do período por vendedor (mesmo formato do relatório antigo + campos novos). */
export async function comissaoDoPeriodo(empresaId: string, de: Date, ate: Date, padraoPct: number, filialId?: string | null): Promise<LinhaComissao[]> {
  const filtroFilial = filialId ? Prisma.sql`AND v."filialId" = ${filialId}` : Prisma.empty;
  const linhas = await prisma.$queryRaw<Array<{ vendedorId: string; produtoPct: number | null; categoriaId: string | null; total: number; pecas: number }>>(Prisma.sql`
    SELECT COALESCE(v."vendedorId", v."funcionarioId") AS "vendedorId", p."comissaoPercentual"::float8 AS "produtoPct", p."categoriaId",
      SUM(vi."total")::float8 AS total, SUM(vi."quantidade")::float8 AS pecas
    FROM "Venda" v JOIN "VendaItem" vi ON vi."vendaId" = v."id" JOIN "Produto" p ON p."id" = vi."produtoId"
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${de} AND v."createdAt" < ${ate}
      AND COALESCE(v."vendedorId", v."funcionarioId") IS NOT NULL ${filtroFilial}
    GROUP BY 1, 2, 3`);
  const contagem = await prisma.$queryRaw<Array<{ vendedorId: string; vendas: number }>>(Prisma.sql`
    SELECT COALESCE(v."vendedorId", v."funcionarioId") AS "vendedorId", COUNT(*)::int AS vendas FROM "Venda" v
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${de} AND v."createdAt" < ${ate}
      AND COALESCE(v."vendedorId", v."funcionarioId") IS NOT NULL ${filtroFilial}
    GROUP BY 1`);
  const devolvido = await prisma.$queryRaw<Array<{ vendedorId: string; valor: number }>>(Prisma.sql`
    SELECT COALESCE(v."vendedorId", v."funcionarioId") AS "vendedorId", SUM(d."valor")::float8 AS valor
    FROM "DevolucaoVenda" d JOIN "Venda" v ON v."id" = d."vendaId"
    WHERE d."empresaId" = ${empresaId} AND d."createdAt" >= ${de} AND d."createdAt" < ${ate} ${filtroFilial} GROUP BY 1`);
  const regras = (await listarRegras(empresaId)).filter((r) => !r.filialId || r.filialId === filialId);
  // Regra da filial vale antes da geral (mesma categoria).
  const categorias = new Map<string, number>();
  for (const r of regras.filter((x) => x.tipo === 'CATEGORIA').sort((a, b) => (a.filialId ? 1 : 0) - (b.filialId ? 1 : 0))) categorias.set(r.categoriaId!, r.percentual);
  const faixasProprias = regras.filter((x) => x.tipo === 'FAIXA' && x.filialId);
  const faixas = (faixasProprias.length ? faixasProprias : regras.filter((x) => x.tipo === 'FAIXA' && !x.filialId)).map((f) => ({ minimo: f.minimo ?? 0, percentual: f.percentual }));
  const dev = new Map(devolvido.map((d) => [d.vendedorId, Number(d.valor)]));
  const vendas = new Map(contagem.map((c) => [c.vendedorId, c.vendas]));
  const porVendedor = new Map<string, typeof linhas>();
  for (const l of linhas) porVendedor.set(l.vendedorId, [...(porVendedor.get(l.vendedorId) ?? []), l]);
  const nomes = new Map((await prisma.usuario.findMany({ where: { empresaId, id: { in: [...porVendedor.keys()] } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
  const out: LinhaComissao[] = [];
  for (const [vendedorId, ls] of porVendedor) {
    const total = ls.reduce((s, l) => s + Number(l.total), 0);
    const pecas = ls.reduce((s, l) => s + Number(l.pecas), 0);
    const devolucoes = dev.get(vendedorId) ?? 0;
    const liquido = Math.max(0, total - devolucoes);
    const faixaPct = percentualDaFaixa(liquido, faixas, padraoPct);
    const bruta = ls.reduce((s, l) => s + Number(l.total) * percentualDoItem({ produtoPct: l.produtoPct == null ? null : Number(l.produtoPct), categoriaId: l.categoriaId }, categorias, faixaPct) / 100, 0);
    const pctMedio = total > 0 ? bruta / total : 0;
    const n = vendas.get(vendedorId) ?? 0;
    out.push({
      vendedorId, nome: nomes.get(vendedorId) ?? '—', vendas: n, totalVendido: arred2(total), devolucoes: arred2(devolucoes),
      comissao: arred2(Math.max(0, bruta - devolucoes * pctMedio)), ticketMedio: n ? arred2(total / n) : 0,
      liquido: arred2(liquido), faixaPct, pecas: arred2(pecas),
    });
  }
  return out.sort((a, b) => b.totalVendido - a.totalVendido);
}

export function intervaloDoMes(mes: string) {
  const [a, m] = mes.split('-').map(Number);
  return { de: new Date(Date.UTC(a, m - 1, 1, 3)), ate: new Date(Date.UTC(a, m, 1, 3)) }; // 00h de Brasília
}

/** Metas do mês por vendedor (Meta tipo VENDEDOR). metaValor 0 apaga a meta. */
export async function salvarMetas(empresaId: string, usuarioId: string, mes: string, filialId: string | null, metas: Array<{ vendedorId: string; metaValor: number }>) {
  const ids = [...new Set(metas.map((m) => m.vendedorId))];
  if ((await prisma.usuario.count({ where: { empresaId, id: { in: ids } } })) !== ids.length) throw NaoEncontrado('Vendedor não encontrado.');
  await prisma.$transaction(async (tx) => {
    for (const m of metas) {
      await tx.meta.deleteMany({ where: { empresaId, tipo: 'VENDEDOR', vendedorId: m.vendedorId, periodo: mes, filialId } });
      if (m.metaValor > 0) await tx.meta.create({ data: { empresaId, tipo: 'VENDEDOR', vendedorId: m.vendedorId, periodo: mes, filialId, metaValor: m.metaValor } });
    }
  });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Meta', entidadeId: `VENDEDOR:${mes}`, valorNovo: { filialId, metas }, origem: 'MANUAL' });
  return { ok: true, metas: metas.length };
}

/** Ranking do mês: vendido, líquido, peças por atendimento, meta, % atingido, projeção e comissão. */
export async function rankingDoMes(empresaId: string, mes: string, padraoPct: number, filialId?: string | null, agora = new Date()) {
  const { de, ate } = intervaloDoMes(mes);
  const linhas = await comissaoDoPeriodo(empresaId, de, ate, padraoPct, filialId);
  // Meta da loja vale primeiro; sem ela, vale a meta "todas as lojas" (filialId vazio) do vendedor.
  const metas = await prisma.meta.findMany({ where: { empresaId, tipo: 'VENDEDOR', periodo: mes, filialId: filialId ? { in: [filialId] } : null }, select: { vendedorId: true, metaValor: true } });
  const gerais = filialId ? await prisma.meta.findMany({ where: { empresaId, tipo: 'VENDEDOR', periodo: mes, filialId: null }, select: { vendedorId: true, metaValor: true } }) : [];
  const meta = new Map(gerais.map((m) => [m.vendedorId!, Number(m.metaValor)]));
  for (const m of metas) meta.set(m.vendedorId!, Number(m.metaValor));
  const diasMes = Math.round((ate.getTime() - de.getTime()) / DIA);
  const decorridos = agora >= ate ? diasMes : Math.max(1, Math.ceil((agora.getTime() - de.getTime()) / DIA));
  // Quem tem meta e ainda não vendeu também aparece (com zero).
  const semVenda = [...meta.keys()].filter((id) => !linhas.some((l) => l.vendedorId === id));
  const nomes = new Map((await prisma.usuario.findMany({ where: { empresaId, id: { in: semVenda } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
  const todas: LinhaComissao[] = [...linhas, ...semVenda.map((id) => ({ vendedorId: id, nome: nomes.get(id) ?? '—', vendas: 0, totalVendido: 0, devolucoes: 0, comissao: 0, ticketMedio: 0, liquido: 0, faixaPct: padraoPct, pecas: 0 }))];
  const ordenadas = todas.sort((a, b) => b.liquido - a.liquido);
  return {
    mes, filialId: filialId ?? null, diasDecorridos: decorridos, diasDoMes: diasMes,
    vendedores: ordenadas.map((l, i) => {
      const m = meta.get(l.vendedorId) ?? null;
      const projecao = arred2((l.liquido / decorridos) * diasMes);
      return {
        posicao: i + 1, ...l, pecasPorAtendimento: l.vendas ? arred2(l.pecas / l.vendas) : 0,
        meta: m, atingidoPct: m ? arred2((l.liquido / m) * 100) : null, projecao, projecaoPct: m ? arred2((projecao / m) * 100) : null,
        faltaParaMeta: m ? arred2(Math.max(0, m - l.liquido)) : null,
      };
    }),
    totais: { vendido: arred2(ordenadas.reduce((s, l) => s + l.totalVendido, 0)), liquido: arred2(ordenadas.reduce((s, l) => s + l.liquido, 0)), comissao: arred2(ordenadas.reduce((s, l) => s + l.comissao, 0)), meta: arred2([...meta.values()].reduce((s, x) => s + x, 0)) },
  };
}

// ---------------------------------------------------------------------------
// Grade no dia a dia
// ---------------------------------------------------------------------------

async function variacoesDoModelo(empresaId: string, produtoId: string) {
  const p = await prisma.produto.findFirst({ where: { id: produtoId, empresaId }, select: { id: true, gradePaiId: true } });
  if (!p) throw NaoEncontrado('Produto não encontrado.');
  const modeloId = p.gradePaiId ?? p.id;
  const vs = await prisma.produto.findMany({ where: { empresaId, gradePaiId: modeloId }, select: { id: true, nome: true, sku: true, gradeTamanho: true, gradeCor: true, precoVenda: true, custo: true, status: true } });
  if (!vs.length) throw new ErroDeNegocio('Este produto ainda não tem grade.', 422);
  return { modeloId, vs };
}

/** Preço em lote na grade: todas as variações, ou só alguns tamanhos/cores (ex.: GG e XGG mais caros). */
export async function precoEmLote(p: { empresaId: string; usuarioId: string; produtoId: string; preco: number; tamanhos?: string[]; cores?: string[] }) {
  if (!(p.preco > 0)) throw new ErroDeNegocio('Preço precisa ser maior que zero.', 422);
  const { modeloId, vs } = await variacoesDoModelo(p.empresaId, p.produtoId);
  const t = new Set((p.tamanhos ?? []).map((x) => x.trim().toUpperCase()));
  const c = new Set((p.cores ?? []).map((x) => x.trim().toUpperCase()));
  const alvo = vs.filter((v) => (!t.size || t.has(String(v.gradeTamanho ?? '').toUpperCase())) && (!c.size || c.has(String(v.gradeCor ?? '').toUpperCase())));
  if (!alvo.length) throw new ErroDeNegocio('Nenhuma variação com esses tamanhos/cores.', 422);
  await prisma.$transaction(alvo.map((v) => prisma.produto.update({ where: { id: v.id }, data: { precoVenda: p.preco, margem: arred2(((p.preco - Number(v.custo)) / p.preco) * 100) } })));
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'EDITAR', entidade: 'Produto', entidadeId: modeloId, valorAnterior: alvo.map((v) => ({ id: v.id, preco: Number(v.precoVenda) })), valorNovo: { preco: p.preco, tamanhos: p.tamanhos ?? [], cores: p.cores ?? [] }, origem: 'MANUAL', contexto: 'Preço em lote na grade' });
  return { alteradas: alvo.length };
}

/**
 * Reposição por grade: quanto vendeu cada tamanho/cor nos últimos `dias`, quanto tem na
 * filial e quanto comprar para cobrir `cobertura` dias. Ordena pelo que acaba primeiro.
 */
export async function reposicaoDaGrade(p: { empresaId: string; filialId: string; dias: number; cobertura: number; produtoId?: string; colecao?: string }) {
  const filtroModelo = p.produtoId ? (await variacoesDoModelo(p.empresaId, p.produtoId)).modeloId : null;
  const vs = await prisma.produto.findMany({
    where: { empresaId: p.empresaId, gradePaiId: filtroModelo ?? { not: null }, status: 'ATIVO', ...(p.colecao ? { colecao: p.colecao } : {}) },
    select: { id: true, nome: true, sku: true, gradePaiId: true, gradeTamanho: true, gradeCor: true }, take: 5000,
  });
  if (!vs.length) return { itens: [], totalSugerido: 0 };
  const ids = vs.map((v) => v.id);
  const desde = new Date(Date.now() - p.dias * DIA);
  const [est, ven] = await Promise.all([
    prisma.estoque.findMany({ where: { empresaId: p.empresaId, filialId: p.filialId, produtoId: { in: ids } }, select: { produtoId: true, quantidade: true } }),
    prisma.$queryRaw<Array<{ produtoId: string; qtd: number }>>(Prisma.sql`
      SELECT vi."produtoId", SUM(vi."quantidade")::float8 AS qtd FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId"
      WHERE v."empresaId" = ${p.empresaId} AND v."filialId" = ${p.filialId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${desde}
        AND vi."produtoId" IN (${Prisma.join(ids)}) GROUP BY 1`),
  ]);
  const e = new Map(est.map((x) => [x.produtoId, Number(x.quantidade)]));
  const s = new Map(ven.map((x) => [x.produtoId, Number(x.qtd)]));
  const modelos = new Map((await prisma.produto.findMany({ where: { empresaId: p.empresaId, id: { in: [...new Set(vs.map((v) => v.gradePaiId!))] } }, select: { id: true, nome: true } })).map((m) => [m.id, m.nome]));
  // Reposição inteligente ligada: os mesmos números de Compras e da IA (cancelamento, pedido a caminho, produto novo).
  const unico = (await reposicaoLigada(p.empresaId)) ? new Map((await calcularReposicao(p.empresaId, { dias: p.dias, coberturaDias: p.cobertura, filialId: p.filialId, produtoIds: ids })).map((i) => [i.produtoId, i])) : null;
  const itens = vs.map((v) => {
    if (unico) {
      const i = unico.get(v.id);
      return {
        produtoId: v.id, modelo: modelos.get(v.gradePaiId!) ?? '—', nome: v.nome, sku: v.sku, tamanho: v.gradeTamanho, cor: v.gradeCor,
        vendidos: i?.demanda ?? 0, estoque: i?.saldo ?? e.get(v.id) ?? 0, diasDeEstoque: i?.diasDeEstoque ?? null, sugerido: i?.acao === 'COMPRAR' ? i.repor : 0,
        ...(i ? { aCaminho: i.aCaminho, poucosDados: i.poucosDados } : {}),
      };
    }
    const vendidos = s.get(v.id) ?? 0; const estoque = e.get(v.id) ?? 0;
    const porDia = vendidos / p.dias;
    const sugerido = Math.max(0, Math.ceil(porDia * p.cobertura - estoque));
    return { produtoId: v.id, modelo: modelos.get(v.gradePaiId!) ?? '—', nome: v.nome, sku: v.sku, tamanho: v.gradeTamanho, cor: v.gradeCor, vendidos, estoque, diasDeEstoque: porDia > 0 ? arred2(estoque / porDia) : null, sugerido };
  }).filter((x) => x.vendidos > 0 || x.estoque <= 0)
    .sort((a, b) => (a.diasDeEstoque ?? 1e9) - (b.diasDeEstoque ?? 1e9) || b.vendidos - a.vendidos);
  return { itens, totalSugerido: itens.reduce((t, x) => t + x.sugerido, 0) };
}

/** Curva de tamanhos: quanto de cada tamanho (e cor) sai, para comprar a próxima grade na proporção certa. */
export async function curvaDeTamanhos(p: { empresaId: string; de: Date; ate: Date; filialId?: string | null; categoriaId?: string | null }) {
  const linhas = await prisma.$queryRaw<Array<{ tamanho: string | null; cor: string | null; qtd: number; valor: number }>>(Prisma.sql`
    SELECT p."gradeTamanho" AS tamanho, p."gradeCor" AS cor, SUM(vi."quantidade")::float8 AS qtd, SUM(vi."total")::float8 AS valor
    FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId" JOIN "Produto" p ON p."id" = vi."produtoId"
    WHERE v."empresaId" = ${p.empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${p.de} AND v."createdAt" < ${p.ate}
      AND p."gradePaiId" IS NOT NULL
      ${p.filialId ? Prisma.sql`AND v."filialId" = ${p.filialId}` : Prisma.empty}
      ${p.categoriaId ? Prisma.sql`AND p."categoriaId" = ${p.categoriaId}` : Prisma.empty}
    GROUP BY 1, 2`);
  const total = linhas.reduce((s, l) => s + Number(l.qtd), 0);
  const agrupa = (chave: 'tamanho' | 'cor') => {
    const m = new Map<string, { qtd: number; valor: number }>();
    for (const l of linhas) { const k = l[chave] ?? '?'; const a = m.get(k) ?? { qtd: 0, valor: 0 }; a.qtd += Number(l.qtd); a.valor += Number(l.valor); m.set(k, a); }
    return m;
  };
  const tam = agrupa('tamanho'); const cor = agrupa('cor');
  return {
    pecas: total,
    tamanhos: ordenarTamanhos([...tam.keys()]).map((k) => ({ tamanho: k, pecas: tam.get(k)!.qtd, valor: arred2(tam.get(k)!.valor), pct: total ? arred2((tam.get(k)!.qtd / total) * 100) : 0 })),
    cores: [...cor.entries()].sort((a, b) => b[1].qtd - a[1].qtd).map(([k, v]) => ({ cor: k, pecas: v.qtd, valor: arred2(v.valor), pct: total ? arred2((v.qtd / total) * 100) : 0 })),
  };
}

/** Transferência de vários tamanhos/cores de uma vez (usa a transferência em 2 passos do estoque). */
export async function transferirGrade(p: { empresaId: string; usuarioId: string; filialOrigemId: string; filialDestinoId: string; itens: Array<{ produtoId: string; quantidade: number }>; motivo?: string }) {
  const itens = p.itens.filter((i) => i.quantidade > 0);
  if (!itens.length) throw new ErroDeNegocio('Informe ao menos uma quantidade.', 422);
  const gradeOk = await prisma.produto.count({ where: { empresaId: p.empresaId, id: { in: itens.map((i) => i.produtoId) }, gradePaiId: { not: null } } });
  if (gradeOk !== new Set(itens.map((i) => i.produtoId)).size) throw new ErroDeNegocio('Só variações de grade (tamanho/cor) entram nesta transferência.', 422);
  const docs = await prisma.$transaction(async (tx) => {
    const r = [];
    for (const i of itens) r.push(await transferirEstoque(tx, { empresaId: p.empresaId, produtoId: i.produtoId, filialOrigemId: p.filialOrigemId, filialDestinoId: p.filialDestinoId, quantidade: i.quantidade, usuarioId: p.usuarioId, motivo: p.motivo ?? 'Transferência de grade', origem: 'MANUAL' }));
    return r;
  }, { timeout: 60_000 });
  return { transferencias: docs.length, pecas: itens.reduce((s, i) => s + i.quantidade, 0) };
}
