'use client';

/**
 * Fase 7 — operação do restaurante: couvert e consumação mínima por loja, horários especiais
 * (happy hour) e avisos da cozinha (ingredientes em falta, pratos com ficha que não baixam insumos).
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { Aviso, Carregando, SeletorFilial, botao, botao2, campo, msgErro, num, th, tr, useFiliais } from '../base';

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
type Horario = { id: string; nome: string; filialId: string | null; diasSemana: number[]; inicio: string; fim: string; tipo: 'PERCENTUAL' | 'PRECO'; valor: string | number; produtoIds: string[]; categoriaIds: string[]; ativo: boolean };
type Categoria = { id: string; nome: string };

function Dias({ valor, onChange }: { valor: number[]; onChange: (d: number[]) => void }) {
  return (
    <div className="flex gap-1">
      {DIAS.map((d, i) => (
        <button key={d} type="button" onClick={() => onChange(valor.includes(i) ? valor.filter((x) => x !== i) : [...valor, i].sort())}
          className={`h-8 px-2 rounded-[8px] text-[11.5px] border ${valor.includes(i) ? 'bg-[#7C3AED] border-[#7C3AED] text-white' : 'border-white/10 text-white/60'}`} aria-pressed={valor.includes(i)}>{d}</button>
      ))}
    </div>
  );
}

export default function Operacao() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  useEffect(() => { if (!filialId && filiais[0]) setFilialId(filiais[0].id); }, [filiais, filialId]);
  return (
    <div className="space-y-4">
      <Panel><div className="flex items-center gap-2"><span className="text-[12.5px] text-white/60">Loja</span><SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} /></div></Panel>
      {filialId && <CouvertConsumacao filialId={filialId} />}
      <Horarios filiais={filiais} />
      {filialId && <AvisosCozinha filialId={filialId} />}
    </div>
  );
}

function CouvertConsumacao({ filialId }: { filialId: string }) {
  const [f, setF] = useState<{ couvertValor: string; couvertDias: number[]; couvertInicio: string; couvertFim: string; consumacaoMinima: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => {
    setF(null);
    api.get('/restaurante/operacao', { params: { filialId } }).then(({ data }) => setF({
      couvertValor: String(Number(data.couvertValor ?? 0)).replace('.', ','), couvertDias: data.couvertDias ?? [], couvertInicio: data.couvertInicio ?? '', couvertFim: data.couvertFim ?? '',
      consumacaoMinima: String(Number(data.consumacaoMinima ?? 0)).replace('.', ','),
    })).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.')));
  }, [filialId]);
  if (!f) return <Panel><Carregando /><Aviso erro={erro} /></Panel>;
  const salvar = async () => {
    setErro(null); setOk(null);
    try {
      await api.put('/restaurante/operacao', { filialId, couvertValor: num(f.couvertValor) || 0, couvertDias: f.couvertDias, couvertInicio: f.couvertInicio || null, couvertFim: f.couvertFim || null, consumacaoMinima: num(f.consumacaoMinima) || 0 });
      setOk('Salvo. Vale para as próximas contas fechadas nesta loja.');
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Couvert e consumação mínima">Cobrança automática na conta</SectionTitle>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-[12.5px] text-white/70">Couvert por pessoa (R$)<input className={`${campo} w-28`} value={f.couvertValor} onChange={(e) => setF({ ...f, couvertValor: e.target.value })} aria-label="Couvert por pessoa" /></label>
          <Dias valor={f.couvertDias} onChange={(d) => setF({ ...f, couvertDias: d })} />
          <div className="flex items-center gap-2 text-[12.5px] text-white/70">Das <input type="time" className={campo} value={f.couvertInicio} onChange={(e) => setF({ ...f, couvertInicio: e.target.value })} aria-label="Início do couvert" /> às <input type="time" className={campo} value={f.couvertFim} onChange={(e) => setF({ ...f, couvertFim: e.target.value })} aria-label="Fim do couvert" /></div>
          <p className="text-[11.5px] text-white/40">Sem dias marcados = todos os dias. Sem horário = o dia todo. Couvert zero desliga.</p>
        </div>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-[12.5px] text-white/70">Consumação mínima por pessoa (R$)<input className={`${campo} w-28`} value={f.consumacaoMinima} onChange={(e) => setF({ ...f, consumacaoMinima: e.target.value })} aria-label="Consumação mínima" /></label>
          <p className="text-[11.5px] text-white/40">Se a mesa consumir menos, a diferença entra na conta ao fechar. Zero desliga.</p>
        </div>
      </div>
      <div className="flex items-center gap-3 mt-3"><button className={botao} onClick={salvar}>Salvar</button><Aviso erro={erro} ok={ok} /></div>
    </Panel>
  );
}

const VAZIO = { id: '', nome: '', filialId: '', diasSemana: [] as number[], inicio: '17:00', fim: '20:00', tipo: 'PERCENTUAL' as 'PERCENTUAL' | 'PRECO', valor: '', categoriaIds: [] as string[], ativo: true };

function Horarios({ filiais }: { filiais: Array<{ id: string; nome: string }> }) {
  const [lista, setLista] = useState<Horario[] | null>(null);
  const [cats, setCats] = useState<Categoria[]>([]);
  const [f, setF] = useState(VAZIO);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Horario[]>('/restaurante/horarios-especiais').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(() => { carregar(); api.get('/categorias').then(({ data }) => setCats(Array.isArray(data) ? data : data?.categorias ?? [])).catch(() => setCats([])); }, [carregar]);
  const salvar = async (h = f) => {
    setErro(null); setOk(null);
    const corpo = { nome: h.nome, filialId: h.filialId || null, diasSemana: h.diasSemana, inicio: h.inicio, fim: h.fim, tipo: h.tipo, valor: typeof h.valor === 'string' ? num(h.valor) : h.valor, categoriaIds: h.categoriaIds, produtoIds: [], ativo: h.ativo };
    try {
      if (h.id) await api.put(`/restaurante/horarios-especiais/${h.id}`, corpo); else await api.post('/restaurante/horarios-especiais', corpo);
      setOk('Horário especial salvo.'); setF(VAZIO); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Horários especiais">Happy hour e preços por horário</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <input className={campo} value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Nome (ex.: Happy hour)" aria-label="Nome" />
        <SeletorFilial value={f.filialId} onChange={(v) => setF({ ...f, filialId: v })} filiais={filiais} todas />
        <Dias valor={f.diasSemana} onChange={(d) => setF({ ...f, diasSemana: d })} />
        <input type="time" className={campo} value={f.inicio} onChange={(e) => setF({ ...f, inicio: e.target.value })} aria-label="Início" />
        <input type="time" className={campo} value={f.fim} onChange={(e) => setF({ ...f, fim: e.target.value })} aria-label="Fim" />
        <select className={campo} value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as 'PERCENTUAL' | 'PRECO' })} aria-label="Tipo"><option value="PERCENTUAL">% de desconto</option><option value="PRECO">Preço fixo (R$)</option></select>
        <input className={`${campo} w-24`} value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder={f.tipo === 'PERCENTUAL' ? '%' : 'R$'} aria-label="Valor" />
        <select className={campo} value="" onChange={(e) => e.target.value && !f.categoriaIds.includes(e.target.value) && setF({ ...f, categoriaIds: [...f.categoriaIds, e.target.value] })} aria-label="Grupo de produtos">
          <option value="">+ Grupo de produtos</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
        <button className={botao} onClick={() => salvar()}>{f.id ? 'Salvar alteração' : 'Criar'}</button>
        {f.id && <button className={botao2} onClick={() => setF(VAZIO)}>Novo</button>}
      </div>
      {f.categoriaIds.length > 0 && <div className="flex flex-wrap gap-1 mt-2">{f.categoriaIds.map((id) => <button key={id} onClick={() => setF({ ...f, categoriaIds: f.categoriaIds.filter((x) => x !== id) })}><Badge tone="accent">{cats.find((c) => c.id === id)?.nome ?? id} ✕</Badge></button>)}</div>}
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhum horário especial" description="Ex.: chope 30% mais barato de seg a sex, 17h às 20h." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Nome</th><th className={th}>Loja</th><th className={th}>Dias</th><th className={th}>Horário</th><th className={th}>Regra</th><th className={th}>Grupos</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((h) => (
            <tr key={h.id} className={tr}>
              <td className="py-2 pr-3">{h.nome}</td><td className="pr-3">{filiais.find((x) => x.id === h.filialId)?.nome ?? 'Todas'}</td>
              <td className="pr-3">{h.diasSemana.length ? h.diasSemana.map((d) => DIAS[d]).join(', ') : 'Todos'}</td><td className="pr-3">{h.inicio}–{h.fim}</td>
              <td className="pr-3">{h.tipo === 'PERCENTUAL' ? `${Number(h.valor)}% off` : formatBRL(Number(h.valor))}</td>
              <td className="pr-3">{h.categoriaIds.length ? h.categoriaIds.map((id) => cats.find((c) => c.id === id)?.nome ?? '—').join(', ') : h.produtoIds.length ? `${h.produtoIds.length} produto(s)` : '—'}</td>
              <td className="pr-3"><Badge tone={h.ativo ? 'emerald' : 'neutral'}>{h.ativo ? 'Ativo' : 'Pausado'}</Badge></td>
              <td className="whitespace-nowrap">
                <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => setF({ id: h.id, nome: h.nome, filialId: h.filialId ?? '', diasSemana: h.diasSemana, inicio: h.inicio, fim: h.fim, tipo: h.tipo, valor: String(Number(h.valor)).replace('.', ','), categoriaIds: h.categoriaIds, ativo: h.ativo })}>Editar</button>
                <button className="text-white/50 hover:text-white" onClick={() => salvar({ id: h.id, nome: h.nome, filialId: h.filialId ?? '', diasSemana: h.diasSemana, inicio: h.inicio, fim: h.fim, tipo: h.tipo, valor: String(Number(h.valor)).replace('.', ','), categoriaIds: h.categoriaIds, ativo: !h.ativo })}>{h.ativo ? 'Pausar' : 'Ativar'}</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

function AvisosCozinha({ filialId }: { filialId: string }) {
  const [faltas, setFaltas] = useState<Array<{ produtoId: string; nome: string; unidade: string; precisa: number; tem: number; falta: number }> | null>(null);
  const [fichas, setFichas] = useState<Array<{ id: string; nome: string; ingredientes: number }> | null>(null);
  useEffect(() => {
    api.get('/cozinha/faltas', { params: { filialId } }).then(({ data }) => setFaltas(data)).catch(() => setFaltas([]));
    api.get('/cozinha/fichas-sem-baixa').then(({ data }) => setFichas(data)).catch(() => setFichas([]));
  }, [filialId]);
  return (
    <Panel>
      <SectionTitle kicker="Avisos da cozinha">Ingredientes e fichas técnicas</SectionTitle>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <p className="text-[12.5px] font-semibold text-white mb-2">Ingredientes que não dão para os pedidos abertos</p>
          {faltas === null ? <Carregando /> : faltas.length === 0 ? <p className="text-[12px] text-white/45">Nada faltando para as mesas abertas.</p> : (
            <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Ingrediente</th><th className={th}>Precisa</th><th className={th}>Tem</th><th className={th}>Falta</th></tr></thead>
              <tbody>{faltas.map((x) => <tr key={x.produtoId} className={tr}><td className="py-2 pr-3">{x.nome}</td><td className="pr-3">{x.precisa} {x.unidade}</td><td className="pr-3">{x.tem}</td><td className="pr-3 text-red-300">{x.falta}</td></tr>)}</tbody></table>
          )}
        </div>
        <div>
          <p className="text-[12.5px] font-semibold text-white mb-2">Pratos com ficha técnica que não baixam ingredientes</p>
          {fichas === null ? <Carregando /> : fichas.length === 0 ? <p className="text-[12px] text-white/45">Todos os pratos com ficha baixam os ingredientes na venda.</p> : (
            <>
              <p className="text-[11.5px] text-white/40 mb-1">Mude o tipo do produto para KIT para a venda baixar cada ingrediente.</p>
              <ul className="text-[12.5px] text-white/75 space-y-1">{fichas.map((x) => <li key={x.id}>{x.nome} <span className="text-white/40">· {x.ingredientes} ingrediente(s)</span></li>)}</ul>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
