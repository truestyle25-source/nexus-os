'use client';

/**
 * Filtros comuns das abas do Estoque (Movimentações, Transferências, Curva ABC):
 * período, grupo de produto e tipo de produto.
 *
 * Grupo é a categoria de nível 0 (o servidor inclui os subgrupos). Tipo é o
 * TipoProduto do cadastro (Mercadoria, Insumo…). As listas vêm de
 * GET /estoque/filtros, uma vez por tela.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { CalendarDays, ChevronDown, Printer } from 'lucide-react';
import api from '@/lib/api';
import { falhaIgnorada } from '@/lib/falha-ignorada';

export type Opcao = { id: string; nome: string };
export type FiltroValor = { de: string; ate: string; grupoId: string; tipoProdutoId: string };

const hojeISO = (d = new Date()) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};
const diasAtras = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return hojeISO(d); };

export const PRESETS: Array<{ id: string; rotulo: string; valor: () => { de: string; ate: string } }> = [
  { id: 'hoje', rotulo: 'Hoje', valor: () => ({ de: hojeISO(), ate: hojeISO() }) },
  { id: '7', rotulo: '7 dias', valor: () => ({ de: diasAtras(6), ate: hojeISO() }) },
  { id: '30', rotulo: '30 dias', valor: () => ({ de: diasAtras(29), ate: hojeISO() }) },
  { id: 'mes', rotulo: 'Este mês', valor: () => { const d = new Date(); return { de: hojeISO(new Date(d.getFullYear(), d.getMonth(), 1)), ate: hojeISO() }; } },
  { id: '90', rotulo: '90 dias', valor: () => ({ de: diasAtras(89), ate: hojeISO() }) },
  { id: 'tudo', rotulo: 'Tudo', valor: () => ({ de: '', ate: '' }) },
];

export const filtroInicial = (preset = '30'): FiltroValor => ({ ...(PRESETS.find((p) => p.id === preset) ?? PRESETS[2]).valor(), grupoId: '', tipoProdutoId: '' });

/** Parâmetros para a API, sem os vazios. */
export function paramsDoFiltro(f: FiltroValor, comPeriodo = true): Record<string, string> {
  const p: Record<string, string> = {};
  if (comPeriodo && f.de) p.de = f.de;
  if (comPeriodo && f.ate) p.ate = f.ate;
  if (f.grupoId) p.grupoId = f.grupoId;
  if (f.tipoProdutoId) p.tipoProdutoId = f.tipoProdutoId;
  return p;
}

export function useOpcoesFiltro(): { grupos: Opcao[]; tipos: Opcao[] } {
  const [opcoes, setOpcoes] = useState<{ grupos: Opcao[]; tipos: Opcao[] }>({ grupos: [], tipos: [] });
  useEffect(() => {
    let vivo = true;
    api.get<{ grupos: Opcao[]; tipos: Opcao[] }>('/estoque/filtros')
      .then((r) => { if (vivo) setOpcoes({ grupos: r.data?.grupos ?? [], tipos: r.data?.tipos ?? [] }); })
      .catch(falhaIgnorada('estoque/FiltrosEstoque'));
    return () => { vivo = false; };
  }, []);
  return opcoes;
}

const selCls = 'h-10 min-w-[150px] appearance-none rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 pr-9 text-[12.5px] outline-none focus:border-violet-500/40';
const dataCls = 'h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-3 text-[12.5px] outline-none focus:border-violet-500/40 [color-scheme:dark]';

function Sel({ value, onChange, options, rotulo }: { value: string; onChange: (v: string) => void; options: Array<[string, string]>; rotulo: string }) {
  return (
    <div className="relative" title={rotulo}>
      <select aria-label={rotulo} value={value} onChange={(e) => onChange(e.target.value)} className={selCls}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--nexus-muted)]" />
    </div>
  );
}

export function SelectSimples(props: { value: string; onChange: (v: string) => void; options: Array<[string, string]>; rotulo: string }) {
  return <Sel {...props} />;
}

