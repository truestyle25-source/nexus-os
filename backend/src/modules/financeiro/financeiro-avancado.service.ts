/**
 * Fase 2 · 2.4 — Financeiro: histórico de baixas e estornos, pagamento duplicado ou com valor
 * diferente, contas recorrentes, conciliação do cartão com o extrato e relatório de divergências.
 *
 * Idempotência: cada evento tem uma `chave` única por empresa (ex.: "ASAAS:pay_123:BAIXA"). Aviso
 * repetido do provedor ou clique duplo não gera um segundo registro nem uma segunda baixa.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { logDe } from '../../lib/logger.js';

const log = logDe('financeiro-avancado');
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
type Db = Prisma.TransactionClient | typeof prisma;

export type TipoMovimento = 'BAIXA' | 'ESTORNO' | 'DUPLICADO' | 'VALOR_DIVERGENTE';

/** Registra o evento uma única vez (pela chave). Devolve false quando já existia. */
export async function registrarMovimento(db: Db, m: { empresaId: string; financeiroId: string; tipo: TipoMovimento; valor: number; origem: string; idPagamento?: string | null; chave: string; motivo?: string | null; usuarioId?: string | null }): Promise<boolean> {
  try {
    await db.financeiroMovimento.create({ data: { ...m, chave: m.chave.slice(0, 200), motivo: m.motivo?.slice(0, 300) ?? null, idPagamento: m.idPagamento?.slice(0, 100) ?? null } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
    throw e;
  }
}

export async function historicoDoLancamento(empresaId: string, financeiroId: string, filialId?: string | null) {
  const f = await prisma.financeiro.findFirst({ where: { id: financeiroId, empresaId, ...(filialId ? { filialId } : {}) }, select: { id: true } });
  if (!f) throw NaoEncontrado('Lançamento não encontrado.');
  const lista = await prisma.financeiroMovimento.findMany({ where: { empresaId, financeiroId }, orderBy: { createdAt: 'asc' } });
  const ids = [...new Set(lista.map((l) => l.usuarioId).filter(Boolean))] as string[];
  const usuarios = ids.length ? await prisma.usuario.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, nome: true } }) : [];
  return lista.map((l) => ({ id: l.id, tipo: l.tipo, valor: Number(l.valor), origem: l.origem, idPagamento: l.idPagamento, motivo: l.motivo, usuario: usuarios.find((u) => u.id === l.usuarioId)?.nome ?? null, em: l.createdAt }));
}

/* ------------------------------------------------------------------ Recorrências */

