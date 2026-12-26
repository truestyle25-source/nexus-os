/**
 * Metas de venda: o realizado vem das vendas.
 *
 * Meta de RECEITA (o tipo da tela Metas) ou de VENDAS, com período de um mês (AAAA-MM), mostra as
 * vendas finalizadas do mês menos as devoluções, só da loja, do setor ou da pessoa da meta.
 *
 * A conta é feita na leitura. Antes a venda somava o próprio valor dentro da meta: só no tipo
 * VENDAS (que a tela não oferece), em todas as lojas ao mesmo tempo, e uma meta pequena estourava
 * o campo do percentual e impedia a venda de ser gravada.
 *
 * Mês sem nenhuma venda na empresa: vale o valor digitado (quem não vende pelo NEXUS lança à mão).
 */
import type { Prisma } from '@prisma/client';
import { devolucoesDoPeriodo, totalDevolvido } from './devolucoes.js';
import { centavos, condicaoPeriodoVenda, filtroCreatedAt, lerPeriodo } from './periodo-relatorio.js';
import { prisma } from './prisma.js';

const TIPOS_DE_VENDA = ['VENDAS', 'RECEITA'];

export interface MetaLida {
  empresaId: string;
  tipo: string;
  periodo: string;
  metaValor: unknown;
  realizado: unknown;
  percentual: unknown;
  diferenca?: unknown;
  status: string;
  filialId: string | null;
  setorId: string | null;
  funcionarioId: string | null;
}

export function metaVemDasVendas(m: { tipo: string; periodo: string }): boolean {
  return TIPOS_DE_VENDA.includes(m.tipo.toUpperCase()) && /^\d{4}-(0[1-9]|1[0-2])$/.test(m.periodo);
}

export function statusDaMeta(percentual: number): string {
  return percentual >= 100 ? 'ATINGIDA' : percentual >= 90 ? 'QUASE_ATINGIDA' : percentual < 75 ? 'EM_RISCO' : 'EM_ANDAMENTO';
}

/** Percentual, diferença e situação de uma meta a partir do realizado. */
export function apurarMeta(realizado: number, metaValor: number): { percentual: number; diferenca: number; status: string } {
  const percentual = metaValor > 0 ? Math.min(999.99, centavos((realizado / metaValor) * 100)) : 0;
  return { percentual, diferenca: centavos(realizado - metaValor), status: statusDaMeta(percentual) };
}

/** Devolve as mesmas metas; as que somam vendas vêm com o realizado do mês e `automatica: true`. */
export async function metasComVendas<T extends MetaLida>(empresaId: string, metas: T[]): Promise<Array<T & { automatica?: boolean }>> {
  const deVenda = metas.filter(metaVemDasVendas);
  if (!deVenda.length) return metas;

  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { fusoHorario: true } });
  const idsFuncionarios = [...new Set(deVenda.map((m) => m.funcionarioId).filter((id): id is string => Boolean(id)))];
  // A venda guarda o usuário; a meta guarda o cadastro de funcionário.
  const usuarios = new Map(
    idsFuncionarios.length
      ? (await prisma.funcionario.findMany({ where: { empresaId, id: { in: idsFuncionarios } }, select: { id: true, usuarioId: true } })).map((f) => [f.id, f.usuarioId])
      : [],
  );

  const doPeriodo = new Map<string, Promise<{ onde: Prisma.VendaWhereInput; datas: ReturnType<typeof filtroCreatedAt>; temVenda: boolean }>>();
  const lerMes = (periodo: string) => {
    const pronto = doPeriodo.get(periodo);
    if (pronto) return pronto;
    const consulta = (async () => {
      const [ano, mes] = periodo.split('-').map(Number);
      const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
      const p = lerPeriodo(`${periodo}-01`, `${periodo}-${ultimoDia}`);
      const onde: Prisma.VendaWhereInput = { empresaId, status: 'FINALIZADA', AND: [condicaoPeriodoVenda(p, empresa?.fusoHorario) as Prisma.VendaWhereInput] };
      const primeira = await prisma.venda.findFirst({ where: onde, select: { id: true } });
      return { onde, datas: filtroCreatedAt(p, empresa?.fusoHorario), temVenda: Boolean(primeira) };
    })();
    doPeriodo.set(periodo, consulta);
    return consulta;
  };

  const somas = new Map<string, Promise<number>>();
  const somar = (m: T, mes: Awaited<ReturnType<typeof lerMes>>) => {
    const chave = [m.periodo, m.filialId, m.setorId, m.funcionarioId].join('|');
    const pronta = somas.get(chave);
    if (pronta) return pronta;
    const consulta = (async () => {
      const alcance: Prisma.VendaWhereInput = {
        ...(m.filialId ? { filialId: m.filialId } : {}),
        ...(m.setorId ? { setorId: m.setorId } : {}),
      };
      if (m.funcionarioId) {
        const usuarioId = usuarios.get(m.funcionarioId);
        if (!usuarioId) return 0;
        // Quem atendeu; sem vendedor informado, quem registrou (a mesma regra da comissão).
        alcance.OR = [{ vendedorId: usuarioId }, { vendedorId: null, funcionarioId: usuarioId }];
      }
      const [vendas, devolucoes] = await Promise.all([
        prisma.venda.aggregate({ where: { AND: [mes.onde, alcance] }, _sum: { total: true } }),
        devolucoesDoPeriodo(empresaId, mes.datas, alcance),
      ]);
      return centavos(Math.max(0, Number(vendas._sum.total ?? 0) - totalDevolvido(devolucoes).valor));
    })();
    somas.set(chave, consulta);
    return consulta;
  };

  return Promise.all(metas.map(async (m) => {
    if (!metaVemDasVendas(m)) return m;
    const mes = await lerMes(m.periodo);
    if (!mes.temVenda) return m;
    const realizado = await somar(m, mes);
    const apurada = apurarMeta(realizado, Number(m.metaValor));
    // Pausada e cancelada são decisão de quem cuida da meta: a venda não muda a situação delas.
    const status = m.status === 'PAUSADA' || m.status === 'CANCELADA' ? m.status : apurada.status;
    return { ...m, realizado, percentual: apurada.percentual, diferenca: apurada.diferenca, status, automatica: true };
  }));
}
