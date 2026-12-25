'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { Panel, SectionTitle, EmptyState, Badge, TabsPill } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { svgEan } from '@/lib/codigo-barras-svg';
import Promocoes from '@/components/fases/mercado/Promocoes';
import Perdas from '@/components/fases/mercado/Perdas';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import { pode, usePermissoes } from '@/lib/permissoes';

/**
 * Gôndola (etapa C, mercados): validade e lote, sugestão de compra com curva ABC,
 * etiquetas de preço do que mudou e a balança (formato da etiqueta e carga de produtos).
 */
type Aba = 'validade' | 'sugestao' | 'etiquetas' | 'promocoes' | 'perdas' | 'balanca';
const ABAS: Array<{ key: Aba; label: string }> = [
  { key: 'validade', label: 'Validade' },
  { key: 'sugestao', label: 'Sugestão de compra' },
  { key: 'etiquetas', label: 'Etiquetas de preço' },
  { key: 'promocoes', label: 'Promoções' },
  { key: 'perdas', label: 'Perdas e quebra de caixa' },
  { key: 'balanca', label: 'Balança' },
];

interface Filial { id: string; nome: string }
const hojeISO = () => new Date().toISOString().slice(0, 10);
const campo = 'h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';
const botao = 'h-9 px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold disabled:opacity-40';
const botao2 = 'h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px]';

/** 10/12: sugestão, etiquetas e promoções são do pacote Varejo. 23/12: Alimentação vê validade, perdas e balança. */
const ABAS_VAREJO: Aba[] = ['sugestao', 'etiquetas', 'promocoes'];
const ABAS_VALIDADE: Aba[] = ['validade', 'perdas'];

export default function GondolaPage() {
  const [aba, setAba] = useState<Aba>('validade');
  const [filiais, setFiliais] = useState<Filial[]>([]);
  const [filialId, setFilialId] = useState('');
  const [temVarejo, setTemVarejo] = useState(true);
  const [temValidade, setTemValidade] = useState(true);
  // Fase 5: só abre a aba depois de saber o plano (antes a Validade pedia dados num restaurante e levava 403).
  const [planoPronto, setPlanoPronto] = useState(false);
  useEffect(() => {
    api.get<{ filiais: Filial[] } | Filial[]>('/filiais').then(({ data }) => setFiliais(Array.isArray(data) ? data : data?.filiais ?? [])).catch(falhaIgnorada('gondola/page'));
    api.get<{ modulos: string[] | null }>('/assinatura/acesso')
      .then(({ data }) => {
        if (!Array.isArray(data?.modulos)) return; // empresa sem plano: vê tudo
        const varejo = data.modulos.includes('varejo');
        const validade = varejo || data.modulos.includes('validade');
        setTemVarejo(varejo);
        setTemValidade(validade);
        if (!validade) setAba('balanca');
      })
      .catch(falhaIgnorada('gondola/page'))
      .finally(() => setPlanoPronto(true));
  }, []);
  // Fase 5 (C-10): aba que o cargo não pode usar não aparece (o servidor recusaria).
  const permissoes = usePermissoes();
  const abaPermitida = (a: Aba) => (temVarejo || !ABAS_VAREJO.includes(a))
    && (temValidade || !ABAS_VALIDADE.includes(a))
    && (a !== 'sugestao' || pode(permissoes, 'compras:visualizar'));
  const abas = ABAS.filter((a) => abaPermitida(a.key));
  const subtitulo = temVarejo ? 'Validade, sugestão de compra, etiquetas, promoções, perdas e balança.'
    : temValidade ? 'Validade, perdas e balança.' : 'Formato da etiqueta da balança e carga de produtos (comida por quilo).';

  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader kicker={temVarejo ? 'Mercado' : temValidade ? 'Alimentação' : 'Balança'} title="Gôndola" subtitle={subtitulo} />
      <div className="nx-abas-fixas flex flex-wrap items-center justify-between gap-3">
        <TabsPill items={abas} value={aba} onChange={setAba} />
        {filiais.length > 1 && (
          <select value={filialId} onChange={(e) => setFilialId(e.target.value)} className={campo} aria-label="Loja">
            <option value="">Todas as lojas</option>
            {filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        )}
      </div>
      {planoPronto && aba === 'validade' && abaPermitida('validade') && <Validade filialId={filialId} filiais={filiais} />}
      {planoPronto && aba === 'sugestao' && abaPermitida('sugestao') && <Sugestao filialId={filialId} />}
      {planoPronto && aba === 'etiquetas' && abaPermitida('etiquetas') && <Etiquetas filialId={filialId} />}
      {planoPronto && aba === 'promocoes' && abaPermitida('promocoes') && <Promocoes filialId={filialId} />}
      {planoPronto && aba === 'perdas' && abaPermitida('perdas') && <Perdas filialId={filialId} />}
      {aba === 'balanca' && <Balanca filialId={filialId} />}
    </main>
  );
}

