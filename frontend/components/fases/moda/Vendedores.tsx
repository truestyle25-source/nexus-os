'use client';

/** Moda › Vendedores: ranking do mês com meta e projeção, metas por vendedor e regras de comissão (faixa e categoria). */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { campo, botao, botao2, th, tr, msgErro, num, Aviso, Carregando, useFiliais, SeletorFilial } from '../base';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${String(v).replace('.', ',')}%`);

export default function Vendedores() {
  const filiais = useFiliais();
  const [mes, setMes] = useState(new Date().toISOString().slice(0, 7));
  const [filialId, setFilialId] = useState('');
  const [padrao, setPadrao] = useState('3');
  const [dados, setDados] = useState<any>(null);
  const [metas, setMetas] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const carregar = useCallback(() => {
    setDados(null); setErro(null);
    api.get('/vendedores/ranking', { params: { mes, padrao: num(padrao) || 0, filialId: filialId || undefined } })
      .then(({ data }) => { setDados(data); setMetas(Object.fromEntries(data.vendedores.map((v: any) => [v.vendedorId, v.meta != null ? String(v.meta).replace('.', ',') : '']))); })
      .catch((e) => setErro(msgErro(e, 'Não foi possível montar o ranking.')));
  }, [mes, padrao, filialId]);
  useEffect(() => { carregar(); }, [carregar]);

  async function salvarMetas() {
    setErro(null); setOk(null);
    const lista = Object.entries(metas).filter(([, v]) => v.trim() !== '').map(([vendedorId, v]) => ({ vendedorId, metaValor: num(v) }));
    if (!lista.length) return;
    try { await api.put('/vendedores/metas', { mes, filialId: filialId || null, metas: lista }); setOk('Metas salvas.'); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível salvar as metas.')); }
  }

  return (
    <div className="space-y-4">
      <Panel>
        <SectionTitle kicker="Vendedores" right={
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-white/60">
            <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} className={campo} aria-label="Mês" />
            <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} todas />
            <label>% padrão <input value={padrao} onChange={(e) => setPadrao(e.target.value)} inputMode="decimal" className={`${campo} w-16 text-right`} /></label>
          </div>
        }>Ranking e metas do mês</SectionTitle>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
        {!dados ? (!erro && <div className="mt-3"><Carregando /></div>) : dados.vendedores.length === 0 ? <EmptyState className="mt-4" title="Ninguém vendeu neste mês" description="Defina as metas abaixo assim que as vendas começarem, ou escolha outro mês." /> : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-white/45 text-left"><th className={th}>#</th><th className={th}>Vendedor</th><th className={`${th} text-right`}>Vendido líquido</th><th className={`${th} text-right`}>Atend.</th><th className={`${th} text-right`}>Peças/atend.</th><th className={`${th} text-right`}>Meta</th><th className={`${th} text-right`}>Atingido</th><th className={`${th} text-right`}>Projeção</th><th className={`${th} text-right`}>Faixa</th><th className="py-2 font-medium text-right">Comissão</th></tr></thead>
              <tbody>
                {dados.vendedores.map((v: any) => (
                  <tr key={v.vendedorId} className={tr}>
                    <td className="py-2 pr-3 text-white/50">{v.posicao}</td>
                    <td className="py-2 pr-3 text-white font-semibold">{v.nome}</td>
                    <td className="py-2 pr-3 text-right text-white">{formatBRL(v.liquido)}</td>
                    <td className="py-2 pr-3 text-right text-white/70">{v.vendas}</td>
                    <td className="py-2 pr-3 text-right text-white/70">{String(v.pecasPorAtendimento).replace('.', ',')}</td>
                    <td className="py-2 pr-3 text-right"><input value={metas[v.vendedorId] ?? ''} onChange={(e) => setMetas((m) => ({ ...m, [v.vendedorId]: e.target.value }))} placeholder="—" className={`${campo} w-28 text-right`} aria-label={`Meta de ${v.nome}`} /></td>
                    <td className="py-2 pr-3 text-right">{v.atingidoPct == null ? '—' : <Badge tone={v.atingidoPct >= 100 ? 'emerald' : v.projecaoPct >= 100 ? 'accent' : 'amber'}>{pct(v.atingidoPct)}</Badge>}</td>
                    <td className="py-2 pr-3 text-right text-white/70">{formatBRL(v.projecao)}{v.projecaoPct != null && <span className="block text-[10.5px] text-white/40">{pct(v.projecaoPct)} da meta</span>}</td>
                    <td className="py-2 pr-3 text-right text-white/60">{pct(v.faixaPct)}</td>
                    <td className="py-2 text-right text-emerald-300 font-bold">{formatBRL(v.comissao)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="border-t border-white/10"><td colSpan={2} className="py-2 pr-3 text-white/55">Total ({dados.diasDecorridos} de {dados.diasDoMes} dias)</td><td className="py-2 pr-3 text-right text-white font-bold">{formatBRL(dados.totais.liquido)}</td><td colSpan={2} /><td className="py-2 pr-3 text-right text-white/70">{formatBRL(dados.totais.meta)}</td><td colSpan={3} /><td className="py-2 text-right text-white font-bold">{formatBRL(dados.totais.comissao)}</td></tr></tfoot>
            </table>
            <div className="mt-3"><button type="button" className={botao} onClick={() => void salvarMetas()}>Salvar metas do mês</button></div>
          </div>
        )}
      </Panel>
      <Regras />
    </div>
  );
}

function Regras() {
  const [regras, setRegras] = useState<any[] | null>(null);
  const [cats, setCats] = useState<Array<{ id: string; nome: string }>>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => {
    api.get('/vendedores/regras-comissao').then(({ data }) => setRegras(data.map((r: any) => ({ ...r, minimo: r.minimo == null ? '' : String(r.minimo).replace('.', ','), percentual: String(r.percentual).replace('.', ',') })))).catch((e) => { setRegras([]); setErro(msgErro(e, 'Não foi possível carregar as regras.')); });
    api.get('/categorias').then(({ data }) => setCats(Array.isArray(data) ? data : data?.categorias ?? [])).catch(() => setCats([]));
  }, []);
  const mudar = (i: number, k: string, v: string) => setRegras((rs) => rs!.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  async function salvar() {
    setErro(null); setOk(null);
    try {
      await api.put('/vendedores/regras-comissao', { regras: regras!.map((r) => ({ tipo: r.tipo, minimo: r.tipo === 'FAIXA' ? num(r.minimo || '0') : null, categoriaId: r.tipo === 'CATEGORIA' ? r.categoriaId || null : null, percentual: num(r.percentual || '0'), filialId: null })) });
      setOk('Regras de comissão salvas.');
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  }

  return (
    <Panel>
      <SectionTitle kicker="Comissão" right={<div className="flex gap-2"><button type="button" className={botao2} onClick={() => setRegras((r) => [...(r ?? []), { tipo: 'FAIXA', minimo: '', percentual: '' }])}>+ Faixa</button><button type="button" className={botao2} onClick={() => setRegras((r) => [...(r ?? []), { tipo: 'CATEGORIA', categoriaId: '', percentual: '' }])}>+ Categoria</button></div>}>Regras de comissão</SectionTitle>
      <p className="mt-2 text-[11.5px] text-white/45">Faixa: quem vende acima do valor no mês ganha a % da faixa. Categoria: % própria para os produtos da categoria. Sem regra, vale a % do produto ou a % padrão.</p>
      {!regras ? <div className="mt-3"><Carregando altura="h-12" /></div> : regras.length === 0 ? <p className="mt-3 text-[12px] text-white/40">Nenhuma regra. Use os botões acima.</p> : (
        <div className="mt-3 space-y-2">
          {regras.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/70">
              <Badge>{r.tipo === 'FAIXA' ? 'Faixa' : 'Categoria'}</Badge>
              {r.tipo === 'FAIXA' ? <label>a partir de <input value={r.minimo} onChange={(e) => mudar(i, 'minimo', e.target.value)} inputMode="decimal" className={`${campo} w-28 text-right`} /> vendidos</label> : (
                <select value={r.categoriaId ?? ''} onChange={(e) => mudar(i, 'categoriaId', e.target.value)} className={campo} aria-label="Categoria"><option value="">Escolha</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
              )}
              <label><input value={r.percentual} onChange={(e) => mudar(i, 'percentual', e.target.value)} inputMode="decimal" className={`${campo} w-16 text-right`} /> %</label>
              <button type="button" className="text-white/40 hover:text-red-300" onClick={() => setRegras((rs) => rs!.filter((_, j) => j !== i))}>remover</button>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center gap-3"><button type="button" className={botao} disabled={!regras} onClick={() => void salvar()}>Salvar regras</button><Aviso erro={erro} ok={ok} /></div>
    </Panel>
  );
}
