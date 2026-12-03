'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { Panel, SectionTitle, EmptyState, Badge, TabsPill } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { svgEan } from '@/lib/codigo-barras-svg';

/**
 * Moda (etapa E, lojas de roupa e calçado): grade de tamanho e cor, troca com
 * vale-troca e comissão de vendedor.
 */
type Aba = 'grade' | 'trocas' | 'comissao';
const ABAS: Array<{ key: Aba; label: string }> = [
  { key: 'grade', label: 'Grade' },
  { key: 'trocas', label: 'Trocas' },
  { key: 'comissao', label: 'Comissão' },
];

const campo = 'h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';
const botao = 'h-9 px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold disabled:opacity-40';
const botao2 = 'h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px] disabled:opacity-40';
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const msgErro = (e: any, padrao: string) => e?.response?.data?.error ?? e?.message ?? padrao;
const lista = (t: string) => t.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

export default function ModaPage() {
  const [aba, setAba] = useState<Aba>('grade');
  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader kicker="Loja de roupas" title="Moda" subtitle="Grade de tamanho e cor, trocas com vale-troca e comissão dos vendedores." />
      <TabsPill items={ABAS} value={aba} onChange={setAba} />
      {aba === 'grade' && <Grade />}
      {aba === 'trocas' && <Trocas />}
      {aba === 'comissao' && <Comissao />}
    </main>
  );
}

// ---------------------------------------------------------------------------
interface Celula { produtoId: string; nome: string; sku: string | null; codigoBarras: string | null; tamanho: string | null; cor: string | null; preco: number; ativo: boolean; estoque: number; vendidos90: number }
interface Matriz { modeloId: string; nome: string; colecao: string | null; tamanhos: string[]; cores: string[]; celulas: Celula[]; totais: { estoque: number; vendidos90: number } }

