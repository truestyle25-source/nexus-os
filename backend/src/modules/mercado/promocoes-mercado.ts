/**
 * Fase 3 · 3.1 — promoções do mercado (regra única, usada pela venda no servidor e pela consulta do
 * caixa): leve X pague Y, atacado (a partir de N unidades), desconto por grupo/marca e preço de oferta,
 * com agenda por filial (datas, dias da semana e horário) e prioridade.
 *
 * Regras de combinação (sem desconto em dobro):
 *  - cada linha recebe NO MÁXIMO uma regra: vale a de maior prioridade que de fato dá desconto
 *    (empate: a que dá mais desconto);
 *  - linha que já tem preço promocional (oferta do cadastro ou promoção do NEXUS CLUB) não recebe
 *    regra, a não ser que a regra diga "acumula com outras promoções";
 *  - o desconto nunca passa do valor da linha;
 *  - quantidade fracionada (kg) não entra em "leve X pague Y".
 */

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export type TipoRegra = 'LEVE_PAGUE' | 'ATACADO' | 'PERCENTUAL' | 'PRECO_FIXO';
export type AlvoRegra = 'PRODUTO' | 'CATEGORIA' | 'MARCA' | 'TODOS';

export interface RegraPromo {
  id: string; nome: string; tipo: TipoRegra; alvo: AlvoRegra; alvoIds: string[];
  leve?: number | null; pague?: number | null; quantidadeMinima?: number | null; percentual?: number | null; preco?: number | null;
  prioridade: number; acumula: boolean;
  inicio: Date; fim: Date; todasFiliais: boolean; filialIds: string[]; diasSemana: number[]; horaInicio?: string | null; horaFim?: string | null;
}
export interface LinhaPromo { idx: number; produtoId: string; categoriaId: string | null; marca: string | null; quantidade: number; precoUnitario: number; total: number; jaTemPromocao: boolean }
export interface DescontoPromo { idx: number; desconto: number; regraId: string; descricao: string }

/** Hora e dia da semana de Brasília (UTC-3). */
function relogioBrasil(agora: Date) {
  const b = new Date(agora.getTime() - 3 * 3600_000);
  return { dia: b.getUTCDay(), hhmm: `${String(b.getUTCHours()).padStart(2, '0')}:${String(b.getUTCMinutes()).padStart(2, '0')}` };
}

/** A regra vale agora nesta filial? (datas, filial, dia da semana e faixa de horário, que pode virar a meia-noite) */
export function regraVigente(r: RegraPromo, filialId: string, agora: Date): boolean {
  if (agora < r.inicio || agora >= r.fim) return false;
  if (!r.todasFiliais && !r.filialIds.includes(filialId)) return false;
  const { dia, hhmm } = relogioBrasil(agora);
  if (r.diasSemana.length && !r.diasSemana.includes(dia)) return false;
  if (r.horaInicio && r.horaFim) {
    const dentro = r.horaInicio <= r.horaFim ? hhmm >= r.horaInicio && hhmm < r.horaFim : hhmm >= r.horaInicio || hhmm < r.horaFim;
    if (!dentro) return false;
  }
  return true;
}

const casa = (r: RegraPromo, l: LinhaPromo) =>
  r.alvo === 'TODOS' || (r.alvo === 'PRODUTO' && r.alvoIds.includes(l.produtoId)) ||
  (r.alvo === 'CATEGORIA' && !!l.categoriaId && r.alvoIds.includes(l.categoriaId)) ||
  (r.alvo === 'MARCA' && !!l.marca && r.alvoIds.some((m) => m.trim().toLowerCase() === l.marca!.trim().toLowerCase()));

export function descricaoRegra(r: RegraPromo): string {
  if (r.tipo === 'LEVE_PAGUE') return `Leve ${r.leve} pague ${r.pague}`;
  if (r.tipo === 'ATACADO') return `Atacado a partir de ${r.quantidadeMinima}${r.preco != null ? ` un: R$ ${Number(r.preco).toFixed(2).replace('.', ',')}` : ` un: ${r.percentual}% off`}`;
  if (r.tipo === 'PERCENTUAL') return `${r.nome}: ${r.percentual}% off`;
  return `Oferta: R$ ${Number(r.preco).toFixed(2).replace('.', ',')}`;
}

