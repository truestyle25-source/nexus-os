/**
 * Fase 8 (RH) — jornadas, escala, banco de horas e exportação para a folha do contador.
 *
 * Tudo sai do Ponto que já existe (as batidas não mudam aqui) e da escala do dia:
 *  - escala: gerada da jornada (semanal ou 12x36) e ajustável à mão (a manual não é sobrescrita);
 *  - banco de horas: por dia, trabalhado − previsto, com a tolerância da jornada (CLT art. 58 §1º);
 *    apurar de novo o mesmo mês refaz só a apuração; com a folha do mês FECHADA não apura;
 *  - exportação: CSV por pessoa com dias, faltas, atrasos, extras 50%/100%, noturnas e saldo do banco.
 * Números, nunca julgamento (mesma regra da Gestão de Tempo).
 */
import { prisma } from '../../lib/prisma.js';
import { dataNoFuso, normalizarFuso } from '../../lib/fuso.js';
import { filtroFeriasQueOcupam, filtroFeriasValidas } from './ferias-status.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { minutosNoFuso, minutosTrabalhados } from '../radar/radar.regras.js';
import { ehDiaValido } from '../../lib/data-calendario.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DIA_MS = 86_400_000;
const min = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
export const hhmm = (m: number) => `${m < 0 ? '-' : ''}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`;

/**
 * Os 4 horários do dia: entrada, saída para o intervalo, volta do intervalo e saída.
 * `saidaIntervalo`/`voltaIntervalo` são opcionais (meio período não tem intervalo; jornadas antigas
 * só tinham `intervaloMin`). Quando os dois vêm, `intervaloMin` passa a ser calculado deles, e é
 * ele que o banco de horas usa — então o cálculo continua o mesmo.
 */
export interface DiaJornada { dia: number; entrada: string; saida: string; intervaloMin: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null }
export interface JornadaEntrada { nome: string; tipo: 'SEMANAL' | 'DOZE_TRINTA_SEIS'; dias: DiaJornada[]; entrada?: string | null; saida?: string | null; intervaloMin?: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null; toleranciaMin?: number; ativo?: boolean }
export interface Previsto { entrada: string | null; saida: string | null; intervaloMin: number; folga: boolean; saidaIntervalo?: string | null; voltaIntervalo?: string | null }

/** Minutos de `a` até `b` andando para frente no relógio (passa da meia-noite se precisar). */
const adiante = (a: string, b: string) => { const d = min(b) - min(a); return d < 0 ? d + 24 * 60 : d; };

/**
 * Confere os horários do intervalo e devolve o intervaloMin que vale.
 * Os dois horários juntos (ou nenhum); a ordem tem de ser entrada → saída p/ intervalo → volta → saída.
 */
export function intervaloDosHorarios(entrada: string, saida: string, saidaIntervalo: string | null | undefined, voltaIntervalo: string | null | undefined, intervaloMin: number): number {
  const si = saidaIntervalo || null; const vi = voltaIntervalo || null;
  if (!si && !vi) return intervaloMin;
  if (!si || !vi) throw new ErroDeNegocio('Informe a saída e a volta do intervalo (ou deixe as duas em branco).', 422);
  if (!HHMM.test(si) || !HHMM.test(vi)) throw new ErroDeNegocio('Horários em HH:MM.', 422);
  const total = adiante(entrada, saida) || 24 * 60;
  const ateSaidaInt = adiante(entrada, si); const ateVolta = adiante(entrada, vi);
  if (ateSaidaInt <= 0 || ateVolta <= ateSaidaInt || ateVolta >= total) throw new ErroDeNegocio('O intervalo tem de ficar entre a entrada e a saída, com a volta depois da saída para o intervalo.', 422);
  return ateVolta - ateSaidaInt;
}

/** Minutos previstos de um dia (aceita virar a meia-noite, ex.: 19:00–07:00). */
export function minutosPrevistos(p: Previsto): number {
  if (p.folga || !p.entrada || !p.saida) return 0;
  let d = min(p.saida) - min(p.entrada);
  if (d <= 0) d += 24 * 60;
  return Math.max(0, d - p.intervaloMin);
}

