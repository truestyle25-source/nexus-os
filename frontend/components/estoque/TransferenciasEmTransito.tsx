'use client';

/**
 * Fase 4 · 7.4 — transferências em trânsito (enviadas e ainda não recebidas).
 * A filial de destino confere a quantidade e confirma o recebimento; só então o estoque entra lá.
 * A filial de origem pode cancelar o envio enquanto ele está em trânsito (a quantidade volta).
 */
import { useCallback, useEffect, useState } from 'react';
import { Truck } from 'lucide-react';
import api from '@/lib/api';

type Transferencia = {
  id: string;
  documento: string;
  quantidade: number;
  motivo: string | null;
  enviadoEm: string;
  produto: { nome: string; sku: string | null; unidade: string | null } | null;
  filialOrigemNome: string | null;
  filialDestinoNome: string | null;
  podeReceber: boolean;
  podeCancelar: boolean;
};

const inputCls = 'h-9 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-3 text-[12px]';
const botaoCls = 'h-9 px-4 rounded-full text-[12px] disabled:opacity-40';

export default function TransferenciasEmTransito({ versao, onMudou }: { versao: number; onMudou: () => void | Promise<void> }) {
  const [lista, setLista] = useState<Transferencia[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [qtd, setQtd] = useState('');
  const [obs, setObs] = useState('');
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const { data } = await api.get<{ transferencias: Transferencia[] }>('/estoque/transferencias', { params: { status: 'ENVIADA' } });
      setLista(data.transferencias);
    } catch (e: any) {
      setErro(e?.response?.data?.error || e?.message || 'Não foi possível carregar as transferências em trânsito.');
    }
  }, []);
  useEffect(() => { void carregar(); }, [carregar, versao]);

  async function receber(t: Transferencia) {
    const n = Number(qtd);
    if (!Number.isFinite(n) || n < 0 || n > t.quantidade) { setErro(`Informe quanto chegou, de 0 a ${t.quantidade}.`); return; }
    if (n < t.quantidade && !obs.trim()) { setErro(`Chegaram ${n} de ${t.quantidade}. Explique a diferença na observação.`); return; }
    setSalvando(true); setErro(null);
    try {
      await api.post(`/estoque/transferencias/${t.id}/receber`, { quantidadeRecebida: n, observacao: obs.trim() || undefined });
      setAberta(null);
      await carregar();
      await onMudou();
    } catch (e: any) {
      setErro(e?.response?.data?.error || e?.message || 'Não foi possível confirmar o recebimento.');
    } finally { setSalvando(false); }
  }

  async function cancelar(t: Transferencia) {
    if (!window.confirm(`Cancelar o envio de ${t.quantidade} ${t.produto?.unidade || 'UN'} de ${t.produto?.nome ?? 'produto'}? A quantidade volta para ${t.filialOrigemNome ?? 'a origem'}.`)) return;
    setSalvando(true); setErro(null);
    try {
      await api.post(`/estoque/transferencias/${t.id}/cancelar`, {});
      await carregar();
      await onMudou();
    } catch (e: any) {
      setErro(e?.response?.data?.error || e?.message || 'Não foi possível cancelar o envio.');
    } finally { setSalvando(false); }
  }

  if (!lista.length && !erro) return null;

  return (
    <div className="estoque-print-hide rounded-[18px] border border-amber-500/20 bg-[var(--nexus-panel)] p-5 mb-4">
      <h2 className="text-[15px] font-medium flex items-center gap-2">
        <Truck className="w-4 h-4 text-amber-300" />Em trânsito
        <span className="text-[11px] font-normal text-[var(--nexus-muted)]">· {lista.length} aguardando o recebimento</span>
      </h2>
      <p className="text-[11px] text-[var(--nexus-muted)] mt-1">
        Já saiu da origem. Só entra no estoque do destino quando alguém daquela filial confirmar o recebimento.
      </p>
      {erro && <div className="mt-3 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</div>}
      <div className="mt-4 flex flex-col gap-2">
        {lista.map((t) => (
          <div key={t.id} className="rounded-[14px] border border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[13px] font-medium truncate">{t.produto?.nome ?? 'Produto'} · <span className="font-mono">{t.quantidade} {t.produto?.unidade || 'UN'}</span></div>
                <div className="text-[11px] text-[var(--nexus-muted)]">
                  {t.filialOrigemNome ?? '—'} → {t.filialDestinoNome ?? '—'} · enviado em {new Date(t.enviadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                  {t.motivo ? ` · ${t.motivo}` : ''}
                </div>
              </div>
              <div className="flex gap-2">
                {t.podeReceber && (
                  <button type="button" disabled={salvando} className={`${botaoCls} bg-white text-black font-semibold`}
                    onClick={() => { setAberta(aberta === t.id ? null : t.id); setQtd(String(t.quantidade)); setObs(''); setErro(null); }}>
                    Confirmar recebimento
                  </button>
                )}
                {t.podeCancelar && (
                  <button type="button" disabled={salvando} className={`${botaoCls} bg-[var(--nexus-panel)] border border-[var(--nexus-border)]`} onClick={() => void cancelar(t)}>
                    Cancelar envio
                  </button>
                )}
                {!t.podeReceber && !t.podeCancelar && <span className="text-[11px] text-[var(--nexus-muted)]">Aguardando a filial de destino</span>}
              </div>
            </div>
            {aberta === t.id && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <label className="text-[11px] text-[var(--nexus-muted)] flex items-center gap-2">Quantidade que chegou
                  <input type="number" min="0" max={t.quantidade} step="any" value={qtd} onChange={(e) => setQtd(e.target.value)} className={`${inputCls} w-24 font-mono`} />
                </label>
                <input value={obs} onChange={(e) => setObs(e.target.value)} maxLength={300} placeholder={Number(qtd) < t.quantidade ? 'Explique a diferença (obrigatório)' : 'Observação (opcional)'} className={`${inputCls} flex-1 min-w-[180px]`} />
                <button type="button" disabled={salvando} className={`${botaoCls} bg-emerald-500/90 text-black font-semibold`} onClick={() => void receber(t)}>
                  {salvando ? 'Confirmando…' : 'Confirmar'}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
