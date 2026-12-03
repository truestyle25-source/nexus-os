'use client';

/**
 * Curva ABC com duas bases:
 *  - VENDAS no período (faturamento dos itens de vendas finalizadas, do servidor);
 *  - VALOR EM ESTOQUE hoje (custo × saldo, das linhas já carregadas; sem período).
 * As duas filtram por grupo e tipo de produto. A: até 80% do valor acumulado,
 * B: até 95%, C: o resto.
 */
import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import { formatBRL } from '@/lib/format';
import FiltrosEstoque, { filtroInicial, paramsDoFiltro, BotaoImprimir, CabecalhoImpressao, resumoDoFiltro, type FiltroValor, type Opcao } from './FiltrosEstoque';

export type ItemAbcEstoque = {
  produtoId: string; valor: number; grupoId: string; tipoProdutoId: string | null;
  produto: { nome: string; sku?: string | null; codigoBarras?: string | null; unidade?: string } | undefined;
};
type Linha = { id: string; nome: string; codigo: string; valor: number; quantidade: number | null; unidade?: string };

function classificar(linhas: Linha[]) {
  const ordenadas = [...linhas].sort((a, b) => b.valor - a.valor);
  const total = ordenadas.reduce((s, l) => s + l.valor, 0) || 1;
  let acum = 0;
  return ordenadas.map((l) => {
    acum += l.valor;
    const pAcum = acum / total;
    return { ...l, pct: l.valor / total, pAcum, classe: (pAcum <= 0.8 ? 'A' : pAcum <= 0.95 ? 'B' : 'C') as 'A' | 'B' | 'C' };
  });
}

