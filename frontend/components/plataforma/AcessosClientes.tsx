'use client';
// NEXUS Admin › Acesso às contas (16/12/2026): só aparecem as contas cujo gestor liberou o
// acesso (Ajuda › Acesso do suporte), com prazo e nível. Entrar = sessão curta como
// "Suporte NEXUS" dentro da conta do cliente; tudo vai para a auditoria dele.
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { entrarComoSuporte } from '@/lib/suporte-sessao';

interface Acesso {
  id: string; empresaNome: string; autorizadoPorNome: string; nivel: 'VER' | 'COMPLETO'; motivo: string;
  expiraEm: string; createdAt: string; situacao: 'ATIVO' | 'CANCELADO' | 'VENCIDO'; ultimoUsoEm: string | null; ultimoUsoPor: string | null;
}
const quando = (d: string) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const erroDe = (e: any, padrao: string) => e?.response?.data?.error ?? e?.data?.error ?? e?.message ?? padrao;

export default function AcessosClientes() {
  const [lista, setLista] = useState<Acesso[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [entrando, setEntrando] = useState<string | null>(null);
  const carregar = useCallback(() => {
    api.get<Acesso[]>('/plataforma/acessos').then(({ data }) => setLista(data)).catch((e) => { setLista([]); setErro(erroDe(e, 'Não foi possível carregar.')); });
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  async function entrar(id: string) {
    setErro(null); setEntrando(id);
    try {
      const { data } = await api.post<any>(`/plataforma/acessos/${id}/entrar`, {});
      entrarComoSuporte(data);
      window.location.href = '/';
    } catch (e) { setErro(erroDe(e, 'Não foi possível entrar na conta.')); setEntrando(null); carregar(); }
  }

  const ativos = (lista ?? []).filter((a) => a.situacao === 'ATIVO');
  const antigos = (lista ?? []).filter((a) => a.situacao !== 'ATIVO');

  return (
    <Panel>
      <SectionTitle kicker="Suporte">Acesso às contas dos clientes</SectionTitle>
      <p className="mt-1 text-[12px] text-white/45">Só entra quem o cliente liberou, pelo prazo e no nível que ele escolheu. Ele pode cancelar a qualquer hora, e tudo o que for feito aparece na auditoria dele como “Suporte NEXUS”.</p>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : (
        <>
          {ativos.length === 0 ? (
            <EmptyState className="mt-4" title="Nenhum acesso liberado agora" description="Peça ao cliente: Ajuda › Acesso do suporte › Liberar acesso. Ele escolhe por quanto tempo e se você só vê ou também pode mexer." />
          ) : (
            <div className="mt-4 space-y-2">
              {ativos.map((a) => (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-[12.5px]">
                  <div className="min-w-0">
                    <div className="font-semibold text-white">{a.empresaNome} <Badge tone="emerald">{a.nivel === 'VER' ? 'só ver' : 'ver e mexer'}</Badge></div>
                    <div className="mt-0.5 text-white/55">“{a.motivo}” · liberado por {a.autorizadoPorNome} · vale até {quando(a.expiraEm)}</div>
                    {a.ultimoUsoEm && <div className="text-[11px] text-white/35">Última entrada: {quando(a.ultimoUsoEm)}{a.ultimoUsoPor ? ` (${a.ultimoUsoPor})` : ''}</div>}
                  </div>
                  <button type="button" disabled={entrando !== null} onClick={() => void entrar(a.id)} className="h-9 px-4 rounded-[10px] bg-amber-500 font-semibold text-black disabled:opacity-50">{entrando === a.id ? 'Entrando…' : 'Entrar na conta'}</button>
                </div>
              ))}
            </div>
          )}
          {antigos.length > 0 && (
            <div className="mt-5">
              <div className="text-[11px] uppercase tracking-wider text-white/35">Últimos 30 dias</div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead><tr className="text-left text-white/40"><th className="py-1.5 pr-3 font-medium">Cliente</th><th className="pr-3 font-medium">Nível</th><th className="pr-3 font-medium">Motivo</th><th className="pr-3 font-medium">Liberado em</th><th className="font-medium">Situação</th></tr></thead>
                  <tbody>
                    {antigos.map((a) => (
                      <tr key={a.id} className="border-t border-white/[0.05] text-white/70">
                        <td className="py-1.5 pr-3">{a.empresaNome}</td>
                        <td className="pr-3">{a.nivel === 'VER' ? 'só ver' : 'ver e mexer'}</td>
                        <td className="pr-3">{a.motivo}</td>
                        <td className="pr-3">{quando(a.createdAt)}</td>
                        <td>{a.situacao === 'CANCELADO' ? 'cancelado pelo cliente' : 'venceu'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
