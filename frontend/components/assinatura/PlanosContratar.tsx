'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, Badge } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';

/**
 * Etapa B (SaaS) · S1 — escolher o plano e pagar por PIX, boleto ou cartão.
 * A cobrança é recorrente (mensal ou anual) no Asaas da plataforma; o acesso só muda quando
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
  // 04/12 — cobrança por loja (tabela de preços do NEXUS).
  lojasIncluidas?: number;
  maxLojas?: number | null;
  lojaExtra?: Array<{ ate: number | null; preco: number }>;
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
  planos, planoAtual, formaAtual, cobrancaAutomatica, temCobranca, pagamentos, aoMudar, lojas = 0, cicloAtual, anualMesesPagos = 10,
}: {
  lojas?: number;
  cicloAtual?: string;
  anualMesesPagos?: number;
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
  const [ciclo, setCiclo] = useState<'MENSAL' | 'ANUAL'>(cicloAtual === 'ANUAL' ? 'ANUAL' : 'MENSAL');
  // Política de Reembolso do plano anual, item 8: aceite expresso das condições antes de pagar.
  const [aceiteAnual, setAceiteAnual] = useState(false);
  // Quanto cada plano custa PARA ESTA EMPRESA hoje (lojas que vendem + extras), antes de contratar.
  const [previas, setPrevias] = useState<Record<string, { total: number; valorCobranca: number; lojasExtras: number } | null>>({});
  useEffect(() => {
    let vivo = true;
    Promise.all(planos.map((p) => api.get<{ total: number; valorCobranca: number; lojasExtras: number } | null>('/assinatura/previa', { params: { plano: p.id, ciclo } })
      .then(({ data }) => [p.id, data] as const).catch(() => [p.id, null] as const)))
      .then((lista) => { if (vivo) setPrevias(Object.fromEntries(lista)); });
    return () => { vivo = false; };
  }, [planos, ciclo]);

  async function contratar(plano: string) {
    setErro(null); setLink(null); setEnviando(plano);
    try {
      if (ciclo === 'ANUAL' && !aceiteAnual) {
        setErro('Para contratar o plano anual, marque que leu e aceita as condições do plano anual.');
        return;
      }
      const { data } = await api.post<{ linkPagamento: string | null }>('/assinatura/contratar', { plano, forma, ciclo, ...(ciclo === 'ANUAL' ? { aceiteAnual: true } : {}) });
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
          <span className="ml-3 text-white/50">Cobrança:</span>
          {([['MENSAL', 'Mensal'], ['ANUAL', `Anual (paga ${anualMesesPagos}, leva 12)`]] as const).map(([id, nome]) => (
            <button
              key={id}
              type="button"
              onClick={() => setCiclo(id)}
              aria-pressed={ciclo === id}
              className={`h-8 px-3 rounded-[10px] border transition-colors ${ciclo === id ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-white/10 text-white/60 hover:text-white'}`}
            >
              {nome}
            </button>
          ))}
        </div>
        {ciclo === 'ANUAL' && (
          <div className="mt-4 rounded-[14px] border border-amber-400/25 bg-amber-400/[0.06] p-4 text-[12.5px] text-white/75 leading-relaxed">
            <div className="text-[13px] font-semibold text-amber-100">Condições do plano anual (leia antes de contratar)</div>
            <ul className="mt-2 space-y-1">
              <li>• <b>Prazo:</b> 12 meses. Você paga {anualMesesPagos} mensalidades e usa 12 (desconto de {12 - anualMesesPagos} mensalidades).</li>
              <li>• <b>Valor total:</b> o valor de 12 meses mostrado no plano escolhido, cobrado de uma vez, pela forma de pagamento marcada acima ({FORMAS.find((f) => f.id === forma)?.nome ?? forma}).</li>
              <li>• <b>Sem reembolso por desistência:</b> se você deixar de usar ou cancelar antes do fim dos 12 meses, não há devolução do período restante. O acesso continua até o fim do período contratado.</li>
              <li>• <b>Não renovação:</b> você pode pedir a qualquer momento que o plano não renove ao fim dos 12 meses, sem multa.</li>
              <li>• Seus direitos previstos em lei continuam valendo (arrependimento quando aplicável, cobrança indevida, falha relevante do serviço).</li>
            </ul>
            <label className="mt-3 flex items-start gap-2 cursor-pointer text-white/85">
              <input type="checkbox" checked={aceiteAnual} onChange={(e) => setAceiteAnual(e.target.checked)} className="mt-0.5 accent-[#7C3AED]" />
              <span>
                Li e aceito as condições do plano anual e a{' '}
                <a href="https://www.nexusos.app.br/cancelamento#anual" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 text-[#C4B5FD]">Política de Cancelamento e Reembolso</a>.
              </span>
            </label>
          </div>
        )}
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
                <div className="text-[11.5px] text-white/45">
                  Inclui {p.lojasIncluidas ?? 1} loja(s){p.lojaExtra?.length ? ` · loja a mais a partir de ${formatBRL(Math.min(...p.lojaExtra.map((f) => f.preco)))}` : ''}
                </div>
                {previas[p.id] && (
                  <div className="mt-2 rounded-[10px] bg-white/[0.04] border border-white/[0.06] px-2.5 py-1.5 text-[12px] text-white/80">
                    Para você ({lojas} loja{lojas === 1 ? '' : 's'}): <b>{formatBRL(previas[p.id]!.total)}</b>/mês
                    {ciclo === 'ANUAL' && (
                      <span className="block text-white/60">
                        Total de 12 meses: <b className="text-white/85">{formatBRL(previas[p.id]!.valorCobranca)}</b>
                        {previas[p.id]!.total * 12 - previas[p.id]!.valorCobranca > 0.009 && <> · desconto de {formatBRL(previas[p.id]!.total * 12 - previas[p.id]!.valorCobranca)}</>}
                      </span>
                    )}
                  </div>
                )}
                <p className="mt-1 text-[12px] text-white/50 leading-relaxed">{p.resumo}</p>
                <ul className="mt-3 space-y-1 text-[12px] text-white/70 flex-1">
                  {p.destaques.map((d) => <li key={d}>• {d}</li>)}
                  <li className="text-white/40">• {(p.maxLojas ?? p.limiteFiliais) ? `Até ${p.maxLojas ?? p.limiteFiliais} loja(s)` : 'Lojas sem limite'} · {p.limiteUsuarios ? `até ${p.limiteUsuarios} usuários` : 'usuários sem limite'} · depósito não é cobrado</li>
                </ul>
                <button
                  type="button"
                  disabled={!cobrancaAutomatica || enviando !== null || (atual && temCobranca) || (ciclo === 'ANUAL' && !aceiteAnual)}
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
            <li>• Até 3 dias de atraso: tudo funciona normalmente, com um aviso no topo dizendo o dia do bloqueio.</li>
            <li>• A partir do 4º dia: o sistema fica bloqueado (abrem só esta tela, a Ajuda e a exportação dos seus dados) até o pagamento.</li>
            <li>• Pagou: libera na hora, sem precisar falar com ninguém.</li>
            <li>• Se o bloqueio passar de 90 dias sem pagamento, os dados são anonimizados (avisamos por e-mail no 30º e no 83º dia). Pagou antes: nada é apagado.</li>
          </ul>
          {temCobranca && (
            <div className="mt-4 border-t border-white/[0.06] pt-4">
              {!confirmarCancelar ? (
                <button type="button" onClick={() => setConfirmarCancelar(true)} className="text-[12px] text-white/40 hover:text-red-300 underline underline-offset-2">
                  Cancelar assinatura
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span className="text-red-200">
                    Cancelar? As próximas cobranças param (o plano não renova). O acesso completo segue até o fim do período já pago; depois o sistema fica só para consulta.
                    {cicloAtual === 'ANUAL' && ' No plano anual não há reembolso do período restante.'}
                  </span>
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
