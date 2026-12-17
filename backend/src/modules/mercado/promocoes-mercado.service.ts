/**
 * Fase 3 · 3.1/3.4 — promoções do mercado no banco: cadastro, consulta do caixa, etiquetas e a
 * rebaixa automática de lotes perto de vencer (vira uma regra de oferta, uma por lote).
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { parametroNumero } from '../parametros/parametros.service.js';
import { calcularPromocoesMercado, descricaoRegra, regraVigente, type RegraPromo } from './promocoes-mercado.js';
import { painelValidade } from './mercado.service.js';
import { zDataReal } from '../../lib/data-calendario.js';

type Db = Prisma.TransactionClient | typeof prisma;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export function paraRegra(r: { id: string; nome: string; tipo: string; alvo: string; alvoIds: string[]; leve: number | null; pague: number | null; quantidadeMinima: Prisma.Decimal | null; percentual: Prisma.Decimal | null; preco: Prisma.Decimal | null; prioridade: number; acumula: boolean; inicio: Date; fim: Date; todasFiliais: boolean; filialIds: string[]; diasSemana: number[]; horaInicio: string | null; horaFim: string | null }): RegraPromo {
  return {
    id: r.id, nome: r.nome, tipo: r.tipo as RegraPromo['tipo'], alvo: r.alvo as RegraPromo['alvo'], alvoIds: r.alvoIds, leve: r.leve, pague: r.pague,
    quantidadeMinima: r.quantidadeMinima == null ? null : Number(r.quantidadeMinima), percentual: r.percentual == null ? null : Number(r.percentual), preco: r.preco == null ? null : Number(r.preco),
    prioridade: r.prioridade, acumula: r.acumula, inicio: r.inicio, fim: r.fim, todasFiliais: r.todasFiliais, filialIds: r.filialIds, diasSemana: r.diasSemana, horaInicio: r.horaInicio, horaFim: r.horaFim,
  };
}

/** Regras ATIVAS dentro das datas (o dia/horário/filial é conferido no cálculo). */
export async function carregarRegrasPromocionais(db: Db, empresaId: string, agora: Date): Promise<RegraPromo[]> {
  const lista = await db.regraPromocional.findMany({ where: { empresaId, status: 'ATIVA', inicio: { lte: agora }, fim: { gt: agora } }, take: 1000 });
  return lista.map(paraRegra);
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora no formato HH:MM.');
export const RegraEntrada = z.object({
  nome: z.string().trim().min(3).max(80),
  tipo: z.enum(['LEVE_PAGUE', 'ATACADO', 'PERCENTUAL', 'PRECO_FIXO']),
  alvo: z.enum(['PRODUTO', 'CATEGORIA', 'MARCA', 'TODOS']),
  alvoIds: z.array(z.string().trim().min(1).max(80)).max(500).default([]),
  leve: z.number().int().min(2).max(100).optional().nullable(),
  pague: z.number().int().min(0).max(99).optional().nullable(),
  quantidadeMinima: z.number().positive().max(100000).optional().nullable(),
  percentual: z.number().gt(0).max(90).optional().nullable(),
  preco: z.number().positive().max(1_000_000).optional().nullable(),
  prioridade: z.number().int().min(0).max(1000).default(0),
  acumula: z.boolean().default(false),
  inicio: zDataReal(), fim: zDataReal(),
  todasFiliais: z.boolean().default(true), filialIds: z.array(z.string()).max(500).default([]),
  diasSemana: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  horaInicio: hhmm.optional().nullable(), horaFim: hhmm.optional().nullable(),
});
export type RegraEntradaT = z.infer<typeof RegraEntrada>;

/** Confere a regra (não deixa salvar uma promoção que não faz sentido). */
export async function validarRegra(empresaId: string, d: RegraEntradaT) {
  if (d.fim <= d.inicio) throw new ErroDeNegocio('O fim da promoção precisa ser depois do início.', 422);
  if (d.alvo !== 'TODOS' && !d.alvoIds.length) throw new ErroDeNegocio('Escolha os produtos, grupos ou marcas da promoção.', 422);
  if (d.tipo === 'LEVE_PAGUE' && !(d.leve && d.pague != null && d.leve > d.pague)) throw new ErroDeNegocio('No "leve X pague Y", X precisa ser maior que Y.', 422);
  if (d.tipo === 'ATACADO' && !(d.quantidadeMinima && (d.preco || d.percentual))) throw new ErroDeNegocio('No atacado, informe a quantidade mínima e o preço ou o percentual.', 422);
  if (d.tipo === 'ATACADO' && d.preco && d.alvo !== 'PRODUTO') throw new ErroDeNegocio('Preço de atacado é por produto. Para grupo ou marca, use percentual.', 422);
  if (d.tipo === 'PERCENTUAL' && !d.percentual) throw new ErroDeNegocio('Informe o percentual de desconto.', 422);
  if (d.tipo === 'PRECO_FIXO' && !(d.preco && d.alvo === 'PRODUTO')) throw new ErroDeNegocio('Preço de oferta é por produto: escolha os produtos e o preço.', 422);
  if ((d.horaInicio && !d.horaFim) || (!d.horaInicio && d.horaFim)) throw new ErroDeNegocio('Informe o horário de início e de fim (ou nenhum).', 422);
  if (!d.todasFiliais) {
    if (!d.filialIds.length) throw new ErroDeNegocio('Escolha as filiais da promoção.', 422);
    const n = await prisma.filial.count({ where: { empresaId, id: { in: d.filialIds } } });
    if (n !== new Set(d.filialIds).size) throw NaoEncontrado('Filial não encontrada.');
  }
  if (d.alvo === 'PRODUTO') {
    const n = await prisma.produto.count({ where: { empresaId, id: { in: d.alvoIds } } });
    if (n !== new Set(d.alvoIds).size) throw NaoEncontrado('Produto da promoção não encontrado.');
  }
  if (d.alvo === 'CATEGORIA') {
    const n = await prisma.categoria.count({ where: { empresaId, id: { in: d.alvoIds } } });
    if (n !== new Set(d.alvoIds).size) throw NaoEncontrado('Grupo da promoção não encontrado.');
  }
}

/** Consulta do caixa: descontos das promoções do mercado para o carrinho (o servidor recalcula na venda). */
export async function promocoesDoCarrinho(empresaId: string, filialId: string, itens: Array<{ produtoId: string; quantidade: number; precoUnitario: number; desconto?: number; jaTemPromocao?: boolean }>, agora = new Date()) {
  const regras = await carregarRegrasPromocionais(prisma, empresaId, agora);
  if (!regras.length || !itens.length) return { descontos: [], total: 0 };
  const produtos = await prisma.produto.findMany({ where: { empresaId, id: { in: [...new Set(itens.map((i) => i.produtoId))] } }, select: { id: true, categoriaId: true, marca: true } });
  const pp = new Map(produtos.map((p) => [p.id, p]));
  const linhas = itens.map((i, idx) => ({ idx, produtoId: i.produtoId, categoriaId: pp.get(i.produtoId)?.categoriaId ?? null, marca: pp.get(i.produtoId)?.marca ?? null, quantidade: i.quantidade, precoUnitario: i.precoUnitario, total: r2(i.precoUnitario * i.quantidade - (i.desconto ?? 0)), jaTemPromocao: !!i.jaTemPromocao }));
  const descontos = calcularPromocoesMercado(linhas, regras, { filialId, agora });
  return { descontos, total: r2(descontos.reduce((t, d) => t + d.desconto, 0)) };
}

/** Consulta de preço (terminal ou leitor do caixa): preço normal, oferta e promoções que valem agora. */
export async function consultaPreco(empresaId: string, filialId: string, codigo: string, agora = new Date()) {
  const c = codigo.trim();
  const produto = await prisma.produto.findFirst({
    where: { empresaId, status: 'ATIVO', OR: [{ codigoBarras: c }, { sku: c }, { codigosBarras: { some: { codigo: c } } }] },
    select: { id: true, nome: true, unidade: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, categoriaId: true, marca: true, filiaisConfig: { where: { filialId }, select: { precoVenda: true } } },
  });
  if (!produto) throw NaoEncontrado('Produto não encontrado.');
  const precoBase = Number(produto.filiaisConfig[0]?.precoVenda ?? produto.precoVenda);
  const oferta = produto.precoPromocional != null && (!produto.promocaoInicio || produto.promocaoInicio <= agora) && (!produto.promocaoFim || produto.promocaoFim >= agora) ? Number(produto.precoPromocional) : null;
  const regras = (await carregarRegrasPromocionais(prisma, empresaId, agora)).filter((r) => regraVigente(r, filialId, agora) && (r.alvo === 'TODOS' || (r.alvo === 'PRODUTO' && r.alvoIds.includes(produto.id)) || (r.alvo === 'CATEGORIA' && !!produto.categoriaId && r.alvoIds.includes(produto.categoriaId)) || (r.alvo === 'MARCA' && !!produto.marca && r.alvoIds.some((m) => m.toLowerCase() === produto.marca!.toLowerCase()))));
  return { produtoId: produto.id, nome: produto.nome, unidade: produto.unidade, preco: precoBase, oferta, promocoes: regras.sort((a, b) => b.prioridade - a.prioridade).map((r) => ({ id: r.id, descricao: descricaoRegra(r), ate: r.fim })) };
}

/** Etiquetas das ofertas vigentes (preço "de/por") para imprimir na gôndola. */
export async function etiquetasDeOferta(empresaId: string, filialId: string, agora = new Date()) {
  const regras = (await carregarRegrasPromocionais(prisma, empresaId, agora)).filter((r) => r.alvo === 'PRODUTO' && regraVigente(r, filialId, agora));
  const ids = [...new Set(regras.flatMap((r) => r.alvoIds))];
  const produtos = ids.length ? await prisma.produto.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true, codigoBarras: true, unidade: true, precoVenda: true, filiaisConfig: { where: { filialId }, select: { precoVenda: true } } } }) : [];
  return regras.flatMap((r) => r.alvoIds.map((pid) => {
    const p = produtos.find((x) => x.id === pid);
    if (!p) return null;
    const de = Number(p.filiaisConfig[0]?.precoVenda ?? p.precoVenda);
    return { regraId: r.id, produtoId: pid, nome: p.nome, codigoBarras: p.codigoBarras, unidade: p.unidade, de, por: r.tipo === 'PRECO_FIXO' ? r.preco : null, chamada: descricaoRegra(r), validaAte: r.fim };
  }).filter(Boolean));
}

