/**
 * Rotatividade (turnover) da equipe: uma conta só para RH, relatório pronto e Radar.
 *
 *   rotatividade = ((admissões + desligamentos) ÷ 2) ÷ quadro médio × 100
 *   quadro médio = (quadro no início + quadro no fim do período) ÷ 2
 *
 * Antes cada tela tinha a sua fórmula e o mesmo mês aparecia com números diferentes.
 */
import { prisma } from '../../lib/prisma.js';

/** Situações de quem não faz mais parte do quadro. */
const FORA_DO_QUADRO = ['DESLIGADO', 'ARQUIVADO', 'INATIVO'];

export interface Rotatividade {
  admissoes: number;
  desligamentos: number;
  quadroInicio: number;
  quadroFim: number;
  /** Percentual; `null` quando não há equipe no período para servir de base. */
  percentual: number | null;
}

export async function rotatividadeDoPeriodo(
  empresaId: string,
  periodo: { inicio?: Date; fim?: Date },
  filialId?: string,
): Promise<Rotatividade> {
  const { inicio, fim } = periodo;
  const pessoas = await prisma.funcionario.findMany({
    where: { empresaId, ...(filialId ? { filialId } : {}) },
    select: { status: true, dataAdmissao: true, dataDesligamento: true },
  });
  let admissoes = 0;
  let desligamentos = 0;
  let quadroFim = 0;
  for (const p of pessoas) {
    const saiu = FORA_DO_QUADRO.includes(p.status);
    // Saída sem data não entra na conta: não dá para saber em que período foi.
    if (saiu && !p.dataDesligamento) continue;
    const desligadoEm = saiu ? p.dataDesligamento : null;
    if (fim && p.dataAdmissao && p.dataAdmissao > fim) continue;
    if (p.dataAdmissao && (!inicio || p.dataAdmissao >= inicio)) admissoes += 1;
    if (desligadoEm && (!inicio || desligadoEm >= inicio) && (!fim || desligadoEm <= fim)) desligamentos += 1;
    if (!desligadoEm || (fim && desligadoEm > fim)) quadroFim += 1;
  }
  const quadroInicio = Math.max(0, quadroFim - admissoes + desligamentos);
  const quadroMedio = (quadroInicio + quadroFim) / 2;
  return {
    admissoes, desligamentos, quadroInicio, quadroFim,
    percentual: quadroMedio > 0 ? Math.round(((admissoes + desligamentos) / 2 / quadroMedio) * 1000) / 10 : null,
  };
}
