/**
 * Período dos relatórios (P5 da estabilização pós-SIM4H).
 *
 * Antes, cada relatório lia o período do seu jeito:
 *  - `GET /relatorios/vendas` usava `lte: new Date(dataFim)` — com só a data,
 *    o corte era 00:00 UTC do próprio dia e o dia escolhido ficava de fora;
 *  - export e IA faziam `setHours(23,59,59)` no relógio do servidor (UTC),
 *    cortando o fim do dia de São Paulo (21:00–23:59 local).
 *
 * Regra única agora:
 *  - data sem hora (`2026-11-29`) = o DIA OPERACIONAL inteiro. Para vendas,
 *    isso é `Venda.dataOperacional` (dia local da filial gravado na criação),
 *    a mesma coluna que a aba Vendas filtra. Venda antiga sem esse campo cai
 *    no dia local pelo fuso da empresa;
 *  - data com hora (ISO completo) é usada exatamente como veio;
 *  - só início ou só fim também funcionam.
 */

export class PeriodoInvalido extends Error {
  constructor(campo: string) {
    super(`Data inválida em "${campo}". Use AAAA-MM-DD ou data e hora ISO.`);
    this.name = 'PeriodoInvalido';
  }
}

type Limite = { dia: string } | { instante: Date };

const SO_DATA = /^\d{4}-\d{2}-\d{2}$/;

export function ehSoData(s: unknown): s is string {
  if (typeof s !== 'string' || !SO_DATA.test(s)) return false;
  const [a, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Aceita AAAA-MM-DD ou data/hora parseável. Vazio → undefined; inválido → erro. */
export function lerLimite(valor: unknown, campo: string): Limite | undefined {
  if (valor === undefined || valor === null || valor === '') return undefined;
  if (typeof valor !== 'string') throw new PeriodoInvalido(campo);
  const s = valor.trim();
  if (SO_DATA.test(s)) {
    if (!ehSoData(s)) throw new PeriodoInvalido(campo);
    return { dia: s };
  }
  // Só ISO 8601 (AAAA-MM-DDTHH:MM...). `new Date('10/05/2031')` aceitaria o
  // formato americano e leria 5 de outubro — no Brasil, ambíguo demais.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) throw new PeriodoInvalido(campo);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new PeriodoInvalido(campo);
  return { instante: d };
}

/** Diferença (ms) entre o relógio local do fuso e o UTC no instante dado. */
function deslocamento(instante: Date, fuso: string): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instante);
  const v = (t: string) => Number(partes.find((p) => p.type === t)?.value);
  const comoUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return comoUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

function fusoValido(fuso: string | null | undefined): string {
  const f = fuso || 'America/Sao_Paulo';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: f });
    return f;
  } catch {
    return 'America/Sao_Paulo';
  }
}

/** Instante UTC de 00:00:00.000 (ou 23:59:59.999 com `fim`) do dia no fuso. */
export function instanteDoDiaLocal(dia: string, fuso: string | null | undefined, fim = false): Date {
  const tz = fusoValido(fuso);
  const [a, m, d] = dia.split('-').map(Number);
  const relogio = fim ? Date.UTC(a, m - 1, d, 23, 59, 59, 999) : Date.UTC(a, m - 1, d, 0, 0, 0, 0);
  let palpite = relogio - deslocamento(new Date(relogio), tz);
  // Segunda passada acerta o caso de o dia mudar de horário de verão.
  palpite = relogio - deslocamento(new Date(palpite), tz);
  return new Date(palpite);
}

/** Meia-noite UTC do dia: é assim que o Prisma grava/compara colunas `@db.Date`. */
function dataPura(dia: string): Date {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d));
}

export interface PeriodoLido {
  de?: Limite;
  ate?: Limite;
}

export function lerPeriodo(de: unknown, ate: unknown): PeriodoLido {
  return { de: lerLimite(de, 'de'), ate: lerLimite(ate, 'ate') };
}

function paraInstante(l: Limite | undefined, fuso: string | null | undefined, fim: boolean): Date | undefined {
  if (!l) return undefined;
  return 'instante' in l ? l.instante : instanteDoDiaLocal(l.dia, fuso, fim);
}

/** Filtro de `createdAt` com os limites convertidos para o fuso informado. */
export function filtroCreatedAt(p: PeriodoLido, fuso: string | null | undefined): Record<string, Date> | undefined {
  const gte = paraInstante(p.de, fuso, false);
  const lte = paraInstante(p.ate, fuso, true);
  if (!gte && !lte) return undefined;
  return { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) };
}

/**
 * Condição de período para `Venda`, pronta para ir dentro de um `AND`.
 * `undefined` quando não há período.
 */
export function condicaoPeriodoVenda(p: PeriodoLido, fusoEmpresa: string | null | undefined): Record<string, unknown> | undefined {
  if (!p.de && !p.ate) return undefined;
  const createdAt = filtroCreatedAt(p, fusoEmpresa)!;
  const soDias = (!p.de || 'dia' in p.de) && (!p.ate || 'dia' in p.ate);
  if (!soDias) return { createdAt };
  const dataOperacional: Record<string, Date> = {};
  if (p.de && 'dia' in p.de) dataOperacional.gte = dataPura(p.de.dia);
  if (p.ate && 'dia' in p.ate) dataOperacional.lte = dataPura(p.ate.dia);
  return {
    OR: [
      { dataOperacional },
      { dataOperacional: null, createdAt },
    ],
  };
}

/** Status que geram faturamento. ABERTA ainda não é venda concluída. */
export const STATUS_VENDA_FATURADA = 'FINALIZADA' as const;
/** Status que aparecem à parte, fora do faturamento. */
export const STATUS_VENDA_SEM_RECEITA = ['CANCELADA', 'ESTORNADA', 'DEVOLVIDA'] as const;

/** Arredonda para centavos (evita 3533.2999999999997). */
export function centavos(v: unknown): number {
  const n = Number(v ?? 0);
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
