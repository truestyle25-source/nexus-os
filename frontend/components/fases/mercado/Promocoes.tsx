'use client';

/**
 * Fase 3 — promoções do mercado (leve X pague Y, atacado, % por grupo/marca, preço de oferta),
 * com agenda por dia/horário e por loja. O desconto é calculado só no servidor (POST /vendas);
 * aqui o gestor cria, acompanha, encerra e imprime as etiquetas de oferta.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { Aviso, BuscaProduto, Carregando, botao, botao2, campo, hoje, msgErro, num, th, tr, useFiliais } from '../base';

type Regra = {
  id: string; nome: string; tipo: string; alvo: string; alvoIds: string[]; leve: number | null; pague: number | null; quantidadeMinima: string | number | null; percentual: string | number | null; preco: string | number | null;
  prioridade: number; acumula: boolean; inicio: string; fim: string; todasFiliais: boolean; filialIds: string[]; diasSemana: number[]; horaInicio: string | null; horaFim: string | null;
  status: string; origem: string; descricao: string; vigente: boolean;
};
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const TIPOS: Record<string, string> = { LEVE_PAGUE: 'Leve X pague Y', ATACADO: 'Atacado (a partir de X un.)', PERCENTUAL: '% de desconto', PRECO_FIXO: 'Preço de oferta' };
const ALVOS: Record<string, string> = { PRODUTO: 'Produtos', CATEGORIA: 'Grupo', MARCA: 'Marca', TODOS: 'Loja toda' };

const novo = () => ({
  id: '', nome: '', tipo: 'LEVE_PAGUE', alvo: 'PRODUTO', alvos: [] as Array<{ id: string; nome: string }>, leve: '3', pague: '2', quantidadeMinima: '', percentual: '', preco: '',
  inicio: hoje(), fim: '', todasFiliais: true, filialIds: [] as string[], diasSemana: [] as number[], horaInicio: '', horaFim: '', acumula: false, prioridade: '0',
});

export default function Promocoes({ filialId }: { filialId: string }) {
  const filiais = useFiliais();
  const [lista, setLista] = useState<Regra[] | null>(null);
  const [status, setStatus] = useState<'ATIVA' | 'ENCERRADA'>('ATIVA');
  const [f, setF] = useState(novo());
  const [aberto, setAberto] = useState(false);
  const [cats, setCats] = useState<Array<{ id: string; nome: string }>>([]);
  const [marca, setMarca] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [etiquetas, setEtiquetas] = useState<Array<{ produtoId: string; nome: string; de: number; por: number | null; chamada: string; validaAte: string; unidade: string }> | null>(null);

  const carregar = useCallback(() => { api.get<Regra[]>('/mercado/promocoes', { params: { status } }).then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, [status]);
  useEffect(carregar, [carregar]);
  useEffect(() => { api.get('/categorias').then(({ data }) => setCats(Array.isArray(data) ? data : data?.categorias ?? [])).catch(() => setCats([])); }, []);

  const salvar = async () => {
    setErro(null); setOk(null);
    if (!f.fim) { setErro('Informe até quando vale a promoção.'); return; }
    const corpo = {
      nome: f.nome, tipo: f.tipo, alvo: f.alvo, alvoIds: f.alvo === 'TODOS' ? [] : f.alvos.map((a) => a.id),
      leve: f.tipo === 'LEVE_PAGUE' ? Number(f.leve) : null, pague: f.tipo === 'LEVE_PAGUE' ? Number(f.pague) : null,
      quantidadeMinima: f.tipo === 'ATACADO' ? num(f.quantidadeMinima) : null,
      percentual: ['PERCENTUAL', 'ATACADO'].includes(f.tipo) && f.percentual ? num(f.percentual) : null,
      preco: ['PRECO_FIXO', 'ATACADO'].includes(f.tipo) && f.preco ? num(f.preco) : null,
      inicio: new Date(`${f.inicio}T00:00:00-03:00`).toISOString(), fim: new Date(`${f.fim}T23:59:59-03:00`).toISOString(),
      todasFiliais: f.todasFiliais, filialIds: f.todasFiliais ? [] : f.filialIds, diasSemana: f.diasSemana,
      horaInicio: f.horaInicio || null, horaFim: f.horaFim || null, acumula: f.acumula, prioridade: Number(f.prioridade) || 0,
    };
    try {
      if (f.id) await api.put(`/mercado/promocoes/${f.id}`, corpo); else await api.post('/mercado/promocoes', corpo);
      setOk('Promoção salva. O PDV já aplica no próximo item.'); setF(novo()); setAberto(false); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  const encerrar = async (r: Regra) => {
    if (!window.confirm(`Encerrar agora a promoção "${r.nome}"?`)) return;
    try { await api.post(`/mercado/promocoes/${r.id}/encerrar`); setOk('Promoção encerrada.'); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível encerrar.')); }
  };
  const rebaixa = async () => {
    setErro(null); setOk(null);
    try { const { data } = await api.post('/mercado/rebaixa-validade'); setOk(`Rebaixa por validade: ${data?.criadas ?? 0} promoção(ões) criada(s).`); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível rodar a rebaixa.')); }
  };
  const verEtiquetas = async () => {
    if (!filialId) { setErro('Escolha a loja no topo para imprimir as etiquetas.'); return; }
    try { const { data } = await api.get('/mercado/etiquetas-oferta', { params: { filialId } }); setEtiquetas(data.itens ?? []); } catch (e) { setErro(msgErro(e, 'Não foi possível montar as etiquetas.')); }
  };
  const editar = (r: Regra) => {
    setAberto(true);
    setF({
      id: r.id, nome: r.nome, tipo: r.tipo, alvo: r.alvo, alvos: r.alvoIds.map((id) => ({ id, nome: r.alvo === 'CATEGORIA' ? cats.find((c) => c.id === id)?.nome ?? id : id })),
      leve: String(r.leve ?? ''), pague: String(r.pague ?? ''), quantidadeMinima: r.quantidadeMinima != null ? String(Number(r.quantidadeMinima)) : '', percentual: r.percentual != null ? String(Number(r.percentual)) : '', preco: r.preco != null ? String(Number(r.preco)).replace('.', ',') : '',
      inicio: r.inicio.slice(0, 10), fim: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(r.fim)), todasFiliais: r.todasFiliais, filialIds: r.filialIds, diasSemana: r.diasSemana,
      horaInicio: r.horaInicio ?? '', horaFim: r.horaFim ?? '', acumula: r.acumula, prioridade: String(r.prioridade),
    });
  };

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <button className={botao} onClick={() => { setF(novo()); setAberto((v) => !v); }}>{aberto ? 'Fechar' : 'Nova promoção'}</button>
          <select className={campo} value={status} onChange={(e) => setStatus(e.target.value as 'ATIVA' | 'ENCERRADA')} aria-label="Situação"><option value="ATIVA">Ativas e agendadas</option><option value="ENCERRADA">Encerradas</option></select>
          <button className={botao2} onClick={verEtiquetas}>Etiquetas de oferta</button>
          <button className={botao2} onClick={rebaixa} title="Cria desconto para lotes perto do vencimento, conforme o parâmetro da empresa">Rodar rebaixa por validade</button>
        </div>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      </Panel>

      {aberto && (
        <Panel>
          <SectionTitle kicker={f.id ? 'Editar promoção' : 'Nova promoção'}>{TIPOS[f.tipo]}</SectionTitle>
          <div className="flex flex-wrap items-center gap-2">
            <input className={`${campo} w-64`} value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Nome (ex.: Leve 3 pague 2 Coca)" aria-label="Nome" />
            <select className={campo} value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value, alvo: e.target.value === 'PRECO_FIXO' ? 'PRODUTO' : f.alvo })} aria-label="Tipo">{Object.entries(TIPOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            {f.tipo === 'LEVE_PAGUE' && <><span className="text-[12.5px] text-white/60">Leve</span><input className={`${campo} w-16`} value={f.leve} onChange={(e) => setF({ ...f, leve: e.target.value.replace(/\D/g, '') })} aria-label="Leve" /><span className="text-[12.5px] text-white/60">pague</span><input className={`${campo} w-16`} value={f.pague} onChange={(e) => setF({ ...f, pague: e.target.value.replace(/\D/g, '') })} aria-label="Pague" /></>}
            {f.tipo === 'ATACADO' && <><span className="text-[12.5px] text-white/60">A partir de</span><input className={`${campo} w-20`} value={f.quantidadeMinima} onChange={(e) => setF({ ...f, quantidadeMinima: e.target.value })} aria-label="Quantidade mínima" /><span className="text-[12.5px] text-white/60">un.:</span></>}
            {['PERCENTUAL', 'ATACADO'].includes(f.tipo) && <input className={`${campo} w-20`} value={f.percentual} onChange={(e) => setF({ ...f, percentual: e.target.value })} placeholder="% off" aria-label="Percentual" />}
            {['PRECO_FIXO', 'ATACADO'].includes(f.tipo) && <input className={`${campo} w-24`} value={f.preco} onChange={(e) => setF({ ...f, preco: e.target.value })} placeholder="Preço R$" aria-label="Preço" />}
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <select className={campo} value={f.alvo} onChange={(e) => setF({ ...f, alvo: e.target.value, alvos: [] })} aria-label="Vale para" disabled={f.tipo === 'PRECO_FIXO'}>{Object.entries(ALVOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            {f.alvo === 'PRODUTO' && <div className="w-80"><BuscaProduto onEscolher={(p) => !f.alvos.some((a) => a.id === p.id) && setF({ ...f, alvos: [...f.alvos, { id: p.id, nome: p.nome }] })} /></div>}
            {f.alvo === 'CATEGORIA' && <select className={campo} value="" onChange={(e) => { const c = cats.find((x) => x.id === e.target.value); if (c && !f.alvos.some((a) => a.id === c.id)) setF({ ...f, alvos: [...f.alvos, c] }); }} aria-label="Grupo"><option value="">+ Grupo</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>}
            {f.alvo === 'MARCA' && <><input className={campo} value={marca} onChange={(e) => setMarca(e.target.value)} placeholder="Marca (como no cadastro)" aria-label="Marca" /><button className={botao2} onClick={() => { if (marca.trim()) { setF({ ...f, alvos: [...f.alvos, { id: marca.trim(), nome: marca.trim() }] }); setMarca(''); } }}>Incluir</button></>}
          </div>
          {f.alvos.length > 0 && <div className="flex flex-wrap gap-1 mt-2">{f.alvos.map((a) => <button key={a.id} onClick={() => setF({ ...f, alvos: f.alvos.filter((x) => x.id !== a.id) })}><Badge tone="accent">{a.nome} ✕</Badge></button>)}</div>}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <span className="text-[12.5px] text-white/60">De</span><input type="date" className={campo} value={f.inicio} onChange={(e) => setF({ ...f, inicio: e.target.value })} aria-label="Início" />
            <span className="text-[12.5px] text-white/60">até</span><input type="date" className={campo} value={f.fim} onChange={(e) => setF({ ...f, fim: e.target.value })} aria-label="Fim" />
            <div className="flex gap-1">{DIAS.map((d, i) => <button key={d} type="button" onClick={() => setF({ ...f, diasSemana: f.diasSemana.includes(i) ? f.diasSemana.filter((x) => x !== i) : [...f.diasSemana, i].sort() })} className={`h-8 px-2 rounded-[8px] text-[11.5px] border ${f.diasSemana.includes(i) ? 'bg-[#7C3AED] border-[#7C3AED] text-white' : 'border-white/10 text-white/60'}`} aria-pressed={f.diasSemana.includes(i)}>{d}</button>)}</div>
            <input type="time" className={campo} value={f.horaInicio} onChange={(e) => setF({ ...f, horaInicio: e.target.value })} aria-label="Hora início" />
            <input type="time" className={campo} value={f.horaFim} onChange={(e) => setF({ ...f, horaFim: e.target.value })} aria-label="Hora fim" />
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-3">
            <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={f.todasFiliais} onChange={(e) => setF({ ...f, todasFiliais: e.target.checked })} /> Todas as lojas</label>
            {!f.todasFiliais && filiais.map((x) => <label key={x.id} className="flex items-center gap-1 text-[12px] text-white/60"><input type="checkbox" checked={f.filialIds.includes(x.id)} onChange={(e) => setF({ ...f, filialIds: e.target.checked ? [...f.filialIds, x.id] : f.filialIds.filter((y) => y !== x.id) })} /> {x.nome}</label>)}
            <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={f.acumula} onChange={(e) => setF({ ...f, acumula: e.target.checked })} /> Acumula com outras</label>
            <label className="flex items-center gap-2 text-[12px] text-white/60">Prioridade<input className={`${campo} w-16`} value={f.prioridade} onChange={(e) => setF({ ...f, prioridade: e.target.value.replace(/\D/g, '') })} aria-label="Prioridade" /></label>
            <button className={`${botao} ml-auto`} onClick={salvar}>Salvar promoção</button>
          </div>
          <p className="text-[11.5px] text-white/40 mt-2">Sem dias marcados = todos os dias. Sem horário = o dia todo.</p>
        </Panel>
      )}

      {etiquetas && (
        <Panel>
          <SectionTitle kicker="Etiquetas de oferta" right={<div className="flex gap-2"><button className={botao} onClick={() => window.print()}>Imprimir</button><button className={botao2} onClick={() => setEtiquetas(null)}>Fechar</button></div>}>{etiquetas.length} etiqueta(s)</SectionTitle>
          {etiquetas.length === 0 ? <EmptyState title="Nenhuma oferta vigente nesta loja" description="As etiquetas saem das promoções por produto que valem agora." /> : (
            <div className="grid gap-2 grid-cols-2 md:grid-cols-4">
              {etiquetas.map((e) => (
                <div key={`${e.produtoId}-${e.chamada}`} className="rounded-[10px] border border-amber-400/40 bg-amber-400/[0.06] p-3">
                  <p className="text-[11px] uppercase text-amber-300 font-semibold">Oferta</p>
                  <p className="text-[13px] text-white font-semibold leading-tight">{e.nome}</p>
                  <p className="text-[12px] text-white/70">{e.chamada}</p>
                  {e.por != null && <p className="text-[12px]"><span className="line-through text-white/40 mr-1">{formatBRL(Number(e.de))}</span><b className="text-[16px] text-white">{formatBRL(Number(e.por))}</b></p>}
                  <p className="text-[10.5px] text-white/40">Válido até {formatDate(e.validaAte)}</p>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      <Panel>
        <SectionTitle kicker="Promoções">{lista ? `${lista.length} promoção(ões)` : '…'}</SectionTitle>
        {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhuma promoção" description="Crie leve 3 pague 2, preço de atacado, % por grupo ou marca e preço de oferta com dia e horário." /> : (
          <div className="overflow-x-auto"><table className="w-full text-[12.5px] text-white/75">
            <thead className="text-left text-white/40"><tr><th className={th}>Nome</th><th className={th}>Regra</th><th className={th}>Vale para</th><th className={th}>Período</th><th className={th}>Lojas</th><th className={th}>Situação</th><th /></tr></thead>
            <tbody>{lista.map((r) => (
              <tr key={r.id} className={tr}>
                <td className="py-2 pr-3">{r.nome}{r.origem === 'VALIDADE' && <span className="ml-1"><Badge tone="amber">validade</Badge></span>}</td>
                <td className="pr-3">{r.descricao}</td>
                <td className="pr-3">{ALVOS[r.alvo]}{r.alvo !== 'TODOS' ? ` (${r.alvoIds.length})` : ''}</td>
                <td className="pr-3 whitespace-nowrap">{formatDate(r.inicio)} – {formatDate(r.fim)}{r.diasSemana.length ? ` · ${r.diasSemana.map((d) => DIAS[d]).join(',')}` : ''}{r.horaInicio ? ` · ${r.horaInicio}–${r.horaFim}` : ''}</td>
                <td className="pr-3">{r.todasFiliais ? 'Todas' : r.filialIds.map((id) => filiais.find((x) => x.id === id)?.nome ?? '—').join(', ')}</td>
                <td className="pr-3">{r.status === 'ENCERRADA' ? <Badge tone="neutral">Encerrada</Badge> : r.vigente ? <Badge tone="emerald">Valendo</Badge> : <Badge tone="accent">Agendada</Badge>}</td>
                <td className="whitespace-nowrap">{r.status === 'ATIVA' && <>{r.origem === 'MANUAL' && <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => editar(r)}>Editar</button>}<button className="text-white/50 hover:text-white" onClick={() => encerrar(r)}>Encerrar</button></>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </div>
  );
}