function Grade() {
  const [busca, setBusca] = useState('');
  const [produtos, setProdutos] = useState<any[]>([]);
  const [modeloId, setModeloId] = useState<string | null>(null);
  const [matriz, setMatriz] = useState<Matriz | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [tamanhos, setTamanhos] = useState('P, M, G, GG');
  const [cores, setCores] = useState('');
  const [preco, setPreco] = useState('');
  const [colecao, setColecao] = useState('');
  const [gerando, setGerando] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      if (busca.trim().length < 2) { setProdutos([]); return; }
      api.get('/produtos', { params: { search: busca.trim(), take: 20, sortBy: 'nome', sortOrder: 'asc' } })
        .then(({ data }) => setProdutos((data.produtos ?? []).filter((p: any) => !p.gradePaiId)))
        .catch(() => setProdutos([]));
    }, 250);
    return () => clearTimeout(t);
  }, [busca]);

  const carregar = useCallback((id: string) => {
    setMatriz(null); setErro(null);
    api.get<Matriz>(`/produtos/${id}/grade`).then(({ data }) => setMatriz(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar a grade.')));
  }, []);
  useEffect(() => { if (modeloId) carregar(modeloId); }, [modeloId, carregar]);

  async function gerar() {
    if (!modeloId) return;
    setGerando(true); setErro(null); setOk(null);
    try {
      const { data } = await api.post(`/produtos/${modeloId}/grade`, {
        tamanhos: lista(tamanhos), cores: lista(cores), gerarCodigos: true,
        ...(preco ? { precoVenda: Number(preco.replace(',', '.')) } : {}), ...(colecao.trim() ? { colecao: colecao.trim() } : {}),
      });
      setOk(`${data.criados} variação(ões) criada(s)${data.ignorados ? `, ${data.ignorados} já existia(m)` : ''}.${data.aviso ? ` ${data.aviso}` : ''}`);
      carregar(modeloId);
    } catch (e: any) { setErro(msgErro(e, 'Não foi possível gerar a grade.')); } finally { setGerando(false); }
  }

  function imprimirEtiquetas() {
    if (!matriz) return;
    const cards = matriz.celulas.filter((c) => c.ativo).map((c) => {
      const barras = c.codigoBarras ? svgEan(c.codigoBarras, { modulo: 1.3, altura: 30 }) : null;
      return `<div class="e"><div class="n">${esc(matriz.nome)}</div><div class="v">${esc([c.tamanho, c.cor].filter(Boolean).join(' · '))}</div><div class="p">${formatBRL(c.preco)}</div>${barras ?? ''}<div class="s">${esc(c.sku ?? '')}</div></div>`;
    }).join('');
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas</title><style>body{font-family:Arial,sans-serif;margin:6mm}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm}.e{border:1px dashed #999;padding:2mm;height:30mm;overflow:hidden;text-align:center}.n{font-size:9pt;font-weight:bold;line-height:1.1;max-height:2.2em;overflow:hidden}.v{font-size:12pt;font-weight:bold}.p{font-size:14pt;font-weight:bold}.s{font-size:7pt;color:#555}svg{max-width:100%}</style></head><body><div class="g">${cards}</div><script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  }

  const celula = (cor: string, tam: string) => matriz?.celulas.find((c) => (c.cor ?? '?') === cor && (c.tamanho ?? '?') === tam);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
      <Panel>
        <SectionTitle kicker="Modelo">Escolha a peça</SectionTitle>
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, código ou marca" className={`${campo} w-full mt-3`} aria-label="Buscar modelo" />
        <div className="mt-3 space-y-1 max-h-[420px] overflow-y-auto">
          {produtos.map((p) => (
            <button key={p.id} type="button" onClick={() => setModeloId(p.id)}
              className={`w-full text-left rounded-[10px] px-3 py-2 text-[12.5px] ${modeloId === p.id ? 'bg-[#7C3AED]/25 text-white' : 'text-white/75 hover:bg-white/[0.04]'}`}>
              <div className="font-semibold truncate">{p.nome}</div>
              <div className="text-[11px] text-white/40">{p.sku ?? 'sem código'} · {formatBRL(Number(p.precoVenda))}</div>
            </button>
          ))}
          {busca.trim().length >= 2 && produtos.length === 0 && <p className="text-[12px] text-white/40 px-1">Nenhuma peça encontrada.</p>}
          {busca.trim().length < 2 && <p className="text-[12px] text-white/40 px-1">Cadastre a peça uma vez em Produtos (o modelo) e gere aqui os tamanhos e cores.</p>}
        </div>
      </Panel>

      <div className="space-y-4">
        {!modeloId ? (
          <Panel><EmptyState title="Escolha um modelo" description="A grade mostra, para cada tamanho e cor, quanto tem em estoque e quanto vendeu nos últimos 90 dias." /></Panel>
        ) : (
          <>
            <Panel>
              <SectionTitle kicker={matriz?.colecao ? `Coleção ${matriz.colecao}` : 'Grade'} right={
                <button type="button" className={botao2} disabled={!matriz?.celulas.length} onClick={imprimirEtiquetas}>Imprimir etiquetas</button>
              }>{matriz?.nome ?? 'Carregando…'}</SectionTitle>
              {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
              {!matriz ? <div className="mt-4 h-24 rounded-[12px] bg-white/[0.03] animate-pulse" /> : matriz.celulas.length === 0 ? (
                <EmptyState className="mt-4" title="Este modelo ainda não tem grade" description="Informe os tamanhos e as cores abaixo. Cada combinação vira um item com código de barras próprio." />
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr className="text-white/45 text-left">
                        <th className="py-2 pr-3 font-medium">Cor \ Tamanho</th>
                        {matriz.tamanhos.map((t) => <th key={t} className="py-2 px-2 font-medium text-center">{t}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {matriz.cores.map((cor) => (
                        <tr key={cor} className="border-t border-white/[0.06]">
                          <td className="py-2 pr-3 text-white font-semibold">{cor === '?' ? 'Única' : cor}</td>
                          {matriz.tamanhos.map((t) => {
                            const c = celula(cor, t);
                            return (
                              <td key={t} className="py-2 px-2 text-center">
                                {!c ? <span className="text-white/20">—</span> : (
                                  <div className={`rounded-[8px] px-2 py-1 ${c.estoque <= 0 ? 'bg-red-500/10 text-red-300' : 'bg-white/[0.04] text-white'}`} title={`${c.sku ?? ''} ${c.codigoBarras ?? ''}`}>
                                    <div className="text-[15px] font-bold">{c.estoque}</div>
                                    <div className="text-[10.5px] text-white/45">vendeu {c.vendidos90}</div>
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-3 text-[11.5px] text-white/45">Total em estoque: <strong className="text-white">{matriz.totais.estoque}</strong> · vendidos em 90 dias: <strong className="text-white">{matriz.totais.vendidos90}</strong>. Vermelho = acabou.</p>
                </div>
              )}
            </Panel>

            <Panel>
              <SectionTitle kicker="Gerar">{matriz?.celulas.length ? 'Acrescentar tamanhos ou cores' : 'Criar a grade'}</SectionTitle>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px] text-white/60">
                <label className="space-y-1">Tamanhos (separe por vírgula)<input value={tamanhos} onChange={(e) => setTamanhos(e.target.value)} className={`${campo} w-full`} /></label>
                <label className="space-y-1">Cores (opcional)<input value={cores} onChange={(e) => setCores(e.target.value)} placeholder="Preto, Branco, Azul" className={`${campo} w-full`} /></label>
                <label className="space-y-1">Preço (vazio = o do modelo)<input value={preco} onChange={(e) => setPreco(e.target.value)} inputMode="decimal" placeholder="0,00" className={`${campo} w-full`} /></label>
                <label className="space-y-1">Coleção (opcional)<input value={colecao} onChange={(e) => setColecao(e.target.value)} placeholder="Verão 2027" className={`${campo} w-full`} /></label>
              </div>
              <div className="mt-3 flex items-center gap-3">
                <button type="button" className={botao} disabled={gerando || !lista(tamanhos).length} onClick={() => void gerar()}>{gerando ? 'Gerando…' : `Gerar ${Math.max(1, lista(tamanhos).length) * Math.max(1, lista(cores).length)} variação(ões)`}</button>
                {ok && <span className="text-[12px] text-emerald-300">{ok}</span>}
              </div>
              <p className="mt-2 text-[11.5px] text-white/40">Combinações que já existem são puladas. O modelo some do caixa: no PDV se vende o tamanho e a cor.</p>
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
interface Devolvivel { id: string; status: string; data: string; total: number; cliente: string | null; itens: Array<{ produtoId: string; nome: string; vendida: number; precoMedio: number; jaDevolvida: number; podeDevolver: number }> }

function Trocas() {
  const [busca, setBusca] = useState('');
  const [vendas, setVendas] = useState<any[] | null>(null);
  const [venda, setVenda] = useState<Devolvivel | null>(null);
  const [qtds, setQtds] = useState<Record<string, string>>({});
  const [motivo, setMotivo] = useState('Troca de tamanho');
  const [validade, setValidade] = useState('90');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [vale, setVale] = useState<any>(null);
  const [codigo, setCodigo] = useState('');
  const [consulta, setConsulta] = useState<any>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api.get('/vendas', { params: { status: 'FINALIZADA', take: 15, ...(busca.trim() ? { busca: busca.trim() } : {}) } })
        .then(({ data }) => setVendas(data.vendas ?? []))
        .catch((e) => { setVendas([]); setErro(msgErro(e, 'Não foi possível listar as vendas.')); });
    }, 250);
    return () => clearTimeout(t);
  }, [busca]);

  async function abrir(id: string) {
    setErro(null); setVale(null); setQtds({});
    try { const { data } = await api.get<Devolvivel>(`/vendas/${id}/devolvivel`); setVenda(data); } catch (e: any) { setErro(msgErro(e, 'Venda não encontrada.')); }
  }

  const escolhidos = venda ? venda.itens.map((i) => ({ produtoId: i.produtoId, quantidade: Number((qtds[i.produtoId] ?? '').replace(',', '.')) || 0, preco: i.precoMedio })).filter((i) => i.quantidade > 0) : [];
  const estimado = escolhidos.reduce((s, i) => s + i.quantidade * i.preco, 0);

  async function devolver() {
    if (!venda || !escolhidos.length) return;
    setEnviando(true); setErro(null);
    try {
      const { data } = await api.post(`/vendas/${venda.id}/devolucao`, { itens: escolhidos.map(({ produtoId, quantidade }) => ({ produtoId, quantidade })), motivo, ...(Number(validade) > 0 ? { validadeDias: Number(validade) } : {}) });
      setVale(data); setQtds({});
      void abrir(venda.id).then(() => setVale(data));
    } catch (e: any) { setErro(msgErro(e, 'Não foi possível registrar a troca.')); } finally { setEnviando(false); }
  }

  function imprimirVale(v: any) {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Vale-troca</title><style>body{font-family:Arial,sans-serif;width:72mm;margin:4mm;text-align:center}h1{font-size:14pt;margin:0 0 2mm}.c{font-size:18pt;font-weight:bold;letter-spacing:1px;border:2px dashed #000;padding:2mm;margin:3mm 0}.v{font-size:16pt;font-weight:bold}p{font-size:9pt;margin:1mm 0}</style></head><body><h1>VALE-TROCA</h1><div class="c">${esc(v.vale.codigo)}</div><div class="v">${formatBRL(v.vale.saldo)}</div>${v.vale.validade ? `<p>Válido até ${esc(formatDate(v.vale.validade))}</p>` : '<p>Sem prazo de validade</p>'}<p>Apresente este código no caixa.</p><script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  }

  async function consultar() {
    setConsulta(null);
    try { const { data } = await api.get(`/vales-troca/${encodeURIComponent(codigo.trim().toUpperCase())}`); setConsulta(data); } catch (e: any) { setConsulta({ erro: msgErro(e, 'Vale não encontrado.') }); }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-4">
      <div className="space-y-4">
        <Panel>
          <SectionTitle kicker="Venda">Encontre a compra</SectionTitle>
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome do cliente ou número da venda" className={`${campo} w-full mt-3`} aria-label="Buscar venda" />
          <div className="mt-3 space-y-1 max-h-[360px] overflow-y-auto">
            {!vendas ? <div className="h-16 rounded-[10px] bg-white/[0.03] animate-pulse" /> : vendas.length === 0 ? <p className="text-[12px] text-white/40 px-1">Nenhuma venda encontrada.</p> : vendas.map((v) => (
              <button key={v.id} type="button" onClick={() => void abrir(v.id)}
                className={`w-full text-left rounded-[10px] px-3 py-2 text-[12.5px] ${venda?.id === v.id ? 'bg-[#7C3AED]/25 text-white' : 'text-white/75 hover:bg-white/[0.04]'}`}>
                <div className="flex justify-between gap-2"><span className="font-semibold">#{v.id.slice(-5)}</span><span>{formatBRL(Number(v.total))}</span></div>
                <div className="text-[11px] text-white/40 truncate">{formatDate(v.createdAt)} · {v.cliente?.nome ?? 'Consumidor final'}</div>
              </button>
            ))}
          </div>
        </Panel>
        <Panel>
          <SectionTitle kicker="Vale">Consultar saldo</SectionTitle>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void consultar(); }}>
            <input value={codigo} onChange={(e) => setCodigo(e.target.value.toUpperCase())} placeholder="VT-…" className={`${campo} flex-1 min-w-0`} aria-label="Código do vale" />
            <button type="submit" className={botao2} disabled={codigo.trim().length < 4}>Consultar</button>
          </form>
          {consulta && (consulta.erro ? <p className="mt-2 text-[12px] text-red-300">{consulta.erro}</p> : (
            <p className="mt-2 text-[12.5px] text-white/75">{consulta.codigo}: saldo <strong className="text-white">{formatBRL(consulta.saldo)}</strong> de {formatBRL(consulta.valorOriginal)} · <Badge tone={consulta.status === 'ATIVO' ? 'emerald' : 'neutral'}>{consulta.status}</Badge></p>
          ))}
        </Panel>
      </div>

      <Panel>
        {!venda ? <EmptyState title="Escolha a venda" description="Marque as peças que voltaram. Elas entram de novo no estoque e o cliente recebe um vale-troca com o valor pago (já com os descontos)." /> : (
          <>
            <SectionTitle kicker={`${formatDate(venda.data)} · ${venda.cliente ?? 'Consumidor final'}`}>Venda #{venda.id.slice(-5)} · {formatBRL(venda.total)}</SectionTitle>
            {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
            <table className="mt-4 w-full text-[12.5px]">
              <thead><tr className="text-white/45 text-left"><th className="py-2 pr-3 font-medium">Peça</th><th className="py-2 pr-3 font-medium text-right">Comprou</th><th className="py-2 pr-3 font-medium text-right">Já voltou</th><th className="py-2 font-medium text-right">Devolver agora</th></tr></thead>
              <tbody>
                {venda.itens.map((i) => (
                  <tr key={i.produtoId} className="border-t border-white/[0.06]">
                    <td className="py-2 pr-3 text-white">{i.nome}<div className="text-[11px] text-white/40">{formatBRL(i.precoMedio)} cada</div></td>
                    <td className="py-2 pr-3 text-right text-white/70">{i.vendida}</td>
                    <td className="py-2 pr-3 text-right text-white/50">{i.jaDevolvida || '—'}</td>
                    <td className="py-2 text-right">
                      <input type="number" min="0" max={i.podeDevolver} step="1" disabled={i.podeDevolver <= 0} value={qtds[i.produtoId] ?? ''} placeholder="0"
                        onChange={(e) => setQtds((q) => ({ ...q, [i.produtoId]: e.target.value }))} className={`${campo} w-20 text-right`} aria-label={`Devolver ${i.nome}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-4 grid grid-cols-1 md:grid-cols-[1fr_160px] gap-3 text-[12px] text-white/60">
              <label className="space-y-1">Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} className={`${campo} w-full`} /></label>
              <label className="space-y-1">Vale válido por (dias)<input value={validade} onChange={(e) => setValidade(e.target.value)} inputMode="numeric" className={`${campo} w-full`} /></label>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="button" className={botao} disabled={enviando || !escolhidos.length || motivo.trim().length < 3} onClick={() => void devolver()}>{enviando ? 'Registrando…' : 'Registrar troca e gerar vale'}</button>
              {escolhidos.length > 0 && <span className="text-[12px] text-white/55">Vale de cerca de <strong className="text-white">{formatBRL(estimado)}</strong> (o valor exato desconta o desconto da venda)</span>}
            </div>
            {vale && (
              <div className="mt-4 rounded-[12px] border border-emerald-400/30 bg-emerald-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[13px] text-emerald-100">Vale <strong className="text-white text-[15px]">{vale.vale.codigo}</strong> de <strong className="text-white">{formatBRL(vale.vale.saldo)}</strong>. As peças voltaram ao estoque.</div>
                <button type="button" className={botao2} onClick={() => imprimirVale(vale)}>Imprimir vale</button>
              </div>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
function Comissao() {
  const [mes, setMes] = useState(new Date().toISOString().slice(0, 7));
  const [padrao, setPadrao] = useState('3');
  const [dados, setDados] = useState<any>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    setDados(null);
    api.get('/relatorios/comissao', { params: { mes, padrao: Number(padrao.replace(',', '.')) || 0 } })
      .then(({ data }) => { setDados(data); setErro(null); })
      .catch((e) => setErro(msgErro(e, 'Não foi possível calcular.')));
  }, [mes, padrao]);
  const total = (dados?.vendedores ?? []).reduce((s: number, v: any) => s + v.comissao, 0);

  return (
    <Panel>
      <SectionTitle kicker="Vendedores" right={
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-white/60">
          <label>Mês <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} className={campo} /></label>
          <label>% padrão <input value={padrao} onChange={(e) => setPadrao(e.target.value)} inputMode="decimal" className={`${campo} w-16 text-right`} /></label>
        </div>
      }>Comissão do mês</SectionTitle>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!dados ? <div className="mt-4 h-24 rounded-[12px] bg-white/[0.03] animate-pulse" /> : dados.vendedores.length === 0 ? (
        <EmptyState className="mt-4" title="Nenhuma venda neste mês" description="No caixa, escolha quem atendeu. Sem escolha, a venda conta para quem estava no caixa." />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead><tr className="text-white/45 text-left"><th className="py-2 pr-3 font-medium">Vendedor</th><th className="py-2 pr-3 font-medium text-right">Vendas</th><th className="py-2 pr-3 font-medium text-right">Vendido</th><th className="py-2 pr-3 font-medium text-right">Ticket médio</th><th className="py-2 pr-3 font-medium text-right">Devoluções</th><th className="py-2 font-medium text-right">Comissão</th></tr></thead>
            <tbody>
              {dados.vendedores.map((v: any) => (
                <tr key={v.vendedorId} className="border-t border-white/[0.06]">
                  <td className="py-2 pr-3 text-white font-semibold">{v.nome}</td>
                  <td className="py-2 pr-3 text-right text-white/70">{v.vendas}</td>
                  <td className="py-2 pr-3 text-right text-white">{formatBRL(v.totalVendido)}</td>
                  <td className="py-2 pr-3 text-right text-white/70">{formatBRL(v.ticketMedio)}</td>
                  <td className="py-2 pr-3 text-right text-white/50">{v.devolucoes ? `− ${formatBRL(v.devolucoes)}` : '—'}</td>
                  <td className="py-2 text-right text-emerald-300 font-bold">{formatBRL(v.comissao)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t border-white/10"><td colSpan={5} className="py-2 pr-3 text-right text-white/55">Total a pagar</td><td className="py-2 text-right text-white font-bold">{formatBRL(total)}</td></tr></tfoot>
          </table>
          <p className="mt-3 text-[11.5px] text-white/40">A % de cada produto (campo comissão no cadastro) vale primeiro; sem ela, usa a % padrão. Devoluções do mês descontam a comissão.</p>
        </div>
      )}
    </Panel>
  );
}
