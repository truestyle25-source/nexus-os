'use client';

/**
 * Fase 8 — RH: jornadas (com os limites da CLT), escala do período, banco de horas e a
 * exportação do mês para a folha (contador / sistema de folha).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle, TabsPill } from '@/components/ui';
import { Aviso, Carregando, botao, botao2, campo, hhmm, hoje, msgErro, th, tr } from '../base';
import { htmlImpressao, intervaloDe, linhasDoDia, previstoMin, sugerirIntervalo } from './escalaHorarios';

type Func = { id: string; nome: string; status: string; jornadaTrabalhoId?: string | null; departamento?: { id: string; nome: string } | null };
type DiaJ = { dia: number; entrada: string; saidaIntervalo: string; voltaIntervalo: string; saida: string; intervaloMin: number };
type Jornada = { id: string; nome: string; tipo: 'SEMANAL' | 'DOZE_TRINTA_SEIS'; dias: Array<Omit<DiaJ, 'saidaIntervalo' | 'voltaIntervalo'> & { saidaIntervalo?: string | null; voltaIntervalo?: string | null }>; entrada: string | null; saida: string | null; intervaloMin: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null; toleranciaMin: number; ativo: boolean };
type Escala = { id: string; funcionarioId: string; data: string; entrada: string | null; saida: string | null; intervaloMin: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null; folga: boolean; origem: string };
const SEM_SETOR = 'Sem setor';
const setorDe = (f: Func) => f.departamento?.nome?.trim() || SEM_SETOR;
/** Os 4 horários lado a lado: entrada, saída para o intervalo, volta do intervalo e saída. */
type Horarios4 = { entrada: string; saidaIntervalo: string; voltaIntervalo: string; saida: string };
function CamposHorarios({ v, onChange, rotulo = '' }: { v: Horarios4; onChange: (n: Horarios4) => void; rotulo?: string }) {
  const c = (k: keyof Horarios4, nome: string) => (
    <label className="flex flex-col text-[10.5px] text-white/45">{nome}
      <input type="time" className={campo} value={v[k]} onChange={(e) => onChange({ ...v, [k]: e.target.value })} aria-label={`${nome}${rotulo ? ` ${rotulo}` : ''}`} />
    </label>
  );
  return <>{c('entrada', 'Entrada')}{c('saidaIntervalo', 'Saída p/ intervalo')}{c('voltaIntervalo', 'Volta do intervalo')}{c('saida', 'Saída')}</>;
}
/** Preenche os horários do intervalo das jornadas/dias antigos (que só tinham "N min"). */
const comIntervalo = <T extends { entrada: string | null; saida: string | null; intervaloMin: number; saidaIntervalo?: string | null; voltaIntervalo?: string | null }>(x: T) =>
  ({ ...x, ...(x.saidaIntervalo && x.voltaIntervalo ? { saidaIntervalo: x.saidaIntervalo, voltaIntervalo: x.voltaIntervalo } : sugerirIntervalo(x.entrada ?? '', x.saida ?? '', x.intervaloMin)) });
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const mesAtual = () => hoje().slice(0, 7);
const mesAnterior = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

function useFuncionarios() {
  const [l, setL] = useState<Func[]>([]);
  const carregar = useCallback(() => { api.get<Func[]>('/funcionarios').then(({ data }) => setL((data ?? []).filter((f) => f.status !== 'DESLIGADO'))).catch(() => setL([])); }, []);
  useEffect(carregar, [carregar]);
  return { funcionarios: l, recarregar: carregar };
}

export default function EscalaBanco() {
  const [aba, setAba] = useState<'jornadas' | 'escala' | 'banco' | 'folha'>('jornadas');
  return (
    <div className="space-y-4">
      <TabsPill items={[{ key: 'jornadas', label: 'Jornadas' }, { key: 'escala', label: 'Escala' }, { key: 'banco', label: 'Banco de horas' }, { key: 'folha', label: 'Exportar para a folha' }]} value={aba} onChange={setAba} />
      {aba === 'jornadas' && <Jornadas />}
      {aba === 'escala' && <EscalaPeriodo />}
      {aba === 'banco' && <Banco />}
      {aba === 'folha' && <ExportarFolha />}
    </div>
  );
}