export const competencia = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
export function somarMeses(comp: string, n: number) {
  const [a, m] = comp.split('-').map(Number);
  const t = a * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
const PASSO: Record<string, number> = { MENSAL: 1, TRIMESTRAL: 3, ANUAL: 12 };

/** Competências que a recorrência deve ter até `ate` (inclusive), a partir do início. */
export function competenciasDevidas(r: { inicio: string; fim?: string | null; periodicidade: string }, ate: string): string[] {
  const passo = PASSO[r.periodicidade] ?? 1;
  const out: string[] = [];
  for (let c = r.inicio; c <= ate && (!r.fim || c <= r.fim) && out.length < 240; c = somarMeses(c, passo)) out.push(c);
  return out;
}

/**
 * Gera os lançamentos das recorrências ativas até o mês seguinte ao atual (a conta aparece com
 * antecedência). Seguro para rodar várias vezes: a competência é única por recorrência.
 */
export async function gerarRecorrencias(empresaId?: string, hoje = new Date()) {
  const ate = somarMeses(competencia(hoje), 1);
  const recs = await prisma.financeiroRecorrencia.findMany({ where: { ativa: true, ...(empresaId ? { empresaId } : {}) } });
  let criados = 0;
  for (const r of recs) {
    for (const c of competenciasDevidas(r, ate)) {
      if (r.ultimaGerada && c <= r.ultimaGerada) continue;
      const [a, m] = c.split('-').map(Number);
      const vencimento = new Date(Date.UTC(a, m - 1, Math.min(r.diaVencimento, 28), 15));
      try {
        await prisma.financeiro.create({ data: { empresaId: r.empresaId, filialId: r.filialId, tipo: r.tipo, categoria: r.categoria, centroCusto: r.centroCusto, descricao: `${r.descricao} (${c.slice(5)}/${c.slice(0, 4)})`, valor: r.valor, vencimento, status: 'PENDENTE', origem: 'AUTOMATICO', recorrenciaId: r.id, competencia: c } });
        criados++;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
      await prisma.financeiroRecorrencia.updateMany({ where: { id: r.id, OR: [{ ultimaGerada: null }, { ultimaGerada: { lt: c } }] }, data: { ultimaGerada: c } });
    }
  }
  return { recorrencias: recs.length, criados };
}

let timer: NodeJS.Timeout | null = null;
/** A cada 6 h (e ao subir). RECORRENCIAS_AGENDADAS=false desliga. */
export function iniciarAgendadorDeRecorrencias() {
  if (process.env.RECORRENCIAS_AGENDADAS === 'false' || timer) return;
  const rodar = () => gerarRecorrencias().then((r) => r.criados && log.info(r, 'contas recorrentes geradas')).catch((err) => log.warn({ err: err instanceof Error ? err.message : 'erro' }, 'falha ao gerar recorrências'));
  void rodar();
  timer = setInterval(rodar, 6 * 3600_000);
  timer.unref();
}
export function pararAgendadorDeRecorrencias() { if (timer) clearInterval(timer); timer = null; }

/* ------------------------------------------------------------------ Conciliação do cartão */

const FORMAS_CARTAO = ['CARTAO_CREDITO', 'CARTAO_DEBITO'] as const;

/**
 * Cartão × extrato: cada venda no cartão vira um recebimento esperado (valor menos a taxa da
 * adquirente padrão, na data do prazo dela). Os esperados do mesmo dia são somados (a adquirente
 * deposita o lote) e comparados com os créditos do extrato importado no dia (± 1 dia, ± 1%).
 */
export async function conciliacaoCartao(empresaId: string, p: { de: Date; ate: Date; contaId?: string | null; filialId?: string | null }) {
  const adq = await prisma.adquirente.findFirst({ where: { empresaId, ativa: true }, orderBy: [{ padrao: 'desc' }, { createdAt: 'asc' }] });
  const taxa = { CARTAO_DEBITO: Number(adq?.taxaDebito ?? 0), CARTAO_CREDITO: Number(adq?.taxaCredito ?? 0) };
  const prazo = { CARTAO_DEBITO: adq?.prazoDebitoDias ?? 1, CARTAO_CREDITO: adq?.prazoCreditoDias ?? 30 };
  const pagamentos = await prisma.vendaPagamento.findMany({
    where: { empresaId, forma: { in: [...FORMAS_CARTAO] }, status: 'CONFIRMADO', venda: { status: 'FINALIZADA', createdAt: { gte: p.de, lte: p.ate }, ...(p.filialId ? { filialId: p.filialId } : {}) } },
    select: { forma: true, valor: true, venda: { select: { id: true, createdAt: true } } },
  });
  const dia = (d: Date) => d.toISOString().slice(0, 10);
  const esperados = new Map<string, { data: string; bruto: number; taxa: number; liquido: number; vendas: number }>();
  for (const pg of pagamentos) {
    const forma = pg.forma as keyof typeof taxa;
    const quando = new Date(pg.venda.createdAt.getTime() + prazo[forma] * 86_400_000);
    const k = dia(quando);
    const e = esperados.get(k) ?? { data: k, bruto: 0, taxa: 0, liquido: 0, vendas: 0 };
    const bruto = Number(pg.valor);
    const t = r2((bruto * taxa[forma]) / 100);
    e.bruto += bruto; e.taxa += t; e.liquido += bruto - t; e.vendas++;
    esperados.set(k, e);
  }
  const datas = [...esperados.keys()].sort();
  const linhas = datas.length ? await prisma.extratoLinha.findMany({
    where: { empresaId, ...(p.contaId ? { contaId: p.contaId } : {}), valor: { gt: 0 }, data: { gte: new Date(new Date(datas[0]).getTime() - 2 * 86_400_000), lte: new Date(new Date(datas.at(-1)!).getTime() + 2 * 86_400_000) } },
    select: { id: true, data: true, valor: true, descricao: true },
  }) : [];
  const usadas = new Set<string>();
  const hoje = dia(new Date());
  const resultado = datas.map((k) => {
    const e = esperados.get(k)!;
    const liquido = r2(e.liquido);
    const alvo = new Date(`${k}T12:00:00Z`).getTime();
    const candidatas = linhas.filter((l) => !usadas.has(l.id) && Math.abs(new Date(l.data).getTime() - alvo) <= 1.5 * 86_400_000);
    const exata = candidatas.find((l) => Math.abs(Number(l.valor) - liquido) <= Math.max(0.05, liquido * 0.01));
    if (exata) usadas.add(exata.id);
    const status = exata ? 'CONCILIADO' : k > hoje ? 'A_RECEBER' : candidatas.length ? 'DIVERGENTE' : 'NAO_ENCONTRADO';
    return { data: k, vendas: e.vendas, bruto: r2(e.bruto), taxa: r2(e.taxa), esperado: liquido, recebido: exata ? Number(exata.valor) : null, diferenca: exata ? r2(Number(exata.valor) - liquido) : null, extratoLinhaId: exata?.id ?? null, status };
  });
  const soma = (s: string) => r2(resultado.filter((x) => x.status === s).reduce((t, x) => t + x.esperado, 0));
  return {
    adquirente: adq ? { nome: adq.nome, taxaDebito: taxa.CARTAO_DEBITO, taxaCredito: taxa.CARTAO_CREDITO, prazoDebitoDias: prazo.CARTAO_DEBITO, prazoCreditoDias: prazo.CARTAO_CREDITO } : null,
    semAdquirente: !adq,
    dias: resultado,
    totais: { esperado: r2(resultado.reduce((t, x) => t + x.esperado, 0)), conciliado: soma('CONCILIADO'), aReceber: soma('A_RECEBER'), divergente: soma('DIVERGENTE'), naoEncontrado: soma('NAO_ENCONTRADO') },
  };
}

/* ------------------------------------------------------------------ Divergências */

/** Lançamentos da filial que têm algum movimento registrado (o movimento não guarda a filial). */
async function idsDaFilial(empresaId: string, filialId: string): Promise<string[]> {
  const comMovimento = await prisma.financeiroMovimento.findMany({ where: { empresaId, tipo: { in: ['DUPLICADO', 'VALOR_DIVERGENTE'] } }, select: { financeiroId: true }, distinct: ['financeiroId'] });
  const daFilial = await prisma.financeiro.findMany({ where: { empresaId, filialId, id: { in: comMovimento.map((m) => m.financeiroId) } }, select: { id: true } });
  return daFilial.map((f) => f.id);
}

export async function relatorioDivergencias(empresaId: string, p: { de: Date; ate: Date; filialId?: string | null }) {
  const daFilial = p.filialId ? { filialId: p.filialId } : {};
  const movimentos = await prisma.financeiroMovimento.findMany({ where: { empresaId, ...(p.filialId ? { financeiroId: { in: await idsDaFilial(empresaId, p.filialId) } } : {}), tipo: { in: ['DUPLICADO', 'VALOR_DIVERGENTE'] }, createdAt: { gte: p.de, lte: p.ate } }, orderBy: { createdAt: 'desc' }, take: 500 });
  const ids = [...new Set(movimentos.map((m) => m.financeiroId))];
  const titulos = ids.length ? await prisma.financeiro.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, descricao: true, valor: true, status: true } }) : [];
  // Cobrança paga no provedor e lançamento ainda em aberto (aviso perdido).
  const pagosNoProvedor = await prisma.financeiro.findMany({
    where: { empresaId, ...daFilial, status: { in: ['PENDENTE', 'VENCIDO'] }, cobrancaStatus: { in: ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'approved'] } },
    select: { id: true, descricao: true, valor: true, cobrancaProvedor: true, cobrancaStatus: true }, take: 200,
  });
  const cartao = await conciliacaoCartao(empresaId, p);
  return {
    pagamentos: movimentos.map((m) => ({ tipo: m.tipo, valorRecebido: Number(m.valor), origem: m.origem, idPagamento: m.idPagamento, motivo: m.motivo, em: m.createdAt, lancamento: titulos.find((t) => t.id === m.financeiroId) ? { ...titulos.find((t) => t.id === m.financeiroId)!, valor: Number(titulos.find((t) => t.id === m.financeiroId)!.valor) } : null })),
    pagosNoProvedorEmAberto: pagosNoProvedor.map((f) => ({ ...f, valor: Number(f.valor) })),
    cartao: cartao.dias.filter((d) => d.status === 'DIVERGENTE' || d.status === 'NAO_ENCONTRADO'),
    totais: { duplicados: movimentos.filter((m) => m.tipo === 'DUPLICADO').length, valorDivergente: movimentos.filter((m) => m.tipo === 'VALOR_DIVERGENTE').length, emAberto: pagosNoProvedor.length, cartao: cartao.totais },
  };
}

export function validarRecorrencia(d: { inicio: string; fim?: string | null }) {
  if (d.fim && d.fim < d.inicio) throw new ErroDeNegocio('O fim da recorrência é antes do início.', 400);
}
