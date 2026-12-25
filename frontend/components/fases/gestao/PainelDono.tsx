'use client';

/**
 * Fase 8 — painel do dono (Relatórios): o resumo do negócio no período (vendas e margem,
 * lojas, mais vendidos, contas da semana, estoque, perdas, crediário, delivery, alertas)
 * e o envio automático por e-mail/WhatsApp.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, KpiCard, Panel, SectionTitle } from '@/components/ui';
import { formatBRL, formatDateTime } from '@/lib/format';
import { Aviso, Carregando, SeletorFilial, botao, botao2, campo, diasAtras, hoje, msgErro, th, tr, useFiliais } from '../base';

type Painel = {
  vendas: { total: number; quantidade: number; ticketMedio: number; anterior: number; variacaoPct: number | null; margemBruta: number; margemPct: number | null };
  porFilial: Array<{ filialId: string; nome: string; total: number; vendas: number }>;
  topProdutos: Array<{ produtoId: string; nome: string; quantidade: number; total: number }>;
  financeiro: { receber7dias: number; pagar7dias: number; receberVencido: number; pagarVencido: number };
  estoque: { valorCusto: number; semEstoque: number; abaixoDoMinimo: number };
  perdas: { total: number; percentual: number | null; acimaDaMeta: boolean } | null;
  crediario: { aReceber: number; vencido: number; inadimplenciaPct: number | null } | null;
  delivery: Record<string, number>;
  alertas: string[];
};
type Envio = { id: string; canal: 'EMAIL' | 'WHATSAPP'; destino: string; frequencia: 'DIARIA' | 'SEMANAL' | 'MENSAL'; hora: string; diaSemana: number | null; filialId: string | null; ativo: boolean; ultimoEnvioEm: string | null; ultimoErro: string | null; entrega?: { status: string; erro: string | null } };
/** O que a Meta informou sobre o último resumo curto do WhatsApp (só vem com ele ligado). */
const ENTREGA: Record<string, string> = { ENVIADA: 'aceito, esperando a entrega', ENTREGUE: 'entregue', LIDA: 'lido', FALHOU: 'não entregue' };
const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const FREQ: Record<string, string> = { DIARIA: 'Todo dia', SEMANAL: 'Toda semana', MENSAL: 'Todo mês' };
const pct = (v: number | null) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

