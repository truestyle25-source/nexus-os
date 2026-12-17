/**
 * Situações das férias (17/12/2026, pedido/aprovação/recusa).
 * - SOLICITADA: pedido aguardando o RH. Não marca escala, não muda status, não bloqueia ponto.
 * - RECUSADA / CANCELADA: não valem para nada (ficam no histórico).
 * - AGENDADA (aprovada), EM_ANDAMENTO, CONCLUIDA: férias de verdade.
 */
export const FERIAS_VALIDAS = ['AGENDADA', 'EM_ANDAMENTO', 'CONCLUIDA'] as const;
/** Ocupam o período (um novo pedido ou lançamento não pode sobrepor). */
export const FERIAS_QUE_OCUPAM = ['SOLICITADA', 'AGENDADA', 'EM_ANDAMENTO', 'CONCLUIDA'] as const;
export const filtroFeriasValidas = { in: [...FERIAS_VALIDAS] };
export const filtroFeriasQueOcupam = { in: [...FERIAS_QUE_OCUPAM] };
