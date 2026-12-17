'use client';

/**
 * Cardápio público da mesa (QR). Sem login: o cliente vê o cardápio e, se a mesa permitir,
 * manda o pedido — que só vai para a cozinha depois que o garçom confirma.
 */
import { use, useCallback, useEffect, useMemo, useState } from 'react';
import { getApiBaseUrl } from '@/lib/api';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';

type Grupo = { grupo: string; obrigatorio: boolean; maximo: number; opcoes: Array<{ nome: string }> };
type Item = { id: string; nome: string; descricao: string | null; grupo: string; preco: number; precoDe: number | null; foto: string | null; opcoes: Grupo[] };
type Cardapio = { loja: string; filial: string; mesa: string | null; permitePedido: boolean; itens: Item[] };
type Linha = { item: Item; quantidade: number; escolhas: Array<{ grupo: string; nome: string }>; observacao: string };

const SITUACAO: Record<string, string> = { AGUARDANDO: 'Esperando o garçom confirmar…', ACEITO: 'Pedido confirmado! Já foi para a cozinha.', RECUSADO: 'O garçom não pôde aceitar o pedido.' };

async function chamar<T>(caminho: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${getApiBaseUrl()}${caminho}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(corpo?.error ?? corpo?.message ?? 'Não foi possível falar com o restaurante.');
  return corpo as T;
}

export default function CardapioPublico({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [c, setC] = useState<Cardapio | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carrinho, setCarrinho] = useState<Linha[]>([]);
  const [escolhendo, setEscolhendo] = useState<Item | null>(null);
  const [obs, setObs] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [pedido, setPedido] = useState<{ id: string; status: string; motivo?: string | null } | null>(null);

  useEffect(() => { chamar<Cardapio>(`/publico/cardapio/${encodeURIComponent(token)}`).then(setC).catch((e) => setErro(e.message)); }, [token]);
  const acompanhar = useCallback(() => {
    if (!pedido || pedido.status !== 'AGUARDANDO') return;
    chamar<{ id: string; status: string; motivo: string | null }>(`/publico/cardapio/${encodeURIComponent(token)}/pedidos/${pedido.id}`).then(setPedido).catch(falhaIgnorada('cardapio/[token]/page'));
  }, [pedido, token]);
  useEffect(() => { const t = setInterval(acompanhar, 8000); return () => clearInterval(t); }, [acompanhar]);

  const grupos = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of c?.itens ?? []) m.set(i.grupo, [...(m.get(i.grupo) ?? []), i]);
    return [...m.entries()];
  }, [c]);
  const total = carrinho.reduce((s, l) => s + l.item.preco * l.quantidade, 0);

  const enviar = async () => {
    setEnviando(true); setErro(null);
    try {
      const r = await chamar<{ id: string; status: string }>(`/publico/cardapio/${encodeURIComponent(token)}/pedidos`, {
        method: 'POST',
        body: JSON.stringify({ observacao: obs.trim() || null, itens: carrinho.map((l) => ({ produtoId: l.item.id, quantidade: l.quantidade, escolhas: l.escolhas, observacao: l.observacao.trim() || null })) }),
      });
      setPedido({ id: r.id, status: r.status }); setCarrinho([]); setObs('');
    } catch (e: any) { setErro(e.message); } finally { setEnviando(false); }
  };

  if (erro && !c) return <Tela><p className="text-center text-[14px] text-red-300 mt-20">{erro}</p></Tela>;
  if (!c) return <Tela><div className="h-40 mt-10 rounded-[14px] bg-white/[0.04] animate-pulse" /></Tela>;

  return (
    <Tela>
      <header className="pt-6 pb-4">
        <p className="text-[12px] uppercase tracking-wider text-[#A78BFA]">{c.filial || c.loja}</p>
        <h1 className="text-[22px] font-semibold text-white">Cardápio{c.mesa ? ` · Mesa ${c.mesa}` : ''}</h1>
        {!c.permitePedido && <p className="text-[12.5px] text-white/50 mt-1">Para pedir, chame o garçom.</p>}
      </header>

      {pedido && (
        <div role="status" className={`mb-4 rounded-[12px] p-3 text-[13px] ${pedido.status === 'RECUSADO' ? 'bg-red-500/10 text-red-200' : 'bg-emerald-500/10 text-emerald-200'}`}>
          {SITUACAO[pedido.status] ?? pedido.status}{pedido.motivo ? ` (${pedido.motivo})` : ''}
        </div>
      )}

      {grupos.length === 0 && <p className="text-[13px] text-white/50">Cardápio vazio no momento.</p>}
      {grupos.map(([g, itens]) => (
        <section key={g} className="mb-5">
          <h2 className="text-[14px] font-semibold text-white/80 mb-2">{g}</h2>
          <div className="space-y-2">
            {itens.map((i) => (
              <div key={i.id} className="flex gap-3 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {i.foto && <img src={i.foto} alt="" className="w-16 h-16 rounded-[10px] object-cover" />}
                <div className="flex-1 min-w-0">
                  <p className="text-[14px] font-semibold text-white">{i.nome}</p>
                  {i.descricao && <p className="text-[12px] text-white/50 line-clamp-2">{i.descricao}</p>}
                  <p className="text-[13px] text-white mt-1">{i.precoDe != null && <span className="line-through text-white/35 mr-2">{formatBRL(i.precoDe)}</span>}{formatBRL(i.preco)}</p>
                </div>
                {c.permitePedido && <button onClick={() => setEscolhendo(i)} className="self-center h-9 px-3 rounded-[10px] bg-[#7C3AED] text-white text-[13px] font-semibold" aria-label={`Adicionar ${i.nome}`}>+</button>}
              </div>
            ))}
          </div>
        </section>
      ))}

      {escolhendo && <Escolher item={escolhendo} onFechar={() => setEscolhendo(null)} onAdicionar={(l) => { setCarrinho((x) => [...x, l]); setEscolhendo(null); }} />}

      {c.permitePedido && carrinho.length > 0 && (
        <div className="sticky bottom-0 -mx-4 mt-4 border-t border-white/10 bg-[#0B0B14] p-4 space-y-2">
          {carrinho.map((l, k) => (
            <div key={k} className="flex items-center gap-2 text-[13px] text-white/85">
              <span>{l.quantidade}× {l.item.nome}{l.escolhas.length ? <span className="text-white/45"> ({l.escolhas.map((e) => e.nome).join(', ')})</span> : null}</span>
              <button className="ml-auto text-white/40" onClick={() => setCarrinho((x) => x.filter((_, j) => j !== k))} aria-label="Tirar">✕</button>
            </div>
          ))}
          <input value={obs} onChange={(e) => setObs(e.target.value)} maxLength={200} placeholder="Observação para o garçom" className="w-full h-10 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[13px] text-white" />
          {erro && <p role="alert" className="text-[12px] text-red-300">{erro}</p>}
          <button onClick={enviar} disabled={enviando} className="w-full h-11 rounded-[12px] bg-[#7C3AED] text-white text-[14px] font-semibold disabled:opacity-50">{enviando ? 'Enviando…' : `Enviar pedido · ${formatBRL(total)}`}</button>
          <p className="text-[11px] text-white/40 text-center">O garçom confirma antes de ir para a cozinha.</p>
        </div>
      )}
    </Tela>
  );
}

