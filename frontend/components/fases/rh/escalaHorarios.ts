/**
 * Escala com 4 horários (entrada, saída p/ intervalo, volta do intervalo, saída) e a impressão
 * da escala (semana ou mês, separada por setor). A impressão abre uma janela própria, em branco
 * e preto, com A4 deitado: não depende do tema escuro do app.
 */

export type QuatroHorarios = { entrada: string | null; saidaIntervalo?: string | null; voltaIntervalo?: string | null; saida: string | null; intervaloMin: number };
export type DiaEscala = QuatroHorarios & { funcionarioId: string; data: string; folga: boolean; origem?: string };
export type PessoaEscala = { id: string; nome: string; setor: string };

const min = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const hora = (m: number) => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const adiante = (a: string, b: string) => { const d = min(b) - min(a); return d < 0 ? d + 1440 : d; };

/** Minutos de intervalo: dos horários quando os dois existem; senão o número antigo. */
export function intervaloDe(h: QuatroHorarios): number {
  if (h.entrada && h.saidaIntervalo && h.voltaIntervalo) return adiante(h.saidaIntervalo, h.voltaIntervalo);
  return h.intervaloMin || 0;
}

/** Minutos de trabalho previstos no dia (aceita virar a meia-noite). */
export function previstoMin(h: QuatroHorarios): number {
  if (!h.entrada || !h.saida) return 0;
  return Math.max(0, (adiante(h.entrada, h.saida) || 1440) - intervaloDe(h));
}

/**
 * Jornada/dia antigo só com "intervalo de N min": sugere os horários do intervalo no meio do
 * expediente (arredondado à meia hora). A pessoa confere e ajusta antes de salvar.
 */
export function sugerirIntervalo(entrada: string, saida: string, intervaloMin: number): { saidaIntervalo: string; voltaIntervalo: string } {
  if (!intervaloMin || !entrada || !saida) return { saidaIntervalo: '', voltaIntervalo: '' };
  const meio = Math.round((adiante(entrada, saida) - intervaloMin) / 2 / 30) * 30;
  const ini = min(entrada) + Math.max(30, meio);
  return { saidaIntervalo: hora(ini), voltaIntervalo: hora(ini + intervaloMin) };
}

/** Texto curto para a célula da escala: duas linhas (manhã e tarde). */
export function linhasDoDia(h: QuatroHorarios): [string, string | null] {
  if (!h.entrada || !h.saida) return ['—', null];
  if (h.saidaIntervalo && h.voltaIntervalo) return [`${h.entrada}–${h.saidaIntervalo}`, `${h.voltaIntervalo}–${h.saida}`];
  return [`${h.entrada}–${h.saida}`, h.intervaloMin ? `intervalo ${h.intervaloMin} min` : null];
}

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const somaDias = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const br = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

/** Segundas-feiras que abrem as semanas do período (cada semana = uma tabela). */
function semanasDo(de: string, ate: string): string[] {
  const dow = new Date(`${de}T12:00:00Z`).getUTCDay();
  let seg = somaDias(de, -((dow + 6) % 7));
  const out: string[] = [];
  while (seg <= ate) { out.push(seg); seg = somaDias(seg, 7); }
  return out;
}

function celula(e: DiaEscala | undefined, foraDoPeriodo: boolean): string {
  if (foraDoPeriodo) return '<td class="fora"></td>';
  if (!e) return '<td class="vazio">—</td>';
  if (e.folga) return e.origem === 'FERIAS' ? '<td class="folga ferias">FÉRIAS</td>' : '<td class="folga">FOLGA</td>';
  const temInt = e.saidaIntervalo && e.voltaIntervalo;
  return `<td><div class="h"><span>Entrada</span><b>${esc(e.entrada ?? '')}</b></div>`
    + (temInt ? `<div class="h"><span>Intervalo</span><b>${esc(e.saidaIntervalo!)}</b></div><div class="h"><span>Volta</span><b>${esc(e.voltaIntervalo!)}</b></div>`
      : e.intervaloMin ? `<div class="h"><span>Intervalo</span><b>${e.intervaloMin} min</b></div>` : '')
    + `<div class="h"><span>Saída</span><b>${esc(e.saida ?? '')}</b></div></td>`;
}

