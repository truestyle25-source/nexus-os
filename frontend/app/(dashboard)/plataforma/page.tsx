'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import type { BadgeTone } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';

/**
 * Plataforma — painel do dono do NEXUS (etapa B · S2).
 *
 * Só abre para quem está em PLATAFORMA_ADMIN_EMAILS no servidor (conferido no banco a
 * cada chamada) e, em produção, com o login em duas etapas ligado. Mostra dados de conta
 * e de uso (contagens) de cada empresa cliente; nunca vendas, clientes ou produtos delas.
 * Toda alteração pede um motivo e vai para a auditoria.
 */
interface Linha {
  id: string; nome: string; cnpj: string | null; cidade: string | null; estado: string | null; ramo: string | null;
  criadaEm: string; status: string; plano: string | null; valorMensal: number; isenta: boolean;
  trialFim: string | null; proximaCobranca: string | null; atrasadaDesde: string | null;
  cobrancaAutomatica: boolean; nivelAcesso: string;
  usuarios: number; filiais: number; produtos: number; vendas30d: number; ultimoAcesso: string | null;
  custoIaMes?: number; usoIaMes?: number; chamadosAbertos?: number;
}
interface Resumo {
  indicadores: { empresas: number; ativas: number; teste: number; atrasadas: number; expiradas: number; canceladas: number; isentas: number; mrr: number; novasNoMes: number; semUso30d: number; custoIaMes?: number; chamadosAbertos?: number };
  planos: Array<{ id: string; preco: number; empresas: number }>;
  empresas: Linha[];
}

const STATUS: Record<string, { rotulo: string; tom: BadgeTone }> = {
  TRIAL: { rotulo: 'Teste', tom: 'accent' },
  ATIVA: { rotulo: 'Em dia', tom: 'emerald' },
  ATRASADA: { rotulo: 'Atrasada', tom: 'red' },
  EXPIRADA: { rotulo: 'Teste vencido', tom: 'amber' },
  CANCELADA: { rotulo: 'Cancelada', tom: 'neutral' },
  SEM_ASSINATURA: { rotulo: 'Sem assinatura', tom: 'neutral' },
};
const RAMO: Record<string, string> = { MERCADO: 'Mercado', ROUPAS: 'Roupas', ALIMENTACAO: 'Alimentação', OUTRO: 'Outro' };
const FILTROS = [
  { id: 'todas', rotulo: 'Todas' }, { id: 'TRIAL', rotulo: 'Em teste' }, { id: 'ATIVA', rotulo: 'Em dia' },
  { id: 'ATRASADA', rotulo: 'Atrasadas' }, { id: 'EXPIRADA', rotulo: 'Teste vencido' }, { id: 'CANCELADA', rotulo: 'Canceladas' },
];