/** Desconto que a regra daria nestas linhas (sem aplicar). Linhas da mesma regra contam juntas no grupo. */
function simular(r: RegraPromo, linhas: LinhaPromo[]): Map<number, number> {
  const out = new Map<number, number>();
  const porProduto = r.alvo === 'PRODUTO';
  const grupos = new Map<string, LinhaPromo[]>();
  for (const l of linhas) { const k = porProduto ? l.produtoId : 'g'; grupos.set(k, [...(grupos.get(k) ?? []), l]); }
  for (const g of grupos.values()) {
    const qtd = g.reduce((s, l) => s + l.quantidade, 0);
    if (r.tipo === 'PERCENTUAL' && r.percentual) for (const l of g) out.set(l.idx, (l.total * r.percentual) / 100);
    if (r.tipo === 'PRECO_FIXO' && r.preco != null) for (const l of g) out.set(l.idx, Math.max(0, (l.precoUnitario - r.preco) * l.quantidade));
    if (r.tipo === 'ATACADO' && r.quantidadeMinima && qtd + 1e-9 >= r.quantidadeMinima) {
      for (const l of g) out.set(l.idx, r.preco != null ? Math.max(0, (l.precoUnitario - r.preco) * l.quantidade) : (l.total * (r.percentual ?? 0)) / 100);
    }
    if (r.tipo === 'LEVE_PAGUE' && r.leve && r.pague != null && r.leve > r.pague) {
      // Sem expandir unidade por unidade (quantidades grandes): as unidades grátis saem das linhas mais baratas.
      const inteiras = g.filter((l) => Number.isInteger(l.quantidade)).sort((a, b) => a.precoUnitario - b.precoUnitario);
      let gratis = Math.floor(inteiras.reduce((s, l) => s + l.quantidade, 0) / r.leve) * (r.leve - r.pague);
      for (const l of inteiras) {
        if (gratis <= 0) break;
        const n = Math.min(gratis, l.quantidade);
        out.set(l.idx, (out.get(l.idx) ?? 0) + n * l.precoUnitario);
        gratis -= n;
      }
    }
  }
  for (const [k, v] of out) {
    const l = linhas.find((x) => x.idx === k)!;
    const d = r2(Math.min(v, l.total));
    if (d > 0) out.set(k, d); else out.delete(k);
  }
  return out;
}

/** Aplica as regras vigentes nas linhas do carrinho. */
export function calcularPromocoesMercado(linhas: LinhaPromo[], regras: RegraPromo[], ctx: { filialId: string; agora: Date }): DescontoPromo[] {
  const vigentes = regras.filter((r) => regraVigente(r, ctx.filialId, ctx.agora));
  const livres = new Set(linhas.map((l) => l.idx));
  const resultado: DescontoPromo[] = [];
  // Maior prioridade primeiro; no empate, a que der mais desconto.
  const ordem = vigentes
    .map((r) => ({ r, total: [...simular(r, linhas.filter((l) => casa(r, l) && (!l.jaTemPromocao || r.acumula))).values()].reduce((s, v) => s + v, 0) }))
    .sort((a, b) => b.r.prioridade - a.r.prioridade || b.total - a.total);
  for (const { r } of ordem) {
    const elegiveis = linhas.filter((l) => livres.has(l.idx) && casa(r, l) && (!l.jaTemPromocao || r.acumula));
    if (!elegiveis.length) continue;
    const d = simular(r, elegiveis);
    for (const [idx, desconto] of d) {
      livres.delete(idx);
      resultado.push({ idx, desconto, regraId: r.id, descricao: descricaoRegra(r) });
    }
  }
  return resultado.sort((a, b) => a.idx - b.idx);
}