export default function PainelDono() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [de, setDe] = useState(diasAtras(6));
  const [ate, setAte] = useState(hoje());
  const [p, setP] = useState<Painel | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    setP(null); setErro(null);
    api.get<Painel>('/painel-dono', { params: { de, ate, ...(filialId ? { filialId } : {}) } }).then(({ data }) => setP(data)).catch((e) => setErro(msgErro(e, 'Não foi possível montar o painel.')));
  }, [de, ate, filialId]);
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} todas />
          <input type="date" className={campo} value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" />
          <input type="date" className={campo} value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" />
          <span className="text-[11.5px] text-white/40">Compara com o período anterior de mesmo tamanho.</span>
        </div>
        <div className="mt-2"><Aviso erro={erro} /></div>
      </Panel>
      {p === null ? <Carregando altura="h-40" /> : (
        <>
          <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
            <KpiCard title="Vendas" value={formatBRL(p.vendas.total)} sub={`${pct(p.vendas.variacaoPct)} vs anterior`} />
            <KpiCard title="Ticket médio" value={formatBRL(p.vendas.ticketMedio)} sub={`${p.vendas.quantidade} venda(s)`} />
            <KpiCard title="Margem bruta" value={formatBRL(p.vendas.margemBruta)} sub={p.vendas.margemPct != null ? `${p.vendas.margemPct.toLocaleString('pt-BR')}% das vendas` : undefined} />
            <KpiCard title="Estoque (custo)" value={formatBRL(p.estoque.valorCusto)} sub={`${p.estoque.semEstoque} sem estoque · ${p.estoque.abaixoDoMinimo} abaixo do mínimo`} />
            <KpiCard title="A receber em 7 dias" value={formatBRL(p.financeiro.receber7dias)} sub={p.financeiro.receberVencido ? `${formatBRL(p.financeiro.receberVencido)} vencido` : undefined} />
            <KpiCard title="A pagar em 7 dias" value={formatBRL(p.financeiro.pagar7dias)} sub={p.financeiro.pagarVencido ? `${formatBRL(p.financeiro.pagarVencido)} vencido` : undefined} />
            {p.perdas && <KpiCard title="Perdas" value={formatBRL(p.perdas.total)} sub={p.perdas.percentual != null ? `${p.perdas.percentual}% do faturamento${p.perdas.acimaDaMeta ? ' · acima da meta' : ''}` : undefined} />}
            {p.crediario && <KpiCard title="Crediário a receber" value={formatBRL(p.crediario.aReceber)} sub={`${formatBRL(p.crediario.vencido)} vencido`} />}
          </div>
          {p.alertas.length > 0 && (
            <Panel>
              <SectionTitle kicker="Atenção">O que pede ação</SectionTitle>
              <ul className="list-disc pl-5 text-[12.5px] text-amber-200 space-y-1">{p.alertas.map((a) => <li key={a}>{a}</li>)}</ul>
            </Panel>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <Panel>
              <SectionTitle kicker="Lojas">Vendas por loja</SectionTitle>
              {p.porFilial.length === 0 ? <EmptyState title="Sem vendas no período" description="" /> : (
                <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Loja</th><th className={th}>Vendas</th><th className={th}>Total</th></tr></thead>
                  <tbody>{p.porFilial.map((f) => <tr key={f.filialId} className={tr}><td className="py-2 pr-3">{f.nome}</td><td className="pr-3">{f.vendas}</td><td className="pr-3">{formatBRL(f.total)}</td></tr>)}</tbody></table>
              )}
            </Panel>
            <Panel>
              <SectionTitle kicker="Produtos">Mais vendidos</SectionTitle>
              {p.topProdutos.length === 0 ? <p className="text-[12px] text-white/45">Nada no período.</p> : (
                <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Produto</th><th className={th}>Qtd.</th><th className={th}>Total</th></tr></thead>
                  <tbody>{p.topProdutos.map((x) => <tr key={x.produtoId} className={tr}><td className="py-2 pr-3">{x.nome}</td><td className="pr-3">{x.quantidade.toLocaleString('pt-BR')}</td><td className="pr-3">{formatBRL(x.total)}</td></tr>)}</tbody></table>
              )}
              {Object.keys(p.delivery).length > 0 && <div className="flex flex-wrap gap-1 mt-3">{Object.entries(p.delivery).map(([s, n]) => <Badge key={s} tone="neutral">Delivery {s.toLowerCase()}: {n}</Badge>)}</div>}
            </Panel>
          </div>
        </>
      )}
      <Envios filiais={filiais} />
    </div>
  );
}

const ENVIO_VAZIO = { id: '', canal: 'EMAIL' as 'EMAIL' | 'WHATSAPP', destino: '', frequencia: 'DIARIA' as 'DIARIA' | 'SEMANAL' | 'MENSAL', hora: '08:00', diaSemana: 1, filialId: '', ativo: true };

