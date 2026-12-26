/**
 * Crediário no fluxo de caixa e nas contas a receber.
 *
 * A parcela tem um único lançamento no Financeiro, com o valor cheio, que só vira PAGO quando ela é
 * quitada. O dinheiro, porém, entra a cada recebimento (inclusive parcial), e parte da dívida pode
 * ser abatida por devolução, sem dinheiro nenhum. Regras, aplicadas na leitura (valem também para o
 * que já estava gravado):
 *  - cada recebimento conta no caixa no dia em que foi feito, pelo que abateu da parcela (multa e
 *    juros têm lançamento próprio);
 *  - a quitação não conta de novo o que já entrou;
 *  - abatimento por devolução não é entrada nem saída de caixa;
 *  - a parcela em aberto vale, nas contas a receber, só o que ainda falta.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { descontarValesRecebidos } from './devolucoes.js';

/** `CrediarioRecebimento.forma` do abatimento por devolução (não é dinheiro recebido). */
export const FORMA_ABATIMENTO = 'DEVOLUCAO';
/** `Financeiro.categoria` do abatimento: dedução da receita no DRE, fora do caixa. */
export const CATEGORIA_ABATIMENTO = 'devolucoes-crediario';

type Db = Prisma.TransactionClient | typeof prisma;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface LancamentoRealizado {
  tipo: string;
  categoria: string;
  valor: unknown;
  vendaId: string | null;
  createdAt: Date;
  pagoEm: Date | null;
}

/** O que entrou e saiu de verdade no período (datas inclusivas), pela data do pagamento. */
export async function realizadoNoCaixa(empresaId: string, p: { de: Date; ate: Date; filialId?: string | null }): Promise<LancamentoRealizado[]> {
  const periodo = { gte: p.de, lte: p.ate };
  const daFilial = p.filialId ? { filialId: p.filialId } : {};
  const [pagos, recebimentos] = await Promise.all([
    prisma.financeiro.findMany({
      // Sem data de pagamento (vendas e lançamentos antigos), vale a data de criação.
      where: { empresaId, ...daFilial, status: 'PAGO', categoria: { not: CATEGORIA_ABATIMENTO }, OR: [{ pagoEm: periodo }, { pagoEm: null, createdAt: periodo }] },
      select: { id: true, tipo: true, categoria: true, valor: true, vendaId: true, createdAt: true, pagoEm: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.crediarioRecebimento.findMany({
      where: { empresaId, estornadoEm: null, forma: { not: FORMA_ABATIMENTO }, principal: { gt: 0 }, createdAt: periodo, parcela: { financeiroId: { not: null }, contrato: daFilial } },
      select: { principal: true, createdAt: true, parcela: { select: { contrato: { select: { vendaId: true } } } } },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const jaNosRecebimentos = await baixadoPorParcela(empresaId, pagos.filter((l) => l.categoria === 'crediario').map((l) => l.id));
  const lancamentos: LancamentoRealizado[] = [];
  for (const l of pagos) {
    const baixado = jaNosRecebimentos.get(l.id);
    // Sobra só na parcela antiga baixada pelo Financeiro sem registro no crediário.
    const valor = baixado ? r2(Number(l.valor) - baixado.total) : Number(l.valor);
    if (!baixado || valor > 0) lancamentos.push({ ...l, valor });
  }
  for (const r of recebimentos) {
    lancamentos.push({ tipo: 'RECEITA', categoria: 'crediario', valor: Number(r.principal), vendaId: r.parcela.contrato.vendaId, createdAt: r.createdAt, pagoEm: r.createdAt });
  }
  return descontarValesRecebidos(empresaId, lancamentos);
}

/** Por lançamento de parcela: quanto já foi baixado e quanto disso foi abatido por devolução. */
export async function baixadoPorParcela(empresaId: string, financeiroIds: string[]): Promise<Map<string, { total: number; abatido: number }>> {
  const mapa = new Map<string, { total: number; abatido: number }>();
  // Em blocos: o Postgres aceita no máximo 32.767 parâmetros por consulta.
  for (let i = 0; i < financeiroIds.length; i += 5000) {
    const parcelas = await prisma.crediarioParcela.findMany({
      where: { empresaId, financeiroId: { in: financeiroIds.slice(i, i + 5000) } },
      select: { financeiroId: true, recebimentos: { where: { estornadoEm: null }, select: { principal: true, forma: true } } },
    });
    for (const p of parcelas) {
      const soma = (lista: typeof p.recebimentos) => r2(lista.reduce((s, r) => s + Number(r.principal), 0));
      mapa.set(p.financeiroId!, { total: soma(p.recebimentos), abatido: soma(p.recebimentos.filter((r) => r.forma === FORMA_ABATIMENTO)) });
    }
  }
  return mapa;
}

/** Parcelas em aberto já pagas ou abatidas em parte: quanto descontar de cada lançamento a receber. */
export async function descontoDasParcelasAbertas(empresaId: string, p: { filialId?: string | null; vencimento?: Prisma.DateTimeFilter } = {}): Promise<{ total: number; quantoFoiPago: (financeiroId: string) => number }> {
  const parcelas = await prisma.crediarioParcela.findMany({
    where: { empresaId, status: 'ABERTA', valorPago: { gt: 0 }, financeiroId: { not: null }, ...(p.vencimento ? { vencimento: p.vencimento } : {}), contrato: { status: 'ABERTO', ...(p.filialId ? { filialId: p.filialId } : {}) } },
    select: { financeiroId: true, valorPago: true },
  });
  const mapa = new Map(parcelas.map((x) => [x.financeiroId!, Number(x.valorPago)]));
  return { total: r2([...mapa.values()].reduce((s, v) => s + v, 0)), quantoFoiPago: (id) => mapa.get(id) ?? 0 };
}

/** Quanto falta receber de um lançamento: o valor cheio ou, na parcela paga em parte, o saldo. */
export async function saldoDoTitulo(db: Db, empresaId: string, titulo: { id: string; valor: unknown }): Promise<number> {
  const parcela = await db.crediarioParcela.findFirst({ where: { empresaId, financeiroId: titulo.id, status: 'ABERTA' }, select: { valorPago: true } });
  return r2(Number(titulo.valor) - Number(parcela?.valorPago ?? 0));
}