export default function FiltrosEstoque({
  valor, onChange, grupos, tipos, periodo = true, extra,
}: {
  valor: FiltroValor;
  onChange: (v: FiltroValor) => void;
  grupos: Opcao[];
  tipos: Opcao[];
  periodo?: boolean;
  extra?: ReactNode;
}) {
  const presetAtivo = PRESETS.find((p) => { const v = p.valor(); return v.de === valor.de && v.ate === valor.ate; })?.id ?? null;
  return (
    <div className="estoque-print-hide rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 mb-4 space-y-3">
      {periodo && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mr-1 inline-flex items-center gap-1.5"><CalendarDays className="w-3.5 h-3.5" />Período</span>
          {PRESETS.map((p) => (
            <button key={p.id} type="button" onClick={() => onChange({ ...valor, ...p.valor() })}
              className={`h-8 px-3 rounded-full border text-[12px] ${presetAtivo === p.id ? 'border-violet-500/60 bg-violet-500/15 text-white' : 'border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>
              {p.rotulo}
            </button>
          ))}
          <div className="flex items-center gap-2 ml-auto">
            <input type="date" aria-label="De" value={valor.de} max={valor.ate || undefined} onChange={(e) => onChange({ ...valor, de: e.target.value })} className={dataCls} />
            <span className="text-[11px] text-[var(--nexus-muted)]">até</span>
            <input type="date" aria-label="Até" value={valor.ate} min={valor.de || undefined} onChange={(e) => onChange({ ...valor, ate: e.target.value })} className={dataCls} />
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Sel rotulo="Grupo" value={valor.grupoId} onChange={(v) => onChange({ ...valor, grupoId: v })}
          options={[['', 'Todos os grupos'], ...grupos.map((g) => [g.id, g.nome] as [string, string]), ['SEM_GRUPO', 'Sem grupo']]} />
        <Sel rotulo="Tipo de produto" value={valor.tipoProdutoId} onChange={(v) => onChange({ ...valor, tipoProdutoId: v })}
          options={[['', 'Todos os tipos'], ...tipos.map((t) => [t.id, t.nome] as [string, string])]} />
        {extra}
      </div>
    </div>
  );
}

const fmt = (iso: string) => iso ? iso.split('-').reverse().join('/') : '';

/** Texto dos filtros em uso, para o cabeçalho da impressão. */
export function resumoDoFiltro(f: FiltroValor, grupos: Opcao[], tipos: Opcao[], comPeriodo = true, extras: string[] = []): string {
  const partes: string[] = [];
  if (comPeriodo) partes.push(f.de || f.ate ? `Período: ${fmt(f.de) || 'início'} a ${fmt(f.ate) || 'hoje'}` : 'Período: tudo');
  partes.push(`Grupo: ${f.grupoId === 'SEM_GRUPO' ? 'Sem grupo' : grupos.find((g) => g.id === f.grupoId)?.nome ?? 'todos'}`);
  partes.push(`Tipo: ${tipos.find((t) => t.id === f.tipoProdutoId)?.nome ?? 'todos'}`);
  return [...partes, ...extras].join(' · ');
}

/** Botão de imprimir (some no papel). Imprime o bloco `.estoque-print-area` da aba. */
export function BotaoImprimir() {
  return (
    <button type="button" onClick={() => typeof window !== 'undefined' && window.print()}
      className="estoque-print-hide h-10 px-4 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] text-[13px] font-medium text-white inline-flex items-center gap-2">
      <Printer className="w-4 h-4" />Imprimir
    </button>
  );
}

/** Cabeçalho que só aparece no papel: título, filtros e data da impressão. */
export function CabecalhoImpressao({ titulo, filtros }: { titulo: string; filtros: string }) {
  return (
    <div className="hidden print:block mb-3">
      <div className="text-[16px] font-semibold">{titulo}</div>
      <div className="text-[11px]">{filtros}</div>
      <div className="text-[10px]">Impresso em {new Date().toLocaleString('pt-BR')}</div>
    </div>
  );
}