export function validarJornada(j: JornadaEntrada) {
  if (j.tipo === 'SEMANAL') {
    if (!j.dias.length) throw new ErroDeNegocio('Informe ao menos um dia de trabalho.', 422);
    const vistos = new Set<number>();
    let semana = 0;
    for (const d of j.dias) {
      if (!Number.isInteger(d.dia) || d.dia < 0 || d.dia > 6 || vistos.has(d.dia)) throw new ErroDeNegocio('Dias da semana de 0 (domingo) a 6, sem repetir.', 422);
      if (!HHMM.test(d.entrada) || !HHMM.test(d.saida) || d.entrada === d.saida) throw new ErroDeNegocio('Horários em HH:MM.', 422);
      vistos.add(d.dia);
      d.intervaloMin = intervaloDosHorarios(d.entrada, d.saida, d.saidaIntervalo, d.voltaIntervalo, d.intervaloMin);
      const m = minutosPrevistos({ entrada: d.entrada, saida: d.saida, intervaloMin: d.intervaloMin, folga: false });
      if (m > 10 * 60) throw new ErroDeNegocio('Jornada acima de 10 horas por dia (CLT art. 59).', 422);
      if (m > 6 * 60 && d.intervaloMin < 60) throw new ErroDeNegocio('Mais de 6 horas no dia exige intervalo de ao menos 1 hora (CLT art. 71).', 422);
      semana += m;
    }
    if (semana > 44 * 60) throw new ErroDeNegocio('Jornada acima de 44 horas por semana (Constituição, art. 7º, XIII).', 422);
  } else {
    if (!j.entrada || !j.saida || !HHMM.test(j.entrada) || !HHMM.test(j.saida)) throw new ErroDeNegocio('Informe entrada e saída do plantão (HH:MM).', 422);
    j.intervaloMin = intervaloDosHorarios(j.entrada, j.saida, j.saidaIntervalo, j.voltaIntervalo, j.intervaloMin ?? 60);
    const m = minutosPrevistos({ entrada: j.entrada, saida: j.saida, intervaloMin: j.intervaloMin, folga: false });
    if (m > 12 * 60) throw new ErroDeNegocio('Plantão 12x36 com mais de 12 horas.', 422);
  }
  if ((j.toleranciaMin ?? 10) < 0 || (j.toleranciaMin ?? 10) > 10) throw new ErroDeNegocio('Tolerância de 0 a 10 minutos por dia (CLT art. 58 §1º).', 422);
}

/** Previsto de uma data pela jornada. 12x36: dia sim, dia não a partir de `inicio12x36`. */
export function previstoDaJornada(j: { tipo: string; dias: DiaJornada[]; entrada: string | null; saida: string | null; intervaloMin: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null }, data: string, inicio12x36?: string): Previsto {
  const FOLGA: Previsto = { entrada: null, saida: null, intervaloMin: 0, folga: true, saidaIntervalo: null, voltaIntervalo: null };
  if (j.tipo === 'DOZE_TRINTA_SEIS') {
    const base = Date.parse(`${inicio12x36 ?? data}T12:00:00Z`);
    const n = Math.round((Date.parse(`${data}T12:00:00Z`) - base) / DIA_MS);
    return n % 2 === 0 ? { entrada: j.entrada, saida: j.saida, intervaloMin: j.intervaloMin, folga: false, saidaIntervalo: j.saidaIntervalo ?? null, voltaIntervalo: j.voltaIntervalo ?? null } : FOLGA;
  }
  const dia = new Date(`${data}T12:00:00Z`).getUTCDay();
  const d = j.dias.find((x) => x.dia === dia);
  return d ? { entrada: d.entrada, saida: d.saida, intervaloMin: d.intervaloMin, folga: false, saidaIntervalo: d.saidaIntervalo ?? null, voltaIntervalo: d.voltaIntervalo ?? null } : FOLGA;
}