export default function CurvaAbcView({ itensEstoque, podeVerCusto, grupos, tipos, filialId }: {
  itensEstoque: ItemAbcEstoque[]; podeVerCusto: boolean; grupos: Opcao[]; tipos: Opcao[]; filialId?: string;
}) {
  const [base, setBase] = useState<'VENDAS' | 'ESTOQUE'>('VENDAS');
  const [filtro, setFiltro] = useState<FiltroValor>(() => filtroInicial('90'));
  const [vendas, setVendas] = useState<Linha[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (base !== 'VENDAS') return;
    let vivo = true;
    setCarregando(true); setErro(null);
    api.get<{ itens: Array<{ id: string; valor: number; quantidade: number; produto: { nome: string; sku: string | null; codigoBarras: string | null; unidade: string } }> }>(
      '/estoque/curva-abc', { params: { ...paramsDoFiltro(filtro), ...(filialId && filialId !== 'ALL' ? { filialId } : {}) } },
    )
      .then((r) => { if (vivo) setVendas((r.data?.itens ?? []).map((i) => ({ id: i.id, nome: i.produto.nome, codigo: [i.produto.sku, i.produto.codigoBarras].filter(Boolean).join(' · '), valor: i.valor, quantidade: i.quantidade, unidade: i.produto.unidade }))); })
      .catch((e: any) => { if (vivo) { setVendas([]); setErro(e?.response?.status === 403 ? 'A curva por vendas precisa da permissão de ver vendas.' : (e?.message || 'Não foi possível calcular a curva.')); } })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [base, filtro, filialId]);

  const linhasEstoque = useMemo<Linha[]>(() => {
    const por = new Map<string, Linha>();
    for (const i of itensEstoque) {
      if (filtro.grupoId && i.grupoId !== filtro.grupoId) continue;
      if (filtro.tipoProdutoId && i.tipoProdutoId !== filtro.tipoProdutoId) continue;
      const l = por.get(i.produtoId) ?? { id: i.produtoId, nome: i.produto?.nome ?? 'Produto', codigo: [i.produto?.sku, i.produto?.codigoBarras].filter(Boolean).join(' · '), valor: 0, quantidade: null, unidade: i.produto?.unidade };
      l.valor += i.valor;
      por.set(i.produtoId, l);
    }
    return [...por.values()].filter((l) => l.valor > 0);
  }, [itensEstoque, filtro.grupoId, filtro.tipoProdutoId]);

  const curva = useMemo(() => classificar(base === 'VENDAS' ? vendas : linhasEstoque), [base, vendas, linhasEstoque]);
  const total = curva.reduce((s, l) => s + l.valor, 0);
  const semCusto = base === 'ESTOQUE' && !podeVerCusto;

  return (
    <>
      <div className="estoque-print-hide flex flex-wrap items-center gap-3 mb-3">
        <div className="inline-flex p-1 rounded-full bg-[var(--nexus-panel)] border border-[var(--nexus-border)]">
          {([['VENDAS', 'Por vendas no período'], ['ESTOQUE', 'Por valor em estoque (hoje)']] as const).map(([v, rot]) => (
            <button key={v} type="button" onClick={() => setBase(v)}
              className={`h-9 px-4 rounded-full text-[12.5px] ${base === v ? 'bg-[var(--nexus-accent)] text-white font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>{rot}</button>
          ))}
        </div>
        <span className="text-[11px] text-[var(--nexus-muted)]">A: até 80% do valor · B: até 95% · C: o resto</span>
        {!semCusto && <span className="ml-auto"><BotaoImprimir /></span>}
      </div>
      <FiltrosEstoque valor={filtro} onChange={setFiltro} grupos={grupos} tipos={tipos} periodo={base === 'VENDAS'} />
      {semCusto ? (
        <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-10 text-center text-[13px] text-[var(--nexus-muted)]">
          A curva por valor em estoque usa o custo dos produtos. Requer a permissão de custos.
        </div>
      ) : (
        <div className="estoque-print-area">
          <CabecalhoImpressao titulo={`Curva ABC — ${base === 'VENDAS' ? 'por vendas no período' : 'por valor em estoque (hoje)'}`} filtros={resumoDoFiltro(filtro, grupos, tipos, base === 'VENDAS', ['A: até 80% · B: até 95% · C: o resto'])} />
          <div className="grid sm:grid-cols-3 print:grid-cols-3 gap-3 mb-4">
            {(['A', 'B', 'C'] as const).map((c) => {
              const da = curva.filter((l) => l.classe === c);
              const v = da.reduce((s, l) => s + l.valor, 0);
              return (
                <div key={c} className="rounded-[16px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3.5 flex items-center gap-3">
                  <span className={`w-9 h-9 rounded-full grid place-items-center text-[13px] font-bold ${c === 'A' ? 'bg-violet-500/15 text-violet-300' : c === 'B' ? 'bg-amber-500/15 text-amber-300' : 'bg-white/10 text-[var(--nexus-muted)]'}`}>{c}</span>
                  <div className="flex-1"><div className="text-[12px] text-[var(--nexus-muted)]">{da.length} {da.length === 1 ? 'produto' : 'produtos'}</div><div className="font-mono text-[15px] font-semibold">{formatBRL(v)}</div></div>
                  <span className="text-[11px] font-mono text-[var(--nexus-muted)]">{total ? Math.round(v / total * 100) : 0}%</span>
                </div>
              );
            })}
          </div>
          <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] overflow-hidden">
            {erro && <div className="m-4 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</div>}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left">
                <thead><tr className="border-b border-[var(--nexus-border)] text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">
                  {['Classe', 'Produto', base === 'VENDAS' ? 'Vendido' : '', base === 'VENDAS' ? 'Faturamento' : 'Valor em estoque', '% do total', '% acumulado'].map((h, i) => <th key={i} className="px-4 py-3.5 font-medium whitespace-nowrap">{h}</th>)}
                </tr></thead>
                <tbody>{curva.map((l) => (
                  <tr key={l.id} className="border-b border-[var(--nexus-border)] hover:bg-[var(--nexus-panel-2)]">
                    <td className="px-4 py-2.5"><span className={`w-7 h-7 rounded-full grid place-items-center text-[11px] font-bold ${l.classe === 'A' ? 'bg-violet-500/15 text-violet-300' : l.classe === 'B' ? 'bg-amber-500/15 text-amber-300' : 'bg-white/10 text-[var(--nexus-muted)]'}`}>{l.classe}</span></td>
                    <td className="px-4 py-2.5"><div className="text-[12.5px] font-medium">{l.nome}</div><div className="text-[10.5px] font-mono text-[var(--nexus-muted)]">{l.codigo || '—'}</div></td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-[var(--nexus-muted)]">{l.quantidade !== null ? `${Number(l.quantidade.toFixed(3))} ${l.unidade || 'UN'}` : ''}</td>
                    <td className="px-4 py-2.5 font-mono text-[12.5px] font-semibold">{formatBRL(l.valor)}</td>
                    <td className="px-4 py-2.5"><div className="flex items-center gap-2"><div className="h-1.5 w-24 bg-[var(--nexus-panel-2)] rounded-full overflow-hidden"><div className="h-full bg-violet-500 rounded-full" style={{ width: `${Math.max(2, l.pct * 100)}%` }} /></div><span className="font-mono text-[11px] text-[var(--nexus-muted)]">{(l.pct * 100).toFixed(1)}%</span></div></td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--nexus-muted)]">{(l.pAcum * 100).toFixed(1)}%</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {!carregando && !curva.length && <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">{base === 'VENDAS' ? 'Nenhuma venda finalizada com esses filtros.' : 'Nenhum produto com valor em estoque nesses filtros.'}</div>}
            {carregando && <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">Calculando…</div>}
          </div>
        </div>
      )}
    </>
  );
}