const J_VAZIA = { id: '', nome: '', tipo: 'SEMANAL' as 'SEMANAL' | 'DOZE_TRINTA_SEIS', dias: [1, 2, 3, 4, 5].map((d) => ({ dia: d, entrada: '08:00', saidaIntervalo: '12:00', voltaIntervalo: '13:00', saida: '17:00', intervaloMin: 60 })) as DiaJ[], entrada: '07:00', saidaIntervalo: '12:00', voltaIntervalo: '13:00', saida: '19:00', intervaloMin: 60, toleranciaMin: 10, ativo: true };
/** O que vai para o servidor: intervalo em branco = sem intervalo (o servidor recalcula os minutos). */
const diaParaEnvio = (d: DiaJ) => ({ dia: d.dia, entrada: d.entrada, saida: d.saida, saidaIntervalo: d.saidaIntervalo || null, voltaIntervalo: d.voltaIntervalo || null, intervaloMin: d.saidaIntervalo && d.voltaIntervalo ? intervaloDe(d) : 0 });

function Jornadas() {
  const { funcionarios, recarregar } = useFuncionarios();
  const [lista, setLista] = useState<Jornada[] | null>(null);
  const [f, setF] = useState(J_VAZIA);
  const [atribuir, setAtribuir] = useState<{ jornadaId: string; ids: string[] }>({ jornadaId: '', ids: [] });
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Jornada[]>('/rh/jornadas').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const semanais = useMemo(() => f.dias.reduce((t, d) => t + previstoMin({ ...d, intervaloMin: 0 }), 0), [f.dias]);
  const salvar = async () => {
    setErro(null); setOk(null);
    const doze = f.tipo === 'DOZE_TRINTA_SEIS';
    const corpo = { nome: f.nome, tipo: f.tipo, dias: f.tipo === 'SEMANAL' ? f.dias.map(diaParaEnvio) : [], entrada: doze ? f.entrada : null, saida: doze ? f.saida : null, saidaIntervalo: doze ? f.saidaIntervalo || null : null, voltaIntervalo: doze ? f.voltaIntervalo || null : null, intervaloMin: doze && f.saidaIntervalo && f.voltaIntervalo ? intervaloDe(f) : doze ? 0 : f.intervaloMin, toleranciaMin: f.toleranciaMin, ativo: f.ativo };
    try { if (f.id) await api.put(`/rh/jornadas/${f.id}`, corpo); else await api.post('/rh/jornadas', corpo); setOk('Jornada salva.'); setF(J_VAZIA); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  const salvarAtribuicao = async () => {
    setErro(null); setOk(null);
    try { await api.post('/rh/jornadas/atribuir', { jornadaId: atribuir.jornadaId || null, funcionarioIds: atribuir.ids }); setOk('Jornada aplicada às pessoas escolhidas.'); setAtribuir({ jornadaId: '', ids: [] }); recarregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível aplicar.')); }
  };
  const setDia = (d: number, h: Horarios4) => setF({ ...f, dias: f.dias.map((x) => (x.dia === d ? { ...x, ...h } : x)) });
  return (
    <>
      <Panel>
        <SectionTitle kicker="Jornadas">{f.id ? 'Editar jornada' : 'Nova jornada'}</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <input className={campo} value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Nome (ex.: Comercial 44h)" aria-label="Nome da jornada" />
          <select className={campo} value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as 'SEMANAL' | 'DOZE_TRINTA_SEIS' })} aria-label="Tipo"><option value="SEMANAL">Semanal</option><option value="DOZE_TRINTA_SEIS">12x36</option></select>
          <label className="flex items-center gap-1 text-[12px] text-white/60">Tolerância (min)<input className={`${campo} w-14`} value={f.toleranciaMin} onChange={(e) => setF({ ...f, toleranciaMin: Number(e.target.value.replace(/\D/g, '')) || 0 })} aria-label="Tolerância" /></label>
          {f.tipo === 'DOZE_TRINTA_SEIS' && <CamposHorarios v={f} onChange={(h) => setF({ ...f, ...h })} />}
          <button className={botao} onClick={salvar}>{f.id ? 'Salvar' : 'Criar'}</button>
          {f.id && <button className={botao2} onClick={() => setF(J_VAZIA)}>Nova</button>}
        </div>
        {f.tipo === 'SEMANAL' && (
          <div className="mt-3 space-y-1">
            {DIAS.map((nome, d) => { const x = f.dias.find((y) => y.dia === d); return (
              <div key={d} className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/70">
                <label className="flex w-16 items-center gap-1"><input type="checkbox" checked={!!x} onChange={(e) => setF({ ...f, dias: e.target.checked ? [...f.dias, { dia: d, entrada: '08:00', saidaIntervalo: d === 6 ? '' : '12:00', voltaIntervalo: d === 6 ? '' : '13:00', saida: d === 6 ? '12:00' : '17:00', intervaloMin: d === 6 ? 0 : 60 }].sort((a, b) => a.dia - b.dia) : f.dias.filter((y) => y.dia !== d) })} /> {nome}</label>
                {x ? <><CamposHorarios v={x} onChange={(h) => setDia(d, h)} rotulo={nome} /><span className="self-end pb-2 text-white/40">{hhmm(previstoMin({ ...x, intervaloMin: 0 }))}</span></> : <span className="text-white/35">Folga</span>}
              </div>
            ); })}
            <p className="text-[11.5px] text-white/40">Sem intervalo no dia (ex.: sábado meio período)? Deixe a saída e a volta do intervalo em branco.</p>
            <p className={`text-[12px] ${semanais > 44 * 60 ? 'text-red-300' : 'text-white/45'}`}>Total semanal: {hhmm(semanais)} {semanais > 44 * 60 ? '(passa de 44h: o servidor recusa)' : '(limite CLT 44h)'}</p>
          </div>
        )}
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
        {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhuma jornada" description="Crie as jornadas (ou aplique o modelo do ramo em Configurações) e escolha quem segue cada uma." /> : (
          <table className="w-full text-[12.5px] text-white/75 mt-3">
            <thead className="text-left text-white/40"><tr><th className={th}>Jornada</th><th className={th}>Tipo</th><th className={th}>Horários</th><th className={th}>Pessoas</th><th className={th}>Situação</th><th /></tr></thead>
            <tbody>{lista.map((j) => (
              <tr key={j.id} className={tr}>
                <td className="py-2 pr-3">{j.nome}</td><td className="pr-3">{j.tipo === 'SEMANAL' ? 'Semanal' : '12x36'}</td>
                <td className="pr-3">{j.tipo === 'SEMANAL' ? (j.dias ?? []).map((d) => `${DIAS[d.dia]} ${linhasDoDia(d).filter(Boolean).join(' / ')}`).join(' · ') : linhasDoDia(j).filter(Boolean).join(' / ')}</td>
                <td className="pr-3">{funcionarios.filter((x) => x.jornadaTrabalhoId === j.id).length}</td>
                <td className="pr-3"><Badge tone={j.ativo ? 'emerald' : 'neutral'}>{j.ativo ? 'Ativa' : 'Inativa'}</Badge></td>
                <td><button className="text-[#A78BFA] hover:underline" onClick={() => { const doze = comIntervalo({ entrada: j.entrada ?? '07:00', saida: j.saida ?? '19:00', intervaloMin: j.intervaloMin, saidaIntervalo: j.saidaIntervalo, voltaIntervalo: j.voltaIntervalo }); setF({ id: j.id, nome: j.nome, tipo: j.tipo, dias: (j.dias ?? []).map((d) => comIntervalo(d) as DiaJ), entrada: doze.entrada, saida: doze.saida, saidaIntervalo: doze.saidaIntervalo, voltaIntervalo: doze.voltaIntervalo, intervaloMin: j.intervaloMin, toleranciaMin: j.toleranciaMin, ativo: j.ativo }); }}>Editar</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Panel>
      {lista && lista.length > 0 && (
        <Panel>
          <SectionTitle kicker="Quem segue cada jornada">Aplicar jornada</SectionTitle>
          <div className="flex flex-wrap items-center gap-2">
            <select className={campo} value={atribuir.jornadaId} onChange={(e) => setAtribuir({ ...atribuir, jornadaId: e.target.value })} aria-label="Jornada"><option value="">Sem jornada</option>{lista.filter((j) => j.ativo).map((j) => <option key={j.id} value={j.id}>{j.nome}</option>)}</select>
            <button className={botao} onClick={salvarAtribuicao} disabled={!atribuir.ids.length}>Aplicar a {atribuir.ids.length} pessoa(s)</button>
          </div>
          <div className="mt-3 grid gap-1 md:grid-cols-3">
            {funcionarios.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-[12.5px] text-white/75">
                <input type="checkbox" checked={atribuir.ids.includes(p.id)} onChange={(e) => setAtribuir({ ...atribuir, ids: e.target.checked ? [...atribuir.ids, p.id] : atribuir.ids.filter((x) => x !== p.id) })} />
                {p.nome} <span className="text-white/35">· {lista.find((j) => j.id === p.jornadaTrabalhoId)?.nome ?? 'sem jornada'}</span>
              </label>
            ))}
          </div>
        </Panel>
      )}
    </>
  );
}

function EscalaPeriodo() {
  const { funcionarios } = useFuncionarios();
  const inicioSemana = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return new Intl.DateTimeFormat('en-CA').format(d); };
  const [de, setDe] = useState(inicioSemana());
  const dias = useMemo(() => Array.from({ length: 7 }, (_, i) => { const d = new Date(`${de}T12:00:00`); d.setDate(d.getDate() + i); return new Intl.DateTimeFormat('en-CA').format(d); }), [de]);
  const [escala, setEscala] = useState<Escala[] | null>(null);
  const [editando, setEditando] = useState<({ funcionarioId: string; data: string; folga: boolean } & Horarios4) | null>(null);
  const [setor, setSetor] = useState('');
  const [imprimir, setImprimir] = useState<'semana' | 'mes'>('semana');
  const [ferias, setFerias] = useState<Array<{ id: string; funcionarioId: string; nome: string; de: string; ate: string }>>([]);
  const [novaFerias, setNovaFerias] = useState<{ funcionarioId: string; de: string; ate: string } | null>(null);
  // Pedidos de férias aguardando o RH (17/12): aprovar marca a escala; recusar pede o motivo.
  const [pedidos, setPedidos] = useState<Array<{ id: string; nome: string; de: string; ate: string; dias: number; observacao: string | null }>>([]);
  const [recusando, setRecusando] = useState<{ id: string; motivo: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => {
    api.get<Escala[]>('/rh/escala', { params: { de: dias[0], ate: dias[6] } }).then(({ data }) => setEscala(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar a escala.')));
    api.get('/rh/escala/ferias', { params: { de: dias[0], ate: dias[6] } }).then(({ data }) => setFerias(data ?? [])).catch(() => setFerias([]));
    api.get('/rh/ferias/pedidos', { params: { status: 'SOLICITADA' } }).then(({ data }) => setPedidos(data ?? [])).catch(() => setPedidos([]));
  }, [dias]);
  useEffect(carregar, [carregar]);
  const salvarFerias = async () => {
    if (!novaFerias) return;
    setErro(null); setOk(null);
    try { const { data } = await api.post('/rh/escala/ferias', novaFerias); setOk(`Férias lançadas: ${data.dias} dia(s). Esses dias não entram como falta no banco de horas.`); setNovaFerias(null); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível lançar as férias.')); }
  };
  const cancelarFerias = async (id: string) => {
    setErro(null); setOk(null);
    try { await api.delete(`/rh/escala/ferias/${id}`); setOk('Férias canceladas. Gere a escala de novo para preencher esses dias.'); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível cancelar.')); }
  };
  const aprovarPedido = async (id: string) => {
    setErro(null); setOk(null);
    try { const { data } = await api.post(`/rh/ferias/pedidos/${id}/aprovar`); setOk(`Férias aprovadas: ${data.dias} dia(s) marcados como Férias na escala.`); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível aprovar.')); }
  };
  const recusarPedido = async () => {
    if (!recusando) return;
    setErro(null); setOk(null);
    try { await api.post(`/rh/ferias/pedidos/${recusando.id}/recusar`, { motivo: recusando.motivo }); setOk('Pedido de férias recusado. O funcionário vê o motivo na tela de Ponto.'); setRecusando(null); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível recusar.')); }
  };
  const gerar = async () => {
    setErro(null); setOk(null);
    const fim = new Date(`${de}T12:00:00`); fim.setDate(fim.getDate() + 27);
    try { const { data } = await api.post('/rh/escala/gerar', { de, ate: new Intl.DateTimeFormat('en-CA').format(fim) }); setOk(`Escala de 4 semanas gerada: ${data.pessoas} pessoa(s), ${data.dias} dia(s)${data.ajustesMantidos ? `, ${data.ajustesMantidos} ajuste(s) manual(is) mantido(s)` : ''}.`); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível gerar.')); }
  };
  const salvarDia = async () => {
    if (!editando) return;
    const { folga } = editando;
    try {
      await api.put('/rh/escala/dia', { funcionarioId: editando.funcionarioId, data: editando.data, folga, entrada: folga ? null : editando.entrada, saida: folga ? null : editando.saida,
        saidaIntervalo: folga ? null : editando.saidaIntervalo || null, voltaIntervalo: folga ? null : editando.voltaIntervalo || null, intervaloMin: 0 });
      setEditando(null); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível ajustar o dia.')); }
  };
  const semana = (n: number) => { const d = new Date(`${de}T12:00:00`); d.setDate(d.getDate() + n * 7); setDe(new Intl.DateTimeFormat('en-CA').format(d)); };
  const setores = useMemo(() => [...new Set(funcionarios.map(setorDe))].sort((a, b) => (a === SEM_SETOR ? 1 : b === SEM_SETOR ? -1 : a.localeCompare(b, 'pt-BR'))), [funcionarios]);
  const todasPessoas = (lista: Escala[] | null) => funcionarios.filter((p) => (lista?.some((e) => e.funcionarioId === p.id) || p.jornadaTrabalhoId) && (!setor || setorDe(p) === setor));
  const pessoas = todasPessoas(escala);
  const grupos = setores.map((s) => ({ setor: s, gente: pessoas.filter((p) => setorDe(p) === s) })).filter((g) => g.gente.length);

  const imprimirEscala = async () => {
    setErro(null);
    // A janela abre já no clique (senão o navegador bloqueia) e recebe a escala quando ela chegar.
    const w = window.open('', '_blank', 'width=1100,height=760');
    if (!w) { setErro('O navegador bloqueou a janela de impressão. Libere pop-ups para este site e tente de novo.'); return; }
    w.document.write('<p style="font-family:Arial">Preparando a escala…</p>');
    let ini = dias[0]; let fim = dias[6]; let titulo = `Escala de trabalho — semana de ${new Date(`${dias[0]}T12:00:00`).toLocaleDateString('pt-BR')} a ${new Date(`${dias[6]}T12:00:00`).toLocaleDateString('pt-BR')}`;
    if (imprimir === 'mes') {
      const d = new Date(`${de}T12:00:00`); const a = d.getFullYear(); const m = d.getMonth();
      ini = `${a}-${String(m + 1).padStart(2, '0')}-01`; fim = `${a}-${String(m + 1).padStart(2, '0')}-${String(new Date(a, m + 1, 0).getDate()).padStart(2, '0')}`;
      titulo = `Escala de trabalho — ${d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}`;
    }
    try {
      const { data } = await api.get<Escala[]>('/rh/escala', { params: { de: ini, ate: fim } });
      const gente = todasPessoas(data).map((p) => ({ id: p.id, nome: p.nome, setor: setorDe(p) }));
      w.document.open();
      w.document.write(htmlImpressao({ titulo, subtitulo: `Setor: ${setor || 'todos'} · Entrada, saída para o intervalo, volta do intervalo e saída`, de: ini, ate: fim, pessoas: gente, escala: data }));
      w.document.close();
      setTimeout(() => { w.focus(); w.print(); }, 300);
    } catch (e) { w.close(); setErro(msgErro(e, 'Não foi possível montar a impressão.')); }
  };

  return (
    <Panel>
      <SectionTitle kicker="Escala" right={<div className="flex flex-wrap gap-2"><button className={botao2} onClick={() => semana(-1)}>‹ Semana</button><button className={botao2} onClick={() => semana(1)}>Semana ›</button><button className={botao} onClick={gerar}>Gerar 4 semanas</button></div>}>Semana de {new Date(`${dias[0]}T12:00:00`).toLocaleDateString('pt-BR')}</SectionTitle>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <select className={campo} value={setor} onChange={(e) => setSetor(e.target.value)} aria-label="Setor"><option value="">Todos os setores</option>{setores.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        <select className={campo} value={imprimir} onChange={(e) => setImprimir(e.target.value as 'semana' | 'mes')} aria-label="O que imprimir"><option value="semana">Imprimir esta semana</option><option value="mes">Imprimir o mês inteiro</option></select>
        <button className={botao2} onClick={imprimirEscala} disabled={!pessoas.length}>🖨 Imprimir escala</button>
        <button className={botao2} onClick={() => setNovaFerias(novaFerias ? null : { funcionarioId: '', de: dias[0], ate: dias[6] })}>🌴 Lançar férias</button>
      </div>
      {novaFerias && (
        <div className="mb-2 flex flex-wrap items-end gap-2 rounded-[12px] border border-white/[0.08] p-3 text-[12.5px] text-white/75">
          <label className="flex flex-col text-[10.5px] text-white/45">Pessoa<select className={campo} value={novaFerias.funcionarioId} onChange={(e) => setNovaFerias({ ...novaFerias, funcionarioId: e.target.value })} aria-label="Pessoa em férias"><option value="">Escolha…</option>{funcionarios.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}</select></label>
          <label className="flex flex-col text-[10.5px] text-white/45">Primeiro dia<input type="date" className={campo} value={novaFerias.de} onChange={(e) => setNovaFerias({ ...novaFerias, de: e.target.value })} aria-label="Primeiro dia de férias" /></label>
          <label className="flex flex-col text-[10.5px] text-white/45">Último dia<input type="date" className={campo} value={novaFerias.ate} onChange={(e) => setNovaFerias({ ...novaFerias, ate: e.target.value })} aria-label="Último dia de férias" /></label>
          <button className={botao} onClick={salvarFerias} disabled={!novaFerias.funcionarioId}>Salvar férias</button><button className={botao2} onClick={() => setNovaFerias(null)}>Cancelar</button>
          <span className="w-full text-[11px] text-white/40">De 5 a 30 dias. Os dias ficam marcados como Férias, &quot;Gerar 4 semanas&quot; não escala por cima e o banco de horas não conta falta.</span>
        </div>
      )}
      {pedidos.length > 0 && (
        <div className="mb-2 rounded-[12px] border border-white/[0.08] p-3 text-[12.5px] text-white/75">
          <div className="mb-2 text-[10.5px] uppercase tracking-wide text-white/45">Pedidos de férias aguardando ({pedidos.length})</div>
          <div className="flex flex-col gap-2">
            {pedidos.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <span>🌴 {p.nome}: {new Date(`${p.de}T12:00:00`).toLocaleDateString('pt-BR')} a {new Date(`${p.ate}T12:00:00`).toLocaleDateString('pt-BR')} ({p.dias} dias){p.observacao ? <span className="text-white/45"> · {p.observacao}</span> : null}</span>
                {recusando?.id === p.id ? (
                  <>
                    <input className={campo} value={recusando.motivo} onChange={(e) => setRecusando({ id: p.id, motivo: e.target.value })} maxLength={300} placeholder="Motivo da recusa" aria-label={`Motivo da recusa das férias de ${p.nome}`} />
                    <button className={botao} onClick={recusarPedido} disabled={recusando.motivo.trim().length < 5}>Confirmar recusa</button>
                    <button className={botao2} onClick={() => setRecusando(null)}>Voltar</button>
                  </>
                ) : (
                  <>
                    <button className={botao} onClick={() => aprovarPedido(p.id)} aria-label={`Aprovar férias de ${p.nome}`}>Aprovar</button>
                    <button className={botao2} onClick={() => setRecusando({ id: p.id, motivo: '' })} aria-label={`Recusar férias de ${p.nome}`}>Recusar</button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {ferias.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2 text-[12px]">
          {ferias.map((f) => (
            <span key={f.id} className="inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-200">
              🌴 {f.nome}: {new Date(`${f.de}T12:00:00`).toLocaleDateString('pt-BR')} a {new Date(`${f.ate}T12:00:00`).toLocaleDateString('pt-BR')}
              <button className="text-white/50 hover:text-white" onClick={() => cancelarFerias(f.id)} aria-label={`Cancelar férias de ${f.nome}`}>cancelar</button>
            </span>
          ))}
        </div>
      )}
      <Aviso erro={erro} ok={ok} />
      {escala === null ? <Carregando /> : pessoas.length === 0 ? <EmptyState title="Ninguém com jornada" description={setor ? 'Ninguém deste setor tem escala. Troque o setor ou aplique uma jornada.' : 'Aplique uma jornada às pessoas na aba Jornadas e gere a escala.'} /> : (
        <div className="overflow-x-auto mt-2"><table className="w-full text-[12px] text-white/75">
          <thead className="text-left text-white/40"><tr><th className={th}>Pessoa</th>{dias.map((d) => <th key={d} className={th}>{DIAS[new Date(`${d}T12:00:00`).getDay()]} {d.slice(8)}</th>)}</tr></thead>
          {grupos.map((g) => (
            <tbody key={g.setor}>
              {grupos.length > 1 && <tr><td colSpan={8} className="pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-[#A78BFA]">{g.setor}</td></tr>}
              {g.gente.map((p) => (
                <tr key={p.id} className={tr}>
                  <td className="py-2 pr-3 whitespace-nowrap">{p.nome}</td>
                  {dias.map((d) => { const e = escala.find((x) => x.funcionarioId === p.id && x.data === d); const [l1, l2] = e && !e.folga ? linhasDoDia(e) : ['', null]; return (
                    <td key={d} className="pr-2">
                      <button className={`w-full rounded-[8px] px-2 py-1 text-left leading-tight ${e?.origem === 'FERIAS' ? 'bg-emerald-500/10 text-emerald-200' : e?.folga ? 'bg-white/[0.03] text-white/40' : e ? 'bg-[#7C3AED]/15 text-white' : 'text-white/25'} ${e?.origem === 'MANUAL' ? 'ring-1 ring-amber-400/50' : ''}`}
                        onClick={() => { const h = comIntervalo({ entrada: e?.entrada ?? '08:00', saida: e?.saida ?? '17:00', intervaloMin: e ? e.intervaloMin : 60, saidaIntervalo: e?.saidaIntervalo, voltaIntervalo: e?.voltaIntervalo }); setEditando({ funcionarioId: p.id, data: d, folga: e?.folga ?? false, entrada: h.entrada ?? '08:00', saida: h.saida ?? '17:00', saidaIntervalo: h.saidaIntervalo, voltaIntervalo: h.voltaIntervalo }); }}>
                        {e ? (e.origem === 'FERIAS' ? 'Férias' : e.folga ? 'Folga' : <>{l1}{l2 && <span className="block text-white/60">{l2}</span>}</>) : '—'}
                      </button>
                    </td>
                  ); })}
                </tr>
              ))}
            </tbody>
          ))}
        </table></div>
      )}
      {editando && (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-[12px] border border-white/[0.08] p-3 text-[12.5px] text-white/75">
          <b className="self-center text-white">{funcionarios.find((x) => x.id === editando.funcionarioId)?.nome} · {new Date(`${editando.data}T12:00:00`).toLocaleDateString('pt-BR')}</b>
          <label className="flex items-center gap-1 self-center"><input type="checkbox" checked={editando.folga} onChange={(e) => setEditando({ ...editando, folga: e.target.checked })} /> Folga</label>
          {!editando.folga && <><CamposHorarios v={editando} onChange={(h) => setEditando({ ...editando, ...h })} /><span className="pb-2 text-white/40">{hhmm(previstoMin({ ...editando, intervaloMin: 0 }))}</span></>}
          <button className={botao} onClick={salvarDia}>Salvar dia</button><button className={botao2} onClick={() => setEditando(null)}>Cancelar</button>
          <span className="w-full text-[11px] text-white/40">Ajuste manual fica marcado e não é trocado ao gerar de novo. Sem intervalo? Deixe a saída e a volta do intervalo em branco.</span>
        </div>
      )}
    </Panel>
  );
}

function Banco() {
  const { funcionarios } = useFuncionarios();
  const [periodo, setPeriodo] = useState(mesAnterior());
  const [saldos, setSaldos] = useState<Array<{ funcionarioId: string; nome: string; saldoMin: number; saldo: string; aVencerMin: number }> | null>(null);
  const [l, setL] = useState({ funcionarioId: '', data: hoje(), horas: '', tipo: 'COMPENSACAO', observacao: '' });
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get('/rh/banco-horas/saldos').then(({ data }) => setSaldos(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const apurar = async () => {
    setErro(null); setOk(null);
    try { const { data } = await api.post('/rh/banco-horas/apurar', { periodo }); setOk(`Mês ${periodo} apurado: ${data.dias} dia(s) lançado(s) para ${data.porPessoa.length} pessoa(s).`); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível apurar.')); }
  };
  const lancar = async () => {
    setErro(null); setOk(null);
    const [h, m] = l.horas.includes(':') ? l.horas.split(':').map(Number) : [Number(l.horas.replace(',', '.')), 0];
    const minutos = Math.round((h || 0) * 60 + (m || 0));
    try { await api.post('/rh/banco-horas/lancamentos', { funcionarioId: l.funcionarioId, data: l.data, minutos, tipo: l.tipo, observacao: l.observacao }); setOk('Lançamento feito.'); setL({ ...l, horas: '', observacao: '' }); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível lançar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Banco de horas">Saldos e lançamentos</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" className={campo} value={periodo} onChange={(e) => setPeriodo(e.target.value)} aria-label="Mês a apurar" />
        <button className={botao} onClick={apurar}>Apurar o mês pelo ponto</button>
        <span className="text-[11.5px] text-white/40">Compara as batidas com a escala; dentro da tolerância conta zero.</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <select className={campo} value={l.funcionarioId} onChange={(e) => setL({ ...l, funcionarioId: e.target.value })} aria-label="Pessoa"><option value="">Pessoa…</option>{funcionarios.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}</select>
        <select className={campo} value={l.tipo} onChange={(e) => setL({ ...l, tipo: e.target.value })} aria-label="Tipo"><option value="COMPENSACAO">Folga compensada (tira do saldo)</option><option value="PAGAMENTO">Pago na folha (tira do saldo)</option><option value="AJUSTE">Ajuste (soma)</option></select>
        <input type="date" className={campo} value={l.data} onChange={(e) => setL({ ...l, data: e.target.value })} aria-label="Data" />
        <input className={`${campo} w-24`} value={l.horas} onChange={(e) => setL({ ...l, horas: e.target.value })} placeholder="hh:mm" aria-label="Horas" />
        <input className={`${campo} w-64`} value={l.observacao} onChange={(e) => setL({ ...l, observacao: e.target.value })} placeholder="Motivo" aria-label="Motivo" />
        <button className={botao2} onClick={lancar} disabled={!l.funcionarioId || !l.horas || l.observacao.trim().length < 3}>Lançar</button>
      </div>
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {saldos === null ? <Carregando /> : saldos.length === 0 ? <EmptyState title="Sem banco de horas ainda" description="Apure um mês para começar." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Pessoa</th><th className={th}>Saldo</th><th className={th}>Vence em breve</th></tr></thead>
          <tbody>{saldos.map((s) => <tr key={s.funcionarioId} className={tr}><td className="py-2 pr-3">{s.nome}</td><td className={`pr-3 ${s.saldoMin < 0 ? 'text-red-300' : 'text-emerald-300'}`}>{s.saldo}</td><td className="pr-3">{s.aVencerMin ? <Badge tone="amber">{hhmm(s.aVencerMin)}</Badge> : '—'}</td></tr>)}</tbody>
        </table>
      )}
    </Panel>
  );
}

function ExportarFolha() {
  const [periodo, setPeriodo] = useState(mesAnterior());
  const [linhas, setLinhas] = useState<Array<{ funcionarioId: string; nome: string; cpf: string | null; matricula: string | null; diasTrabalhados: number; faltas: number; atrasoMin: number; extra50Min: number; extra100Min: number; noturnoMin: number; bancoSaldoMin: number }> | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => { setLinhas(null); api.get('/rh/folha-exportacao', { params: { periodo } }).then(({ data }) => setLinhas(data)).catch((e) => setErro(msgErro(e, 'Não foi possível montar a exportação.'))); }, [periodo]);
  const baixar = async () => {
    try {
      const { blob, nome } = await api.download(`/rh/folha-exportacao?periodo=${periodo}&formato=csv`);
      const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = nome || `folha-${periodo}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setErro(msgErro(e, 'Não foi possível baixar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Exportar para a folha" right={<button className={botao} onClick={baixar} disabled={!linhas?.length}>Baixar CSV</button>}>Eventos do mês por pessoa</SectionTitle>
      <div className="flex items-center gap-2"><input type="month" className={campo} value={periodo} onChange={(e) => setPeriodo(e.target.value)} aria-label="Mês" /><span className="text-[11.5px] text-white/40">Mês {mesAtual() === periodo ? 'em andamento' : 'fechado'} · CSV com ; para Excel e sistemas de folha.</span></div>
      <div className="mt-2"><Aviso erro={erro} /></div>
      {linhas === null ? <Carregando /> : linhas.length === 0 ? <EmptyState title="Nada no mês" description="Sem batidas de ponto no período." /> : (
        <div className="overflow-x-auto"><table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Pessoa</th><th className={th}>Matrícula</th><th className={th}>Dias</th><th className={th}>Faltas</th><th className={th}>Atrasos</th><th className={th}>Extra 50%</th><th className={th}>Extra 100%</th><th className={th}>Noturno</th><th className={th}>Banco</th></tr></thead>
          <tbody>{linhas.map((x) => <tr key={x.funcionarioId} className={tr}><td className="py-2 pr-3">{x.nome}</td><td className="pr-3">{x.matricula ?? '—'}</td><td className="pr-3">{x.diasTrabalhados}</td><td className="pr-3">{x.faltas}</td><td className="pr-3">{hhmm(x.atrasoMin)}</td><td className="pr-3">{hhmm(x.extra50Min)}</td><td className="pr-3">{hhmm(x.extra100Min)}</td><td className="pr-3">{hhmm(x.noturnoMin)}</td><td className="pr-3">{hhmm(x.bancoSaldoMin)}</td></tr>)}</tbody>
        </table></div>
      )}
    </Panel>
  );
}