function Escolher({ item, onFechar, onAdicionar }: { item: Item; onFechar: () => void; onAdicionar: (l: Linha) => void }) {
  const [q, setQ] = useState(1);
  const [esc, setEsc] = useState<Array<{ grupo: string; nome: string }>>([]);
  const [obs, setObs] = useState('');
  const falta = item.opcoes.find((g) => g.obrigatorio && !esc.some((e) => e.grupo === g.grupo));
  const marcar = (g: Grupo, nome: string) => {
    const doGrupo = esc.filter((e) => e.grupo === g.grupo);
    if (doGrupo.some((e) => e.nome === nome)) setEsc(esc.filter((e) => !(e.grupo === g.grupo && e.nome === nome)));
    else if (g.maximo <= 1) setEsc([...esc.filter((e) => e.grupo !== g.grupo), { grupo: g.grupo, nome }]);
    else if (doGrupo.length < g.maximo) setEsc([...esc, { grupo: g.grupo, nome }]);
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end" role="dialog" aria-label={item.nome}>
      <div className="w-full max-w-[560px] mx-auto rounded-t-[18px] bg-[#121221] p-4 space-y-3 max-h-[85vh] overflow-y-auto">
        <div className="flex items-center"><p className="text-[16px] font-semibold text-white">{item.nome}</p><button className="ml-auto text-white/50" onClick={onFechar} aria-label="Fechar">✕</button></div>
        {item.opcoes.map((g) => (
          <div key={g.grupo}>
            <p className="text-[12.5px] text-white/70 mb-1">{g.grupo}{g.obrigatorio ? ' · obrigatório' : ''}{g.maximo > 1 ? ` · até ${g.maximo}` : ''}</p>
            <div className="flex flex-wrap gap-2">{g.opcoes.map((o) => {
              const on = esc.some((e) => e.grupo === g.grupo && e.nome === o.nome);
              return <button key={o.nome} onClick={() => marcar(g, o.nome)} className={`h-9 px-3 rounded-[10px] text-[13px] border ${on ? 'bg-[#7C3AED] border-[#7C3AED] text-white' : 'border-white/15 text-white/75'}`} aria-pressed={on}>{o.nome}</button>;
            })}</div>
          </div>
        ))}
        <input value={obs} onChange={(e) => setObs(e.target.value)} maxLength={140} placeholder="Observação (ex.: sem cebola)" className="w-full h-10 rounded-[10px] bg-[#0B0B14] border border-white/10 px-3 text-[13px] text-white" />
        <div className="flex items-center gap-3">
          <button className="h-10 w-10 rounded-[10px] border border-white/15 text-white" onClick={() => setQ(Math.max(1, q - 1))} aria-label="Menos">−</button>
          <span className="text-white text-[15px] w-6 text-center">{q}</span>
          <button className="h-10 w-10 rounded-[10px] border border-white/15 text-white" onClick={() => setQ(Math.min(20, q + 1))} aria-label="Mais">+</button>
          <button disabled={!!falta} onClick={() => onAdicionar({ item, quantidade: q, escolhas: esc, observacao: obs })} className="ml-auto h-11 px-4 rounded-[12px] bg-[#7C3AED] text-white text-[14px] font-semibold disabled:opacity-40">{falta ? `Escolha: ${falta.grupo}` : `Adicionar · ${formatBRL(item.preco * q)}`}</button>
        </div>
      </div>
    </div>
  );
}

function Tela({ children }: { children: React.ReactNode }) {
  return <main className="min-h-screen bg-[#0B0B14] text-white"><div className="max-w-[560px] mx-auto px-4 pb-10">{children}</div></main>;
}
