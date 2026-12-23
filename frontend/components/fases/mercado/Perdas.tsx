'use client';

/** Fase 3 — painel de perdas (com meta por grupo/loja) e quebra de caixa por operador. */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, KpiCard, Panel, SectionTitle } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { carregarPermissoes, pode } from '@/lib/permissoes';
import { Aviso, Carregando, botao, campo, diasAtras, hoje, msgErro, num, th, tr } from '../base';

type Painel = {
  faturamento: number; total: number; percentual: number | null; metaPercentual: number | null; acimaDaMeta: boolean; movimentacoes: number;
  porTipo: Array<{ tipo: string; valor: number; percentual: number | null }>;
  porGrupo: Array<{ categoriaId: string | null; grupo: string; valor: number; quantidade: number; percentual: number | null; metaPercentual: number | null; acimaDaMeta: boolean }>;
  maioresProdutos: Array<{ produtoId: string; nome: string; valor: number; quantidade: number }>;
};
type Quebras = { operadores: Array<{ usuarioId: string; operador: string; caixas: number; faltas: number; sobras: number; saldo: number; maiorFalta: number; divergenciasAbertas: number }>; totalFaltas: number; totalSobras: number };
const TIPO: Record<string, string> = { PERDA: 'Perda', AVARIA: 'Avaria', VENCIDO: 'Perda (vencido)', FURTO: 'Perda (furto)', DESCARTE: 'Descarte', AJUSTE: 'Ajuste (negativo)', INVENTARIO: 'Inventário (negativo)' };
const pct = (v: number | null) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`);

export default function Perdas({ filialId }: { filialId: string }) {
  const [de, setDe] = useState(diasAtras(30));
  const [ate, setAte] = useState(hoje());
  const [p, setP] = useState<Painel | null>(null);
  const [q, setQ] = useState<Quebras | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [meta, setMeta] = useState({ categoriaId: '', percentual: '' });
  const [cats, setCats] = useState<Array<{ id: string; nome: string }>>([]);

  const carregar = useCallback(() => {
    const params = { de, ate, ...(filialId ? { filialId } : {}) };
    setP(null); setQ(null);
    api.get('/mercado/perdas', { params }).then(({ data }) => setP(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar as perdas.')));
    // Fase 5 (C-10): quebra de caixa é relatório de supervisor; sem a permissão, não pede.
    void carregarPermissoes().then((perms) => {
      if (!pode(perms, 'relatorios:visualizar', 'pdv:supervisor')) { setQ({ operadores: [], totalFaltas: 0, totalSobras: 0 }); return; }
      api.get('/relatorios/caixa/quebras', { params }).then(({ data }) => setQ(data)).catch(() => setQ({ operadores: [], totalFaltas: 0, totalSobras: 0 }));
    });
  }, [de, ate, filialId]);
  useEffect(carregar, [carregar]);
  useEffect(() => { api.get('/categorias').then(({ data }) => setCats(Array.isArray(data) ? data : data?.categorias ?? [])).catch(() => setCats([])); }, []);

  const salvarMeta = async () => {
    setErro(null); setOk(null);
    try { await api.put('/mercado/metas-perda', { filialId: filialId || null, categoriaId: meta.categoriaId || null, percentualMaximo: num(meta.percentual) }); setOk('Meta salva.'); setMeta({ categoriaId: '', percentual: '' }); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível salvar a meta.')); }
  };

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" className={campo} value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" />
          <input type="date" className={campo} value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" />
          <span className="text-[12px] text-white/40 ml-2">Meta de perda (% do faturamento){filialId ? ' desta loja' : ' da rede'}:</span>
          <select className={campo} value={meta.categoriaId} onChange={(e) => setMeta({ ...meta, categoriaId: e.target.value })} aria-label="Grupo da meta"><option value="">Geral</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
          <input className={`${campo} w-20`} value={meta.percentual} onChange={(e) => setMeta({ ...meta, percentual: e.target.value })} placeholder="%" aria-label="Meta %" />
          <button className={botao} onClick={salvarMeta} disabled={!meta.percentual}>Salvar meta</button>
        </div>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      </Panel>

      {p === null ? <Carregando altura="h-28" /> : (
        <>
          <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
            <KpiCard title="Perdas no período" value={formatBRL(p.total)} sub={`${p.movimentacoes} movimentação(ões)`} />
            <KpiCard title="% do faturamento" value={pct(p.percentual)} sub={p.metaPercentual != null ? `meta ${pct(p.metaPercentual)}` : 'sem meta geral'} />
            <KpiCard title="Faturamento" value={formatBRL(p.faturamento)} />
            <KpiCard title="Situação" value={p.acimaDaMeta ? 'Acima da meta' : 'Dentro da meta'} />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Panel>
              <SectionTitle kicker="Por grupo">Onde está a perda</SectionTitle>
              {p.porGrupo.length === 0 ? <EmptyState title="Sem perdas no período" description="Perdas, avarias, descartes e ajustes negativos entram aqui." /> : (
                <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Grupo</th><th className={th}>Valor</th><th className={th}>%</th><th className={th}>Meta</th></tr></thead>
                  <tbody>{p.porGrupo.map((g) => <tr key={g.grupo} className={tr}><td className="py-2 pr-3">{g.grupo}</td><td className="pr-3">{formatBRL(g.valor)}</td><td className="pr-3">{pct(g.percentual)}</td><td className="pr-3">{g.metaPercentual != null ? (g.acimaDaMeta ? <Badge tone="red">{pct(g.metaPercentual)}</Badge> : <Badge tone="emerald">{pct(g.metaPercentual)}</Badge>) : '—'}</td></tr>)}</tbody></table>
              )}
              {p.porTipo.length > 0 && <div className="flex flex-wrap gap-2 mt-3">{p.porTipo.map((t) => <Badge key={t.tipo} tone="neutral">{TIPO[t.tipo] ?? t.tipo}: {formatBRL(t.valor)}</Badge>)}</div>}
            </Panel>
            <Panel>
              <SectionTitle kicker="Produtos">Maiores perdas</SectionTitle>
              {p.maioresProdutos.length === 0 ? <p className="text-[12px] text-white/45">Nada no período.</p> : (
                <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Produto</th><th className={th}>Qtd.</th><th className={th}>Valor</th></tr></thead>
                  <tbody>{p.maioresProdutos.map((x) => <tr key={x.produtoId} className={tr}><td className="py-2 pr-3">{x.nome}</td><td className="pr-3">{x.quantidade.toLocaleString('pt-BR')}</td><td className="pr-3">{formatBRL(x.valor)}</td></tr>)}</tbody></table>
              )}
            </Panel>
          </div>
        </>
      )}

      <Panel>
        <SectionTitle kicker="Caixa">Quebra por operador</SectionTitle>
        {q === null ? <Carregando /> : q.operadores.length === 0 ? <EmptyState title="Nenhum caixa fechado no período" description="Faltas e sobras aparecem por operador quando os caixas são fechados." /> : (
          <>
            <p className="text-[12px] text-white/50 mb-2">Faltas {formatBRL(q.totalFaltas)} · Sobras {formatBRL(q.totalSobras)}</p>
            <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Operador</th><th className={th}>Caixas</th><th className={th}>Faltas</th><th className={th}>Sobras</th><th className={th}>Saldo</th><th className={th}>Maior falta</th><th className={th}>Divergências abertas</th></tr></thead>
              <tbody>{q.operadores.map((o) => <tr key={o.usuarioId} className={tr}><td className="py-2 pr-3">{o.operador}</td><td className="pr-3">{o.caixas}</td><td className="pr-3 text-red-300">{formatBRL(o.faltas)}</td><td className="pr-3">{formatBRL(o.sobras)}</td><td className={`pr-3 ${o.saldo < 0 ? 'text-red-300' : ''}`}>{formatBRL(o.saldo)}</td><td className="pr-3">{formatBRL(o.maiorFalta)}</td><td className="pr-3">{o.divergenciasAbertas || '—'}</td></tr>)}</tbody></table>
          </>
        )}
      </Panel>
    </div>
  );
}
