'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { Panel, SectionTitle, EmptyState, Badge, TabsPill } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import Delivery from '@/components/fases/mesas/Delivery';
import Garcom from '@/components/fases/mesas/Garcom';
import Operacao from '@/components/fases/mesas/Operacao';
import ReceitaFoto, { useReceitaFoto } from '@/components/produto/ReceitaFoto';
import { resumoDoResultado as resumoDaReceita } from '@/lib/receita-foto';
import CardapioFoto from '@/components/fases/mesas/CardapioFoto';
import SetoresQr from '@/components/fases/mesas/SetoresQr';
import { pode, usePermissoes } from '@/lib/permissoes';
import { falhaIgnorada } from '@/lib/falha-ignorada';

/**
 * Mesas e comandas (etapa D, alimentação). Feita para o celular do garçom também:
 * abre a mesa, lança os pedidos com as escolhas do preparo, acompanha o que a cozinha
 * aprontou e manda a conta para o caixa.
 */
interface Comanda {
  id: string; tipo: string; identificacao: string; status: string; pessoas: number | null; clienteNome: string | null;
  taxaServicoPct: string | number; abertaEm: string; filialId: string; abertaPorNome?: string | null;
  totais: { subtotal: number; taxaServico: number; total: number; porPessoa: number | null; pago?: number; restante?: number };
  itens: number; prontosParaServir: number;
}
interface Item { id: string; nome: string; quantidade: string | number; precoUnit: string | number; escolhas: Array<{ nome: string }> | null; observacao: string | null; statusCozinha: string | null; canceladoEm: string | null; vendaId?: string | null }
interface Grupo { grupo: string; obrigatorio: boolean; maximo: number; opcoes: Array<{ nome: string; produtoId?: string | null }> }
interface Filial { id: string; nome: string }

