'use client';

import { useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, Badge } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';

/**
 * Etapa B (SaaS) · S1 — escolher o plano e pagar por PIX, boleto ou cartão.
 * A cobrança é recorrente (mensal) no Asaas da plataforma; o acesso só muda quando
 * o servidor confirma o pagamento no Asaas (nunca por clique).
 */
export interface PlanoInfo {
  id: string;
  nome: string;
  resumo: string;
  preco: number;
  limiteFiliais: number | null;
  limiteUsuarios: number | null;
  destaques: string[];
}
export interface PagamentoInfo {
  id: string;
  valor: string | number;
  status: string;
  vencimento?: string | null;
  pagoEm?: string | null;
  linkPagamento?: string | null;
}

const FORMAS = [
  { id: 'PIX', nome: 'PIX' },
  { id: 'BOLETO', nome: 'Boleto' },
  { id: 'CREDIT_CARD', nome: 'Cartão de crédito' },
];

export default function PlanosContratar({
  planos, planoAtual, formaAtual, cobrancaAutomatica, temCobranca, pagamentos, aoMudar,
}: {
  planos: PlanoInfo[];
  planoAtual?: string | null;
  formaAtual?: string | null;
  cobrancaAutomatica: boolean;
  temCobranca: boolean;
  pagamentos: PagamentoInfo[];
  aoMudar: () => void;
}) {
  const [forma, setForma] = useState(formaAtual || 'PIX');
  const [enviando, setEnviando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [confirmarCancelar, setConfirmarCancelar] = useState(false);

  async function contratar(plano: string) {
    setErro(null); setLink(null); setEnviando(plano);
    try {
      const { data } = await api.post<{ linkPagamento: string | null }>('/assinatura/contratar', { plano, forma });
      setLink(data?.linkPagamento ?? null);
      aoMudar();
    } catch (e: any) {
      setErro(e?.message || 'Não foi possível contratar agora.');
    } finally {
      setEnviando(null);
    }
  }

  async function cancelar() {
    setErro(null); setEnviando('cancelar');
    try {
      await api.post('/assinatura/cancelar', {});
      setConfirmarCancelar(false);
      aoMudar();
    } catch (e: any) {
      setErro(e?.message || 'Não foi possível cancelar.');
    } finally {
      setEnviando(null);
    }
  }

  const emAberto = pagamentos.find((p) => p.status === 'PENDENTE' && p.linkPagamento);

  return (
    <>
      <Panel>
        <SectionTitle kicker="Planos">Escolha o plano da sua loja</SectionTitle>
        {!cobrancaAutomatica && (
          <p className="mt-3 text-[12px] text-amber-200/80">
            A cobrança automática ainda não foi ligada pelo NEXUS. Você pode ver os planos; a contratação abre assim que ela for ligada.
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-white/50">Pagar com:</span>
          {FORMAS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setForma(f.id)}
              aria-pressed={forma === f.id}
              className={`h-8 px-3 rounded-[10px] border transition-colors ${forma === f.id ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-white/10 text-white/60 hover:text-white'}`}
            >
              {f.nome}
            </button>
          ))}
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          {planos.map((p) => {
            const atual = planoAtual === p.id;
            return (
              <div key={p.id} className={`rounded-[16px] border p-4 flex flex-col ${atual ? 'border-[#7C3AED] bg-[#7C3AED]/10' : 'border-white/[0.08] bg-[#121221]'}`}>
                <div className="flex items-center justify-between">
                  <div className="text-[16px] font-bold text-white">{p.nome}</div>
                  {atual && <Badge tone="accent">Seu plano</Badge>}
                </div>
                <div className="mt-1 text-[22px] font-bold text-white">{formatBRL(p.preco)}<span className="text-[12px] font-normal text-white/40"> /mês</span></div>
                <p className="mt-1 text-[12px] text-white/50 leading-relaxed">{p.resumo}</p>
                <ul className="mt-3 space-y-1 text-[12px] text-white/70 flex-1">
                  {p.destaques.map((d) => <li key={d}>• {d}</li>)}
                  <li className="text-white/40">• {p.limiteFiliais ? `Até ${p.limiteFiliais} loja(s)` : 'Lojas sem limite'} · {p.limiteUsuarios ? `até ${p.limiteUsuarios} usuários` : 'usuários sem limite'}</li>
                </ul>
                <button
                  type="button"
                  disabled={!cobrancaAutomatica || enviando !== null || (atual && temCobranca)}
                  onClick={() => contratar(p.id)}
                  className="mt-4 h-10 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {enviando === p.id ? 'Gerando cobrança…' : atual && temCobranca ? 'Plano atual' : temCobranca ? 'Trocar para este' : 'Contratar'}
                </button>
              </div>
            );
          })}
        </div>
        {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
        {(link || emAberto?.linkPagamento) && (
          <p className="mt-3 text-[12.5px] text-emerald-200">
            Cobrança gerada.{' '}
            <a href={link || emAberto!.linkPagamento!} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 font-semibold">
              Abrir para pagar
            </a>
            . O sistema libera sozinho assim que o pagamento for confirmado.
          </p>
        )}
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel>
          <SectionTitle kicker="Histórico">Cobranças</SectionTitle>
          {pagamentos.length === 0 ? (
            <p className="mt-4 text-[12.5px] text-white/40">Nenhuma cobrança ainda.</p>
          ) : (
            <div className="mt-4 space-y-2">
              {pagamentos.map((p) => (
                <div key={p.id} className="flex items-center justify-between rounded-[10px] bg-[#121221] border border-white/[0.05] px-3 py-2.5 text-[13px]">
                  <span className="text-white/60">{p.vencimento ? `Vence ${formatDate(p.vencimento)}` : '—'}</span>
                  <span className="text-white/80">{formatBRL(Number(p.valor))}</span>
                  {p.status === 'PAGO' ? (
                    <Badge tone="emerald">Pago{p.pagoEm ? ` ${formatDate(p.pagoEm)}` : ''}</Badge>
                  ) : p.linkPagamento ? (
                    <a href={p.linkPagamento} target="_blank" rel="noopener noreferrer" className="text-[12px] font-semibold text-[#A78BFA] underline underline-offset-2">Pagar</a>
                  ) : (
                    <Badge tone="amber">{p.status === 'ESTORNADO' ? 'Estornado' : 'Em aberto'}</Badge>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel>
          <SectionTitle kicker="Regras">Se o pagamento atrasar</SectionTitle>
          <ul className="mt-4 space-y-2 text-[12.5px] text-white/60 leading-relaxed">
            <li>• Até 5 dias de atraso: tudo funciona normalmente, com um aviso no topo.</li>
            <li>• De 6 a 15 dias: o sistema fica só para consulta (dá para ver e exportar, mas não vender).</li>
            <li>• Depois de 15 dias: só esta tela fica aberta, até o pagamento.</li>
            <li>• Pagou: libera na hora, sem precisar falar com ninguém.</li>
            <li>• Seus dados nunca são apagados por atraso.</li>
          </ul>
          {temCobranca && (
            <div className="mt-4 border-t border-white/[0.06] pt-4">
              {!confirmarCancelar ? (
                <button type="button" onClick={() => setConfirmarCancelar(true)} className="text-[12px] text-white/40 hover:text-red-300 underline underline-offset-2">
                  Cancelar assinatura
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span className="text-red-200">Cancelar? O sistema fica só para consulta.</span>
                  <button type="button" onClick={cancelar} disabled={enviando !== null} className="h-8 px-3 rounded-[10px] bg-red-500/20 border border-red-500/30 text-red-200">Sim, cancelar</button>
                  <button type="button" onClick={() => setConfirmarCancelar(false)} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/60">Não</button>
                </div>
              )}
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
