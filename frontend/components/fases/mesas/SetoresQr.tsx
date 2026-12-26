'use client';

/**
 * Fase 5 — setores de produção (cozinha, bar…) com a impressão de cada um, fila de impressão
 * (estação do setor imprime pelo navegador) e QR das mesas (cardápio e pedido pelo celular).
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { Aviso, Carregando, SeletorFilial, botao, botao2, campo, msgErro, th, tr, useFiliais } from '../base';

type Setor = { id: string; nome: string; filialId: string | null; categoriaIds: string[]; produtoIds: string[]; impressao: 'NAVEGADOR' | 'REDE'; impressoraEndereco: string | null; colunas: number; ativo: boolean; ordem: number };
type Ticket = { id: string; status: string; conteudo: string; createdAt: string; tentativas: number; motivo: string | null; setor: { id: string; nome: string; impressao: string } | null };
type Qr = { id: string; filialId: string; mesa: string | null; token: string; permitePedido: boolean; categoriaIds: string[]; ativo: boolean; tokenMonitor: string | null; monitorTema: 'ESCURO' | 'CLARO'; monitorPix: boolean };
type Categoria = { id: string; nome: string };

function useCategorias() {
  const [cats, setCats] = useState<Categoria[]>([]);
  useEffect(() => { api.get('/categorias').then(({ data }) => setCats(Array.isArray(data) ? data : data?.categorias ?? [])).catch(() => setCats([])); }, []);
  return cats;
}

export default function SetoresQr() {
  const filiais = useFiliais();
  const cats = useCategorias();
  return (
    <div className="space-y-4">
      <Setores filiais={filiais} cats={cats} />
      <FilaImpressao filiais={filiais} />
      <QrMesas filiais={filiais} cats={cats} />
    </div>
  );
}

const SETOR_VAZIO = { id: '', nome: '', filialId: '', categoriaIds: [] as string[], impressao: 'NAVEGADOR' as 'NAVEGADOR' | 'REDE', impressoraEndereco: '', colunas: 48, ativo: true, ordem: 0, produtoIds: [] as string[] };

function Setores({ filiais, cats }: { filiais: Array<{ id: string; nome: string }>; cats: Categoria[] }) {
  const [lista, setLista] = useState<Setor[] | null>(null);
  const [f, setF] = useState(SETOR_VAZIO);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Setor[]>('/cozinha/setores').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const salvar = async () => {
    setErro(null); setOk(null);
    const corpo = { nome: f.nome, filialId: f.filialId || null, categoriaIds: f.categoriaIds, produtoIds: f.produtoIds, impressao: f.impressao, impressoraEndereco: f.impressao === 'REDE' ? f.impressoraEndereco || null : null, colunas: f.colunas, ativo: f.ativo, ordem: f.ordem };
    try {
      if (f.id) await api.put(`/cozinha/setores/${f.id}`, corpo); else await api.post('/cozinha/setores', corpo);
      setOk('Setor salvo.'); setF(SETOR_VAZIO); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Setores de produção">Cada pedido vai para o setor certo</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <input className={campo} value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Nome (Cozinha, Bar…)" aria-label="Nome do setor" />
        <SeletorFilial value={f.filialId} onChange={(v) => setF({ ...f, filialId: v })} filiais={filiais} todas />
        <select className={campo} value="" onChange={(e) => e.target.value && !f.categoriaIds.includes(e.target.value) && setF({ ...f, categoriaIds: [...f.categoriaIds, e.target.value] })} aria-label="Grupo de produtos">
          <option value="">+ Grupo de produtos</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
        <select className={campo} value={f.impressao} onChange={(e) => setF({ ...f, impressao: e.target.value as 'NAVEGADOR' | 'REDE' })} aria-label="Como imprime">
          <option value="NAVEGADOR">Imprime pelo navegador da estação</option><option value="REDE">Impressora de rede (IP)</option>
        </select>
        {f.impressao === 'REDE' && <input className={campo} value={f.impressoraEndereco} onChange={(e) => setF({ ...f, impressoraEndereco: e.target.value })} placeholder="192.168.0.50:9100" aria-label="Endereço da impressora" />}
        <select className={campo} value={f.colunas} onChange={(e) => setF({ ...f, colunas: Number(e.target.value) })} aria-label="Largura do papel"><option value={48}>80 mm (48 col.)</option><option value={32}>58 mm (32 col.)</option></select>
        <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={f.ativo} onChange={(e) => setF({ ...f, ativo: e.target.checked })} /> Ativo</label>
        <button className={botao} onClick={salvar}>{f.id ? 'Salvar alteração' : 'Criar setor'}</button>
        {f.id && <button className={botao2} onClick={() => setF(SETOR_VAZIO)}>Novo</button>}
      </div>
      {f.categoriaIds.length > 0 && <div className="flex flex-wrap gap-1 mt-2">{f.categoriaIds.map((id) => <button key={id} onClick={() => setF({ ...f, categoriaIds: f.categoriaIds.filter((x) => x !== id) })}><Badge tone="accent">{cats.find((c) => c.id === id)?.nome ?? id} ✕</Badge></button>)}</div>}
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhum setor" description="Sem setor, todos os pedidos vão para a tela da Cozinha. Crie Cozinha e Bar para separar." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Setor</th><th className={th}>Loja</th><th className={th}>Grupos</th><th className={th}>Impressão</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((s) => (
            <tr key={s.id} className={tr}>
              <td className="py-2 pr-3">{s.nome}</td><td className="pr-3">{filiais.find((x) => x.id === s.filialId)?.nome ?? 'Todas'}</td>
              <td className="pr-3">{s.categoriaIds.map((id) => cats.find((c) => c.id === id)?.nome ?? '—').join(', ') || '—'}{s.produtoIds.length ? ` + ${s.produtoIds.length} produto(s)` : ''}</td>
              <td className="pr-3">{s.impressao === 'REDE' ? `Rede ${s.impressoraEndereco ?? ''}` : 'Navegador'} · {s.colunas} col.</td>
              <td className="pr-3"><Badge tone={s.ativo ? 'emerald' : 'neutral'}>{s.ativo ? 'Ativo' : 'Inativo'}</Badge></td>
              <td><button className="text-[#A78BFA] hover:underline" onClick={() => setF({ id: s.id, nome: s.nome, filialId: s.filialId ?? '', categoriaIds: s.categoriaIds, produtoIds: s.produtoIds, impressao: s.impressao, impressoraEndereco: s.impressoraEndereco ?? '', colunas: s.colunas, ativo: s.ativo, ordem: s.ordem })}>Editar</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

function imprimirNoNavegador(texto: string) {
  const w = window.open('', '_blank', 'width=420,height=600');
  if (!w) return false;
  const pre = w.document.createElement('pre');
  pre.textContent = texto;
  pre.style.cssText = 'font: 13px/1.35 monospace; margin: 0; white-space: pre-wrap;';
  w.document.title = 'Pedido';
  w.document.body.style.margin = '4mm';
  w.document.body.appendChild(pre);
  w.focus(); w.print(); setTimeout(() => w.close(), 500);
  return true;
}

function FilaImpressao({ filiais }: { filiais: Array<{ id: string; nome: string }> }) {
  const [filialId, setFilialId] = useState('');
  const [lista, setLista] = useState<Ticket[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => { if (!filialId && filiais[0]) setFilialId(filiais[0].id); }, [filiais, filialId]);
  const carregar = useCallback(() => {
    if (!filialId) return;
    api.get<Ticket[]>('/cozinha/impressao/pendentes', { params: { filialId } }).then(({ data }) => { setLista(data); setErro(null); }).catch((e) => setErro(msgErro(e, 'Não foi possível carregar a fila.')));
  }, [filialId]);
  useEffect(() => { carregar(); const t = setInterval(carregar, 15_000); return () => clearInterval(t); }, [carregar]);
  const imprimir = async (t: Ticket) => {
    setErro(null); setOk(null);
    const foi = imprimirNoNavegador(t.conteudo);
    try {
      await api.post(`/cozinha/impressao/${t.id}/confirmar`, foi ? { ok: true } : { ok: false, motivo: 'Janela de impressão bloqueada pelo navegador' });
      setOk(foi ? 'Enviado para a impressora.' : null); if (!foi) setErro('O navegador bloqueou a janela de impressão. Libere pop-ups para este site.');
      carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível confirmar.')); }
  };
  const reimprimir = async (t: Ticket) => {
    try { await api.post(`/cozinha/impressao/${t.id}/reimprimir`); setOk('Reimpressão na fila.'); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível reimprimir.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Fila de impressão" right={<SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} />}>Pedidos esperando papel</SectionTitle>
      <Aviso erro={erro} ok={ok} />
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Fila vazia" description="Pedidos lançados nas mesas e no delivery aparecem aqui até serem impressos." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-2">
          <thead className="text-left text-white/40"><tr><th className={th}>Setor</th><th className={th}>Pedido</th><th className={th}>Quando</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((t) => (
            <tr key={t.id} className={tr}>
              <td className="py-2 pr-3">{t.setor?.nome ?? 'Sem setor'}</td>
              <td className="pr-3"><pre className="text-[11px] text-white/60 whitespace-pre-wrap max-h-24 overflow-hidden">{t.conteudo.split('\n').slice(0, 5).join('\n')}</pre></td>
              <td className="pr-3">{formatDateTime(t.createdAt)}</td>
              <td className="pr-3">{t.status === 'FALHOU' ? <Badge tone="red">Falhou ({t.tentativas}) {t.motivo ?? ''}</Badge> : <Badge tone="amber">Pendente</Badge>}</td>
              <td className="whitespace-nowrap">{t.setor?.impressao === 'REDE' ? <span className="text-white/40 mr-3">Agente local imprime</span> : <button className="text-[#A78BFA] hover:underline mr-3" onClick={() => imprimir(t)}>Imprimir</button>}
                <button className="text-white/50 hover:text-white" onClick={() => reimprimir(t)}>Reimprimir</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

function QrMesas({ filiais, cats }: { filiais: Array<{ id: string; nome: string }>; cats: Categoria[] }) {
  const [lista, setLista] = useState<Qr[] | null>(null);
  const [f, setF] = useState({ filialId: '', mesa: '', permitePedido: true, categoriaIds: [] as string[] });
  const [imagem, setImagem] = useState<{ link: string; mesa: string | null; imagem: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => { if (!f.filialId && filiais[0]) setF((x) => ({ ...x, filialId: filiais[0].id })); }, [filiais, f.filialId]);
  const carregar = useCallback(() => { api.get<Qr[]>('/cardapio/qr').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const criar = async () => {
    setErro(null); setOk(null);
    try { await api.post('/cardapio/qr', { filialId: f.filialId, mesa: f.mesa.trim() || null, permitePedido: f.permitePedido && !!f.mesa.trim(), categoriaIds: f.categoriaIds }); setOk('QR salvo.'); setF({ ...f, mesa: '' }); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível salvar o QR.')); }
  };
  const ver = async (q: Qr) => {
    try { const { data } = await api.get(`/cardapio/qr/${q.id}/imagem`, { params: { origem: window.location.origin } }); setImagem(data); } catch (e) { setErro(msgErro(e, 'Não foi possível gerar a imagem.')); }
  };
  const desativar = async (q: Qr) => {
    if (!window.confirm(`Desativar o QR ${q.mesa ? `da mesa ${q.mesa}` : 'do cardápio'}? O código impresso deixa de abrir.`)) return;
    try { await api.post(`/cardapio/qr/${q.id}/desativar`); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível desativar.')); }
  };
  // 26/12 — monitor fixo na mesa: endereço próprio (não é o do QR impresso), aberto no navegador do monitor.
  const [monitor, setMonitor] = useState<{ mesa: string; link: string } | null>(null);
  const verMonitor = (q: Qr) => q.tokenMonitor && setMonitor({ mesa: q.mesa ?? '', link: `${window.location.origin}/cardapio/monitor/${q.tokenMonitor}` });
  const ligarMonitor = async (q: Qr, ligar: boolean) => {
    if (!ligar && !window.confirm(`Desligar o monitor da mesa ${q.mesa}? O endereço dele deixa de abrir.`)) return;
    setErro(null); setOk(null);
    try {
      const { data } = await api.post<Qr>(`/cardapio/qr/${q.id}/monitor`, { ligar });
      if (ligar) verMonitor(data); else setMonitor(null);
      setOk(ligar ? 'Monitor ligado. Abra o endereço no monitor da mesa.' : 'Monitor desligado.'); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível mudar o monitor.')); }
  };
  const configurarMonitores = async (d: { tema?: string; pix?: boolean }) => {
    setErro(null); setOk(null);
    try { await api.put('/cardapio/monitor/config', { filialId: f.filialId, ...d }); setOk('Salvo. A mudança aparece nas telas das mesas em até 5 minutos.'); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  const daLoja = (lista ?? []).filter((q) => q.filialId === f.filialId);
  const copiar = async () => { if (!monitor) return; try { await navigator.clipboard.writeText(monitor.link); setOk('Endereço copiado.'); } catch { setErro('Não foi possível copiar. Selecione o endereço e copie.'); } };
  const imprimirQr = () => {
    if (!imagem) return;
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) return;
    const d = w.document;
    const t = d.createElement('h2'); t.textContent = imagem.mesa ? `Mesa ${imagem.mesa}` : 'Cardápio'; t.style.cssText = 'font-family:sans-serif;text-align:center';
    const img = d.createElement('img'); img.src = imagem.imagem; img.style.cssText = 'display:block;margin:0 auto;width:300px';
    const p = d.createElement('p'); p.textContent = 'Aponte a câmera do celular para ver o cardápio'; p.style.cssText = 'font-family:sans-serif;text-align:center';
    d.body.append(t, img, p);
    img.onload = () => { w.focus(); w.print(); };
  };
  return (
    <Panel>
      <SectionTitle kicker="QR e monitor das mesas">Cardápio e pedido pelo celular ou pelo monitor</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <SeletorFilial value={f.filialId} onChange={(v) => setF({ ...f, filialId: v })} filiais={filiais} />
        <input className={`${campo} w-32`} value={f.mesa} onChange={(e) => setF({ ...f, mesa: e.target.value })} placeholder="Mesa (vazio = só ver)" aria-label="Mesa" />
        <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={f.permitePedido} onChange={(e) => setF({ ...f, permitePedido: e.target.checked })} /> Cliente pode pedir (o garçom confirma)</label>
        <select className={campo} value="" onChange={(e) => e.target.value && !f.categoriaIds.includes(e.target.value) && setF({ ...f, categoriaIds: [...f.categoriaIds, e.target.value] })} aria-label="Grupos no cardápio">
          <option value="">Grupos: os que vão p/ cozinha</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
        <button className={botao} onClick={criar} disabled={!f.filialId}>Gerar QR</button>
      </div>
      {f.categoriaIds.length > 0 && <div className="flex flex-wrap gap-1 mt-2">{f.categoriaIds.map((id) => <button key={id} onClick={() => setF({ ...f, categoriaIds: f.categoriaIds.filter((x) => x !== id) })}><Badge tone="accent">{cats.find((c) => c.id === id)?.nome ?? id} ✕</Badge></button>)}</div>}
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {imagem && (
        <div className="mt-3 flex flex-wrap items-center gap-4 rounded-[12px] border border-white/[0.08] p-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imagem.imagem} alt={`QR ${imagem.mesa ? `da mesa ${imagem.mesa}` : 'do cardápio'}`} className="w-40 h-40 rounded-[8px] bg-white p-1" />
          <div className="space-y-2 text-[12.5px] text-white/70">
            <p className="font-semibold text-white">{imagem.mesa ? `Mesa ${imagem.mesa}` : 'Cardápio (só ver)'}</p>
            <p className="break-all text-white/45">{imagem.link}</p>
            <div className="flex gap-2"><button className={botao} onClick={imprimirQr}>Imprimir</button><button className={botao2} onClick={() => setImagem(null)}>Fechar</button></div>
          </div>
        </div>
      )}
      {monitor && (
        <div className="mt-3 rounded-[12px] border border-[#7C3AED]/40 bg-[#7C3AED]/[0.06] p-3 text-[12.5px] text-white/70 space-y-2">
          <p className="font-semibold text-white">Monitor da mesa {monitor.mesa}</p>
          <p>Abra este endereço no navegador do monitor que fica na mesa e deixe em tela cheia. Não use em QR impresso: por ele dá para ver e pagar a conta.</p>
          <p className="break-all text-white">{monitor.link}</p>
          <div className="flex gap-2"><a className={`${botao} inline-flex items-center`} href={monitor.link} target="_blank" rel="noreferrer">Abrir monitor</a><button className={botao2} onClick={copiar}>Copiar endereço</button><button className={botao2} onClick={() => setMonitor(null)}>Fechar</button></div>
        </div>
      )}
      {daLoja.some((q) => q.ativo) && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[12.5px] text-white/60">
          <span className="font-semibold text-white/80">Telas do cliente nesta loja</span>
          <label className="flex items-center gap-2">Cor <select className={campo} aria-label="Cor das telas do cliente" value={daLoja[0].monitorTema} onChange={(e) => configurarMonitores({ tema: e.target.value })}><option value="ESCURO">Escura</option><option value="CLARO">Clara</option></select></label>
          {daLoja.some((q) => q.tokenMonitor) && <label className="flex items-center gap-2"><input type="checkbox" checked={daLoja[0].monitorPix} onChange={(e) => configurarMonitores({ pix: e.target.checked })} /> Cliente pode pagar com PIX no monitor (precisa do Asaas ou Mercado Pago conectado)</label>}
        </div>
      )}
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhum QR" description="Gere um QR por mesa para o cliente ver o cardápio e pedir pelo celular." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Loja</th><th className={th}>Mesa</th><th className={th}>Pedido pelo celular</th><th className={th}>Monitor na mesa</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((q) => (
            <tr key={q.id} className={tr}>
              <td className="py-2 pr-3">{filiais.find((x) => x.id === q.filialId)?.nome ?? '—'}</td><td className="pr-3">{q.mesa ?? 'Só cardápio'}</td>
              <td className="pr-3">{q.permitePedido ? 'Sim' : 'Não'}</td>
              <td className="pr-3 whitespace-nowrap">{!q.mesa || !q.ativo ? '—' : q.tokenMonitor ? <><button className="text-[#A78BFA] hover:underline mr-3" onClick={() => verMonitor(q)}>Ver endereço</button><button className="text-white/50 hover:text-white" onClick={() => ligarMonitor(q, false)}>Desligar</button></> : <button className="text-[#A78BFA] hover:underline" onClick={() => ligarMonitor(q, true)}>Ligar monitor</button>}</td><td className="pr-3"><Badge tone={q.ativo ? 'emerald' : 'neutral'}>{q.ativo ? 'Ativo' : 'Desativado'}</Badge></td>
              <td className="whitespace-nowrap">{q.ativo && <><button className="text-[#A78BFA] hover:underline mr-3" onClick={() => ver(q)}>Ver QR</button><button className="text-white/50 hover:text-white" onClick={() => desativar(q)}>Desativar</button></>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}