const campo = 'h-10 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[13px] text-white outline-none focus:border-[#7C3AED]';
const botao = 'h-10 px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[13px] font-semibold disabled:opacity-40';
const botao2 = 'h-10 px-4 rounded-[10px] border border-white/10 text-white/75 hover:text-white text-[13px]';
const NOME_TIPO: Record<string, string> = { MESA: 'Mesa', COMANDA: 'Comanda', BALCAO: 'Balcão', ENTREGA: 'Entrega' };
/** "há 25 min", "há 3 h", "há 9 dias" — e se passou de 12 h, o card avisa. */
function tempoAberta(abertaEm: string): { texto: string; esquecida: boolean } {
  const min = Math.max(0, Math.floor((Date.now() - new Date(abertaEm).getTime()) / 60_000));
  const texto = min < 60 ? `há ${min} min` : min < 24 * 60 ? `há ${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim() : `há ${Math.floor(min / 1440)} dia(s)`;
  return { texto, esquecida: min >= 12 * 60 };
}
const COZINHA: Record<string, { r: string; t: 'amber' | 'accent' | 'emerald' | 'neutral' }> = {
  PENDENTE: { r: 'Na fila', t: 'amber' }, PREPARANDO: { r: 'Preparando', t: 'accent' }, PRONTO: { r: 'Pronto', t: 'emerald' }, ENTREGUE: { r: 'Servido', t: 'neutral' },
};

export default function MesasPage() {
  const [aba, setAba] = useState<'salao' | 'cardapio' | 'garcom' | 'delivery' | 'setores' | 'operacao'>('salao');
  return (
    <main className="p-4 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader kicker="Alimentação" title="Mesas e comandas" subtitle="Pedidos do salão, cozinha e conta." />
      <TabsPill fixa items={[{ key: 'salao', label: 'Salão' }, { key: 'cardapio', label: 'Cardápio e custo' }, { key: 'garcom', label: 'Garçom' }, { key: 'delivery', label: 'Delivery' }, { key: 'setores', label: 'Setores, impressão e QR' }, { key: 'operacao', label: 'Couvert e happy hour' }]} value={aba} onChange={setAba} />
      {aba === 'salao' && <Salao />}
      {aba === 'cardapio' && <Cardapio />}
      {aba === 'garcom' && <Garcom />}
      {aba === 'delivery' && <Delivery />}
      {aba === 'setores' && <SetoresQr />}
      {aba === 'operacao' && <Operacao />}
    </main>
  );
}

function Salao() {
  const router = useRouter();
  const [filiais, setFiliais] = useState<Filial[]>([]);
  const [filialId, setFilialId] = useState('');
  const [lista, setLista] = useState<Comanda[] | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [nova, setNova] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ filiais: Filial[] } | Filial[]>('/filiais').then(({ data }) => { const f = Array.isArray(data) ? data : data?.filiais ?? []; setFiliais(f); setFilialId((x) => x || f[0]?.id || ''); }).catch(falhaIgnorada('mesas/page'));
  }, []);
  const carregar = useCallback(() => {
    if (!filialId) return;
    api.get<Comanda[]>('/comandas', { params: { filialId } }).then(({ data }) => { setLista(data); setErro(null); }).catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'));
  }, [filialId]);
  useEffect(() => { carregar(); const t = setInterval(carregar, 15_000); return () => clearInterval(t); }, [carregar]);

  // 10/12 — `itens` = dividir a conta por item: só esses itens vão para o caixa.
  async function mandarParaCaixa(c: Comanda, itens?: Array<{ itemId: string; quantidade: number }>) {
    try {
      const { data } = await api.post<{ comandaId: string; identificacao: string; filialId: string; itens: Array<{ produtoId: string; quantidade: number }> }>(`/comandas/${c.id}/fechar`, itens?.length ? { itens } : {});
      sessionStorage.setItem('nexus_comanda_caixa', JSON.stringify({ ...data, identificacao: `${NOME_TIPO[c.tipo]} ${c.identificacao}` }));
      router.push('/pdv');
    } catch (e: any) { setErro(e?.message || 'Não foi possível fechar a conta.'); }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={botao} onClick={() => setNova(true)} disabled={!filialId}>Abrir mesa ou comanda</button>
        {filiais.length > 1 && <select value={filialId} onChange={(e) => setFilialId(e.target.value)} className={campo}>{filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>}
        <a href="/cozinha" className={`${botao2} inline-flex items-center`}>Tela da cozinha</a>
      </div>
      {erro && <p role="alert" className="text-[12.5px] text-red-300">{erro}</p>}
      {!lista ? <div className="h-32 rounded-[16px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
        <EmptyState title="Nenhuma mesa aberta" description="Abra uma mesa ou comanda para lançar os pedidos." />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {lista.map((c) => { const tempo = tempoAberta(c.abertaEm); return (
            <button key={c.id} type="button" onClick={() => setAberta(c.id)}
              className={`text-left rounded-[16px] border p-4 transition-colors ${c.status === 'FECHANDO' ? 'border-amber-500/40 bg-amber-500/[0.07]' : tempo.esquecida ? 'border-red-500/40 bg-red-500/[0.06]' : 'border-white/[0.08] bg-[#1A1A2E] hover:border-[#7C3AED]/60'}`}>
              <div className="text-[11px] uppercase text-white/40">{NOME_TIPO[c.tipo] ?? c.tipo}</div>
              <div className="text-[24px] font-bold text-white leading-tight">{c.identificacao}</div>
              <div className="mt-1 text-[13px] text-white/80">{formatBRL(c.totais.total)}</div>
              {(c.totais.pago ?? 0) > 0 && <div className="text-[11.5px] text-amber-200">falta {formatBRL(c.totais.restante ?? 0)}</div>}
              <div className="mt-2 flex flex-wrap gap-1">
                {c.status === 'FECHANDO' && <Badge tone="amber">No caixa</Badge>}
                {c.prontosParaServir > 0 && <Badge tone="emerald">{c.prontosParaServir} pronto(s)</Badge>}
                {c.status === 'ABERTA' && <Badge tone={tempo.esquecida ? 'red' : 'neutral'}>{tempo.esquecida ? `Aberta ${tempo.texto}` : 'Aberta'}</Badge>}
                {c.pessoas ? <span className="text-[11px] text-white/40">{c.pessoas} pessoa(s)</span> : null}
              </div>
              <div className="mt-1.5 text-[11px] text-white/45">{tempo.esquecida ? '' : `${tempo.texto} · `}{c.abertaPorNome ? `por ${c.abertaPorNome.split(' ')[0]}` : ''}</div>
            </button>
          ); })}
        </div>
      )}
      {nova && <NovaComanda filialId={filialId} aoFechar={() => setNova(false)} aoCriar={(id) => { setNova(false); carregar(); setAberta(id); }} />}
      {aberta && <DetalheComanda id={aberta} outras={(lista ?? []).filter((c) => c.id !== aberta && c.status === 'ABERTA')} aoFechar={() => { setAberta(null); carregar(); }} aoCaixa={mandarParaCaixa} />}
    </>
  );
}

function NovaComanda({ filialId, aoFechar, aoCriar }: { filialId: string; aoFechar: () => void; aoCriar: (id: string) => void }) {
  const [f, setF] = useState({ tipo: 'MESA', identificacao: '', pessoas: '', taxa: true });
  const [erro, setErro] = useState<string | null>(null);
  async function criar() {
    setErro(null);
    try {
      const { data } = await api.post<{ id: string }>('/comandas', { filialId, tipo: f.tipo, identificacao: f.identificacao, pessoas: f.pessoas ? Number(f.pessoas) : null, taxaServicoPct: f.taxa && f.tipo === 'MESA' ? 10 : 0 });
      aoCriar(data.id);
    } catch (e: any) { setErro(e?.message || 'Não foi possível abrir.'); }
  }
  return (
    <Janela titulo="Abrir" aoFechar={aoFechar}>
      <div className="grid grid-cols-4 gap-2">
        {Object.entries(NOME_TIPO).map(([k, v]) => <button key={k} type="button" onClick={() => setF({ ...f, tipo: k })} className={`h-10 rounded-[10px] border text-[12.5px] ${f.tipo === k ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-white/10 text-white/60'}`}>{v}</button>)}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input autoFocus value={f.identificacao} onChange={(e) => setF({ ...f, identificacao: e.target.value })} placeholder={f.tipo === 'MESA' ? 'Número da mesa' : 'Número ou nome'} className={campo} />
        <input value={f.pessoas} onChange={(e) => setF({ ...f, pessoas: e.target.value.replace(/\D/g, '') })} placeholder="Pessoas" inputMode="numeric" className={campo} />
      </div>
      {f.tipo === 'MESA' && <label className="flex items-center gap-2 text-[13px] text-white/70"><input type="checkbox" checked={f.taxa} onChange={(e) => setF({ ...f, taxa: e.target.checked })} /> Taxa de serviço de 10% (opcional para o cliente)</label>}
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
      <div className="flex justify-end gap-2"><button type="button" className={botao2} onClick={aoFechar}>Cancelar</button><button type="button" className={botao} disabled={!f.identificacao.trim()} onClick={criar}>Abrir</button></div>
    </Janela>
  );
}

