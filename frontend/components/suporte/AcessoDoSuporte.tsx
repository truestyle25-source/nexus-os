'use client';
// Ajuda › Acesso do suporte (16/12/2026): o gestor libera a equipe NEXUS para entrar na
// conta por um tempo, só para ver ou também para mexer, e pode cancelar a qualquer hora.
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { carregarPermissoes, pode } from '@/lib/permissoes';
import { Panel, SectionTitle, Badge } from '@/components/ui';

interface Acesso { id: string; nivel: 'VER' | 'COMPLETO'; motivo: string; expiraEm: string; createdAt: string; situacao: 'ATIVO' | 'CANCELADO' | 'VENCIDO'; ultimoUsoEm: string | null }
const quando = (d: string) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const erroDe = (e: any, padrao: string) => e?.response?.data?.error ?? e?.data?.error ?? e?.message ?? padrao;
const campo = 'rounded-[10px] bg-[#0E0E1A] border border-white/10 px-3 text-[12.5px] text-white outline-none';

export default function AcessoDoSuporte({ chamados }: { chamados: Array<{ id: string; assunto: string; status: string }> }) {
  const [lista, setLista] = useState<Acesso[] | null>(null);
  const [semPermissao, setSemPermissao] = useState(false);
  const [horas, setHoras] = useState(4);
  const [nivel, setNivel] = useState<'VER' | 'COMPLETO'>('VER');
  const [motivo, setMotivo] = useState('');
  const [chamadoId, setChamadoId] = useState('');
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(() => {
    // Fase 5 (C-10): só o gestor (dono, com administração da empresa) libera o suporte;
    // os demais cargos nem pedem a lista. Se o servidor recusar mesmo assim, o cartão some.
    void carregarPermissoes().then((perms) => {
      if (!pode(perms, 'empresa:administrar')) { setSemPermissao(true); return; }
      api.get<Acesso[]>('/suporte/acessos').then(({ data }) => setLista(data)).catch((e: any) => {
        if ((e?.status ?? e?.response?.status) === 403) setSemPermissao(true); else setLista([]);
      });
    });
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  if (semPermissao) return null; // só o gestor libera

  async function liberar() {
    setOcupado(true); setAviso(null);
    try {
      await api.post('/suporte/acessos', { horas, nivel, motivo: motivo.trim(), chamadoId: chamadoId || null });
      setAviso({ ok: true, texto: 'Acesso liberado. A equipe NEXUS foi avisada.' });
      setMotivo('');
      carregar();
    } catch (e) { setAviso({ ok: false, texto: erroDe(e, 'Não foi possível liberar.') }); } finally { setOcupado(false); }
  }
  async function cancelar(id: string) {
    setAviso(null);
    try { await api.post(`/suporte/acessos/${id}/cancelar`, {}); setAviso({ ok: true, texto: 'Acesso cancelado: a equipe saiu da sua conta na hora.' }); carregar(); }
    catch (e) { setAviso({ ok: false, texto: erroDe(e, 'Não foi possível cancelar.') }); }
  }

  const ativos = (lista ?? []).filter((a) => a.situacao === 'ATIVO');
  return (
    <Panel>
      <SectionTitle kicker="Sua permissão">Acesso do suporte</SectionTitle>
      <p className="mt-1 text-[12px] text-white/45">Se o suporte precisar ver ou arrumar algo na sua conta, libere aqui. A equipe entra como “Suporte NEXUS”, só até o prazo, e tudo aparece na Auditoria.</p>
      {ativos.map((a) => (
        <div key={a.id} className="mt-3 rounded-[10px] border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-[12.5px]">
          <div className="flex items-center justify-between gap-2"><Badge tone="emerald">Liberado · {a.nivel === 'VER' ? 'só ver' : 'ver e mexer'}</Badge><span className="text-white/50">até {quando(a.expiraEm)}</span></div>
          <p className="mt-1 text-white/70">{a.motivo}</p>
          {a.ultimoUsoEm && <p className="text-[11px] text-white/40">A equipe entrou em {quando(a.ultimoUsoEm)}.</p>}
          <button type="button" onClick={() => void cancelar(a.id)} className="mt-2 h-8 px-3 rounded-[10px] border border-red-400/40 text-[12px] text-red-200 hover:bg-red-500/10">Cancelar acesso agora</button>
        </div>
      ))}
      <div className="mt-3 space-y-2 text-[12px] text-white/60">
        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-1">Por quanto tempo
            <select value={horas} onChange={(e) => setHoras(Number(e.target.value))} className={`${campo} h-9 w-full`}>
              <option value={1}>1 hora</option><option value={4}>4 horas</option><option value={24}>1 dia</option><option value={72}>3 dias</option>
            </select>
          </label>
          <label className="block space-y-1">O que pode fazer
            <select value={nivel} onChange={(e) => setNivel(e.target.value as 'VER' | 'COMPLETO')} className={`${campo} h-9 w-full`}>
              <option value="VER">Só ver</option><option value="COMPLETO">Ver e mexer</option>
            </select>
          </label>
        </div>
        {chamados.length > 0 && (
          <label className="block space-y-1">Sobre qual chamado (opcional)
            <select value={chamadoId} onChange={(e) => setChamadoId(e.target.value)} className={`${campo} h-9 w-full`}>
              <option value="">Nenhum</option>
              {chamados.filter((c) => c.status !== 'FECHADO').map((c) => <option key={c.id} value={c.id}>{c.assunto}</option>)}
            </select>
          </label>
        )}
        <label className="block space-y-1">Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} placeholder="Ex.: conferir a configuração da etiqueta" className={`${campo} h-9 w-full`} /></label>
        <p className="text-[11px] text-white/35">“Ver e mexer” não deixa mudar usuários nem a assinatura.</p>
        <button type="button" disabled={ocupado || motivo.trim().length < 5} onClick={() => void liberar()} className="h-9 w-full rounded-[10px] bg-[#7C3AED] text-[12.5px] font-semibold text-white disabled:opacity-40">{ocupado ? 'Liberando…' : 'Liberar acesso do suporte'}</button>
        {aviso && <p role="status" className={aviso.ok ? 'text-emerald-300' : 'text-red-300'}>{aviso.texto}</p>}
      </div>
    </Panel>
  );
}
