'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { formatDate } from '@/lib/format';

// Etapa F · S7 — chamados de suporte de todas as empresas.
export default function Chamados({ abertos }: { abertos: number }) {
  const [status, setStatus] = useState('ABERTO');
  const [lista, setLista] = useState<any[] | null>(null);
  const [abrindo, setAbrindo] = useState<string | null>(null);
  const [resposta, setResposta] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const carregar = useCallback(() => {
    setLista(null);
    api.get('/plataforma/chamados', { params: { status } }).then(({ data }) => setLista(data)).catch((e: any) => { setLista([]); setErro(e?.message || 'Não foi possível carregar.'); });
  }, [status]);
  useEffect(() => { carregar(); }, [carregar]);

  async function responder(id: string, fechar: boolean) {
    setErro(null);
    try { await api.post(`/plataforma/chamados/${id}/responder`, { resposta, fechar }); setAbrindo(null); setResposta(''); carregar(); }
    catch (e: any) { setErro(e?.response?.data?.error ?? e?.message ?? 'Não foi possível responder.'); }
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle kicker="Suporte">Chamados {abertos > 0 && <Badge tone="amber">{abertos} aberto(s)</Badge>}</SectionTitle>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white" aria-label="Situação dos chamados">
          <option value="ABERTO">Abertos</option><option value="RESPONDIDO">Respondidos</option><option value="FECHADO">Fechados</option><option value="TODOS">Todos</option>
        </select>
      </div>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
        <EmptyState className="mt-4" title="Nenhum chamado aqui" description="Quando um cliente pedir ajuda pela tela Ajuda, o chamado aparece aqui." />
      ) : (
        <div className="mt-4 space-y-2">
          {lista.map((c) => (
            <div key={c.id} className="rounded-[12px] bg-[#121221] border border-white/[0.06] p-3 text-[12.5px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-white font-semibold">{c.assunto} <span className="text-white/40 font-normal">· {c.empresaNome} · {c.usuarioNome}</span></div>
                <div className="flex items-center gap-2">
                  <Badge tone={c.categoria === 'PROBLEMA' || c.categoria === 'FISCAL' ? 'amber' : 'neutral'}>{c.categoria}</Badge>
                  {c.atrasado ? <Badge tone="red">prazo vencido</Badge> : c.status === 'ABERTO' ? <span className="text-white/40">responder até {formatDate(c.prazo)}</span> : <Badge tone="emerald">{c.status}</Badge>}
                </div>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-white/70">{c.mensagem}</p>
              {c.tela && <p className="mt-1 text-[11px] text-white/35">Tela: {c.tela}</p>}
              {c.resposta && <p className="mt-2 rounded-[10px] bg-emerald-500/10 px-3 py-2 text-emerald-100 whitespace-pre-wrap">{c.resposta}</p>}
              {abrindo === c.id ? (
                <div className="mt-2 space-y-2">
                  <textarea value={resposta} onChange={(e) => setResposta(e.target.value)} rows={3} className="w-full rounded-[10px] bg-[#0E0E1A] border border-white/10 p-2 text-white outline-none" placeholder="Resposta para o cliente" />
                  <div className="flex gap-2">
                    <button type="button" disabled={resposta.trim().length < 3} onClick={() => void responder(c.id, false)} className="h-8 px-3 rounded-[10px] bg-[#7C3AED] text-white disabled:opacity-40">Responder</button>
                    <button type="button" disabled={resposta.trim().length < 3} onClick={() => void responder(c.id, true)} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 disabled:opacity-40">Responder e fechar</button>
                    <button type="button" onClick={() => setAbrindo(null)} className="h-8 px-3 text-white/50">Cancelar</button>
                  </div>
                </div>
              ) : c.status !== 'FECHADO' && (
                <button type="button" onClick={() => { setAbrindo(c.id); setResposta(c.resposta ?? ''); }} className="mt-2 h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-white">Responder</button>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
