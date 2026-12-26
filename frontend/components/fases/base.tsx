'use client';

/**
 * Peças comuns das abas novas (fases 2–8): os mesmos estilos de campo e botão
 * já usados em Moda, Gôndola e Mesas, busca de cliente/produto e lista de filiais.
 */
import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { formatBRL } from '@/lib/format';

export const campo = 'h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';
export const botao = 'h-9 px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold disabled:opacity-40';
export const botao2 = 'h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px] disabled:opacity-40';
export const th = 'py-2 pr-3 font-medium';
export const tr = 'border-t border-white/[0.06]';

export const msgErro = (e: any, padrao: string): string => {
  const d = e?.response?.data;
  return d?.error ?? d?.message ?? e?.message ?? padrao;
};
export const num = (t: string) => Number(String(t).replace(/\./g, '').replace(',', '.'));
export const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
export const diasAtras = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() - n * 86_400_000));
export const chave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
export const hhmm = (m: number) => `${m < 0 ? '−' : ''}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`;

export function Aviso({ erro, ok }: { erro?: string | null; ok?: string | null }) {
  if (erro) return <p role="alert" className="text-[12px] text-red-300">{erro}</p>;
  if (ok) return <p role="status" className="text-[12px] text-emerald-300">{ok}</p>;
  return null;
}

export function Carregando({ altura = 'h-24' }: { altura?: string }) {
  return <div className={`${altura} rounded-[12px] bg-white/[0.03] animate-pulse`} />;
}

export type Filial = { id: string; nome: string };
export function useFiliais() {
  const [filiais, setFiliais] = useState<Filial[]>([]);
  useEffect(() => {
    api.get('/filiais').then(({ data }) => setFiliais(Array.isArray(data) ? data : data?.filiais ?? [])).catch(() => setFiliais([]));
  }, []);
  return filiais;
}

export function SeletorFilial({ value, onChange, filiais, todas = false, className = campo }: { value: string; onChange: (v: string) => void; filiais: Filial[]; todas?: boolean; className?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={className} aria-label="Loja">
      {todas && <option value="">Todas as lojas</option>}
      {!todas && !value && <option value="">Escolha a loja</option>}
      {filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
    </select>
  );
}

/** Busca com espera curta (cliente ou produto). */
function useBusca<T>(url: string, texto: string, extrair: (d: any) => T[], params: Record<string, unknown> = {}) {
  const [itens, setItens] = useState<T[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (texto.trim().length < 2) { setItens([]); return; }
      api.get(url, { params: { search: texto.trim(), ...params } }).then(({ data }) => setItens(extrair(data))).catch(() => setItens([]));
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, texto]);
  return itens;
}

export type ClienteResumo = { id: string; nome: string; documento?: string | null; telefone?: string | null };
export function BuscaCliente({ onEscolher, rotulo = 'Cliente' }: { onEscolher: (c: ClienteResumo) => void; rotulo?: string }) {
  const [texto, setTexto] = useState('');
  const lista = useBusca<ClienteResumo>('/clientes', texto, (d) => (Array.isArray(d) ? d : d?.clientes ?? []).slice(0, 15), { resumo: 1, limite: 15 });
  return (
    <div>
      <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={`${rotulo}: nome, CPF ou telefone`} className={`${campo} w-full`} aria-label={`Buscar ${rotulo.toLowerCase()}`} />
      {lista.length > 0 && (
        <div className="mt-1 max-h-[220px] overflow-y-auto rounded-[10px] border border-white/10 bg-[#121221]">
          {lista.map((c) => (
            <button key={c.id} type="button" onClick={() => { onEscolher(c); setTexto(''); }} className="w-full text-left px-3 py-2 text-[12.5px] text-white/80 hover:bg-white/[0.05]">
              <span className="font-semibold text-white">{c.nome}</span>
              <span className="text-white/40">{c.documento ? ` · ${c.documento}` : ''}{c.telefone ? ` · ${c.telefone}` : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export type ProdutoResumo = { id: string; nome: string; sku?: string | null; precoVenda?: number | string; gradePaiId?: string | null };
export function BuscaProduto({ onEscolher, rotulo = 'Produto', soModelos = false }: { onEscolher: (p: ProdutoResumo) => void; rotulo?: string; soModelos?: boolean }) {
  const [texto, setTexto] = useState('');
  const lista = useBusca<ProdutoResumo>('/produtos', texto, (d) => (d?.produtos ?? []).filter((p: ProdutoResumo) => !soModelos || !p.gradePaiId).slice(0, 15), { take: 20, sortBy: 'nome', sortOrder: 'asc' });
  return (
    <div>
      <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={`${rotulo}: nome, código ou código de barras`} className={`${campo} w-full`} aria-label={`Buscar ${rotulo.toLowerCase()}`} />
      {lista.length > 0 && (
        <div className="mt-1 max-h-[220px] overflow-y-auto rounded-[10px] border border-white/10 bg-[#121221]">
          {lista.map((p) => (
            <button key={p.id} type="button" onClick={() => { onEscolher(p); setTexto(''); }} className="w-full text-left px-3 py-2 text-[12.5px] text-white/80 hover:bg-white/[0.05]">
              <span className="font-semibold text-white">{p.nome}</span>
              <span className="text-white/40"> · {p.sku ?? 'sem código'}{p.precoVenda != null ? ` · ${formatBRL(Number(p.precoVenda))}` : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Abre um PDF/arquivo devolvido em base64 pela API. */
export function abrirBase64(arq: { nome: string; mime: string; base64: string }) {
  const bin = atob(arq.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: arq.mime }));
  const a = document.createElement('a');
  a.href = url; a.download = arq.nome; a.target = '_blank';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function baixarTexto(nome: string, conteudo: string, mime = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([conteudo], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