function DetalheComanda({ id, outras, aoFechar, aoCaixa }: { id: string; outras: Comanda[]; aoFechar: () => void; aoCaixa: (c: Comanda, itens?: Array<{ itemId: string; quantidade: number }>) => void }) {
  const [c, setC] = useState<(Comanda & { itens: Item[] }) | null>(null);
  const [lancando, setLancando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [trocar, setTrocar] = useState(false);
  // Divisão da conta por item: quantos de cada item esta pessoa paga (null = modo normal).
  const [dividir, setDividir] = useState<Record<string, number> | null>(null);
  const carregar = useCallback(() => { api.get(`/comandas/${id}`).then(({ data }) => setC(data)).catch((e: any) => setErro(e?.message)); }, [id]);
  useEffect(() => { carregar(); }, [carregar]);

  async function cancelarItem(item: Item) {
    const motivo = window.prompt(`Cancelar "${item.nome}"? Diga o motivo:`);
    if (!motivo || motivo.trim().length < 3) return;
    try { await api.post(`/comandas/itens/${item.id}/cancelar`, { motivo }); carregar(); } catch (e: any) { setErro(e?.message); }
  }
  async function servir(item: Item) {
    try { await api.post(`/cozinha/itens/${item.id}/avancar`, { status: 'ENTREGUE' }); carregar(); } catch (e: any) { setErro(e?.message); }
  }
  async function reabrir() { try { await api.post(`/comandas/${id}/reabrir`, {}); carregar(); } catch (e: any) { setErro(e?.message); } }
  // D2 (SIM-C) — a conta fica paga quando a venda é registrada no caixa. Dar como paga sem venda
  // é exceção do gestor, com motivo (fica na auditoria).
  async function marcarPaga() {
    const motivo = window.prompt('A conta só fica paga quando é recebida no caixa. Sem venda no caixa, só o gestor pode dar como paga. Diga o motivo:');
    if (!motivo || motivo.trim().length < 5) return;
    try { await api.post(`/comandas/${id}/concluir`, { vendaId: null, motivo: motivo.trim() }); aoFechar(); } catch (e: any) { setErro(e?.message); }
  }
  async function moverTudo(paraId: string) { try { await api.post(`/comandas/${id}/transferir`, { paraId }); setTrocar(false); aoFechar(); } catch (e: any) { setErro(e?.message); } }

  if (!c) return <Janela titulo="…" aoFechar={aoFechar}><div className="h-24 animate-pulse" /></Janela>;
  const ativos = c.itens.filter((i) => !i.canceladoEm);
  const aPagar = ativos.filter((i) => !i.vendaId);
  const pctServico = Number(c.taxaServicoPct) || 0;
  const escolhidos = dividir ? aPagar.filter((i) => (dividir[i.id] ?? 0) > 0).map((i) => ({ itemId: i.id, quantidade: dividir[i.id], valor: dividir[i.id] * Number(i.precoUnit) })) : [];
  const consumoEscolhido = Math.round(escolhidos.reduce((s, e) => s + e.valor, 0) * 100) / 100;
  const servicoEscolhido = Math.round(consumoEscolhido * pctServico) / 100;
  const mudarParte = (item: Item, q: number) => setDividir((d) => ({ ...(d ?? {}), [item.id]: Math.max(0, Math.min(Number(item.quantidade), q)) }));
  return (
    <Janela titulo={`${NOME_TIPO[c.tipo] ?? c.tipo} ${c.identificacao}`} aoFechar={aoFechar} largo>
      {c.status === 'FECHANDO' && <div className="rounded-[10px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">A conta está no caixa. Para lançar mais, reabra.</div>}
      <div className="space-y-1.5 max-h-[42vh] overflow-y-auto">
        {ativos.length === 0 && <p className="text-[13px] text-white/40">Nenhum pedido ainda.</p>}
        {ativos.map((i) => (
          <div key={i.id} className="flex items-start gap-3 rounded-[12px] bg-[#121221] border border-white/[0.05] px-3 py-2">
            <div className="flex-1 min-w-0">
              <div className="text-[13.5px] text-white"><b>{Number(i.quantidade)}×</b> {i.nome}</div>
              {(i.escolhas?.length || i.observacao) && <div className="text-[11.5px] text-white/45">{[...(i.escolhas ?? []).map((e) => e.nome), i.observacao].filter(Boolean).join(' · ')}</div>}
            </div>
            <div className="text-right shrink-0">
              <div className={`text-[13px] ${i.vendaId ? 'text-white/40 line-through' : 'text-white/80'}`}>{formatBRL(Number(i.quantidade) * Number(i.precoUnit))}</div>
              {i.vendaId ? <Badge tone="emerald">pago</Badge> : i.statusCozinha && <Badge tone={COZINHA[i.statusCozinha]?.t ?? 'neutral'}>{COZINHA[i.statusCozinha]?.r ?? i.statusCozinha}</Badge>}
            </div>
            {dividir && !i.vendaId && (
              <div className="flex items-center gap-1 shrink-0" aria-label={`Quantos ${i.nome} esta pessoa paga`}>
                {Number(i.quantidade) > 1 ? (
                  <>
                    <button type="button" className="h-8 w-8 rounded-[8px] border border-white/10 text-white/70" onClick={() => mudarParte(i, (dividir[i.id] ?? 0) - 1)}>−</button>
                    <span className="w-6 text-center text-[14px] text-white font-bold">{dividir[i.id] ?? 0}</span>
                    <button type="button" className="h-8 w-8 rounded-[8px] border border-white/10 text-white/70" onClick={() => mudarParte(i, (dividir[i.id] ?? 0) + 1)}>+</button>
                  </>
                ) : (
                  <input type="checkbox" className="w-5 h-5 accent-[#7C3AED]" checked={(dividir[i.id] ?? 0) > 0} onChange={(e) => mudarParte(i, e.target.checked ? 1 : 0)} aria-label={`Pagar ${i.nome}`} />
                )}
              </div>
            )}
            {c.status === 'ABERTA' && !dividir && !i.vendaId && (
              <div className="flex flex-col gap-1 shrink-0">
                {i.statusCozinha === 'PRONTO' && <button type="button" onClick={() => servir(i)} className="text-[11px] text-emerald-300">servir</button>}
                <button type="button" onClick={() => cancelarItem(i)} className="text-[11px] text-white/35 hover:text-red-300">cancelar</button>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="rounded-[12px] border border-white/[0.06] px-3 py-2 text-[13px] space-y-1">
        <div className="flex justify-between text-white/60"><span>Consumo</span><span>{formatBRL(c.totais.subtotal)}</span></div>
        {c.totais.taxaServico > 0 && <div className="flex justify-between text-white/60"><span>Serviço ({Number(c.taxaServicoPct)}%)</span><span>{formatBRL(c.totais.taxaServico)}</span></div>}
        <div className="flex justify-between text-white font-bold text-[15px]"><span>Total</span><span>{formatBRL(c.totais.total)}</span></div>
        {(c.totais.pago ?? 0) > 0 && (
          <>
            <div className="flex justify-between text-emerald-300/80 text-[12.5px]"><span>Já pago no caixa (consumo)</span><span>{formatBRL(c.totais.pago ?? 0)}</span></div>
            <div className="flex justify-between text-amber-200 font-semibold"><span>Falta pagar</span><span>{formatBRL(c.totais.restante ?? 0)}</span></div>
          </>
        )}
        {c.totais.porPessoa && <div className="flex justify-between text-white/45 text-[12px]"><span>{(c.totais.pago ?? 0) > 0 ? 'Falta por pessoa' : 'Por pessoa'} ({c.pessoas})</span><span>{formatBRL(c.totais.porPessoa)}</span></div>}
      </div>
      {dividir && (
        <div className="rounded-[12px] border border-[#7C3AED]/40 bg-[#7C3AED]/10 px-3 py-2 text-[13px] space-y-1">
          <div className="text-[12px] text-white/60">Marque o que esta pessoa vai pagar. A mesa continua aberta para os outros.</div>
          <div className="flex justify-between text-white/80"><span>Consumo escolhido</span><span>{formatBRL(consumoEscolhido)}</span></div>
          {servicoEscolhido > 0 && <div className="flex justify-between text-white/60"><span>Serviço ({pctServico}%)</span><span>{formatBRL(servicoEscolhido)}</span></div>}
          <div className="flex justify-between text-white font-bold"><span>Esta pessoa paga</span><span>{formatBRL(consumoEscolhido + servicoEscolhido)}</span></div>
        </div>
      )}
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {dividir ? (
          <>
            <button type="button" className={botao2} onClick={() => setDividir(null)}>Voltar</button>
            <button type="button" className={botao} disabled={!escolhidos.length} onClick={() => aoCaixa(c, escolhidos.map(({ itemId, quantidade }) => ({ itemId, quantidade })))}>Cobrar esta parte no caixa</button>
          </>
        ) : c.status === 'ABERTA' ? (
          <>
            {outras.length > 0 && <button type="button" className={botao2} onClick={() => setTrocar((v) => !v)}>Trocar de mesa</button>}
            <button type="button" className={botao2} onClick={() => setLancando(true)}>+ Pedido</button>
            {aPagar.length > 1 || aPagar.some((i) => Number(i.quantidade) > 1) ? <button type="button" className={botao2} onClick={() => setDividir({})}>Dividir por item</button> : null}
            <button type="button" className={botao} disabled={!aPagar.length} onClick={() => aoCaixa(c)}>{(c.totais.pago ?? 0) > 0 ? 'Fechar o restante no caixa' : 'Fechar conta no caixa'}</button>
          </>
        ) : (
          <>
            <button type="button" className={botao2} onClick={reabrir}>Reabrir</button>
            <button type="button" className={botao2} onClick={marcarPaga}>Já foi paga</button>
            <button type="button" className={botao} onClick={() => aoCaixa(c)}>Levar ao caixa de novo</button>
          </>
        )}
      </div>
      {trocar && (
        <div className="flex flex-wrap gap-2 text-[12.5px]">
          <span className="text-white/50">Juntar tudo em:</span>
          {outras.map((o) => <button key={o.id} type="button" className="h-8 px-3 rounded-[10px] border border-white/10 text-white/75" onClick={() => moverTudo(o.id)}>{NOME_TIPO[o.tipo]} {o.identificacao}</button>)}
        </div>
      )}
      {lancando && <LancarPedido comandaId={id} aoFechar={() => setLancando(false)} aoLancar={() => { setLancando(false); carregar(); }} />}
    </Janela>
  );
}

function LancarPedido({ comandaId, aoFechar, aoLancar }: { comandaId: string; aoFechar: () => void; aoLancar: () => void }) {
  const [busca, setBusca] = useState('');
  const [opcoes, setOpcoes] = useState<Array<{ id: string; nome: string; precoVenda: string | number }>>([]);
  const [produto, setProduto] = useState<{ id: string; nome: string; precoVenda: string | number } | null>(null);
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [escolhas, setEscolhas] = useState<Array<{ grupo: string; nome: string }>>([]);
  const [qtd, setQtd] = useState(1);
  const [obs, setObs] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    if (busca.trim().length < 2) { setOpcoes([]); return; }
    const t = setTimeout(() => {
      api.get('/produtos', { params: { search: busca.trim() } }).then(({ data }) => setOpcoes((data?.produtos ?? []).filter((p: any) => p.status !== 'INATIVO').slice(0, 10))).catch(() => setOpcoes([]));
    }, 250);
    return () => clearTimeout(t);
  }, [busca]);
  useEffect(() => {
    if (!produto) return;
    setEscolhas([]);
    api.get<Grupo[]>(`/produtos/${produto.id}/opcoes-preparo`).then(({ data }) => setGrupos(data ?? [])).catch(() => setGrupos([]));
  }, [produto]);
  const alternar = (g: Grupo, nome: string) => setEscolhas((atual) => {
    const tem = atual.some((e) => e.grupo === g.grupo && e.nome === nome);
    if (tem) return atual.filter((e) => !(e.grupo === g.grupo && e.nome === nome));
    const doGrupo = atual.filter((e) => e.grupo === g.grupo);
    const base = g.maximo === 1 ? atual.filter((e) => e.grupo !== g.grupo) : doGrupo.length >= g.maximo ? atual : atual;
    if (g.maximo > 1 && doGrupo.length >= g.maximo) return atual;
    return [...base, { grupo: g.grupo, nome }];
  });
  async function lancar() {
    setErro(null);
    try { await api.post(`/comandas/${comandaId}/itens`, { produtoId: produto!.id, quantidade: qtd, escolhas, observacao: obs || null }); aoLancar(); }
    catch (e: any) { setErro(e?.message || 'Não foi possível lançar.'); }
  }
  return (
    <Janela titulo={produto ? produto.nome : 'Novo pedido'} aoFechar={aoFechar}>
      {!produto ? (
        <>
          <input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar no cardápio" className={`${campo} w-full`} />
          <div className="space-y-1 max-h-[50vh] overflow-y-auto">
            {opcoes.map((o) => <button key={o.id} type="button" onClick={() => setProduto(o)} className="flex w-full justify-between rounded-[10px] border border-white/[0.06] bg-[#121221] px-3 py-2.5 text-[13.5px] text-white"><span>{o.nome}</span><span className="text-white/50">{formatBRL(Number(o.precoVenda))}</span></button>)}
          </div>
        </>
      ) : (
        <>
          {grupos.map((g) => (
            <div key={g.grupo}>
              <div className="text-[12px] text-white/55 mb-1">{g.grupo}{g.obrigatorio ? ' *' : ''}{g.maximo > 1 ? ` (até ${g.maximo})` : ''}</div>
              <div className="flex flex-wrap gap-1.5">
                {g.opcoes.map((o) => {
                  const ativo = escolhas.some((e) => e.grupo === g.grupo && e.nome === o.nome);
                  return <button key={o.nome} type="button" onClick={() => alternar(g, o.nome)} className={`h-9 px-3 rounded-[10px] border text-[12.5px] ${ativo ? 'border-[#7C3AED] bg-[#7C3AED]/20 text-white' : 'border-white/10 text-white/65'}`}>{o.nome}{o.produtoId ? ' (+)' : ''}</button>;
                })}
              </div>
            </div>
          ))}
          <input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observação (ex.: sem cebola)" maxLength={140} className={`${campo} w-full`} />
          <div className="flex items-center gap-2">
            <button type="button" className={botao2} onClick={() => setQtd((q) => Math.max(1, q - 1))}>−</button>
            <span className="w-10 text-center text-[16px] text-white font-bold">{qtd}</span>
            <button type="button" className={botao2} onClick={() => setQtd((q) => q + 1)}>+</button>
          </div>
        </>
      )}
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
      <div className="flex justify-end gap-2">
        {produto && <button type="button" className={botao2} onClick={() => setProduto(null)}>Voltar</button>}
        <button type="button" className={botao} disabled={!produto} onClick={lancar}>Lançar</button>
      </div>
    </Janela>
  );
}

function Cardapio() {
  const [linhas, setLinhas] = useState<any[] | null>(null);
  const [editar, setEditar] = useState<{ id: string; nome: string } | null>(null);
  const [busca, setBusca] = useState('');
  const [opcoes, setOpcoes] = useState<Array<{ id: string; nome: string }>>([]);
  const [versao, setVersao] = useState(0);
  useEffect(() => { api.get('/cardapio/margens').then(({ data }) => setLinhas(data)).catch(() => setLinhas([])); }, [versao]);
  // Cardápio por foto (plano da IA, Fase 6): o botão só aparece com a chave ligada, a IA configurada e no plano.
  const permissoes = usePermissoes();
  const podeCriar = permissoes !== undefined && pode(permissoes, 'produtos:criar');
  const [fotosMaximas, setFotosMaximas] = useState(0);
  const [porFoto, setPorFoto] = useState(false);
  const [salvo, setSalvo] = useState<string[]>([]);
  // Receita por foto (Fase 7): chave própria.
  const receitasMaximas = useReceitaFoto(permissoes !== undefined && pode(permissoes, 'produtos:editar'));
  const [receitaAberta, setReceitaAberta] = useState(false);
  const [fichaSalva, setFichaSalva] = useState('');
  useEffect(() => {
    if (!podeCriar) return;
    let vivo = true;
    api.get<{ ligada: boolean; configurada: boolean; fotosMaximas: number }>('/cardapio/foto/situacao')
      .then(({ data }) => { if (vivo) setFotosMaximas(data.ligada && data.configurada ? data.fotosMaximas : 0); })
      .catch(falhaIgnorada('cardapio-foto-situacao'));
    return () => { vivo = false; };
  }, [podeCriar]);
  useEffect(() => {
    if (busca.trim().length < 2) { setOpcoes([]); return; }
    const t = setTimeout(() => { api.get('/produtos', { params: { search: busca.trim() } }).then(({ data }) => setOpcoes((data?.produtos ?? []).slice(0, 8))).catch(() => setOpcoes([])); }, 250);
    return () => clearTimeout(t);
  }, [busca]);
  if (receitaAberta) return <ReceitaFoto fotosMaximas={receitasMaximas} podeCriar={podeCriar} aoFechar={() => setReceitaAberta(false)} aoConcluir={(r) => { setReceitaAberta(false); setSalvo(resumoDaReceita(r)); setFichaSalva(r.produtoId); setVersao((v) => v + 1); }} />;
  if (porFoto) return <CardapioFoto fotosMaximas={fotosMaximas} podeMudarPreco={pode(permissoes, 'produtos:editar')} aoFechar={() => setPorFoto(false)} aoConcluir={(frases) => { setPorFoto(false); setSalvo(frases); }} />;
  return (
    <div className="space-y-4">
    {(fotosMaximas > 0 || receitasMaximas > 0) && (
      <div className="flex flex-wrap items-center gap-3">
        {fotosMaximas > 0 && <button type="button" className={botao} onClick={() => { setSalvo([]); setFichaSalva(''); setPorFoto(true); }}>Cardápio por foto</button>}
        {receitasMaximas > 0 && <button type="button" className={botao} onClick={() => { setSalvo([]); setFichaSalva(''); setReceitaAberta(true); }}>Receita por foto</button>}
        {salvo.length > 0 && <p role="status" className="flex flex-wrap gap-x-1.5 text-[13px] text-emerald-300">{salvo.map((f) => <span key={f}>{f}</span>)}<Link href={fichaSalva ? `/produtos/${fichaSalva}` : '/produtos'} className="underline">Ver em Produtos</Link></p>}
      </div>
    )}
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-4">
      <Panel>
        <SectionTitle kicker="Ficha técnica">Custo e margem de cada prato</SectionTitle>
        {!linhas ? <div className="mt-4 h-24 animate-pulse" /> : linhas.length === 0 ? (
          <EmptyState className="mt-4" title="Nenhum prato com ficha técnica" description="Monte a ficha técnica em Produtos para ver o custo e a margem aqui." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3">Prato</th><th className="py-2 pr-3 text-right">Custo</th><th className="py-2 pr-3 text-right">Preço</th><th className="py-2 pr-3 text-right">Margem</th><th className="py-2 pr-3 text-right">CMV</th></tr></thead>
              <tbody>
                {linhas.map((l) => (
                  <tr key={l.produtoId} className="border-t border-white/[0.05] text-white/75">
                    <td className="py-2.5 pr-3 text-white">{l.nome}</td><td className="py-2.5 pr-3 text-right">{formatBRL(l.custo)}</td><td className="py-2.5 pr-3 text-right">{formatBRL(l.preco)}</td>
                    <td className="py-2.5 pr-3 text-right">{formatBRL(l.margem)}</td>
                    <td className={`py-2.5 pr-3 text-right font-semibold ${l.cmvPct != null && l.cmvPct > 35 ? 'text-red-300' : 'text-emerald-300'}`}>{l.cmvPct == null ? '—' : `${l.cmvPct}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[11px] text-white/35">CMV = custo dos ingredientes ÷ preço. Acima de 35% fica em vermelho (referência comum em restaurantes).</p>
          </div>
        )}
      </Panel>
      <Panel>
        <SectionTitle kicker="Preparo">Escolhas e adicionais</SectionTitle>
        <p className="mt-2 text-[12px] text-white/45">Ponto da carne, tamanho, "+ bacon"… Adicional que é cobrado aponta para um produto (o preço e o estoque vêm dele).</p>
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar prato" className={`${campo} mt-3 w-full`} />
        <div className="mt-2 space-y-1">{opcoes.map((o) => <button key={o.id} type="button" className="block w-full text-left rounded-[10px] border border-white/[0.06] bg-[#121221] px-3 py-2 text-[13px] text-white/80" onClick={() => setEditar(o)}>{o.nome}</button>)}</div>
      </Panel>
      {editar && <EditorOpcoes produto={editar} aoFechar={() => setEditar(null)} />}
    </div>
    </div>
  );
}

function EditorOpcoes({ produto, aoFechar }: { produto: { id: string; nome: string }; aoFechar: () => void }) {
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [adicionalBusca, setAdicionalBusca] = useState<{ g: number; o: number; termo: string; lista: Array<{ id: string; nome: string }> } | null>(null);
  useEffect(() => { api.get<Grupo[]>(`/produtos/${produto.id}/opcoes-preparo`).then(({ data }) => setGrupos(data ?? [])).catch(falhaIgnorada('mesas/page')); }, [produto.id]);
  useEffect(() => {
    if (!adicionalBusca || adicionalBusca.termo.trim().length < 2) return;
    const t = setTimeout(() => { api.get('/produtos', { params: { search: adicionalBusca.termo.trim() } }).then(({ data }) => setAdicionalBusca((a) => (a ? { ...a, lista: (data?.produtos ?? []).slice(0, 6) } : a))).catch(falhaIgnorada('mesas/page')); }, 250);
    return () => clearTimeout(t);
  }, [adicionalBusca?.termo]); // eslint-disable-line react-hooks/exhaustive-deps
  const mudar = (fn: (g: Grupo[]) => void) => setGrupos((atual) => { const c = JSON.parse(JSON.stringify(atual)); fn(c); return c; });
  async function salvar() {
    setMsg(null);
    try { const { data } = await api.put<Grupo[]>(`/produtos/${produto.id}/opcoes-preparo`, grupos); setGrupos(data); setMsg('Salvo.'); }
    catch (e: any) { setMsg(e?.message || 'Não foi possível salvar.'); }
  }
  const nomes = useMemo(() => new Map<string, string>(), []);
  return (
    <Janela titulo={`Escolhas: ${produto.nome}`} aoFechar={aoFechar} largo>
      <div className="space-y-3 max-h-[55vh] overflow-y-auto">
        {grupos.map((g, gi) => (
          <div key={gi} className="rounded-[12px] border border-white/[0.08] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/70">
              <input value={g.grupo} onChange={(e) => mudar((x) => { x[gi].grupo = e.target.value; })} placeholder="Nome do grupo (ex.: Ponto)" className={`${campo} flex-1`} />
              <label className="flex items-center gap-1"><input type="checkbox" checked={g.obrigatorio} onChange={(e) => mudar((x) => { x[gi].obrigatorio = e.target.checked; })} /> obrigatório</label>
              <label>até <input type="number" min={1} max={20} value={g.maximo} onChange={(e) => mudar((x) => { x[gi].maximo = Number(e.target.value) || 1; })} className={`${campo} w-16`} /></label>
              <button type="button" className="text-white/40 hover:text-red-300" onClick={() => mudar((x) => { x.splice(gi, 1); })}>remover</button>
            </div>
            {g.opcoes.map((o, oi) => (
              <div key={oi} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <input value={o.nome} onChange={(e) => mudar((x) => { x[gi].opcoes[oi].nome = e.target.value; })} placeholder="Opção" className={`${campo} flex-1`} />
                <button type="button" className="text-[12px] text-[#A78BFA]" onClick={() => setAdicionalBusca({ g: gi, o: oi, termo: '', lista: [] })}>{o.produtoId ? `cobra: ${nomes.get(o.produtoId) ?? 'produto ligado'}` : 'cobrar como produto'}</button>
                {o.produtoId && <button type="button" className="text-white/35" onClick={() => mudar((x) => { x[gi].opcoes[oi].produtoId = null; })}>sem cobrança</button>}
                <button type="button" className="text-white/35 hover:text-red-300" onClick={() => mudar((x) => { x[gi].opcoes.splice(oi, 1); })}>×</button>
              </div>
            ))}
            <button type="button" className="text-[12px] text-white/55" onClick={() => mudar((x) => { x[gi].opcoes.push({ nome: '', produtoId: null }); })}>+ opção</button>
          </div>
        ))}
        <button type="button" className={botao2} onClick={() => mudar((x) => { x.push({ grupo: '', obrigatorio: false, maximo: 1, opcoes: [{ nome: '', produtoId: null }] }); })}>+ grupo</button>
      </div>
      {adicionalBusca && (
        <div className="rounded-[12px] border border-[#7C3AED]/40 p-3 space-y-2">
          <input autoFocus value={adicionalBusca.termo} onChange={(e) => setAdicionalBusca({ ...adicionalBusca, termo: e.target.value })} placeholder="Produto do adicional (ex.: Adicional bacon)" className={`${campo} w-full`} />
          {adicionalBusca.lista.map((p) => <button key={p.id} type="button" className="block w-full text-left text-[13px] text-white/80 px-2 py-1.5 rounded hover:bg-white/[0.05]" onClick={() => { nomes.set(p.id, p.nome); mudar((x) => { x[adicionalBusca.g].opcoes[adicionalBusca.o].produtoId = p.id; }); setAdicionalBusca(null); }}>{p.nome}</button>)}
        </div>
      )}
      {msg && <p className="text-[12px] text-emerald-200">{msg}</p>}
      <div className="flex justify-end gap-2"><button type="button" className={botao2} onClick={aoFechar}>Fechar</button><button type="button" className={botao} onClick={salvar}>Salvar</button></div>
    </Janela>
  );
}

function Janela({ titulo, children, aoFechar, largo }: { titulo: string; children: React.ReactNode; aoFechar: () => void; largo?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={titulo}>
      <div className={`w-full ${largo ? 'sm:max-w-xl' : 'sm:max-w-md'} rounded-t-[20px] sm:rounded-[18px] bg-[#1A1A2E] border border-white/10 p-5 space-y-3 max-h-[92vh] overflow-y-auto`}>
        <div className="flex items-center justify-between"><div className="text-[17px] font-bold text-white">{titulo}</div><button type="button" onClick={aoFechar} className="text-white/40 hover:text-white text-[20px] leading-none" aria-label="Fechar">×</button></div>
        {children}
      </div>
    </div>
  );
}
