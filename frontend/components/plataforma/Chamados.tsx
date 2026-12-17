'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { formatDate } from '@/lib/format';
import ConversaChamado from '@/components/suporte/ConversaChamado';
import { entrarComoSuporte } from '@/lib/suporte-sessao';
import { falhaIgnorada } from '@/lib/falha-ignorada';

// Etapa F · S7 — chamados de suporte de todas as empresas.
// 16/12/2026: virou conversa (texto, foto, áudio) com a lista ao lado, e dá para entrar
// na conta do cliente quando ele liberou o acesso.
interface Chamado {
  id: string; assunto: string; mensagem: string; categoria: string; status: 'ABERTO' | 'RESPONDIDO' | 'FECHADO';
  empresaNome: string; usuarioNome: string; tela: string | null; prazo: string; createdAt: string; atrasado: boolean;
  resposta: string | null; naoLidas: number; ultimaMensagemEm: string;
}
interface AcessoResumo { id: string; nivel: 'VER' | 'COMPLETO'; expiraEm: string; situacao: 'ATIVO' | 'CANCELADO' | 'VENCIDO' }

const CATEGORIA: Record<string, string> = { DUVIDA: 'Dúvida', PROBLEMA: 'Problema', FISCAL: 'Nota fiscal', COBRANCA: 'Cobrança', SUGESTAO: 'Sugestão' };
const SITUACAO: Record<string, string> = { ABERTO: 'Aguardando suporte', RESPONDIDO: 'Aguardando cliente', FECHADO: 'Fechado' };
const erroDe = (e: any, padrao: string) => e?.response?.data?.error ?? e?.data?.error ?? e?.message ?? padrao;

export default function Chamados({ abertos }: { abertos: number }) {
  const [status, setStatus] = useState('ABERTO');
  const [lista, setLista] = useState<Chamado[] | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);
  const [acessos, setAcessos] = useState<AcessoResumo[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const carregar = useCallback(() => {
    api.get<Chamado[]>('/plataforma/chamados', { params: { status } })
      .then(({ data }) => setLista(data))
      .catch((e: any) => { setLista([]); setErro(erroDe(e, 'Não foi possível carregar.')); });
  }, [status]);
  useEffect(() => { setLista(null); carregar(); }, [carregar]);
  useEffect(() => {
    setAcessos([]);
    if (!aberto) return;
    api.get<{ acessos: AcessoResumo[] }>(`/plataforma/chamados/${aberto}/mensagens`).then(({ data }) => setAcessos(data.acessos ?? [])).catch(falhaIgnorada('plataforma/Chamados'));
  }, [aberto]);

  const atual = lista?.find((c) => c.id === aberto) ?? null;
  const acessoAtivo = acessos.find((a) => a.situacao === 'ATIVO');

  async function mudarSituacao(novo: 'ABERTO' | 'FECHADO') {
    if (!atual) return;
    setErro(null);
    try { await api.post(`/plataforma/chamados/${atual.id}/situacao`, { status: novo }); carregar(); }
    catch (e) { setErro(erroDe(e, 'Não foi possível mudar a situação.')); }
  }

  async function entrar(acessoId: string) {
    setErro(null);
    try {
      const { data } = await api.post<any>(`/plataforma/acessos/${acessoId}/entrar`, {});
      entrarComoSuporte(data);
      window.location.href = '/';
    } catch (e) { setErro(erroDe(e, 'Não foi possível entrar na conta.')); }
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle kicker="Suporte">Chamados {abertos > 0 && <Badge tone="amber">{abertos} aguardando</Badge>}</SectionTitle>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setAberto(null); }} className="h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white" aria-label="Situação dos chamados">
          <option value="ABERTO">Aguardando suporte</option><option value="RESPONDIDO">Aguardando cliente</option><option value="FECHADO">Fechados</option><option value="TODOS">Todos</option>
        </select>
      </div>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
        <EmptyState className="mt-4" title="Nenhum chamado aqui" description="Quando um cliente pedir ajuda pela tela Ajuda, o chamado aparece aqui." />
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <ul className="space-y-2 lg:max-h-[70vh] lg:overflow-y-auto pr-1" aria-label="Lista de chamados">
            {lista.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setAberto(c.id)} aria-current={aberto === c.id ? 'true' : undefined}
                  className={`w-full text-left rounded-[12px] border p-3 text-[12.5px] ${aberto === c.id ? 'border-[#7C3AED]/60 bg-[#7C3AED]/10' : 'border-white/[0.06] bg-[#121221] hover:border-white/15'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-white">{c.assunto}</span>
                    {c.naoLidas > 0 && <span className="shrink-0 rounded-full bg-[#7C3AED] px-1.5 text-[11px] text-white" aria-label={`${c.naoLidas} nova(s)`}>{c.naoLidas}</span>}
                  </div>
                  <div className="mt-0.5 text-white/45">{c.empresaNome} · {c.usuarioNome}</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Badge tone={c.categoria === 'PROBLEMA' || c.categoria === 'FISCAL' ? 'amber' : 'neutral'}>{CATEGORIA[c.categoria] ?? c.categoria}</Badge>
                    {c.atrasado ? <Badge tone="red">prazo vencido</Badge> : <span className="text-[11px] text-white/40">{SITUACAO[c.status]}</span>}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0">
            {!atual ? (
              <div className="flex h-full min-h-[200px] items-center justify-center rounded-[12px] border border-dashed border-white/10 text-[12.5px] text-white/40">Escolha um chamado para ver a conversa.</div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-[12px] border border-white/[0.06] bg-[#121221] p-3 text-[12.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-white font-semibold">{atual.assunto} <span className="text-white/40 font-normal">· {atual.empresaNome} · {atual.usuarioNome}</span></div>
                    <div className="flex items-center gap-2">
                      {atual.status === 'ABERTO' && !atual.atrasado && <span className="text-white/40">responder até {formatDate(atual.prazo)}</span>}
                      {atual.status === 'FECHADO'
                        ? <button type="button" onClick={() => void mudarSituacao('ABERTO')} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-white">Reabrir</button>
                        : <button type="button" onClick={() => void mudarSituacao('FECHADO')} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-white">Fechar chamado</button>}
                    </div>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-white/70">{atual.mensagem}</p>
                  {atual.tela && <p className="mt-1 text-[11px] text-white/35">Tela: {atual.tela}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2 text-[12px]">
                    {acessoAtivo ? (
                      <>
                        <Badge tone="emerald">Acesso liberado</Badge>
                        <span className="text-white/50">{acessoAtivo.nivel === 'VER' ? 'só ver' : 'ver e mexer'} · até {new Date(acessoAtivo.expiraEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                        <button type="button" onClick={() => void entrar(acessoAtivo.id)} className="h-8 px-3 rounded-[10px] bg-amber-500 font-semibold text-black">Entrar na conta do cliente</button>
                      </>
                    ) : (
                      <span className="text-white/45">Sem acesso liberado. Se precisar entrar na conta, peça ao cliente: Ajuda › Acesso do suporte.</span>
                    )}
                  </div>
                </div>
                <ConversaChamado key={atual.id} lado="equipe" chamadoId={atual.id} fechado={atual.status === 'FECHADO'} aoMudar={carregar} />
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
