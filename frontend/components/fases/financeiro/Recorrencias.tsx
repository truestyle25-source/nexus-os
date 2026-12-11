'use client';

/** Fase 2 — contas fixas (aluguel, internet, salários…): geram o lançamento de cada mês sozinhas. */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { Aviso, Carregando, SeletorFilial, botao, botao2, campo, msgErro, num, th, tr, useFiliais } from '../base';

type Rec = { id: string; tipo: 'RECEITA' | 'DESPESA'; categoria: string; centroCusto: string | null; descricao: string; valor: number; diaVencimento: number; periodicidade: string; inicio: string; fim: string | null; filialId: string | null; ativa: boolean; ultimaCompetencia?: string | null };
const mesAtual = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()).slice(0, 7);
const VAZIO = { id: '', tipo: 'DESPESA' as 'RECEITA' | 'DESPESA', descricao: '', categoria: '', centroCusto: '', valor: '', diaVencimento: '10', periodicidade: 'MENSAL', inicio: mesAtual(), fim: '', filialId: '' };
const PER: Record<string, string> = { MENSAL: 'Mensal', TRIMESTRAL: 'Trimestral', ANUAL: 'Anual' };

export default function Recorrencias() {
  const filiais = useFiliais();
  const [lista, setLista] = useState<Rec[] | null>(null);
  const [f, setF] = useState(VAZIO);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Rec[]>('/financeiro/recorrencias').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const salvar = async () => {
    setErro(null); setOk(null);
    const corpo = { tipo: f.tipo, descricao: f.descricao, categoria: f.categoria, centroCusto: f.centroCusto || null, valor: num(f.valor), diaVencimento: Number(f.diaVencimento), periodicidade: f.periodicidade, inicio: f.inicio, fim: f.fim || null, filialId: f.filialId || null };
    try {
      if (f.id) { await api.put(`/financeiro/recorrencias/${f.id}`, corpo); setOk('Alterado. Vale para os próximos lançamentos.'); }
      else { const { data } = await api.post('/financeiro/recorrencias', corpo); setOk(`Conta fixa criada${data?.lancamentosGerados ? `; ${data.lancamentosGerados} lançamento(s) gerado(s)` : ''}.`); }
      setF(VAZIO); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  const alternar = async (r: Rec) => {
    try { await api.put(`/financeiro/recorrencias/${r.id}`, { ativa: !r.ativa }); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível alterar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Contas fixas">{f.id ? 'Editar conta fixa' : 'Lançamento que se repete'}</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <select className={campo} value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as 'RECEITA' | 'DESPESA' })} aria-label="Tipo"><option value="DESPESA">A pagar</option><option value="RECEITA">A receber</option></select>
        <input className={`${campo} w-56`} value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="Descrição (ex.: Aluguel)" aria-label="Descrição" />
        <input className={campo} value={f.categoria} onChange={(e) => setF({ ...f, categoria: e.target.value })} placeholder="Categoria" aria-label="Categoria" />
        <input className={campo} value={f.centroCusto} onChange={(e) => setF({ ...f, centroCusto: e.target.value })} placeholder="Centro de custo" aria-label="Centro de custo" />
        <input className={`${campo} w-28`} value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="Valor R$" aria-label="Valor" />
        <label className="flex items-center gap-1 text-[12px] text-white/60">Dia<input className={`${campo} w-14`} value={f.diaVencimento} onChange={(e) => setF({ ...f, diaVencimento: e.target.value.replace(/\D/g, '').slice(0, 2) })} aria-label="Dia do vencimento" /></label>
        <select className={campo} value={f.periodicidade} onChange={(e) => setF({ ...f, periodicidade: e.target.value })} aria-label="Periodicidade">{Object.entries(PER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <label className="flex items-center gap-1 text-[12px] text-white/60">De<input type="month" className={campo} value={f.inicio} onChange={(e) => setF({ ...f, inicio: e.target.value })} aria-label="Início" /></label>
        <label className="flex items-center gap-1 text-[12px] text-white/60">até<input type="month" className={campo} value={f.fim} onChange={(e) => setF({ ...f, fim: e.target.value })} aria-label="Fim (opcional)" /></label>
        <SeletorFilial value={f.filialId} onChange={(v) => setF({ ...f, filialId: v })} filiais={filiais} todas />
        <button className={botao} onClick={salvar}>{f.id ? 'Salvar' : 'Criar'}</button>
        {f.id && <button className={botao2} onClick={() => setF(VAZIO)}>Novo</button>}
      </div>
      <p className="text-[11.5px] text-white/40 mt-2">Dia até 28 (vale para todo mês). O lançamento do mês aparece em Financeiro como pendente.</p>
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhuma conta fixa" description="Cadastre aluguel, internet, contador, mensalidades…" /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Descrição</th><th className={th}>Tipo</th><th className={th}>Categoria</th><th className={th}>Valor</th><th className={th}>Vence</th><th className={th}>Período</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((r) => (
            <tr key={r.id} className={tr}>
              <td className="py-2 pr-3">{r.descricao}</td><td className="pr-3">{r.tipo === 'DESPESA' ? 'A pagar' : 'A receber'}</td><td className="pr-3">{r.categoria}</td>
              <td className="pr-3">{formatBRL(r.valor)}</td><td className="pr-3">dia {r.diaVencimento} · {PER[r.periodicidade]?.toLowerCase()}</td><td className="pr-3">{r.inicio}{r.fim ? ` a ${r.fim}` : ' em diante'}</td>
              <td className="pr-3"><Badge tone={r.ativa ? 'emerald' : 'neutral'}>{r.ativa ? 'Ativa' : 'Pausada'}</Badge></td>
              <td className="whitespace-nowrap">
                <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => setF({ id: r.id, tipo: r.tipo, descricao: r.descricao, categoria: r.categoria, centroCusto: r.centroCusto ?? '', valor: String(r.valor).replace('.', ','), diaVencimento: String(r.diaVencimento), periodicidade: r.periodicidade, inicio: r.inicio, fim: r.fim ?? '', filialId: r.filialId ?? '' })}>Editar</button>
                <button className="text-white/50 hover:text-white" onClick={() => alternar(r)}>{r.ativa ? 'Pausar' : 'Ativar'}</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}