/**
 * Rebaixa automática por validade (parâmetros mercado.rebaixaValidadeDias e mercado.rebaixaValidadePercentual):
 * produto com lote vencendo em até N dias ganha uma oferta de X% na filial do lote até a validade.
 * Uma regra por lote (origem VALIDADE, referência = lote): rodar de novo não duplica.
 */
export async function aplicarRebaixaPorValidade(empresaId: string, agora = new Date()) {
  const dias = await parametroNumero(empresaId, 'mercado.rebaixaValidadeDias');
  const pct = await parametroNumero(empresaId, 'mercado.rebaixaValidadePercentual');
  if (!(dias > 0 && pct > 0)) return { criadas: 0 };
  const painel = await painelValidade(empresaId, { dias, agora });
  let criadas = 0;
  for (const l of painel.itens) {
    if (l.diasParaVencer < 0 || l.saldo <= 0) continue;
    const precoVenda = Number(l.precoVenda ?? 0);
    if (!(precoVenda > 0)) continue;
    try {
      await prisma.regraPromocional.create({ data: {
        empresaId, nome: `Validade próxima (lote ${l.numero ?? 's/ nº'})`, tipo: 'PRECO_FIXO', alvo: 'PRODUTO', alvoIds: [String(l.produtoId)], preco: r2(precoVenda * (1 - pct / 100)),
        prioridade: 900, inicio: agora, fim: new Date(new Date(l.validade as Date).getTime() + 86_400_000), todasFiliais: false, filialIds: [String(l.filialId)], origem: 'VALIDADE', referencia: String(l.loteId),
      } });
      criadas++;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
  }
  return { criadas };
}

/** Roda a rebaixa em todas as empresas que ligaram o parâmetro (uma vez a cada 6 h). */
export async function aplicarRebaixaEmTodas(agora = new Date()) {
  const empresas = await prisma.parametro.findMany({ where: { chave: 'mercado.rebaixaValidadeDias' }, select: { empresaId: true }, distinct: ['empresaId'] });
  let criadas = 0;
  for (const e of empresas) criadas += (await aplicarRebaixaPorValidade(e.empresaId, agora)).criadas;
  return { empresas: empresas.length, criadas };
}

let timerRebaixa: NodeJS.Timeout | null = null;
export function iniciarAgendadorDeRebaixa(log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }) {
  if (process.env.REBAIXA_VALIDADE_AGENDADA === 'false' || timerRebaixa) return;
  const rodar = () => aplicarRebaixaEmTodas().then((r) => r.criadas && log.info(r, 'rebaixa por validade aplicada')).catch((err) => log.warn({ err: err instanceof Error ? err.message : 'erro' }, 'falha na rebaixa por validade'));
  void rodar();
  timerRebaixa = setInterval(rodar, 6 * 3600_000);
  timerRebaixa.unref();
}
export function pararAgendadorDeRebaixa() { if (timerRebaixa) clearInterval(timerRebaixa); timerRebaixa = null; }
