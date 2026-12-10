'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, Badge, EmptyState } from '@/components/ui';
import { formatBRL, formatDate, formatDateTime } from '@/lib/format';
import type { Indicadores, LinhaCliente } from './ListaClientes';
import { PLANO, RAMO, ADICIONAL, Kpi, Linha, Rotulo, campo, botao, botaoPrimario, msgErro } from './comum';

/* ============================== Visão geral ============================== */

export function VisaoGeral({ indicadores: k, planos, empresas, aoAbrir }: { indicadores: Indicadores; planos: Array<{ id: string; preco: number; empresas: number }>; empresas: LinhaCliente[]; aoAbrir: (id: string) => void }) {
  const ramos = ['MERCADO', 'ROUPAS', 'ALIMENTACAO', 'OUTRO'].map((r) => ({ r, n: empresas.filter((e) => e.ramo === r).length }));
  const atencao = [
    ...empresas.filter((e) => e.status === 'ATRASADA').map((e) => ({ id: e.id, nome: e.nome, texto: `atrasada${e.emAberto ? `, ${formatBRL(e.emAberto)} em aberto` : ''}` })),
    ...empresas.filter((e) => e.status === 'TRIAL' && e.trialFim && new Date(e.trialFim).getTime() - Date.now() < 7 * 86_400_000).map((e) => ({ id: e.id, nome: e.nome, texto: `teste acaba ${formatDate(e.trialFim)}` })),
    ...empresas.filter((e) => (e.status === 'ATIVA' || e.status === 'ATRASADA') && e.vendas15d === 0).map((e) => ({ id: e.id, nome: e.nome, texto: 'pagando, mas sem vender há 15 dias' })),
  ].slice(0, 12);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Kpi rotulo="Receita mensal (MRR)" valor={formatBRL(k.mrr)} nota={`${k.pagantes} cliente(s) pagando`} />
        <Kpi rotulo="Receita com a tabela de hoje" valor={formatBRL(k.receitaPrevista)} nota="lojas e extras atuais" />
        <Kpi rotulo="Inadimplência" valor={formatBRL(k.inadimplencia)} nota={`${k.atrasadas} atrasado(s)`} tom={k.inadimplencia ? 'ruim' : undefined} />
        <Kpi rotulo="Custo da IA no mês" valor={formatBRL(k.custoIaMes)} nota="todos os clientes" />
        <Kpi rotulo="Novos no mês" valor={String(k.novasNoMes)} tom="bom" />
        <Kpi rotulo="Cancelados no mês" valor={String(k.canceladasNoMes)} tom={k.canceladasNoMes ? 'ruim' : undefined} />
        <Kpi rotulo="Bloqueados por você" valor={String(k.bloqueadas)} />
        <Kpi rotulo="Chamados abertos" valor={String(k.chamadosAbertos)} tom={k.chamadosAbertos ? 'ruim' : undefined} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Panel>
          <SectionTitle kicker="Planos">Clientes por plano</SectionTitle>
          <div className="mt-3">{planos.map((p) => <Linha key={p.id} rotulo={`${PLANO[p.id] ?? p.id} · ${formatBRL(p.preco)}`}>{p.empresas}</Linha>)}</div>
        </Panel>
        <Panel>
          <SectionTitle kicker="Ramos">Clientes por ramo</SectionTitle>
          <div className="mt-3">{ramos.map(({ r, n }) => <Linha key={r} rotulo={RAMO[r]}>{n}</Linha>)}</div>
        </Panel>
        <Panel>
          <SectionTitle kicker="Atenção">Para acompanhar</SectionTitle>
          {atencao.length === 0 ? <p className="mt-3 text-[12.5px] text-white/45">Nada pedindo atenção agora.</p> : (
            <div className="mt-3">{atencao.map((x, i) => (
              <Linha key={`${x.id}-${i}`} rotulo={x.texto}><button type="button" className="text-white hover:underline" onClick={() => aoAbrir(x.id)}>{x.nome}</button></Linha>
            ))}</div>
          )}
        </Panel>
      </div>
    </div>
  );
}

/* ============================== Cobranças ============================== */