function Envios({ filiais }: { filiais: Array<{ id: string; nome: string }> }) {
  const [lista, setLista] = useState<Envio[] | null>(null);
  const [f, setF] = useState(ENVIO_VAZIO);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Envio[]>('/painel-dono/envios').then(({ data }) => setLista(data)).catch(() => setLista([])); }, []);
  useEffect(carregar, [carregar]);
  const salvar = async (e = f) => {
    setErro(null); setOk(null);
    const corpo = { canal: e.canal, destino: e.destino, frequencia: e.frequencia, hora: e.hora, diaSemana: e.frequencia === 'SEMANAL' ? e.diaSemana : null, filialId: e.filialId || null, ativo: e.ativo };
    try { if (e.id) await api.put(`/painel-dono/envios/${e.id}`, corpo); else await api.post('/painel-dono/envios', corpo); setOk('Envio salvo.'); setF(ENVIO_VAZIO); carregar(); }
    catch (er) { setErro(msgErro(er, 'Não foi possível salvar.')); }
  };
  const agora = async (id: string) => {
    setErro(null); setOk(null);
    try { const { data } = await api.post(`/painel-dono/envios/${id}/enviar-agora`); if (data.ok) setOk('Resumo enviado.'); else setErro(`Não foi enviado: ${data.erro}`); carregar(); }
    catch (er) { setErro(msgErro(er, 'Não foi possível enviar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Receber o resumo">Envio automático por e-mail ou WhatsApp</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <select className={campo} value={f.canal} onChange={(e) => setF({ ...f, canal: e.target.value as 'EMAIL' | 'WHATSAPP' })} aria-label="Canal"><option value="EMAIL">E-mail</option><option value="WHATSAPP">WhatsApp</option></select>
        <input className={`${campo} w-56`} value={f.destino} onChange={(e) => setF({ ...f, destino: e.target.value })} placeholder={f.canal === 'EMAIL' ? 'e-mail' : 'WhatsApp com DDD'} aria-label="Destino" />
        <select className={campo} value={f.frequencia} onChange={(e) => setF({ ...f, frequencia: e.target.value as 'DIARIA' | 'SEMANAL' | 'MENSAL' })} aria-label="Frequência">{Object.entries(FREQ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {f.frequencia === 'SEMANAL' && <select className={campo} value={f.diaSemana} onChange={(e) => setF({ ...f, diaSemana: Number(e.target.value) })} aria-label="Dia da semana">{DIAS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}
        <input type="time" className={campo} value={f.hora} onChange={(e) => setF({ ...f, hora: e.target.value })} aria-label="Hora" />
        <SeletorFilial value={f.filialId} onChange={(v) => setF({ ...f, filialId: v })} filiais={filiais} todas />
        <button className={botao} onClick={() => salvar()}>{f.id ? 'Salvar' : 'Agendar'}</button>
        {f.id && <button className={botao2} onClick={() => setF(ENVIO_VAZIO)}>Novo</button>}
      </div>
      <p className="text-[11.5px] text-white/40 mt-2">O envio usa o e-mail e o WhatsApp ligados na Central de Integrações.</p>
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <p className="text-[12px] text-white/45 mt-2">Nenhum envio agendado.</p> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Para</th><th className={th}>Quando</th><th className={th}>Loja</th><th className={th}>Último envio</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((e) => (
            <tr key={e.id} className={tr}>
              <td className="py-2 pr-3">{e.canal === 'EMAIL' ? 'E-mail' : 'WhatsApp'} · {e.destino}</td>
              <td className="pr-3">{FREQ[e.frequencia]}{e.frequencia === 'SEMANAL' && e.diaSemana != null ? ` (${DIAS[e.diaSemana]})` : ''} às {e.hora}</td>
              <td className="pr-3">{filiais.find((x) => x.id === e.filialId)?.nome ?? 'Todas'}</td>
              <td className="pr-3">{e.ultimoEnvioEm ? formatDateTime(e.ultimoEnvioEm) : '—'}{e.ultimoErro ? <span className="text-red-300"> · {e.ultimoErro}</span> : e.entrega && ENTREGA[e.entrega.status] ? <span className={e.entrega.status === 'FALHOU' ? 'text-red-300' : undefined}> · <span>{ENTREGA[e.entrega.status]}</span>{e.entrega.erro ? <span> ({e.entrega.erro})</span> : null}</span> : null}</td>
              <td className="pr-3"><Badge tone={e.ativo ? 'emerald' : 'neutral'}>{e.ativo ? 'Ativo' : 'Pausado'}</Badge></td>
              <td className="whitespace-nowrap">
                <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => agora(e.id)}>Enviar agora</button>
                <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => setF({ id: e.id, canal: e.canal, destino: e.destino, frequencia: e.frequencia, hora: e.hora, diaSemana: e.diaSemana ?? 1, filialId: e.filialId ?? '', ativo: e.ativo })}>Editar</button>
                <button className="text-white/50 hover:text-white" onClick={() => salvar({ id: e.id, canal: e.canal, destino: e.destino, frequencia: e.frequencia, hora: e.hora, diaSemana: e.diaSemana ?? 1, filialId: e.filialId ?? '', ativo: !e.ativo })}>{e.ativo ? 'Pausar' : 'Ativar'}</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}