/** Monta a página de impressão: um bloco por setor, uma tabela por semana. */
export function htmlImpressao(p: { titulo: string; subtitulo: string; de: string; ate: string; pessoas: PessoaEscala[]; escala: DiaEscala[] }): string {
  const porChave = new Map(p.escala.map((e) => [`${e.funcionarioId}|${e.data}`, e]));
  const setores = [...new Set(p.pessoas.map((x) => x.setor))].sort((a, b) => (a === 'Sem setor' ? 1 : b === 'Sem setor' ? -1 : a.localeCompare(b, 'pt-BR')));
  const blocos = setores.map((setor) => {
    const gente = p.pessoas.filter((x) => x.setor === setor).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const tabelas = semanasDo(p.de, p.ate).map((seg) => {
      const dias = Array.from({ length: 7 }, (_, i) => somaDias(seg, i));
      const cab = dias.map((d) => `<th${d < p.de || d > p.ate ? ' class="fora"' : ''}>${DIAS[new Date(`${d}T12:00:00Z`).getUTCDay()]}<br>${br(d)}</th>`).join('');
      const linhas = gente.map((x) => `<tr><td class="nome">${esc(x.nome)}</td>${dias.map((d) => celula(porChave.get(`${x.id}|${d}`), d < p.de || d > p.ate)).join('')}</tr>`).join('');
      return `<table><thead><tr><th class="nome">Funcionário</th>${cab}</tr></thead><tbody>${linhas}</tbody></table>`;
    }).join('');
    return `<section><h2>Setor: ${esc(setor)} <small>(${gente.length} pessoa${gente.length === 1 ? '' : 's'})</small></h2>${tabelas}</section>`;
  }).join('');
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(p.titulo)}</title><style>
@page { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; }
body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; font-size: 10px; }
header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 8px; }
h1 { font-size: 16px; margin: 0; } header p { margin: 2px 0 0; font-size: 11px; }
section { margin-bottom: 10px; } section + section { break-before: page; }
h2 { font-size: 13px; margin: 6px 0 4px; } h2 small { font-weight: normal; font-size: 10px; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 8px; break-inside: avoid; }
th, td { border: 1px solid #555; padding: 2px 3px; vertical-align: top; }
th { background: #eee; font-size: 10px; } th.nome, td.nome { width: 17%; text-align: left; } td.nome { font-weight: bold; vertical-align: middle; }
.h { display: flex; justify-content: space-between; gap: 2px; line-height: 1.35; } .h span { color: #444; } .h b { font-weight: bold; }
td.folga { text-align: center; vertical-align: middle; font-weight: bold; background: #f2f2f2; letter-spacing: 1px; }
td.ferias { background: #e4e4e4; font-style: italic; }
td.vazio { text-align: center; vertical-align: middle; color: #888; } .fora { background: #fafafa; color: #bbb; }
footer { margin-top: 14px; display: flex; gap: 40px; font-size: 10px; } footer div { flex: 1; border-top: 1px solid #000; padding-top: 2px; text-align: center; }
.botoes { margin: 8px 0; } @media print { .botoes { display: none; } }
</style></head><body>
<div class="botoes"><button onclick="window.print()">Imprimir</button></div>
<header><div><h1>${esc(p.titulo)}</h1><p>${esc(p.subtitulo)}</p></div><p>Impresso em ${esc(new Date().toLocaleString('pt-BR'))}</p></header>
${blocos || '<p>Ninguém com escala neste período.</p>'}
<footer><div>Responsável</div><div>Data</div></footer>
</body></html>`;
}