export function Cobrancas({ aoAbrir }: { aoAbrir: (id: string) => void }) {
  const [status, setStatus] = useState('ABERTAS');
  const [lista, setLista] = useState<any[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    setLista(null);
    api.get<any[]>('/plataforma/cobrancas', { params: { status } }).then(({ data }) => { setLista(data); setErro(null); }).catch((e) => { setLista([]); setErro(msgErro(e, 'Não foi possível carregar.')); });
  }, [status]);
  const soma = (lista ?? []).reduce((s, p) => s + p.valor, 0);
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle kicker="Asaas">Cobranças de todos os clientes</SectionTitle>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white" aria-label="Situação das cobranças">
          <option value="ABERTAS">Em aberto</option><option value="VENCIDAS">Vencidas</option><option value="PAGAS">Pagas</option><option value="TODAS">Todas</option>
        </select>
      </div>
      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
        <EmptyState className="mt-4" title="Nenhuma cobrança aqui" description="As cobranças aparecem quando os clientes contratam um plano pelo Asaas." />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <div className="mb-2 text-[12px] text-white/50">{lista.length} cobrança(s) · {formatBRL(soma)}</div>
          <table className="w-full text-[12.5px]">
            <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3 font-medium">Cliente</th><th className="py-2 pr-3 font-medium">Plano</th><th className="py-2 pr-3 font-medium">Vencimento</th><th className="py-2 pr-3 font-medium text-right">Valor</th><th className="py-2 font-medium">Situação</th></tr></thead>
            <tbody>
              {lista.map((p) => (
                <tr key={p.id} className="border-t border-white/[0.05] text-white/75">
                  <td className="py-2 pr-3"><button type="button" className="text-white hover:underline" onClick={() => aoAbrir(p.empresaId)}>{p.empresaNome}</button></td>
                  <td className="py-2 pr-3">{p.plano ? PLANO[p.plano] ?? p.plano : '—'}</td>
                  <td className="py-2 pr-3">{p.vencimento ? formatDate(p.vencimento) : '—'}</td>
                  <td className="py-2 pr-3 text-right">{formatBRL(p.valor)}</td>
                  <td className="py-2">{p.status === 'PAGO' ? <Badge tone="emerald">Pago {p.pagoEm ? formatDate(p.pagoEm) : ''}</Badge> : p.vencida ? <Badge tone="red">Vencida</Badge> : <Badge tone="amber">Em aberto</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ============================== Tabela de preços ============================== */

type Faixa = { ate: number | null; preco: number };
type Tabela = {
  planos: Record<string, { preco: number; lojasIncluidas: number; maxLojas: number | null; usuarios: number | null; lojaExtra: Faixa[] }>;
  ramoExtra: number; usuarioExtra: number; adicionais: Record<string, number>; anualMesesPagos: number;
};

export function TabelaPrecos({ aviso }: { aviso: (m: string, ok?: boolean) => void }) {
  const [dados, setDados] = useState<{ tabela: Tabela; padrao: Tabela; historico: any[] } | null>(null);
  const [t, setT] = useState<Tabela | null>(null);
  const [motivo, setMotivo] = useState('');
  const [recalcular, setRecalcular] = useState(false);
  const carregar = useCallback(() => {
    api.get<{ tabela: Tabela; padrao: Tabela; historico: any[] }>('/plataforma/precos').then(({ data }) => { setDados(data); setT(structuredClone(data.tabela)); }).catch((e) => aviso(msgErro(e, 'Não foi possível carregar.'), false));
  }, [aviso]);
  useEffect(() => { carregar(); }, [carregar]);
  if (!t || !dados) return <div className="h-48 bg-[#1A1A2E] border border-white/[0.06] rounded-[16px] animate-pulse" />;

  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const mudaPlano = (id: string, campoP: string, v: unknown) => setT({ ...t, planos: { ...t.planos, [id]: { ...t.planos[id], [campoP]: v } } });
  const mudaFaixa = (id: string, i: number, campoF: keyof Faixa, v: number | null) => {
    const faixas = t.planos[id].lojaExtra.map((f, j) => (j === i ? { ...f, [campoF]: v } : f));
    mudaPlano(id, 'lojaExtra', faixas);
  };
  async function salvar() {
    try {
      const { data } = await api.put<{ recalculadas: number }>('/plataforma/precos', { tabela: t, motivo, recalcularClientes: recalcular });
      aviso(`Tabela salva.${recalcular ? ` ${data.recalculadas} cliente(s) recalculado(s).` : ' Vale para contratos novos e para quem você recalcular.'}`, true);
      setMotivo(''); setRecalcular(false); carregar();
    } catch (e) { aviso(msgErro(e, 'Não foi possível salvar.'), false); }
  }
  const inputNum = 'h-8 w-24 rounded-[8px] bg-[#121221] border border-white/10 px-2 text-[12.5px] text-white text-right outline-none focus:border-[#7C3AED]';

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {Object.keys(t.planos).map((id) => {
          const p = t.planos[id];
          return (
            <Panel key={id}>
              <SectionTitle kicker="Plano">{PLANO[id] ?? id}</SectionTitle>
              <div className="mt-3">
                <Linha rotulo="Preço por mês (R$)"><input aria-label={`Preço ${id}`} className={inputNum} value={p.preco} onChange={(e) => mudaPlano(id, 'preco', num(e.target.value) ?? 0)} /></Linha>
                <Linha rotulo="Lojas incluídas"><input aria-label={`Lojas incluídas ${id}`} className={inputNum} value={p.lojasIncluidas} onChange={(e) => mudaPlano(id, 'lojasIncluidas', num(e.target.value) ?? 1)} /></Linha>
                <Linha rotulo="Máximo de lojas (vazio = sem limite)"><input aria-label={`Máximo de lojas ${id}`} className={inputNum} value={p.maxLojas ?? ''} onChange={(e) => mudaPlano(id, 'maxLojas', num(e.target.value))} /></Linha>
                <Linha rotulo="Usuários (vazio = sem limite)"><input aria-label={`Usuários ${id}`} className={inputNum} value={p.usuarios ?? ''} onChange={(e) => mudaPlano(id, 'usuarios', num(e.target.value))} /></Linha>
              </div>
              <div className="mt-3 text-[11px] uppercase text-white/40">Loja a mais (por faixa)</div>
              {p.lojaExtra.map((f, i) => (
                <div key={i} className="mt-2 flex items-center gap-2 text-[12px] text-white/60">
                  <span>até a loja nº</span>
                  <input aria-label={`Faixa ${i + 1} até ${id}`} className={inputNum} disabled={i === p.lojaExtra.length - 1} value={i === p.lojaExtra.length - 1 ? '' : f.ate ?? ''} placeholder={i === p.lojaExtra.length - 1 ? 'em diante' : ''} onChange={(e) => mudaFaixa(id, i, 'ate', num(e.target.value))} />
                  <span>R$</span>
                  <input aria-label={`Faixa ${i + 1} preço ${id}`} className={inputNum} value={f.preco} onChange={(e) => mudaFaixa(id, i, 'preco', num(e.target.value) ?? 0)} />
                </div>
              ))}
              <div className="mt-2 flex gap-2">
                <button type="button" className={botao} onClick={() => mudaPlano(id, 'lojaExtra', [...p.lojaExtra.slice(0, -1), { ate: (p.lojaExtra.at(-2)?.ate ?? p.lojasIncluidas) + 10, preco: p.lojaExtra.at(-1)!.preco }, p.lojaExtra.at(-1)!])}>+ faixa</button>
                {p.lojaExtra.length > 1 && <button type="button" className={botao} onClick={() => mudaPlano(id, 'lojaExtra', [...p.lojaExtra.slice(0, -2), p.lojaExtra.at(-1)!])}>− faixa</button>}
              </div>
            </Panel>
          );
        })}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel>
          <SectionTitle kicker="Extras">Ramo, usuário, adicionais e anual</SectionTitle>
          <div className="mt-3">
            <Linha rotulo="Complemento de outro ramo (R$/mês)"><input aria-label="Complemento de outro ramo" className={inputNum} value={t.ramoExtra} onChange={(e) => setT({ ...t, ramoExtra: num(e.target.value) ?? 0 })} /></Linha>
            <Linha rotulo="Usuário extra (R$/mês)"><input aria-label="Usuário extra" className={inputNum} value={t.usuarioExtra} onChange={(e) => setT({ ...t, usuarioExtra: num(e.target.value) ?? 0 })} /></Linha>
            {Object.keys(t.adicionais).map((a) => (
              <Linha key={a} rotulo={`${ADICIONAL[a] ?? a} no Essencial (R$/mês)`}><input aria-label={`Adicional ${a}`} className={inputNum} value={t.adicionais[a]} onChange={(e) => setT({ ...t, adicionais: { ...t.adicionais, [a]: num(e.target.value) ?? 0 } })} /></Linha>
            ))}
            <Linha rotulo="Anual: paga quantos meses para levar 12"><input aria-label="Meses pagos no anual" className={inputNum} value={t.anualMesesPagos} onChange={(e) => setT({ ...t, anualMesesPagos: num(e.target.value) ?? 12 })} /></Linha>
          </div>
        </Panel>
        <Panel>
          <SectionTitle kicker="Salvar">Aplicar a nova tabela</SectionTitle>
          <div className="mt-3 space-y-3">
            <Rotulo texto="Motivo (fica no histórico)"><input className={campo} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: reajuste de janeiro" /></Rotulo>
            <label className="flex items-start gap-2 text-[12.5px] text-white/75">
              <input type="checkbox" className="mt-0.5" checked={recalcular} onChange={(e) => setRecalcular(e.target.checked)} />
              <span>Recalcular agora a mensalidade de todos os clientes com plano (atualiza o Asaas). Sem marcar, vale para contratos novos.</span>
            </label>
            <div className="flex gap-2">
              <button type="button" className={botaoPrimario} disabled={motivo.trim().length < 3} onClick={salvar}>Salvar tabela</button>
              <button type="button" className={botao} onClick={() => setT(structuredClone(dados.tabela))}>Desfazer mudanças</button>
              <button type="button" className={botao} onClick={() => setT(structuredClone(dados.padrao))}>Voltar ao padrão</button>
            </div>
          </div>
          <div className="mt-4 text-[11px] uppercase text-white/40">Mudanças anteriores</div>
          {dados.historico.length === 0 ? <p className="mt-2 text-[12px] text-white/40">Ainda usando a tabela padrão.</p> : (
            <div className="mt-1">{dados.historico.slice(0, 8).map((h) => <Linha key={h.id} rotulo={`${formatDateTime(h.criadoEm)} · ${h.autor}`}>{h.motivo}</Linha>)}</div>
          )}
        </Panel>
      </div>
    </div>
  );
}

/* ============================== Avisos aos clientes ============================== */

export function Avisos({ empresas, aviso }: { empresas: LinhaCliente[]; aviso: (m: string, ok?: boolean) => void }) {
  const [lista, setLista] = useState<any[] | null>(null);
  const [form, setForm] = useState({ empresaClienteId: '', titulo: '', texto: '', nivel: 'INFO', fim: '' });
  const carregar = useCallback(() => { api.get<any[]>('/plataforma/avisos').then(({ data }) => setLista(data)).catch(() => setLista([])); }, []);
  useEffect(() => { carregar(); }, [carregar]);
  async function publicar() {
    try {
      await api.post('/plataforma/avisos', { empresaClienteId: form.empresaClienteId || null, titulo: form.titulo, texto: form.texto, nivel: form.nivel, ...(form.fim ? { fim: new Date(`${form.fim}T23:59:59`).toISOString() } : {}) });
      aviso('Aviso publicado. Aparece no topo do sistema em até 1 minuto.', true);
      setForm({ empresaClienteId: '', titulo: '', texto: '', nivel: 'INFO', fim: '' }); carregar();
    } catch (e) { aviso(msgErro(e, 'Não foi possível publicar.'), false); }
  }
  async function encerrar(id: string) {
    try { await api.post(`/plataforma/avisos/${id}/encerrar`, {}); carregar(); } catch (e) { aviso(msgErro(e, 'Não foi possível encerrar.'), false); }
  }
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[420px_1fr] gap-4">
      <Panel>
        <SectionTitle kicker="Novo">Publicar aviso</SectionTitle>
        <div className="mt-3 space-y-3">
          <Rotulo texto="Para quem">
            <select className={campo} value={form.empresaClienteId} onChange={(e) => setForm({ ...form, empresaClienteId: e.target.value })}>
              <option value="">Todos os clientes</option>
              {empresas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select>
          </Rotulo>
          <Rotulo texto="Título"><input className={campo} value={form.titulo} maxLength={120} onChange={(e) => setForm({ ...form, titulo: e.target.value })} placeholder="Ex.: Manutenção no domingo" /></Rotulo>
          <Rotulo texto="Texto">
            <textarea className="w-full rounded-[10px] bg-[#121221] border border-white/10 p-2 text-[12.5px] text-white outline-none focus:border-[#7C3AED]" rows={3} maxLength={600} value={form.texto} onChange={(e) => setForm({ ...form, texto: e.target.value })} placeholder="Ex.: O sistema fica fora das 2h às 3h." />
          </Rotulo>
          <div className="grid grid-cols-2 gap-3">
            <Rotulo texto="Tipo"><select className={campo} value={form.nivel} onChange={(e) => setForm({ ...form, nivel: e.target.value })}><option value="INFO">Informação</option><option value="ALERTA">Alerta (amarelo)</option></select></Rotulo>
            <Rotulo texto="Mostrar até (opcional)"><input className={campo} type="date" value={form.fim} onChange={(e) => setForm({ ...form, fim: e.target.value })} /></Rotulo>
          </div>
          <button type="button" className={botaoPrimario} disabled={form.titulo.trim().length < 3 || form.texto.trim().length < 3} onClick={publicar}>Publicar</button>
        </div>
      </Panel>
      <Panel>
        <SectionTitle kicker="Publicados">Avisos</SectionTitle>
        {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
          <EmptyState className="mt-4" title="Nenhum aviso ainda" description="Use para avisar manutenção, novidade ou mudança de preço." />
        ) : (
          <div className="mt-3 space-y-2">
            {lista.map((a) => (
              <div key={a.id} className="rounded-[12px] bg-[#121221] border border-white/[0.06] p-3 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-white font-semibold">{a.titulo} <span className="text-white/40 font-normal">· {a.empresaNome ?? 'todos os clientes'}</span></div>
                  <div className="flex items-center gap-2">
                    {a.vigente ? <Badge tone={a.nivel === 'ALERTA' ? 'amber' : 'accent'}>No ar</Badge> : <Badge tone="neutral">Encerrado</Badge>}
                    {a.vigente && <button type="button" className={botao} onClick={() => encerrar(a.id)}>Encerrar</button>}
                  </div>
                </div>
                <p className="mt-1 text-white/70">{a.texto}</p>
                <p className="mt-1 text-[11px] text-white/35">desde {formatDateTime(a.inicio)}{a.fim ? ` até ${formatDateTime(a.fim)}` : ''}</p>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ============================== Histórico ============================== */

export function Historico() {
  const [lista, setLista] = useState<any[] | null>(null);
  useEffect(() => { api.get<any[]>('/plataforma/historico').then(({ data }) => setLista(data)).catch(() => setLista([])); }, []);
  return (
    <Panel>
      <SectionTitle kicker="Auditoria">Tudo que foi feito no NEXUS Admin</SectionTitle>
      {!lista ? <div className="mt-4 h-16 rounded-[12px] bg-white/[0.03] animate-pulse" /> : lista.length === 0 ? (
        <EmptyState className="mt-4" title="Nada registrado ainda" description="Cada ajuste, bloqueio, aviso e mudança de preço aparece aqui." />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3 font-medium">Quando</th><th className="py-2 pr-3 font-medium">Cliente</th><th className="py-2 pr-3 font-medium">O que</th><th className="py-2 font-medium">Quem</th></tr></thead>
            <tbody>
              {lista.map((h) => (
                <tr key={h.id} className="border-t border-white/[0.05] text-white/75">
                  <td className="py-2 pr-3 whitespace-nowrap">{formatDateTime(h.quando)}</td>
                  <td className="py-2 pr-3">{h.empresa}</td>
                  <td className="py-2 pr-3">{h.oQue}</td>
                  <td className="py-2">{h.quem}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
