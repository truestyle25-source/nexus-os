/**
 * Validador único de data de calendário (achado C-02 do Master Stress Lab, 16/12/2026).
 *
 * `new Date('2027-02-31')` NÃO dá erro: o JavaScript "rola" para 03/03/2027.
 * Validar com `!isNaN(new Date(v))` ou só com a máscara AAAA-MM-DD deixava
 * passar 31/02, 30/02, 29/02 fora de ano bissexto e 31/04 — e o sistema
 * gravava outro dia sem avisar. Aqui a data é conferida contra o calendário.
 */
import { z } from 'zod';

const SO_DIA = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Só ISO 8601 com hora (AAAA-MM-DDTHH:MM…). Formatos como 10/05/2031 são ambíguos no Brasil. */
const COM_HORA = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;

function diaExiste(a: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** `AAAA-MM-DD` que existe no calendário (31/02 → false). */
export function ehDiaValido(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const r = SO_DIA.exec(v);
  return !!r && diaExiste(Number(r[1]), Number(r[2]), Number(r[3]));
}

/** `AAAA-MM-DD` ou data e hora ISO, sempre com o dia existindo no calendário. */
export function ehDataOuInstanteValido(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (SO_DIA.test(s)) return ehDiaValido(s);
  const r = COM_HORA.exec(s);
  if (!r || !diaExiste(Number(r[1]), Number(r[2]), Number(r[3]))) return false;
  return !Number.isNaN(new Date(s).getTime());
}

export const MSG_DIA = 'Data inválida: use AAAA-MM-DD com um dia que exista no calendário.';
export const MSG_DATA = 'Data inválida: use AAAA-MM-DD (ou data e hora ISO) com um dia que exista no calendário.';

/** Campo de dia (`<input type="date">`): `AAAA-MM-DD` real. */
export const zDia = (mensagem = MSG_DIA) => z.string().trim().refine(ehDiaValido, { message: mensagem });

/** Campo que aceita dia ou data e hora ISO, sempre real no calendário. */
export const zDataOuInstante = (mensagem = MSG_DATA) => z.string().trim().refine(ehDataOuInstanteValido, { message: mensagem });

/**
 * Troca de `z.coerce.date()`: aceita texto (dia ou ISO real) ou Date válido e
 * devolve Date. Texto com dia inexistente é recusado em vez de rolar o mês.
 */
export const zDataReal = (mensagem = MSG_DATA) =>
  z.union([z.date(), z.string().trim().refine(ehDataOuInstanteValido, { message: mensagem })])
    .transform((v) => (v instanceof Date ? v : new Date(v)))
    .refine((d) => !Number.isNaN(d.getTime()), { message: mensagem });
