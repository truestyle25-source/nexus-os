/**
 * Fase 7 (Alimentação) — operação do restaurante:
 *  - horário especial (happy hour): preço ou % por dia/hora, gravado no lançamento do item
 *    (o cliente paga o preço da hora em que pediu, mesmo se pagar depois);
 *  - couvert por pessoa (dias/horário) e consumação mínima por pessoa, lançados pelo sistema
 *    ao fechar a conta como linhas de acréscimo (fora da taxa de serviço);
 *  - taxa de entrega do delivery como acréscimo da conta;
 *  - alerta de falta de ingredientes pela ficha técnica (composição do prato).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { TIPOS_FORNADA } from '../produtos/kit.service.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';

const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const SKU_COUVERT = 'NXC-COUVERT';
export const SKU_CONSUMACAO = 'NXC-CONSUMACAO-MINIMA';
export const SKU_TAXA_ENTREGA = 'NXC-TAXA-ENTREGA';

/** Dia da semana (0 = domingo) e hora "HH:MM" no fuso da loja. */
export function horaLocal(agora: Date, fuso = 'America/Sao_Paulo'): { dia: number; hhmm: string } {
  const partes = new Intl.DateTimeFormat('en-US', { timeZone: fuso, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(agora);
  const get = (t: string) => partes.find((p) => p.type === t)?.value ?? '';
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { dia, hhmm: `${get('hour').padStart(2, '0')}:${get('minute').padStart(2, '0')}` };
}

/** Está na janela? Aceita virar a meia-noite (ex.: 22:00–02:00 conta o dia em que começou). */
export function dentroDaJanela(dia: number, hhmm: string, dias: number[], inicio: string | null | undefined, fim: string | null | undefined): boolean {
  if (!inicio || !fim) return !dias.length || dias.includes(dia);
  if (inicio <= fim) return (!dias.length || dias.includes(dia)) && hhmm >= inicio && hhmm < fim;
  if (hhmm >= inicio) return !dias.length || dias.includes(dia);
  if (hhmm < fim) return !dias.length || dias.includes((dia + 6) % 7);
  return false;
}

export interface RegraHorario { id: string; filialId: string | null; diasSemana: number[]; inicio: string; fim: string; tipo: string; valor: number; produtoIds: string[]; categoriaIds: string[] }

/** Melhor preço especial para o produto agora (nunca acima do preço normal). */
export function precoEspecial(regras: RegraHorario[], prod: { id: string; categoriaId: string | null }, precoNormal: number, dia: number, hhmm: string): { preco: number; regraId: string } | null {
  let melhor: { preco: number; regraId: string } | null = null;
  for (const r of regras) {
    const vale = (r.produtoIds.includes(prod.id) || (prod.categoriaId != null && r.categoriaIds.includes(prod.categoriaId)) || (!r.produtoIds.length && !r.categoriaIds.length));
    if (!vale || !dentroDaJanela(dia, hhmm, r.diasSemana, r.inicio, r.fim)) continue;
    const p = r.tipo === 'PRECO' ? r.valor : arred2(precoNormal * (1 - r.valor / 100));
    if (p >= precoNormal || p < 0) continue;
    if (!melhor || p < melhor.preco) melhor = { preco: arred2(p), regraId: r.id };
  }
  return melhor;
}

export async function regrasAtivas(empresaId: string, filialId: string): Promise<RegraHorario[]> {
  const rs = await prisma.horarioEspecial.findMany({ where: { empresaId, ativo: true, OR: [{ filialId: null }, { filialId }] } });
  return rs.map((r) => ({ id: r.id, filialId: r.filialId, diasSemana: r.diasSemana, inicio: r.inicio, fim: r.fim, tipo: r.tipo, valor: Number(r.valor), produtoIds: r.produtoIds, categoriaIds: r.categoriaIds }));
}

export async function fusoDaFilial(empresaId: string, filialId: string) {
  const f = await prisma.filial.findFirst({ where: { id: filialId, empresaId }, select: { fusoHorario: true, empresa: { select: { fusoHorario: true } } } });
  return f?.fusoHorario ?? f?.empresa.fusoHorario ?? 'America/Sao_Paulo';
}

export interface HorarioEntrada { nome: string; filialId?: string | null; diasSemana: number[]; inicio: string; fim: string; tipo: 'PERCENTUAL' | 'PRECO'; valor: number; produtoIds: string[]; categoriaIds: string[]; ativo?: boolean }

function validarHorario(d: HorarioEntrada) {
  if (!HHMM.test(d.inicio) || !HHMM.test(d.fim) || d.inicio === d.fim) throw new ErroDeNegocio('Horário inválido (use HH:MM, início diferente do fim).', 422);
  if (d.diasSemana.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) throw new ErroDeNegocio('Dias da semana de 0 (domingo) a 6 (sábado).', 422);
  if (d.tipo === 'PERCENTUAL' && !(d.valor > 0 && d.valor < 100)) throw new ErroDeNegocio('Desconto entre 0% e 100%.', 422);
  if (d.tipo === 'PRECO' && !(d.valor >= 0)) throw new ErroDeNegocio('Preço inválido.', 422);
  if (d.tipo === 'PRECO' && d.produtoIds.length !== 1) throw new ErroDeNegocio('Preço fixo vale para um produto só (para vários, use %).', 422);
}

async function conferirIds(empresaId: string, d: HorarioEntrada) {
  if (d.filialId && !(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  if (d.produtoIds.length && (await prisma.produto.count({ where: { empresaId, id: { in: d.produtoIds } } })) !== new Set(d.produtoIds).size) throw NaoEncontrado('Produto não encontrado.');
  if (d.categoriaIds.length && (await prisma.categoria.count({ where: { empresaId, id: { in: d.categoriaIds } } })) !== new Set(d.categoriaIds).size) throw NaoEncontrado('Categoria não encontrada.');
}

export async function salvarHorario(empresaId: string, usuarioId: string, d: HorarioEntrada, id?: string) {
  validarHorario(d); await conferirIds(empresaId, d);
  const dados = { nome: d.nome.trim().slice(0, 60), filialId: d.filialId ?? null, diasSemana: [...new Set(d.diasSemana)].sort(), inicio: d.inicio, fim: d.fim, tipo: d.tipo, valor: d.valor, produtoIds: d.produtoIds, categoriaIds: d.categoriaIds, ativo: d.ativo ?? true };
  let r;
  if (id) {
    const atual = await prisma.horarioEspecial.findFirst({ where: { id, empresaId } });
    if (!atual) throw NaoEncontrado('Horário especial não encontrado.');
    r = await prisma.horarioEspecial.update({ where: { id }, data: dados });
  } else r = await prisma.horarioEspecial.create({ data: { empresaId, ...dados } });
  await registrarAuditoria({ usuarioId, empresaId, acao: id ? 'EDITAR' : 'CRIAR', entidade: 'HorarioEspecial', entidadeId: r.id, valorNovo: dados as any, origem: 'MANUAL' });
  return r;
}

export const listarHorarios = (empresaId: string) => prisma.horarioEspecial.findMany({ where: { empresaId }, orderBy: [{ ativo: 'desc' }, { nome: 'asc' }] });

export async function salvarOperacao(empresaId: string, usuarioId: string, d: { filialId: string; couvertValor: number; couvertDias: number[]; couvertInicio?: string | null; couvertFim?: string | null; consumacaoMinima: number }) {
  if (!(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  if ((d.couvertInicio && !HHMM.test(d.couvertInicio)) || (d.couvertFim && !HHMM.test(d.couvertFim)) || Boolean(d.couvertInicio) !== Boolean(d.couvertFim)) throw new ErroDeNegocio('Horário do couvert inválido (início e fim em HH:MM).', 422);
  const dados = { couvertValor: d.couvertValor, couvertDias: d.couvertDias, couvertInicio: d.couvertInicio || null, couvertFim: d.couvertFim || null, consumacaoMinima: d.consumacaoMinima };
  const r = await prisma.operacaoRestaurante.upsert({ where: { empresaId_filialId: { empresaId, filialId: d.filialId } }, create: { empresaId, filialId: d.filialId, ...dados }, update: dados });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'ALTERAR_CONFIG', entidade: 'OperacaoRestaurante', entidadeId: r.id, valorNovo: dados as any, origem: 'MANUAL' });
  return r;
}

export const obterOperacao = (empresaId: string, filialId: string) => prisma.operacaoRestaurante.findFirst({ where: { empresaId, filialId } });

// ---------------------------------------------------------------------------
// Acréscimos da conta
// ---------------------------------------------------------------------------

export interface Acrescimo { tipo: 'COUVERT' | 'CONSUMACAO' | 'ENTREGA'; nome: string; quantidade: number; precoUnit: number }

/**
 * O que o sistema acrescenta na conta ao fechar. Puro: recebe o consumo (sem acréscimos),
 * pessoas, regra da loja, hora em que a mesa abriu e a taxa de entrega.
 */
export function acrescimosDaConta(p: { tipo: string; consumo: number; pessoas: number | null; regra: { couvertValor: number; couvertDias: number[]; couvertInicio: string | null; couvertFim: string | null; consumacaoMinima: number } | null; abertura: { dia: number; hhmm: string }; taxaEntrega?: number }): Acrescimo[] {
  const out: Acrescimo[] = [];
  if (p.tipo === 'ENTREGA') {
    if ((p.taxaEntrega ?? 0) > 0) out.push({ tipo: 'ENTREGA', nome: 'Taxa de entrega', quantidade: 1, precoUnit: arred2(p.taxaEntrega!) });
    return out;
  }
  const pessoas = p.pessoas && p.pessoas > 0 ? p.pessoas : 0;
  if (!p.regra || !pessoas || (p.tipo !== 'MESA' && p.tipo !== 'COMANDA')) return out;
  if (p.regra.couvertValor > 0 && dentroDaJanela(p.abertura.dia, p.abertura.hhmm, p.regra.couvertDias, p.regra.couvertInicio, p.regra.couvertFim)) {
    out.push({ tipo: 'COUVERT', nome: 'Couvert', quantidade: pessoas, precoUnit: arred2(p.regra.couvertValor) });
  }
  const minimo = arred2(p.regra.consumacaoMinima * pessoas);
  if (minimo > 0 && p.consumo < minimo) out.push({ tipo: 'CONSUMACAO', nome: 'Consumação mínima (complemento)', quantidade: 1, precoUnit: arred2(minimo - p.consumo) });
  return out;
}

const PRODUTO_SERVICO: Record<Acrescimo['tipo'], { sku: string; nome: string }> = {
  COUVERT: { sku: SKU_COUVERT, nome: 'Couvert' },
  CONSUMACAO: { sku: SKU_CONSUMACAO, nome: 'Consumação mínima' },
  ENTREGA: { sku: SKU_TAXA_ENTREGA, nome: 'Taxa de entrega' },
};

/** Produto de serviço (sem estoque, fora do PDV e da loja) para cobrar o acréscimo. */
export async function produtoDeServico(empresaId: string, tipo: Acrescimo['tipo']): Promise<string> {
  const { sku, nome } = PRODUTO_SERVICO[tipo];
  const achou = await prisma.produto.findFirst({ where: { empresaId, sku }, select: { id: true, status: true } });
  if (achou) {
    if (achou.status !== 'ATIVO') await prisma.produto.update({ where: { id: achou.id }, data: { status: 'ATIVO' } });
    return achou.id;
  }
  try {
    return (await prisma.produto.create({ data: { empresaId, nome, sku, custo: 0, precoVenda: 0, unidade: 'UN', status: 'ATIVO', controlaEstoque: false, disponivelPdv: false, mostrarNoClube: false, descricao: 'Criado automaticamente para os acréscimos da conta (mesas e delivery).' }, select: { id: true } })).id;
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e;
    return (await prisma.produto.findFirstOrThrow({ where: { empresaId, sku }, select: { id: true } })).id;
  }
}

/** Acréscimos que a conta ainda vai receber ao fechar (couvert, consumação mínima, entrega). Só calcula. */
export async function acrescimosPrevistos(empresaId: string, c: Prisma.ComandaGetPayload<{ include: { itens: true } }>) {
  const pagos = new Set(c.itens.filter((i) => i.acrescimo && i.vendaId && !i.canceladoEm).map((i) => i.acrescimo!));
  const consumo = arred2(c.itens.filter((i) => !i.canceladoEm && !i.acrescimo).reduce((s, i) => s + Number(i.quantidade) * Number(i.precoUnit), 0));
  const regraDb = await obterOperacao(empresaId, c.filialId);
  const regra = regraDb ? { couvertValor: Number(regraDb.couvertValor), couvertDias: regraDb.couvertDias, couvertInicio: regraDb.couvertInicio, couvertFim: regraDb.couvertFim, consumacaoMinima: Number(regraDb.consumacaoMinima) } : null;
  const entrega = c.tipo === 'ENTREGA' ? await prisma.pedidoDelivery.findFirst({ where: { empresaId, comandaId: c.id }, select: { taxaEntrega: true, modalidade: true } }) : null;
  return acrescimosDaConta({ tipo: c.tipo, consumo, pessoas: c.pessoas, regra, abertura: horaLocal(c.abertaEm, await fusoDaFilial(empresaId, c.filialId)), taxaEntrega: entrega && entrega.modalidade === 'ENTREGA' ? Number(entrega.taxaEntrega) : 0 })
    .filter((a) => !pagos.has(a.tipo));
}

/**
 * Grava os acréscimos na conta (idempotente): linhas de acréscimo ainda não pagas são
 * refeitas; as já pagas ficam como estão (nada é cobrado duas vezes).
 */
export async function aplicarAcrescimos(empresaId: string, comandaId: string, usuarioId: string) {
  const c = await prisma.comanda.findFirst({ where: { id: comandaId, empresaId }, include: { itens: true } });
  if (!c) throw NaoEncontrado('Comanda não encontrada.');
  const lista = await acrescimosPrevistos(empresaId, c);
  const ids = new Map<string, string>();
  for (const a of lista) ids.set(a.tipo, await produtoDeServico(empresaId, a.tipo));
  await prisma.$transaction(async (tx) => {
    await tx.comandaItem.deleteMany({ where: { empresaId, comandaId: c.id, acrescimo: { not: null }, vendaId: null } });
    for (const a of lista) {
      await tx.comandaItem.create({ data: { empresaId, comandaId: c.id, produtoId: ids.get(a.tipo)!, nome: a.nome, quantidade: a.quantidade, precoUnit: a.precoUnit, acrescimo: a.tipo, statusCozinha: null, lancadoPorId: usuarioId } });
    }
  });
  return lista;
}

// ---------------------------------------------------------------------------
// Ficha técnica: falta de ingredientes
// ---------------------------------------------------------------------------

export interface Falta { produtoId: string; nome: string; unidade: string; precisa: number; tem: number; falta: number }

/**
 * Ingredientes que não dão para os pratos já pedidos e ainda não pagos na loja (mais o
 * pedido novo, se vier). A baixa acontece uma vez só, na venda (composição do KIT).
 */
export async function faltasDeIngredientes(empresaId: string, filialId: string, novo?: { produtoId: string; quantidade: number }): Promise<Falta[]> {
  const pendentes = await prisma.comandaItem.findMany({ where: { empresaId, canceladoEm: null, vendaId: null, acrescimo: null, comanda: { filialId, status: { in: ['ABERTA', 'FECHANDO'] } } }, select: { produtoId: true, quantidade: true } });
  const pedidos = new Map<string, number>();
  for (const i of [...pendentes.map((x) => ({ produtoId: x.produtoId, quantidade: Number(x.quantidade) })), ...(novo ? [novo] : [])]) pedidos.set(i.produtoId, (pedidos.get(i.produtoId) ?? 0) + i.quantidade);
  if (!pedidos.size) return [];
  // Feito em fornada (pão, bolo): os ingredientes já saíram na produção; a venda baixa o produto pronto.
  const comp = await prisma.composicaoKit.findMany({ where: { empresaId, kitProdutoId: { in: [...pedidos.keys()] }, NOT: { kitProduto: { tipoProduto: { codigo: { in: TIPOS_FORNADA } } } } }, select: { kitProdutoId: true, ingredienteProdutoId: true, quantidadePorKit: true } });
  if (!comp.length) return [];
  const precisa = new Map<string, number>();
  for (const c of comp) precisa.set(c.ingredienteProdutoId, (precisa.get(c.ingredienteProdutoId) ?? 0) + Number(c.quantidadePorKit) * (pedidos.get(c.kitProdutoId) ?? 0));
  const ids = [...precisa.keys()];
  const [prods, est] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true, unidade: true, controlaEstoque: true } }),
    prisma.estoque.findMany({ where: { empresaId, filialId, produtoId: { in: ids } }, select: { produtoId: true, quantidade: true } }),
  ]);
  const tem = new Map(est.map((e) => [e.produtoId, Number(e.quantidade)]));
  return prods.filter((p) => p.controlaEstoque).map((p) => {
    const q = Math.round(precisa.get(p.id)! * 1000) / 1000; const t = tem.get(p.id) ?? 0;
    return { produtoId: p.id, nome: p.nome, unidade: p.unidade, precisa: q, tem: t, falta: Math.round((q - t) * 1000) / 1000 };
  }).filter((f) => f.falta > 1e-9).sort((a, b) => b.falta - a.falta);
}

/** Pratos com ficha técnica que não são do tipo KIT: a venda baixa o prato e não os ingredientes. Com rendimento declarado é de propósito: feito em fornada. */
export async function fichasSemBaixa(empresaId: string) {
  const linhas = await prisma.$queryRaw<Array<{ id: string; nome: string; ingredientes: number }>>(Prisma.sql`
    SELECT p."id", p."nome", COUNT(ck."id")::int AS ingredientes FROM "Produto" p
    JOIN "ComposicaoKit" ck ON ck."kitProdutoId" = p."id"
    LEFT JOIN "TipoProduto" t ON t."id" = p."tipoProdutoId"
    WHERE p."empresaId" = ${empresaId} AND p."status" = 'ATIVO' AND p."enviaCozinha" = true AND p."rendimentoReceita" IS NULL AND COALESCE(t."codigo"::text, '') <> 'KIT'
    GROUP BY 1, 2 ORDER BY 2 LIMIT 500`);
  return linhas;
}