export default function PlataformaPage() {
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [filtro, setFiltro] = useState('todas');
  const [busca, setBusca] = useState('');
  const [editando, setEditando] = useState<Linha | null>(null);

  const carregar = useCallback(() => {
    setCarregando(true);
    api.get<Resumo>('/plataforma/resumo')
      .then(({ data }) => { setResumo(data); setErro(null); })
      .catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'))
      .finally(() => setCarregando(false));
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  const linhas = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return (resumo?.empresas ?? []).filter((l) =>
      (filtro === 'todas' || l.status === filtro) &&
      (!t || l.nome.toLowerCase().includes(t) || (l.cnpj ?? '').includes(t.replace(/\D/g, '') || '§')));
  }, [resumo, filtro, busca]);

  if (carregando && !resumo) {
    return (
      <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
        <ModuleHeader kicker="Sistema" title="Plataforma" />
        <div className="h-32 bg-[#1A1A2E] border border-white/[0.06] rounded-[16px] animate-pulse" />
      </main>
    );
  }

  if (erro && !resumo) {
    return (
      <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
        <ModuleHeader kicker="Sistema" title="Plataforma" />
        <EmptyState title="Painel indisponível" description={erro} />
      </main>
    );
  }

  const k = resumo!.indicadores;
  const KPIS = [
    { l: 'Clientes', v: String(k.empresas) },
    { l: 'Em dia', v: String(k.ativas) },
    { l: 'Em teste', v: String(k.teste) },
    { l: 'Atrasadas', v: String(k.atrasadas), alerta: k.atrasadas > 0 },
    { l: 'Receita mensal (MRR)', v: formatBRL(k.mrr) },
    { l: 'Novas no mês', v: String(k.novasNoMes) },
  ];

  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader
        kicker="Sistema"
        title="Plataforma"
        subtitle="Todos os clientes do NEXUS: teste, pagamento, atraso e uso."
        action={<button type="button" onClick={carregar} className="h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px]">Atualizar</button>}
      />

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {KPIS.map((x) => (
          <div key={x.l} className="bg-[#1A1A2E] rounded-[14px] border border-white/[0.06] p-4">
            <div className="text-[11px] uppercase text-white/40">{x.l}</div>
            <div className={`text-[20px] font-bold mt-1 ${x.alerta ? 'text-red-300' : 'text-white'}`}>{x.v}</div>
          </div>
        ))}
      </div>

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionTitle kicker="Clientes">Empresas</SectionTitle>
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar por nome ou CNPJ"
            className="h-9 w-full md:w-64 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]"
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {FILTROS.map((f) => (
            <button key={f.id} type="button" onClick={() => setFiltro(f.id)} aria-pressed={filtro === f.id}
              className={`h-8 px-3 rounded-[10px] border text-[12px] ${filtro === f.id ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-white/10 text-white/55 hover:text-white'}`}>
              {f.rotulo}
            </button>
          ))}
        </div>
        {linhas.length === 0 ? (
          <EmptyState className="mt-4" title="Nenhuma empresa neste filtro" description="Troque o filtro ou a busca." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="text-left text-[11px] uppercase text-white/35">
                  <th className="py-2 pr-3">Empresa</th><th className="py-2 pr-3">Ramo</th><th className="py-2 pr-3">Situação</th>
                  <th className="py-2 pr-3">Plano</th><th className="py-2 pr-3">Vence / atraso</th><th className="py-2 pr-3 text-right">Vendas 30 dias</th>
                  <th className="py-2 pr-3">Último acesso</th><th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {linhas.map((l) => {
                  const st = STATUS[l.status] ?? { rotulo: l.status, tom: 'neutral' as BadgeTone };
                  return (
                    <tr key={l.id} className="border-t border-white/[0.05] text-white/75">
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-white">{l.nome}</div>
                        <div className="text-[11px] text-white/35">{l.cidade ? `${l.cidade}/${l.estado ?? ''}` : '—'} · {l.usuarios} usuário(s) · {l.filiais} loja(s)</div>
                      </td>
                      <td className="py-2.5 pr-3">{l.ramo ? RAMO[l.ramo] ?? l.ramo : '—'}</td>
                      <td className="py-2.5 pr-3"><div className="flex flex-wrap gap-1"><Badge tone={st.tom}>{st.rotulo}</Badge>{l.isenta && <Badge tone="neutral">Isenta</Badge>}</div></td>
                      <td className="py-2.5 pr-3">{l.plano ?? 'Inicial'} · {formatBRL(l.valorMensal)}</td>
                      <td className="py-2.5 pr-3">
                        {l.status === 'ATRASADA' && l.atrasadaDesde ? <span className="text-red-300">desde {formatDate(l.atrasadaDesde)}</span>
                          : l.status === 'TRIAL' && l.trialFim ? `teste até ${formatDate(l.trialFim)}`
                          : l.proximaCobranca ? formatDate(l.proximaCobranca) : '—'}
                      </td>
                      <td className={`py-2.5 pr-3 text-right ${l.vendas30d === 0 ? 'text-amber-300' : ''}`}>{l.vendas30d}</td>
                      <td className="py-2.5 pr-3">{l.ultimoAcesso ? formatDate(l.ultimoAcesso) : 'nunca'}{(l.custoIaMes ?? 0) > 0 && <div className="text-[11px] text-white/35">IA no mês: {formatBRL(l.custoIaMes!)}</div>}{(l.chamadosAbertos ?? 0) > 0 && <div className="text-[11px] text-amber-300">{l.chamadosAbertos} chamado(s) aberto(s)</div>}</td>
                      <td className="py-2.5 text-right">
                        <button type="button" onClick={() => setEditando(l)} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-white">Ajustar</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel>
          <SectionTitle kicker="Planos">Clientes por plano</SectionTitle>
          <div className="mt-4 space-y-2">
            {resumo!.planos.map((p) => (
              <div key={p.id} className="flex justify-between rounded-[10px] bg-[#121221] border border-white/[0.05] px-3 py-2.5 text-[13px]">
                <span className="text-white/60">{p.id} · {formatBRL(p.preco)}/mês</span>
                <span className="text-white/85 font-medium">{p.empresas}</span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel>
          <SectionTitle kicker="Atenção">Para acompanhar</SectionTitle>
          <ul className="mt-4 space-y-2 text-[12.5px] text-white/60">
            <li>• {k.semUso30d} empresa(s) sem nenhuma venda nos últimos 30 dias (risco de cancelar).</li>
            <li>• {k.expiradas} teste(s) vencido(s) sem contratar.</li>
            <li>• {k.isentas} empresa(s) isenta(s) de cobrança.</li>
            <li>• Custo da IA neste mês, somando todos os clientes: {formatBRL(k.custoIaMes ?? 0)}.</li>
          </ul>
        </Panel>
      </div>

      <Chamados abertos={k.chamadosAbertos ?? 0} />

      {editando && <AjusteModal linha={editando} aoFechar={() => setEditando(null)} aoSalvar={() => { setEditando(null); carregar(); }} />}
    </main>
  );
}

function AjusteModal({ linha, aoFechar, aoSalvar }: { linha: Linha; aoFechar: () => void; aoSalvar: () => void }) {
  const [isenta, setIsenta] = useState(linha.isenta);
  const [dias, setDias] = useState('');
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    setErro(null); setSalvando(true);
    try {
      await api.patch(`/plataforma/empresas/${linha.id}/assinatura`, {
        isenta, motivo, ...(dias ? { estenderTesteDias: Number(dias) } : {}),
      });
      aoSalvar();
    } catch (e: any) {
      setErro(e?.message || 'Não foi possível salvar.');
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-[18px] bg-[#1A1A2E] border border-white/10 p-5">
        <div className="text-[16px] font-bold text-white">{linha.nome}</div>
        <div className="mt-4 space-y-4 text-[13px]">
          <label className="flex items-center gap-2 text-white/80">
            <input type="checkbox" checked={isenta} onChange={(e) => setIsenta(e.target.checked)} />
            Isenta de cobrança (nunca é bloqueada)
          </label>
          <label className="block text-white/60">
            Dar mais dias de teste
            <input type="number" min={1} max={90} value={dias} onChange={(e) => setDias(e.target.value)} placeholder="Ex.: 7"
              className="mt-1 h-9 w-full rounded-[10px] bg-[#121221] border border-white/10 px-3 text-white outline-none focus:border-[#7C3AED]" />
          </label>
          <label className="block text-white/60">
            Motivo (fica registrado)
            <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: cliente piloto"
              className="mt-1 h-9 w-full rounded-[10px] bg-[#121221] border border-white/10 px-3 text-white outline-none focus:border-[#7C3AED]" />
          </label>
          {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={aoFechar} className="h-9 px-4 rounded-[10px] border border-white/10 text-white/70">Fechar</button>
          <button type="button" onClick={salvar} disabled={salvando || motivo.trim().length < 3}
            className="h-9 px-4 rounded-[10px] bg-[#7C3AED] text-white font-semibold disabled:opacity-40">{salvando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Etapa F · S7 — chamados de suporte de todas as empresas.
function Chamados({ abertos }: { abertos: number }) {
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
