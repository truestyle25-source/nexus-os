'use client';

/**
 * Histórico de transferências com filtro de período (data de envio), grupo,
 * tipo de produto e situação. As em trânsito continuam no quadro de cima,
 * onde se confirma o recebimento.
 */
import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import api from '@/lib/api';
import FiltrosEstoque, { filtroInicial, paramsDoFiltro, SelectSimples, BotaoImprimir, CabecalhoImpressao, resumoDoFiltro, type FiltroValor, type Opcao } from './FiltrosEstoque';

type Transferencia = {
  id: string; documento: string; status: 'ENVIADA' | 'RECEBIDA' | 'CANCELADA';
  quantidade: number; quantidadeRecebida: number | null; motivo: string | null;
  enviadoEm: string; recebidoEm?: string | null;
  produto: { nome: string; sku: string | null; codigoBarras?: string | null; unidade: string | null } | null;
  filialOrigemNome: string | null; filialDestinoNome: string | null;
};

const SITUACAO: Record<string, [string, string]> = {
  ENVIADA: ['Em trânsito', 'text-amber-300 bg-amber-500/10 border-amber-500/20'],
  RECEBIDA: ['Recebida', 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20'],
  CANCELADA: ['Cancelada', 'text-[var(--nexus-muted)] bg-[var(--nexus-panel-2)] border-[var(--nexus-border)]'],
};

export default function HistoricoTransferencias({ grupos, tipos, versao }: { grupos: Opcao[]; tipos: Opcao[]; versao: number }) {
  const [filtro, setFiltro] = useState<FiltroValor>(() => filtroInicial('30'));
  const [status, setStatus] = useState('');
  const [lista, setLista] = useState<Transferencia[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setCarregando(true); setErro(null);
    api.get<{ transferencias: Transferencia[] }>('/estoque/transferencias', { params: { limite: 200, ...paramsDoFiltro(filtro), ...(status ? { status } : {}) } })
      .then((r) => { if (vivo) setLista(r.data?.transferencias ?? []); })
      .catch((e: any) => { if (vivo) setErro(e?.message || 'Não foi possível carregar as transferências.'); })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [filtro, status, versao]);

  return (
    <div>
      <FiltrosEstoque valor={filtro} onChange={setFiltro} grupos={grupos} tipos={tipos}
        extra={<SelectSimples rotulo="Situação" value={status} onChange={setStatus} options={[['', 'Todas as situações'], ['ENVIADA', 'Em trânsito'], ['RECEBIDA', 'Recebidas'], ['CANCELADA', 'Canceladas']]} />} />
      <div className="estoque-print-area rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] overflow-hidden">
        <div className="hidden print:block"><CabecalhoImpressao titulo="Histórico de transferências" filtros={resumoDoFiltro(filtro, grupos, tipos, true, [`Situação: ${({ ENVIADA: 'em trânsito', RECEBIDA: 'recebidas', CANCELADA: 'canceladas' } as Record<string, string>)[status] ?? 'todas'}`])} /></div>
        <div className="p-5 border-b border-[var(--nexus-border)] flex flex-wrap items-start justify-between gap-3">
          <div>
          <h2 className="text-[15px] font-medium flex items-center gap-2"><History className="w-4 h-4 text-violet-300" />Histórico de transferências</h2>
          <p className="text-[11px] text-[var(--nexus-muted)] mt-1">{carregando ? 'Carregando…' : `${lista.length} ${lista.length === 1 ? 'transferência' : 'transferências'} no filtro`}</p>
          </div>
          <BotaoImprimir />
        </div>
        {erro && <div className="m-4 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left">
            <thead><tr className="border-b border-[var(--nexus-border)] text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">
              {['Enviada em', 'Produto', 'De → para', 'Quantidade', 'Situação', 'Documento'].map((h) => <th key={h} className="px-4 py-3.5 font-medium whitespace-nowrap">{h}</th>)}
            </tr></thead>
            <tbody>{lista.map((t) => {
              const [rot, cls] = SITUACAO[t.status] ?? [t.status, ''];
              return (
                <tr key={t.id} className="border-b border-[var(--nexus-border)] hover:bg-[var(--nexus-panel-2)]">
                  <td className="px-4 py-3 text-[11.5px] text-[var(--nexus-muted)] whitespace-nowrap">{new Date(t.enviadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td className="px-4 py-3"><div className="text-[12.5px] font-medium">{t.produto?.nome ?? 'Produto'}</div><div className="text-[10.5px] text-[var(--nexus-muted)] font-mono">{[t.produto?.sku, t.produto?.codigoBarras].filter(Boolean).join(' · ') || '—'}</div></td>
                  <td className="px-4 py-3 text-[12px]">{t.filialOrigemNome ?? '—'} → {t.filialDestinoNome ?? '—'}</td>
                  <td className="px-4 py-3 font-mono text-[12.5px]">{t.quantidade} {t.produto?.unidade || 'UN'}{t.quantidadeRecebida !== null && t.quantidadeRecebida !== t.quantidade ? <span className="text-amber-300"> · chegou {t.quantidadeRecebida}</span> : null}</td>
                  <td className="px-4 py-3"><span className={`inline-flex px-2.5 py-1 rounded-full text-[10px] border ${cls}`}>{rot}</span></td>
                  <td className="px-4 py-3 text-[11px] font-mono text-[var(--nexus-muted)]">{t.documento}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {!carregando && !lista.length && <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">Nenhuma transferência com esses filtros.</div>}
      </div>
    </div>
  );
}