export function diasEntre(de: string, ate: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${de}T12:00:00Z`); t <= Date.parse(`${ate}T12:00:00Z`); t += DIA_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export async function salvarJornada(empresaId: string, usuarioId: string, j: JornadaEntrada, id?: string) {
  validarJornada(j);
  const doze = j.tipo === 'DOZE_TRINTA_SEIS';
  const dias = j.tipo === 'SEMANAL' ? j.dias.map((d) => ({ dia: d.dia, entrada: d.entrada, saida: d.saida, intervaloMin: d.intervaloMin, saidaIntervalo: d.saidaIntervalo || null, voltaIntervalo: d.voltaIntervalo || null })) : [];
  const dados = { nome: j.nome.trim().slice(0, 60), tipo: j.tipo, dias: dias as any, entrada: j.entrada ?? null, saida: j.saida ?? null, intervaloMin: j.intervaloMin ?? 60, saidaIntervalo: doze ? j.saidaIntervalo || null : null, voltaIntervalo: doze ? j.voltaIntervalo || null : null, toleranciaMin: j.toleranciaMin ?? 10, ativo: j.ativo ?? true };
  let r;
  if (id) {
    if (!(await prisma.jornadaTrabalho.count({ where: { id, empresaId } }))) throw NaoEncontrado('Jornada não encontrada.');
    r = await prisma.jornadaTrabalho.update({ where: { id }, data: dados });
  } else r = await prisma.jornadaTrabalho.create({ data: { empresaId, ...dados } });
  await registrarAuditoria({ usuarioId, empresaId, acao: id ? 'EDITAR' : 'CRIAR', entidade: 'JornadaTrabalho', entidadeId: r.id, valorNovo: dados, origem: 'MANUAL' });
  return r;
}

export const listarJornadas = (empresaId: string) => prisma.jornadaTrabalho.findMany({ where: { empresaId }, orderBy: [{ ativo: 'desc' }, { nome: 'asc' }] });

export async function atribuirJornada(empresaId: string, usuarioId: string, jornadaId: string | null, funcionarioIds: string[]) {
  if (jornadaId && !(await prisma.jornadaTrabalho.count({ where: { id: jornadaId, empresaId } }))) throw NaoEncontrado('Jornada não encontrada.');
  const r = await prisma.funcionario.updateMany({ where: { empresaId, id: { in: funcionarioIds } }, data: { jornadaTrabalhoId: jornadaId } });
  if (r.count !== new Set(funcionarioIds).size) throw NaoEncontrado('Funcionário não encontrado.');
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Funcionario', entidadeId: jornadaId ?? 'sem-jornada', valorNovo: { jornadaId, funcionarios: funcionarioIds.length }, origem: 'MANUAL', contexto: 'Jornada de trabalho' });
  return { atualizados: r.count };
}

/** Gera a escala do período pela jornada de cada pessoa; dias ajustados à mão ficam como estão. */
export async function gerarEscala(p: { empresaId: string; usuarioId: string; de: string; ate: string; funcionarioIds?: string[]; inicio12x36?: string }) {
  const dias = diasEntre(p.de, p.ate);
  if (!dias.length || dias.length > 62) throw new ErroDeNegocio('Período de 1 a 62 dias.', 422);
  const fs = await prisma.funcionario.findMany({ where: { empresaId: p.empresaId, status: 'ATIVO', jornadaTrabalhoId: { not: null }, ...(p.funcionarioIds?.length ? { id: { in: p.funcionarioIds } } : {}) }, select: { id: true, jornadaTrabalhoId: true } });
  const jornadas = new Map((await prisma.jornadaTrabalho.findMany({ where: { empresaId: p.empresaId, id: { in: fs.map((f) => f.jornadaTrabalhoId!) } } })).map((j) => [j.id, j]));
  let gravados = 0; let mantidos = 0;
  for (const f of fs) {
    const j = jornadas.get(f.jornadaTrabalhoId!)!;
    // Ajuste manual e férias ficam como estão.
    const manuais = new Set((await prisma.escalaDia.findMany({ where: { empresaId: p.empresaId, funcionarioId: f.id, data: { gte: p.de, lte: p.ate }, origem: { in: ['MANUAL', 'FERIAS'] } }, select: { data: true } })).map((x) => x.data));
    // 12x36 sem data de início informada: continua o revezamento do último dia já na escala
    // (trabalhou nele → ele é a base; folgou → a base é o dia seguinte). Sem histórico, começa no 1º dia.
    // Antes, sem a data, a base era o próprio dia e a pessoa ficava escalada todos os dias.
    let inicio12x36 = p.inicio12x36;
    if (j.tipo === 'DOZE_TRINTA_SEIS' && !inicio12x36) {
      const ultimo = await prisma.escalaDia.findFirst({ where: { empresaId: p.empresaId, funcionarioId: f.id, data: { lt: p.de } }, orderBy: { data: 'desc' }, select: { data: true, folga: true } });
      inicio12x36 = ultimo ? (ultimo.folga ? diasEntre(ultimo.data, p.de)[1] : ultimo.data) : p.de;
    }
    for (const data of dias) {
      if (manuais.has(data)) { mantidos++; continue; }
      const pr = previstoDaJornada({ tipo: j.tipo, dias: j.dias as any, entrada: j.entrada, saida: j.saida, intervaloMin: j.intervaloMin, saidaIntervalo: j.saidaIntervalo, voltaIntervalo: j.voltaIntervalo }, data, inicio12x36);
      await prisma.escalaDia.upsert({ where: { funcionarioId_data: { funcionarioId: f.id, data } }, create: { empresaId: p.empresaId, funcionarioId: f.id, data, ...pr, origem: 'GERADA' }, update: { ...pr, origem: 'GERADA' } });
      gravados++;
    }
  }
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'EscalaDia', entidadeId: `${p.de}..${p.ate}`, valorNovo: { pessoas: fs.length, gravados, mantidos }, origem: 'MANUAL' });
  return { pessoas: fs.length, dias: gravados, ajustesMantidos: mantidos };
}

export async function ajustarDia(p: { empresaId: string; usuarioId: string; funcionarioId: string; data: string } & Previsto) {
  if (!ehDiaValido(p.data)) throw new ErroDeNegocio('Data em AAAA-MM-DD.', 422);
  if (!p.folga && (!p.entrada || !p.saida || !HHMM.test(p.entrada) || !HHMM.test(p.saida))) throw new ErroDeNegocio('Horários em HH:MM.', 422);
  const intervaloMin = p.folga ? 0 : intervaloDosHorarios(p.entrada!, p.saida!, p.saidaIntervalo, p.voltaIntervalo, p.intervaloMin);
  if (!(await prisma.funcionario.count({ where: { id: p.funcionarioId, empresaId: p.empresaId } }))) throw NaoEncontrado('Funcionário não encontrado.');
  const dados = { entrada: p.folga ? null : p.entrada, saida: p.folga ? null : p.saida, intervaloMin, saidaIntervalo: p.folga ? null : p.saidaIntervalo || null, voltaIntervalo: p.folga ? null : p.voltaIntervalo || null, folga: p.folga, origem: 'MANUAL' };
  const r = await prisma.escalaDia.upsert({ where: { funcionarioId_data: { funcionarioId: p.funcionarioId, data: p.data } }, create: { empresaId: p.empresaId, funcionarioId: p.funcionarioId, data: p.data, ...dados }, update: dados });
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'EDITAR', entidade: 'EscalaDia', entidadeId: r.id, valorNovo: dados, origem: 'MANUAL' });
  return r;
}

// ---------------------------------------------------------------------------
// Férias na escala
// ---------------------------------------------------------------------------

/**
 * Lança férias: grava o período em Ferias e marca cada dia da escala como FERIAS (sem horário,
 * conta como folga). Assim "Gerar" não escala a pessoa por cima e o banco de horas não lança falta.
 * CLT art. 134: até 30 dias; um período fracionado não pode ter menos de 5 dias (§1º).
 */
export async function lancarFerias(p: { empresaId: string; usuarioId: string; funcionarioId: string; de: string; ate: string }) {
  const dias = diasEntre(p.de, p.ate);
  if (!dias.length) throw new ErroDeNegocio('A data final tem de ser igual ou depois da inicial.', 422);
  if (dias.length < 5 || dias.length > 30) throw new ErroDeNegocio('Férias de 5 a 30 dias por período (CLT art. 134).', 422);
  if (!(await prisma.funcionario.count({ where: { id: p.funcionarioId, empresaId: p.empresaId } }))) throw NaoEncontrado('Funcionário não encontrado.');
  const inicio = new Date(`${p.de}T00:00:00Z`); const fim = new Date(`${p.ate}T00:00:00Z`);
  const choque = await prisma.ferias.findFirst({ where: { funcionarioId: p.funcionarioId, status: filtroFeriasQueOcupam, inicio: { lte: fim }, fim: { gte: inicio } }, select: { id: true } });
  if (choque) throw Conflito('Já existem férias lançadas nesse período para esta pessoa.');
  const dados = { entrada: null, saida: null, intervaloMin: 0, saidaIntervalo: null, voltaIntervalo: null, folga: true, origem: 'FERIAS' };
  const r = await prisma.$transaction(async (tx) => {
    const fer = await tx.ferias.create({ data: { funcionarioId: p.funcionarioId, inicio, fim, status: 'AGENDADA' } });
    for (const data of dias) await tx.escalaDia.upsert({ where: { funcionarioId_data: { funcionarioId: p.funcionarioId, data } }, create: { empresaId: p.empresaId, funcionarioId: p.funcionarioId, data, ...dados }, update: dados });
    return fer;
  });
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'Ferias', entidadeId: r.id, valorNovo: { funcionarioId: p.funcionarioId, de: p.de, ate: p.ate, dias: dias.length }, origem: 'MANUAL' });
  await sincronizarStatusFerias(p.empresaId, await hojeDaEmpresa(p.empresaId), p.usuarioId);
  return { id: r.id, funcionarioId: p.funcionarioId, de: p.de, ate: p.ate, dias: dias.length };
}

const dia = (d: Date) => d.toISOString().slice(0, 10);

/** "Hoje" no fuso da empresa (`YYYY-MM-DD`). */
export async function hojeDaEmpresa(empresaId: string): Promise<string> {
  const e = await prisma.empresa.findFirst({ where: { id: empresaId }, select: { fusoHorario: true } });
  return dataNoFuso(new Date(), normalizarFuso(e?.fusoHorario));
}

/**
 * C-05 (Master Stress Lab): o status do cadastro acompanha as férias.
 * - ATIVO com férias cobrindo `hoje` → FERIAS (e grava Ferias.status EM_ANDAMENTO).
 * - FERIAS sem férias cobrindo `hoje` → ATIVO (retorno; Ferias que já acabou → CONCLUIDA).
 * Não mexe em AFASTADO, DESLIGADO, ARQUIVADO nem INATIVO. Idempotente: rodar de
 * novo no mesmo dia não muda nada. Cada troca vai para a auditoria.
 */
export async function sincronizarStatusFerias(empresaId: string, hoje: string, usuarioId?: string) {
  const h = new Date(`${hoje}T00:00:00Z`);
  const emCurso = await prisma.ferias.findMany({
    where: { funcionario: { empresaId }, status: filtroFeriasValidas, inicio: { lte: h }, fim: { gte: h } },
    select: { id: true, funcionarioId: true, status: true },
  });
  const emFerias = new Set(emCurso.map((f) => f.funcionarioId));
  const paraFerias = await prisma.funcionario.findMany({ where: { empresaId, status: 'ATIVO', id: { in: [...emFerias] } }, select: { id: true } });
  const paraAtivo = await prisma.funcionario.findMany({ where: { empresaId, status: 'FERIAS', id: { notIn: [...emFerias] } }, select: { id: true } });
  await prisma.$transaction([
    prisma.funcionario.updateMany({ where: { empresaId, id: { in: paraFerias.map((f) => f.id) }, status: 'ATIVO' }, data: { status: 'FERIAS' } }),
    prisma.funcionario.updateMany({ where: { empresaId, id: { in: paraAtivo.map((f) => f.id) }, status: 'FERIAS' }, data: { status: 'ATIVO' } }),
    prisma.ferias.updateMany({ where: { id: { in: emCurso.filter((f) => f.status === 'AGENDADA').map((f) => f.id) } }, data: { status: 'EM_ANDAMENTO' } }),
    prisma.ferias.updateMany({ where: { funcionario: { empresaId }, status: { in: ['AGENDADA', 'EM_ANDAMENTO'] }, fim: { lt: h } }, data: { status: 'CONCLUIDA' } }),
  ]);
  for (const [lista, de, para] of [[paraFerias, 'ATIVO', 'FERIAS'], [paraAtivo, 'FERIAS', 'ATIVO']] as const) {
    for (const f of lista) {
      await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Funcionario', entidadeId: f.id, valorAnterior: { status: de }, valorNovo: { status: para }, origem: usuarioId ? 'MANUAL' : 'AUTOMATICO', contexto: para === 'FERIAS' ? 'Início das férias: status do cadastro passou para Férias.' : 'Fim das férias: status do cadastro voltou para Ativo.' });
    }
  }
  return { entraramEmFerias: paraFerias.length, voltaram: paraAtivo.length };
}

export async function listarFerias(empresaId: string, de: string, ate: string) {
  const fs = await prisma.ferias.findMany({
    where: { funcionario: { empresaId }, status: filtroFeriasValidas, inicio: { lte: new Date(`${ate}T00:00:00Z`) }, fim: { gte: new Date(`${de}T00:00:00Z`) } },
    include: { funcionario: { select: { nome: true } } }, orderBy: { inicio: 'asc' },
  });
  return fs.map((f) => ({ id: f.id, funcionarioId: f.funcionarioId, nome: f.funcionario.nome, de: dia(f.inicio), ate: dia(f.fim), status: f.status }));
}

/** Cancela as férias: os dias voltam a ficar vazios na escala (gere de novo para preencher). */
export async function cancelarFerias(empresaId: string, usuarioId: string, id: string) {
  const f = await prisma.ferias.findFirst({ where: { id, funcionario: { empresaId }, // CONCLUIDA também: corrigir férias lançadas por engano depois do período (era possível antes da troca automática de status).
    status: { in: ['AGENDADA', 'EM_ANDAMENTO', 'CONCLUIDA', 'SOLICITADA'] } } });
  if (!f) throw NaoEncontrado('Férias não encontradas.');
  await prisma.$transaction([
    prisma.ferias.update({ where: { id }, data: { status: 'CANCELADA' } }),
    prisma.escalaDia.deleteMany({ where: { empresaId, funcionarioId: f.funcionarioId, origem: 'FERIAS', data: { gte: dia(f.inicio), lte: dia(f.fim) } } }),
  ]);
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Ferias', entidadeId: id, valorAnterior: { status: f.status }, valorNovo: { status: 'CANCELADA' }, origem: 'MANUAL' });
  await sincronizarStatusFerias(empresaId, await hojeDaEmpresa(empresaId), usuarioId);
  return { ok: true };
}

export const escalaDoPeriodo = (empresaId: string, de: string, ate: string, funcionarioId?: string) =>
  prisma.escalaDia.findMany({ where: { empresaId, data: { gte: de, lte: ate }, ...(funcionarioId ? { funcionarioId } : {}) }, orderBy: [{ funcionarioId: 'asc' }, { data: 'asc' }] });

// ---------------------------------------------------------------------------
// Banco de horas
// ---------------------------------------------------------------------------

/** Saldo do dia: dentro da tolerância conta zero; falta conta o previsto inteiro. */
export function saldoDoDia(trabalhado: number, previsto: number, toleranciaMin: number, falta: boolean): number {
  if (falta) return -previsto;
  const d = trabalhado - previsto;
  return Math.abs(d) <= toleranciaMin ? 0 : d;
}

function mesDe(periodo: string) {
  if (!/^\d{4}-\d{2}$/.test(periodo)) throw new ErroDeNegocio('Competência em AAAA-MM.', 422);
  const [a, m] = periodo.split('-').map(Number);
  const fim = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return { de: `${periodo}-01`, ate: `${periodo}-${String(fim).padStart(2, '0')}` };
}

/** Apura o mês (idempotente: refaz só a APURACAO do mês). Hoje e depois não entram. */
export async function apurarBancoHoras(p: { empresaId: string; usuarioId: string; periodo: string; funcionarioIds?: string[]; hoje?: Date }) {
  const { de, ate } = mesDe(p.periodo);
  const folha = await prisma.folha.findFirst({ where: { empresaId: p.empresaId, competencia: p.periodo, status: 'FECHADA' }, select: { id: true } });
  if (folha) throw Conflito('A folha deste mês já está fechada: o banco de horas do mês não muda mais.');
  const limite = (p.hoje ?? new Date()).toISOString().slice(0, 10);
  const fs = await prisma.funcionario.findMany({ where: { empresaId: p.empresaId, ...(p.funcionarioIds?.length ? { id: { in: p.funcionarioIds } } : {}) }, select: { id: true, jornadaTrabalhoId: true } });
  const tol = new Map((await prisma.jornadaTrabalho.findMany({ where: { empresaId: p.empresaId }, select: { id: true, toleranciaMin: true } })).map((j) => [j.id, j.toleranciaMin]));
  const ids = fs.map((f) => f.id);
  const [escalas, pontos] = await Promise.all([
    prisma.escalaDia.findMany({ where: { empresaId: p.empresaId, funcionarioId: { in: ids }, data: { gte: de, lte: ate } } }),
    prisma.ponto.findMany({ where: { empresaId: p.empresaId, funcionarioId: { in: ids }, data: { gte: new Date(`${de}T00:00:00Z`), lte: new Date(`${ate}T00:00:00Z`) } } }),
  ]);
  const esc = new Map(escalas.map((e) => [`${e.funcionarioId}|${e.data}`, e]));
  const pts = new Map(pontos.map((x) => [`${x.funcionarioId}|${x.data.toISOString().slice(0, 10)}`, x]));
  const lancs: Array<{ empresaId: string; funcionarioId: string; data: string; minutos: number; tipo: string; periodo: string; usuarioId: string }> = [];
  const resumo = new Map<string, number>();
  for (const f of fs) {
    const t = f.jornadaTrabalhoId ? tol.get(f.jornadaTrabalhoId) ?? 10 : 10;
    for (const data of diasEntre(de, ate)) {
      if (data >= limite) break;
      const e = esc.get(`${f.id}|${data}`); const pt = pts.get(`${f.id}|${data}`);
      if (!e && !pt) continue;
      const previsto = e ? minutosPrevistos({ entrada: e.entrada, saida: e.saida, intervaloMin: e.intervaloMin, folga: e.folga }) : 0;
      const trabalhado = pt ? minutosTrabalhados(pt.entrada, pt.saida, pt.saidaIntervalo, pt.retornoIntervalo) : 0;
      const falta = Boolean(pt?.falta) || (!pt && previsto > 0);
      const s = saldoDoDia(trabalhado, previsto, t, falta);
      if (!s) continue;
      lancs.push({ empresaId: p.empresaId, funcionarioId: f.id, data, minutos: s, tipo: 'APURACAO', periodo: p.periodo, usuarioId: p.usuarioId });
      resumo.set(f.id, (resumo.get(f.id) ?? 0) + s);
    }
  }
  await prisma.$transaction([
    prisma.bancoHorasLancamento.deleteMany({ where: { empresaId: p.empresaId, periodo: p.periodo, tipo: 'APURACAO', funcionarioId: { in: ids } } }),
    prisma.bancoHorasLancamento.createMany({ data: lancs }),
  ]);
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'EDITAR', entidade: 'BancoHorasLancamento', entidadeId: p.periodo, valorNovo: { pessoas: fs.length, dias: lancs.length }, origem: 'MANUAL', contexto: 'Apuração do banco de horas' });
  return { periodo: p.periodo, dias: lancs.length, porPessoa: [...resumo.entries()].map(([funcionarioId, minutos]) => ({ funcionarioId, minutos, horas: hhmm(minutos) })) };
}

export async function lancarBanco(p: { empresaId: string; usuarioId: string; funcionarioId: string; data: string; minutos: number; tipo: 'COMPENSACAO' | 'PAGAMENTO' | 'AJUSTE'; observacao: string }) {
  if (!ehDiaValido(p.data)) throw new ErroDeNegocio('Data em AAAA-MM-DD.', 422);
  if (!p.minutos || Math.abs(p.minutos) > 24 * 60 * 31) throw new ErroDeNegocio('Minutos inválidos.', 422);
  // Compensação (folga) e pagamento sempre TIRAM horas do banco: a tela manda as horas em positivo.
  if (p.tipo === 'COMPENSACAO' || p.tipo === 'PAGAMENTO') p = { ...p, minutos: -Math.abs(p.minutos) };
  if (!(await prisma.funcionario.count({ where: { id: p.funcionarioId, empresaId: p.empresaId } }))) throw NaoEncontrado('Funcionário não encontrado.');
  const r = await prisma.bancoHorasLancamento.create({ data: { empresaId: p.empresaId, funcionarioId: p.funcionarioId, data: p.data, minutos: p.minutos, tipo: p.tipo, periodo: p.data.slice(0, 7), observacao: p.observacao.slice(0, 200), usuarioId: p.usuarioId } });
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'BancoHorasLancamento', entidadeId: r.id, valorNovo: { tipo: p.tipo, minutos: p.minutos, funcionarioId: p.funcionarioId }, origem: 'MANUAL', contexto: p.observacao });
  return r;
}

/**
 * Saldo por pessoa. "A vencer": horas positivas apuradas há `validadeMeses` − 1 meses ou mais que o
 * saldo ainda cobre (acordo individual: compensar em até 6 meses, CLT art. 59 §5º; depois, pagar como extra).
 */
export async function saldosBanco(empresaId: string, validadeMeses = 6, hoje = new Date()) {
  const ls = await prisma.bancoHorasLancamento.findMany({ where: { empresaId }, select: { funcionarioId: true, minutos: true, tipo: true, periodo: true } });
  const nomes = new Map((await prisma.funcionario.findMany({ where: { empresaId, id: { in: [...new Set(ls.map((l) => l.funcionarioId))] } }, select: { id: true, nome: true } })).map((f) => [f.id, f.nome]));
  const corte = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - (validadeMeses - 1), 1)).toISOString().slice(0, 7);
  const por = new Map<string, { saldo: number; antigos: number }>();
  for (const l of ls) {
    const a = por.get(l.funcionarioId) ?? { saldo: 0, antigos: 0 };
    a.saldo += l.minutos;
    if (l.tipo === 'APURACAO' && l.minutos > 0 && (l.periodo ?? '9999') <= corte) a.antigos += l.minutos;
    por.set(l.funcionarioId, a);
  }
  return [...por.entries()].map(([id, a]) => ({ funcionarioId: id, nome: nomes.get(id) ?? '—', saldoMin: a.saldo, saldo: hhmm(a.saldo), aVencerMin: Math.max(0, Math.min(a.saldo, a.antigos)) }))
    .sort((x, y) => y.saldoMin - x.saldoMin);
}

// ---------------------------------------------------------------------------
// Exportação para a folha
// ---------------------------------------------------------------------------

/** Minutos noturnos (22:00–05:00) entre duas batidas, no fuso da empresa (minuto a minuto, sem hora reduzida). */
export function minutosNoturnos(entrada: Date | null, saida: Date | null, fuso: string): number {
  if (!entrada || !saida || saida <= entrada) return 0;
  let n = 0;
  for (let t = entrada.getTime(); t < saida.getTime(); t += 60_000) {
    const m = minutosNoFuso(new Date(t), fuso);
    if (m >= 22 * 60 || m < 5 * 60) n++;
  }
  return n;
}

export interface LinhaFolha { funcionarioId: string; nome: string; cpf: string | null; matricula: string | null; diasTrabalhados: number; faltas: number; atrasoMin: number; extra50Min: number; extra100Min: number; noturnoMin: number; bancoSaldoMin: number }

export async function exportacaoFolha(empresaId: string, periodo: string, hoje = new Date()): Promise<LinhaFolha[]> {
  const { de, ate } = mesDe(periodo);
  const emp = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { fusoHorario: true } });
  const fuso = emp?.fusoHorario ?? 'America/Sao_Paulo';
  const fs = await prisma.funcionario.findMany({ where: { empresaId }, select: { id: true, nome: true, cpf: true, matricula: true, jornadaTrabalhoId: true, status: true }, orderBy: { nome: 'asc' } });
  const tol = new Map((await prisma.jornadaTrabalho.findMany({ where: { empresaId }, select: { id: true, toleranciaMin: true } })).map((j) => [j.id, j.toleranciaMin]));
  const [escalas, pontos, saldos] = await Promise.all([
    prisma.escalaDia.findMany({ where: { empresaId, data: { gte: de, lte: ate } } }),
    prisma.ponto.findMany({ where: { empresaId, data: { gte: new Date(`${de}T00:00:00Z`), lte: new Date(`${ate}T00:00:00Z`) } } }),
    saldosBanco(empresaId, 6, hoje),
  ]);
  const esc = new Map(escalas.map((e) => [`${e.funcionarioId}|${e.data}`, e]));
  const saldo = new Map(saldos.map((s) => [s.funcionarioId, s.saldoMin]));
  const out: LinhaFolha[] = [];
  for (const f of fs) {
    const meus = pontos.filter((p) => p.funcionarioId === f.id);
    if (!meus.length && f.status !== 'ATIVO') continue;
    const t = f.jornadaTrabalhoId ? tol.get(f.jornadaTrabalhoId) ?? 10 : 10;
    const l: LinhaFolha = { funcionarioId: f.id, nome: f.nome, cpf: f.cpf, matricula: f.matricula, diasTrabalhados: 0, faltas: 0, atrasoMin: 0, extra50Min: 0, extra100Min: 0, noturnoMin: 0, bancoSaldoMin: saldo.get(f.id) ?? 0 };
    for (const p of meus) {
      const data = p.data.toISOString().slice(0, 10);
      if (p.falta) { l.faltas++; continue; }
      const trab = minutosTrabalhados(p.entrada, p.saida, p.saidaIntervalo, p.retornoIntervalo);
      if (!trab) continue;
      l.diasTrabalhados++;
      const e = esc.get(`${f.id}|${data}`);
      const domingoOuFolga = new Date(`${data}T12:00:00Z`).getUTCDay() === 0 || Boolean(e?.folga);
      const previsto = e ? minutosPrevistos({ entrada: e.entrada, saida: e.saida, intervaloMin: e.intervaloMin, folga: e.folga }) : null;
      if (domingoOuFolga && (!e || e.folga)) l.extra100Min += trab; // trabalho em dia de descanso
      else if (previsto != null) {
        const d = saldoDoDia(trab, previsto, t, false);
        if (d > 0) l.extra50Min += d; else if (d < 0) l.atrasoMin += -d;
      } else l.atrasoMin += p.atrasoMinutos;
      l.noturnoMin += minutosNoturnos(p.entrada, p.saida, fuso);
    }
    for (const data of diasEntre(de, ate)) {
      if (data >= hoje.toISOString().slice(0, 10)) break;
      const e = esc.get(`${f.id}|${data}`);
      if (e && !e.folga && !meus.some((p) => p.data.toISOString().slice(0, 10) === data)) l.faltas++;
    }
    out.push(l);
  }
  return out;
}

export function csvFolha(periodo: string, linhas: LinhaFolha[]): string {
  const cab = ['competencia', 'matricula', 'cpf', 'nome', 'dias_trabalhados', 'faltas', 'atrasos_hhmm', 'extras_50_hhmm', 'extras_100_hhmm', 'noturnas_hhmm', 'banco_horas_saldo_hhmm'];
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  // Texto digitado pelo cliente não pode virar fórmula ao abrir no Excel (CSV injection).
  const txt = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  const corpo = linhas.map((l) => [periodo, txt(l.matricula ?? ''), txt(l.cpf ?? ''), txt(l.nome), String(l.diasTrabalhados), String(l.faltas), hhmm(l.atrasoMin), hhmm(l.extra50Min), hhmm(l.extra100Min), hhmm(l.noturnoMin), hhmm(l.bancoSaldoMin)].map(esc).join(';'));
  return `﻿${cab.join(';')}\n${corpo.join('\n')}\n`;
}