// ---------------------------------------------------------------------------
function Validade({ filialId, filiais }: { filialId: string; filiais: Filial[] }) {
  const [dias, setDias] = useState(30);
  const [dados, setDados] = useState<any>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [novo, setNovo] = useState(false);
  const [retirando, setRetirando] = useState<string | null>(null);

  const carregar = useCallback(() => {
    api.get('/estoque/validade', { params: { dias, ...(filialId ? { filialId } : {}) } })
      .then(({ data }) => { setDados(data); setErro(null); })
      .catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'));
  }, [dias, filialId]);
  useEffect(() => { carregar(); }, [carregar]);

  async function retirar(loteId: string) {
    setRetirando(loteId);
    try {
      await api.post(`/estoque/lotes/${loteId}/descartar`, { motivo: 'Vencido / retirado da gôndola' });
      carregar();
    } catch (e: any) { setErro(e?.message || 'Não foi possível retirar.'); }
    finally { setRetirando(null); }
  }

  const r = dados?.resumo;
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { l: 'Vencidos na loja', v: r?.vencidos ?? '—', tom: 'text-red-300' },
          { l: 'Vencem em 7 dias', v: r?.ate7 ?? '—', tom: 'text-amber-300' },
          { l: 'Vencem em 8 a 30 dias', v: r?.ate30 ?? '—', tom: 'text-white' },
          { l: 'Custo em risco (7 dias)', v: r ? formatBRL(r.valorEmRisco) : '—', tom: 'text-white' },
        ].map((k) => (
          <div key={k.l} className="bg-[#1A1A2E] rounded-[14px] border border-white/[0.06] p-4">
            <div className="text-[11px] uppercase text-white/40">{k.l}</div>
            <div className={`text-[20px] font-bold mt-1 ${k.tom}`}>{k.v}</div>
          </div>
        ))}
      </div>
      <Panel>
        <SectionTitle kicker="Lotes" right={
          <div className="flex flex-wrap items-center gap-2">
            <select value={dias} onChange={(e) => setDias(Number(e.target.value))} className={campo} aria-label="Período">
              <option value={7}>Vencem em 7 dias</option><option value={30}>Vencem em 30 dias</option><option value={90}>Vencem em 90 dias</option><option value={3650}>Todos</option>
            </select>
            <button type="button" className={botao} onClick={() => setNovo(true)}>Registrar lote</button>
          </div>
        }>O que vence primeiro</SectionTitle>
        {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
        {!dados ? <div className="mt-4 h-24 rounded-[12px] bg-white/[0.03] animate-pulse" /> : dados.itens.length === 0 ? (
          <EmptyState className="mt-4" title="Nada vencendo neste período" description="Os lotes entram sozinhos pelo XML do fornecedor (quando a nota traz lote e validade) ou por Registrar lote." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3">Produto</th><th className="py-2 pr-3">Lote</th><th className="py-2 pr-3">Validade</th><th className="py-2 pr-3 text-right">Na loja</th><th className="py-2 pr-3">Loja</th><th className="py-2" /></tr></thead>
              <tbody>
                {dados.itens.map((i: any) => (
                  <tr key={i.loteId} className="border-t border-white/[0.05] text-white/75">
                    <td className="py-2.5 pr-3 text-white">{i.produto}</td>
                    <td className="py-2.5 pr-3">{i.numero ?? '—'}{i.origem === 'XML' && <span className="ml-1 text-[10px] text-white/35">(nota)</span>}</td>
                    <td className="py-2.5 pr-3">
                      {formatDate(i.validade)}{' '}
                      {i.diasParaVencer < 0 ? <Badge tone="red">vencido</Badge> : i.diasParaVencer <= 7 ? <Badge tone="amber">{i.diasParaVencer} dia(s)</Badge> : <span className="text-white/40">{i.diasParaVencer} dias</span>}
                    </td>
                    <td className="py-2.5 pr-3 text-right">{i.saldo}</td>
                    <td className="py-2.5 pr-3">{i.filial}</td>
                    <td className="py-2.5 text-right">
                      <button type="button" disabled={retirando === i.loteId} onClick={() => retirar(i.loteId)} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-red-300 disabled:opacity-40">Retirar</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[11px] text-white/35">A loja vende primeiro o que vence antes; por isso o saldo de cada lote é calculado pelo estoque atual. "Retirar" dá baixa do saldo do lote como descarte.</p>
          </div>
        )}
      </Panel>
      {novo && <NovoLote filiais={filiais} filialPadrao={filialId} aoFechar={() => setNovo(false)} aoSalvar={() => { setNovo(false); carregar(); }} />}
    </>
  );
}

function NovoLote({ filiais, filialPadrao, aoFechar, aoSalvar }: { filiais: Filial[]; filialPadrao: string; aoFechar: () => void; aoSalvar: () => void }) {
  const [busca, setBusca] = useState('');
  const [opcoes, setOpcoes] = useState<Array<{ id: string; nome: string }>>([]);
  const [produto, setProduto] = useState<{ id: string; nome: string } | null>(null);
  const [f, setF] = useState({ filialId: filialPadrao || filiais[0]?.id || '', numero: '', validade: '', quantidade: '' });
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    if (busca.trim().length < 2) { setOpcoes([]); return; }
    const t = setTimeout(() => {
      api.get('/produtos', { params: { search: busca.trim() } })
        .then(({ data }) => setOpcoes((Array.isArray(data) ? data : data?.produtos ?? data?.dados ?? []).slice(0, 8)))
        .catch(() => setOpcoes([]));
    }, 250);
    return () => clearTimeout(t);
  }, [busca]);
  async function salvar() {
    setErro(null);
    try {
      await api.post('/estoque/lotes', { filialId: f.filialId, produtoId: produto?.id, numero: f.numero || null, validade: f.validade, quantidade: Number(f.quantidade.replace(',', '.')) });
      aoSalvar();
    } catch (e: any) { setErro(e?.message || 'Não foi possível salvar.'); }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-[18px] bg-[#1A1A2E] border border-white/10 p-5 space-y-3 text-[13px]">
        <div className="text-[16px] font-bold text-white">Registrar lote</div>
        {produto ? (
          <div className="flex items-center justify-between rounded-[10px] bg-[#121221] border border-white/10 px-3 py-2 text-white">{produto.nome}<button type="button" className="text-white/40" onClick={() => setProduto(null)}>trocar</button></div>
        ) : (
          <div>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto" className={`${campo} w-full`} />
            {opcoes.length > 0 && <div className="mt-1 rounded-[10px] border border-white/10 bg-[#121221]">{opcoes.map((o) => <button key={o.id} type="button" onClick={() => setProduto(o)} className="block w-full text-left px-3 py-2 text-white/80 hover:bg-white/[0.05]">{o.nome}</button>)}</div>}
          </div>
        )}
        {filiais.length > 1 && <select value={f.filialId} onChange={(e) => setF({ ...f, filialId: e.target.value })} className={`${campo} w-full`}>{filiais.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select>}
        <div className="grid grid-cols-3 gap-2">
          <input value={f.numero} onChange={(e) => setF({ ...f, numero: e.target.value })} placeholder="Lote" className={campo} />
          <input type="date" value={f.validade} onChange={(e) => setF({ ...f, validade: e.target.value })} aria-label="Validade" className={campo} />
          <input value={f.quantidade} onChange={(e) => setF({ ...f, quantidade: e.target.value })} placeholder="Qtd." inputMode="decimal" className={campo} />
        </div>
        {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
        <div className="flex justify-end gap-2"><button type="button" className={botao2} onClick={aoFechar}>Fechar</button><button type="button" className={botao} disabled={!produto || !f.validade || !f.quantidade || !f.filialId} onClick={salvar}>Salvar</button></div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
function Sugestao({ filialId }: { filialId: string }) {
  const [dias, setDias] = useState(30);
  const [cobertura, setCobertura] = useState(15);
  const [dados, setDados] = useState<any>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [soComprar, setSoComprar] = useState(true);
  useEffect(() => {
    setDados(null);
    api.get('/compras/sugestao', { params: { dias, cobertura, ...(filialId ? { filialId } : {}) } })
      .then(({ data }) => { setDados(data); setErro(null); })
      .catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'));
  }, [dias, cobertura, filialId]);
  const itens = (dados?.itens ?? []).filter((i: any) => !soComprar || i.sugeridoComprar > 0);
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { l: 'Curva A', v: dados?.resumo.A ?? '—' }, { l: 'Curva B', v: dados?.resumo.B ?? '—' }, { l: 'Curva C', v: dados?.resumo.C ?? '—' },
          { l: 'Vendido no período', v: dados ? formatBRL(dados.resumo.faturamento) : '—' }, { l: 'Custo da sugestão', v: dados?.resumo.custoSugestao != null ? formatBRL(dados.resumo.custoSugestao) : '—' },
        ].map((k) => (
          <div key={k.l} className="bg-[#1A1A2E] rounded-[14px] border border-white/[0.06] p-4"><div className="text-[11px] uppercase text-white/40">{k.l}</div><div className="text-[20px] font-bold mt-1 text-white">{k.v}</div></div>
        ))}
      </div>
      <Panel>
        <SectionTitle kicker="Curva ABC" right={
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-white/60">
            <label>Vendas dos últimos <select value={dias} onChange={(e) => setDias(Number(e.target.value))} className={campo}><option value={30}>30</option><option value={60}>60</option><option value={90}>90</option></select> dias</label>
            <label>Comprar para <select value={cobertura} onChange={(e) => setCobertura(Number(e.target.value))} className={campo}><option value={7}>7</option><option value={15}>15</option><option value={30}>30</option></select> dias</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={soComprar} onChange={(e) => setSoComprar(e.target.checked)} /> só o que precisa comprar</label>
          </div>
        }>O que comprar</SectionTitle>
        {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
        {!dados ? <div className="mt-4 h-24 rounded-[12px] bg-white/[0.03] animate-pulse" /> : itens.length === 0 ? (
          <EmptyState className="mt-4" title="Nada para comprar agora" description="O estoque cobre as vendas do período escolhido." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3">Curva</th><th className="py-2 pr-3">Produto</th><th className="py-2 pr-3 text-right">Vende por dia</th><th className="py-2 pr-3 text-right">Estoque</th><th className="py-2 pr-3 text-right">Dura</th><th className="py-2 pr-3 text-right">Comprar</th><th className="py-2 pr-3">Fornecedor</th></tr></thead>
              <tbody>
                {itens.map((i: any) => (
                  <tr key={i.produtoId} className="border-t border-white/[0.05] text-white/75">
                    <td className="py-2.5 pr-3"><Badge tone={i.classe === 'A' ? 'emerald' : i.classe === 'B' ? 'amber' : 'neutral'}>{i.classe}</Badge></td>
                    <td className="py-2.5 pr-3 text-white">{i.nome}<div className="text-[11px] text-white/35">{i.participacao}% do faturamento</div>
                      {(i.aCaminho > 0 || i.poucosDados || i.acao === 'PRODUZIR') && <div className="text-[11px] text-amber-300/80">{[i.aCaminho > 0 && `${i.aCaminho} a caminho`, i.poucosDados && 'Poucos dados', i.acao === 'PRODUZIR' && 'Fabricação própria'].filter(Boolean).join(' · ')}</div>}</td>
                    <td className="py-2.5 pr-3 text-right">{i.mediaDia}</td>
                    <td className="py-2.5 pr-3 text-right">{i.estoque}</td>
                    <td className={`py-2.5 pr-3 text-right ${i.diasDeEstoque != null && i.diasDeEstoque < 7 ? 'text-red-300' : ''}`}>{i.diasDeEstoque == null ? '—' : `${i.diasDeEstoque} dias`}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold text-white">{i.sugeridoComprar}</td>
                    <td className="py-2.5 pr-3">{i.fornecedor ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {dados?.encalhados?.length > 0 && (
        <Panel>
          <SectionTitle kicker="Encalhados">Parado no estoque, sem venda no período</SectionTitle>
          <div className="mt-4 space-y-2">
            {dados.encalhados.slice(0, 15).map((e: any) => (
              <div key={e.produtoId} className="flex justify-between rounded-[10px] bg-[#121221] border border-white/[0.05] px-3 py-2.5 text-[13px]"><span className="text-white/70">{e.nome}</span><span className="text-white/50">{e.estoque} un{e.valorParado != null ? ` · ${formatBRL(e.valorParado)}` : ''}</span></div>
            ))}
          </div>
        </Panel>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
function Etiquetas({ filialId }: { filialId: string }) {
  const [desde, setDesde] = useState(hojeISO());
  const [itens, setItens] = useState<any[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    setItens(null);
    api.get('/produtos/etiquetas-alteradas', { params: { desde, ...(filialId ? { filialId } : {}) } })
      .then(({ data }) => { setItens(data.itens ?? []); setErro(null); })
      .catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'));
  }, [desde, filialId]);

  function imprimir() {
    if (!itens?.length) return;
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    const cards = itens.map((i) => {
      const barras = i.codigoBarras ? svgEan(i.codigoBarras, { modulo: 1.4, altura: 34 }) : null;
      return `<div class="e"><div class="n">${esc(i.nome)}</div>${i.promocao && i.precoDe ? `<div class="de">de ${formatBRL(i.precoDe)}</div>` : ''}<div class="p">${formatBRL(i.preco)}<small>/${esc(i.unidade)}</small></div>${i.promocao ? '<div class="o">OFERTA</div>' : ''}${barras ?? ''}</div>`;
    }).join('');
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas</title><style>body{font-family:Arial,sans-serif;margin:8mm}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:4mm}.e{border:1px dashed #999;padding:3mm;height:32mm;overflow:hidden;position:relative}.n{font-size:11pt;font-weight:bold;line-height:1.1;max-height:2.3em;overflow:hidden}.p{font-size:22pt;font-weight:bold}.p small{font-size:9pt;font-weight:normal}.de{font-size:9pt;text-decoration:line-through;color:#555}.o{position:absolute;top:2mm;right:2mm;background:#000;color:#fff;font-size:8pt;padding:1px 4px}svg{max-width:100%}</style></head><body><div class="g">${cards}</div><script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  }

  return (
    <Panel>
      <SectionTitle kicker="Gôndola" right={
        <div className="flex items-center gap-2 text-[12px] text-white/60">
          <label>Mudaram desde <input type="date" value={desde} max={hojeISO()} onChange={(e) => setDesde(e.target.value)} className={campo} /></label>
          <button type="button" className={botao} disabled={!itens?.length} onClick={imprimir}>Imprimir {itens?.length ? `(${itens.length})` : ''}</button>
        </div>
      }>Etiquetas de preço para trocar</SectionTitle>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!itens ? <div className="mt-4 h-24 rounded-[12px] bg-white/[0.03] animate-pulse" /> : itens.length === 0 ? (
        <EmptyState className="mt-4" title="Nenhum preço mudou neste período" description="Quando um preço mudar ou uma oferta começar, a etiqueta aparece aqui para imprimir." />
      ) : (
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-2">
          {itens.map((i) => (
            <div key={i.produtoId} className="rounded-[12px] bg-[#121221] border border-white/[0.06] p-3">
              <div className="text-[13px] font-semibold text-white">{i.nome}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-[18px] font-bold text-white">{formatBRL(i.preco)}<span className="text-[11px] text-white/40">/{i.unidade}</span></span>
                {i.precoDe != null && <span className="text-[11.5px] text-white/40 line-through">{formatBRL(i.precoDe)}</span>}
                {i.promocao && <Badge tone="accent">Oferta</Badge>}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
function Balanca({ filialId }: { filialId: string }) {
  const [cfg, setCfg] = useState<{ prefixos: string[]; digitosCodigo: number; valor: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [resumo, setResumo] = useState<{ total: number; semCodigo: string[] } | null>(null);
  useEffect(() => {
    api.get('/empresa/balanca').then(({ data }) => setCfg(data)).catch(falhaIgnorada('gondola/page'));
  }, []);
  useEffect(() => {
    api.get('/produtos/carga-balanca', { params: { formato: 'json', ...(filialId ? { filialId } : {}) } }).then(({ data }) => setResumo(data)).catch(falhaIgnorada('gondola/page'));
  }, [filialId]);
  async function salvar() {
    if (!cfg) return;
    setMsg(null);
    try { await api.put('/empresa/balanca', cfg); setMsg('Formato salvo. Os caixas passam a usar na próxima abertura do PDV.'); }
    catch (e: any) { setMsg(e?.message || 'Não foi possível salvar.'); }
  }
  async function baixar() {
    const { blob } = await api.download(`/produtos/carga-balanca${filialId ? `?filialId=${encodeURIComponent(filialId)}` : ''}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'carga-balanca.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Panel>
        <SectionTitle kicker="Caixa">Etiqueta da balança</SectionTitle>
        <p className="mt-2 text-[12.5px] text-white/50 leading-relaxed">O caixa lê a etiqueta da balança da padaria, do açougue e dos frios e lança o produto com o peso certo. Confira na balança como ela monta o código.</p>
        {cfg && (
          <div className="mt-4 space-y-3 text-[12.5px] text-white/70">
            <label className="block">Começa com
              <input value={cfg.prefixos.join(',')} onChange={(e) => setCfg({ ...cfg, prefixos: e.target.value.split(/[,\s]+/).filter(Boolean) })} className={`${campo} ml-2 w-28`} />
            </label>
            <label className="block">Dígitos do código do produto
              <select value={cfg.digitosCodigo} onChange={(e) => setCfg({ ...cfg, digitosCodigo: Number(e.target.value) })} className={`${campo} ml-2`}><option value={4}>4</option><option value={5}>5</option><option value={6}>6</option></select>
            </label>
            <label className="block">O código traz
              <select value={cfg.valor} onChange={(e) => setCfg({ ...cfg, valor: e.target.value })} className={`${campo} ml-2`}><option value="PRECO">o preço total</option><option value="PESO">o peso</option></select>
            </label>
            <p className="text-[11.5px] text-white/40">Exemplo: 2 0123 0001250 9 = produto 123, {cfg.valor === 'PRECO' ? 'R$ 12,50' : '1,250 kg'}. O código do produto na balança vai no cadastro do produto (código de barras adicional ou SKU).</p>
            <button type="button" className={botao} onClick={salvar}>Salvar formato</button>
            {msg && <p className="text-[12px] text-emerald-200">{msg}</p>}
          </div>
        )}
      </Panel>
      <Panel>
        <SectionTitle kicker="Retaguarda">Carga de produtos para a balança</SectionTitle>
        <p className="mt-2 text-[12.5px] text-white/50 leading-relaxed">Planilha com código, descrição, preço do kg e validade dos produtos marcados como "balança". Importe no programa da balança (MGV, Filizola, Urano) para os preços ficarem iguais aos do caixa.</p>
        {resumo && (
          <div className="mt-4 space-y-2 text-[12.5px]">
            <div className="text-white/70">{resumo.total} produto(s) prontos.</div>
            {resumo.semCodigo.length > 0 && <div className="text-amber-200/80">Sem código numérico (não entram): {resumo.semCodigo.slice(0, 8).join(', ')}{resumo.semCodigo.length > 8 ? '…' : ''}</div>}
            <button type="button" className={botao} disabled={!resumo.total} onClick={baixar}>Baixar planilha</button>
          </div>
        )}
      </Panel>
    </div>
  );
}
