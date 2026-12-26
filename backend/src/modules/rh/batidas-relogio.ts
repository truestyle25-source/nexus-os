/**
 * Junta as batidas que chegaram do relógio com o que já está gravado no dia.
 *
 * Antes, cada sincronização regravava o dia só com as batidas novas: a entrada sincronizada de
 * manhã sumia quando a saída chegava à tarde, e uma correção feita pelo RH era apagada.
 */
const COLUNAS = ['entrada', 'saidaIntervalo', 'retornoIntervalo', 'saida'] as const;
type Coluna = (typeof COLUNAS)[number];
export type Batidas = Record<Coluna, Date | null>;

const AVISO_SOBRA = 'Mais de quatro batidas no dia; somente as quatro primeiras foram vinculadas aos campos disponíveis.';
const AVISO_CONFLITO = 'O relógio enviou batida que não cabe entre os horários já gravados; confira o dia.';

const vazio = (): Batidas => ({ entrada: null, saidaIntervalo: null, retornoIntervalo: null, saida: null });
/** O relógio trabalha em segundos: a mesma batida reenviada não conta de novo. */
const segundo = (d: Date) => Math.floor(d.getTime() / 1000);

export interface ResultadoBatidas { batidas: Batidas; inconsistencia: string | null; mudou: boolean }

export function juntarBatidas(existente: (Batidas & { origem?: string | null }) | null, novas: Date[]): ResultadoBatidas {
  const atual = vazio();
  if (existente) for (const c of COLUNAS) atual[c] = existente[c];
  const gravadas = COLUNAS.map((c) => atual[c]).filter((d): d is Date => Boolean(d));
  const vistos = new Set(gravadas.map(segundo));
  const ineditas = novas
    .filter((d) => { const s = segundo(d); if (vistos.has(s)) return false; vistos.add(s); return true; })
    .sort((a, b) => a.getTime() - b.getTime());
  if (!ineditas.length) return { batidas: atual, inconsistencia: null, mudou: false };

  // Dia só com batidas em sequência (sem correção do RH nem campo pulado): reordena tudo por horário.
  const semBuraco = COLUNAS.every((c, i) => !atual[c] || i === 0 || atual[COLUNAS[i - 1]]);
  if (existente?.origem !== 'MANUAL' && semBuraco) {
    const todas = [...gravadas, ...ineditas].sort((a, b) => a.getTime() - b.getTime());
    const batidas = vazio();
    COLUNAS.forEach((c, i) => { batidas[c] = todas[i] ?? null; });
    return { batidas, inconsistencia: todas.length > 4 ? AVISO_SOBRA : null, mudou: true };
  }

  // Dia corrigido à mão (ou com campo pulado): o que está gravado fica; a batida nova só ocupa
  // um campo vazio que respeite a ordem dos horários.
  let sobrou = false;
  for (const nova of ineditas) {
    const livre = COLUNAS.findIndex((c, i) => !atual[c]
      && COLUNAS.slice(0, i).every((x) => !atual[x] || atual[x]!.getTime() < nova.getTime())
      && COLUNAS.slice(i + 1).every((x) => !atual[x] || atual[x]!.getTime() > nova.getTime()));
    if (livre < 0) sobrou = true; else atual[COLUNAS[livre]] = nova;
  }
  return { batidas: atual, inconsistencia: sobrou ? AVISO_CONFLITO : null, mudou: true };
}
