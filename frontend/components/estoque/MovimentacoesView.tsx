'use client';

/**
 * Aba Movimentações: histórico com filtro de período, grupo, tipo de produto e
 * tipo de movimento. Os filtros vão para o servidor (GET /estoque/movimentacoes),
 * então o resultado não depende das 100 linhas que a tela carregava antes.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import api from '@/lib/api';
import FiltrosEstoque, { filtroInicial, paramsDoFiltro, SelectSimples, BotaoImprimir, CabecalhoImpressao, resumoDoFiltro, type FiltroValor, type Opcao } from './FiltrosEstoque';

type Movimento = {
  id: string; quantidade: number | string; tipo: string; motivo?: string | null; documento?: string | null;
  createdAt: string; produto?: { nome: string; sku?: string | null; codigoBarras?: string | null };
  usuario?: { nome: string } | null; filial?: { nome: string };
};

export const TIPOS_MOVIMENTO: Array<[string, string]> = [
  ['ENTRADA', 'Entrada'], ['SAIDA', 'Saída'], ['VENDA', 'Venda'], ['COMPRA', 'Compra'], ['AJUSTE', 'Ajuste'],
  ['INVENTARIO', 'Inventário'], ['PERDA', 'Perda'], ['AVARIA', 'Avaria'], ['DESCARTE', 'Descarte'],
  ['DEVOLUCAO', 'Devolução'], ['TRANSFERENCIA', 'Transferência'],
];
const nomeTipo = (t: string) => TIPOS_MOVIMENTO.find(([v]) => v === t)?.[1] ?? t;

export default function MovimentacoesView({ grupos, tipos, filialId }: { grupos: Opcao[]; tipos: Opcao[]; filialId?: string }) {
  const [filtro, setFiltro] = useState<FiltroValor>(() => filtroInicial('30'));
  const [tipoMov, setTipoMov] = useState('');
  const [lista, setLista] = useState<Movimento[]>([]);
  const [total, setTotal] = useState(0);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setCarregando(true); setErro(null);
    api.get<{ movimentacoes: Movimento[]; total: number }>('/estoque/movimentacoes', {
      params: { take: 500, ...paramsDoFiltro(filtro), ...(tipoMov ? { tipo: tipoMov } : {}), ...(filialId && filialId !== 'ALL' ? { filialId } : {}) },
    })
      .then((r) => { if (vivo) { setLista(r.data?.movimentacoes ?? []); setTotal(r.data?.total ?? 0); } })
      .catch((e: any) => { if (vivo) setErro(e?.message || 'Não foi possível carregar as movimentações.'); })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [filtro, tipoMov, filialId]);

  const resumo = useMemo(() => {
    let entradas = 0; let saidas = 0;
    for (const m of lista) { const q = Number(m.quantidade); if (q >= 0) entradas += q; else saidas += -q; }
    return { entradas: Number(entradas.toFixed(3)), saidas: Number(saidas.toFixed(3)) };
  }, [lista]);

  return (
    <>
      <FiltrosEstoque valor={filtro} onChange={setFiltro} grupos={grupos} tipos={tipos}
        extra={<SelectSimples rotulo="Tipo de movimento" value={tipoMov} onChange={setTipoMov} options={[['', 'Todos os movimentos'], ...TIPOS_MOVIMENTO]} />} />
      <div className="estoque-print-area rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] overflow-hidden">
        <div className="hidden print:block"><CabecalhoImpressao titulo="Movimentações de estoque" filtros={resumoDoFiltro(filtro, grupos, tipos, true, [`Movimento: ${TIPOS_MOVIMENTO.find(([v]) => v === tipoMov)?.[1] ?? 'todos'}`])} /></div>
        <div className="p-5 border-b border-[var(--nexus-border)] flex flex-wrap items-center gap-4">
          <div className="mr-auto">
            <h2 className="text-[15px] font-medium">Movimentações</h2>
            <p className="text-[11px] text-[var(--nexus-muted)] mt-1">
              {carregando ? 'Carregando…' : `${total} ${total === 1 ? 'movimento' : 'movimentos'} no filtro${total > lista.length ? ` · mostrando os ${lista.length} mais recentes` : ''}`}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[12px] text-emerald-300"><ArrowUpRight className="w-4 h-4" />Entradas <span className="font-mono">+{resumo.entradas}</span></span>
          <span className="inline-flex items-center gap-1.5 text-[12px] text-red-300"><ArrowDownRight className="w-4 h-4" />Saídas <span className="font-mono">−{resumo.saidas}</span></span>
          <BotaoImprimir />
        </div>
        {erro && <div className="m-4 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left">
            <thead><tr className="border-b border-[var(--nexus-border)] text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">
              {['Data', 'Tipo', 'Produto', 'Filial', 'Quantidade', 'Documento / motivo', 'Usuário'].map((h) => <th key={h} className="px-4 py-3.5 font-medium whitespace-nowrap">{h}</th>)}
            </tr></thead>
            <tbody>{lista.map((m) => {
              const q = Number(m.quantidade);
              return (
                <tr key={m.id} className="border-b border-[var(--nexus-border)] hover:bg-[var(--nexus-panel-2)]">
                  <td className="px-4 py-3 text-[11.5px] text-[var(--nexus-muted)] whitespace-nowrap">{new Date(m.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td className="px-4 py-3"><span className={`inline-flex px-2.5 py-1 rounded-full text-[10px] border ${q >= 0 ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-red-300 bg-red-500/10 border-red-500/20'}`}>{nomeTipo(m.tipo)}</span></td>
                  <td className="px-4 py-3"><div className="text-[12.5px] font-medium">{m.produto?.nome}</div><div className="text-[10.5px] text-[var(--nexus-muted)] font-mono">{[m.produto?.sku, m.produto?.codigoBarras].filter(Boolean).join(' · ') || '—'}</div></td>
                  <td className="px-4 py-3 text-[12px] text-[var(--nexus-muted)]">{m.filial?.nome || '—'}</td>
                  <td className="px-4 py-3 font-mono text-[12.5px]">{q > 0 ? '+' : ''}{q}</td>
                  <td className="px-4 py-3 text-[11px] text-[var(--nexus-muted)] max-w-[320px]"><div className="font-mono">{m.documento || '—'}</div>{m.motivo && <div className="truncate" title={m.motivo}>{m.motivo}</div>}</td>
                  <td className="px-4 py-3 text-[11.5px] text-[var(--nexus-muted)]">{m.usuario?.nome || 'Sistema'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {!carregando && !lista.length && <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">Nenhuma movimentação com esses filtros.</div>}
      </div>
    </>
  );
}
