'use client';

/**
 * Fase 7 — Delivery próprio e iFood: pedidos do dia por etapa, novo pedido (telefone/WhatsApp/balcão),
 * avanço de status, receber no caixa (mesmo POST /vendas do PDV), entregadores e acerto.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle, TabsPill } from '@/components/ui';
import { formatBRL, formatDateTime } from '@/lib/format';
import { Aviso, BuscaProduto, Carregando, SeletorFilial, botao, botao2, campo, chave, diasAtras, hoje, msgErro, num, th, tr, useFiliais, type ProdutoResumo } from '../base';

type Pedido = {
  id: string; numero: number; origem: string; externoNumero: string | null; modalidade: string; status: string; clienteNome: string; telefone: string | null;
  endereco: Record<string, string> | null; bairro: string | null; taxaEntrega: number; subtotal: number; total: number; prePago: boolean; pagamentoPrevisto: string | null;
  trocoPara: number | null; entregador: string | null; tokenAcompanhamento?: string | null; contaPaga: boolean; previsaoEm: string | null; createdAt: string;
  itens: Array<{ nome: string; quantidade: number; observacao: string | null; cozinha: string | null }>;
};
type Entregador = { id: string; nome: string; telefone: string | null; veiculo: string | null; filialId: string | null; ativo: boolean };

const NOME_STATUS: Record<string, { r: string; t: 'amber' | 'accent' | 'emerald' | 'neutral' | 'red' }> = {
  RECEBIDO: { r: 'Recebido', t: 'amber' }, CONFIRMADO: { r: 'Confirmado', t: 'accent' }, PREPARANDO: { r: 'Preparando', t: 'accent' }, PRONTO: { r: 'Pronto', t: 'emerald' },
  SAIU: { r: 'Saiu p/ entrega', t: 'accent' }, ENTREGUE: { r: 'Entregue', t: 'neutral' }, CANCELADO: { r: 'Cancelado', t: 'red' },
};
const PROXIMO: Record<string, string[]> = { RECEBIDO: ['CONFIRMADO', 'PREPARANDO'], CONFIRMADO: ['PREPARANDO'], PREPARANDO: ['PRONTO'], PRONTO: ['SAIU', 'ENTREGUE'], SAIU: ['ENTREGUE'] };
const ORIGEM: Record<string, string> = { BALCAO: 'Balcão', TELEFONE: 'Telefone', WHATSAPP: 'WhatsApp', SITE: 'Site', IFOOD: 'iFood' };

export default function Delivery() {
  const [aba, setAba] = useState<'pedidos' | 'entregadores' | 'acerto'>('pedidos');
  return (
    <div className="space-y-4">
      <TabsPill items={[{ key: 'pedidos', label: 'Pedidos' }, { key: 'entregadores', label: 'Entregadores' }, { key: 'acerto', label: 'Acerto dos entregadores' }]} value={aba} onChange={setAba} />
      {aba === 'pedidos' && <Pedidos />}
      {aba === 'entregadores' && <Entregadores />}
      {aba === 'acerto' && <Acerto />}
    </div>
  );
}

function Pedidos() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [lista, setLista] = useState<Pedido[] | null>(null);
  const [entregadores, setEntregadores] = useState<Entregador[]>([]);
  const [novo, setNovo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [receber, setReceber] = useState<Pedido | null>(null);

  useEffect(() => { if (!filialId && filiais[0]) setFilialId(filiais[0].id); }, [filiais, filialId]);
  useEffect(() => { api.get<Entregador[]>('/delivery/entregadores').then(({ data }) => setEntregadores(data.filter((e) => e.ativo))).catch(() => setEntregadores([])); }, []);
  const carregar = useCallback(() => {
    if (!filialId) return;
    api.get<Pedido[]>('/delivery/pedidos', { params: { filialId, horas: 24 } }).then(({ data }) => { setLista(data); setErro(null); }).catch((e) => setErro(msgErro(e, 'Não foi possível carregar os pedidos.')));
  }, [filialId]);
  useEffect(() => { carregar(); const t = setInterval(carregar, 20_000); return () => clearInterval(t); }, [carregar]);

  const mudar = async (p: Pedido, status: string, extra: Record<string, unknown> = {}) => {
    setOcupado(p.id); setErro(null); setOk(null);
    try { await api.post(`/delivery/pedidos/${p.id}/status`, { status, ...extra }); setOk(`Pedido ${p.numero}: ${NOME_STATUS[status]?.r ?? status}.`); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível mudar o status.')); }
    finally { setOcupado(null); }
  };
  const cancelar = async (p: Pedido) => {
    const motivo = window.prompt(`Motivo do cancelamento do pedido ${p.numero}:`);
    if (!motivo || motivo.trim().length < 3) return;
    let codigoCancelamento: string | undefined;
    if (p.origem === 'IFOOD') {
      const motivos = await api.get<Array<{ codigo: string; descricao: string }>>(`/delivery/pedidos/${p.id}/motivos-cancelamento`).then((r) => r.data).catch(() => []);
      if (motivos.length) {
        const lista = motivos.map((m, i) => `${i + 1}. ${m.descricao}`).join('\n');
        const n = Number(window.prompt(`Motivo exigido pelo iFood (digite o número):\n${lista}`, '1'));
        codigoCancelamento = motivos[n - 1]?.codigo;
        if (!codigoCancelamento) return;
      }
    }
    mudar(p, 'CANCELADO', { motivo: motivo.trim(), codigoCancelamento });
  };
  const sincronizarIfood = async () => {
    setOcupado('ifood'); setErro(null); setOk(null);
    try { const { data } = await api.post('/ifood/sincronizar'); setOk(`iFood: ${data?.importados ?? 0} pedido(s) novo(s)${data?.erros ? `, ${data.erros} com erro` : ''}.`); carregar(); }
    catch (e) { setErro(msgErro(e, 'iFood não respondeu. Confira a conexão na Central de Integrações.')); }
    finally { setOcupado(null); }
  };
  const copiarLink = (p: Pedido) => {
    if (!p.tokenAcompanhamento) return;
    const url = `${window.location.origin}/acompanhar/${p.tokenAcompanhamento}`;
    navigator.clipboard?.writeText(url).then(() => setOk('Link de acompanhamento copiado. Envie ao cliente.')).catch(() => setOk(url));
  };

  const abertos = (lista ?? []).filter((p) => !['ENTREGUE', 'CANCELADO'].includes(p.status));
  const fechados = (lista ?? []).filter((p) => ['ENTREGUE', 'CANCELADO'].includes(p.status));

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} />
          <button className={botao} onClick={() => setNovo((v) => !v)} disabled={!filialId}>{novo ? 'Fechar' : 'Novo pedido'}</button>
          <button className={botao2} onClick={sincronizarIfood} disabled={ocupado === 'ifood'}>{ocupado === 'ifood' ? 'Buscando…' : 'Buscar pedidos do iFood'}</button>
          <span className="text-[11.5px] text-white/40 ml-auto">Atualiza a cada 20 s · últimas 24 h</span>
        </div>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      </Panel>

      {novo && filialId && <NovoPedido filialId={filialId} onCriado={(n) => { setNovo(false); setOk(`Pedido ${n} criado e enviado à cozinha.`); carregar(); }} />}
      {receber && <Receber pedido={receber} onFechar={() => setReceber(null)} onRecebido={() => { setReceber(null); setOk('Pedido recebido no caixa.'); carregar(); }} />}

      <Panel>
        <SectionTitle kicker="Em andamento">{abertos.length} pedido(s)</SectionTitle>
        {lista === null ? <Carregando /> : abertos.length === 0 ? <EmptyState title="Nenhum pedido em andamento" description="Pedidos novos (telefone, WhatsApp, site ou iFood) aparecem aqui." /> : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {abertos.map((p) => (
              <div key={p.id} className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-semibold text-white">#{p.numero}{p.externoNumero ? ` · iFood ${p.externoNumero}` : ''}</span>
                  <Badge tone={NOME_STATUS[p.status]?.t ?? 'neutral'}>{NOME_STATUS[p.status]?.r ?? p.status}</Badge>
                  <span className="ml-auto text-[11px] text-white/40">{ORIGEM[p.origem] ?? p.origem} · {p.modalidade === 'ENTREGA' ? 'Entrega' : 'Retirada'}</span>
                </div>
                <p className="text-[12.5px] text-white/80">{p.clienteNome}{p.telefone ? ` · ${p.telefone}` : ''}</p>
                {p.modalidade === 'ENTREGA' && p.endereco && <p className="text-[11.5px] text-white/50">{[p.endereco.logradouro, p.endereco.numero, p.endereco.complemento, p.bairro ?? p.endereco.bairro].filter(Boolean).join(', ')}</p>}
                <ul className="text-[12px] text-white/70">{p.itens.map((i, k) => <li key={k}>{i.quantidade}× {i.nome}{i.observacao ? <span className="text-white/40"> ({i.observacao})</span> : null}</li>)}</ul>
                <p className="text-[12px] text-white/60">Total {formatBRL(p.total)}{p.taxaEntrega ? ` (entrega ${formatBRL(p.taxaEntrega)})` : ''} · {p.prePago ? 'Pago online' : p.pagamentoPrevisto ? `Paga em ${p.pagamentoPrevisto.toLowerCase()}` : 'Pagamento a combinar'}{p.trocoPara ? ` · troco p/ ${formatBRL(p.trocoPara)}` : ''}</p>
                {p.entregador && <p className="text-[11.5px] text-white/50">Entregador: {p.entregador}</p>}
                <div className="flex flex-wrap gap-2 pt-1">
                  {(PROXIMO[p.status] ?? []).filter((s) => !(s === 'SAIU' && p.modalidade !== 'ENTREGA') && !(s === 'ENTREGUE' && p.status === 'PRONTO' && p.modalidade === 'ENTREGA')).map((s) => (
                    s === 'SAIU' ? (
                      <select key={s} className={campo} disabled={ocupado === p.id} value="" onChange={(e) => e.target.value && mudar(p, 'SAIU', { entregadorId: e.target.value })} aria-label="Saiu com o entregador">
                        <option value="">Saiu com…</option>
                        {entregadores.filter((e) => !e.filialId || e.filialId === filialId).map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
                      </select>
                    ) : <button key={s} className={botao} disabled={ocupado === p.id} onClick={() => mudar(p, s)}>{NOME_STATUS[s].r}</button>
                  ))}
                  {!p.contaPaga && <button className={botao2} onClick={() => setReceber(p)}>Receber no caixa</button>}
                  {p.contaPaga && <Badge tone="emerald">Conta paga</Badge>}
                  {p.tokenAcompanhamento && <button className={botao2} onClick={() => copiarLink(p)}>Link p/ cliente</button>}
                  {p.status !== 'SAIU' && <button className={botao2} disabled={ocupado === p.id} onClick={() => cancelar(p)}>Cancelar</button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {fechados.length > 0 && (
        <Panel>
          <SectionTitle kicker="Encerrados (24 h)">{fechados.length} pedido(s)</SectionTitle>
          <div className="overflow-x-auto"><table className="w-full text-[12.5px] text-white/75">
            <thead className="text-left text-white/40"><tr><th className={th}>Nº</th><th className={th}>Cliente</th><th className={th}>Origem</th><th className={th}>Status</th><th className={th}>Total</th><th className={th}>Pago</th><th className={th}>Pedido em</th></tr></thead>
            <tbody>{fechados.map((p) => (
              <tr key={p.id} className={tr}><td className="py-2 pr-3">#{p.numero}</td><td className="pr-3">{p.clienteNome}</td><td className="pr-3">{ORIGEM[p.origem] ?? p.origem}</td>
                <td className="pr-3"><Badge tone={NOME_STATUS[p.status]?.t ?? 'neutral'}>{NOME_STATUS[p.status]?.r ?? p.status}</Badge></td><td className="pr-3">{formatBRL(p.total)}</td>
                <td className="pr-3">{p.contaPaga ? 'Sim' : p.status === 'CANCELADO' ? '—' : <button className="text-[#A78BFA] hover:underline" onClick={() => setReceber(p)}>Receber</button>}</td><td className="pr-3">{formatDateTime(p.createdAt)}</td></tr>
            ))}</tbody>
          </table></div>
        </Panel>
      )}
    </div>
  );
}

function NovoPedido({ filialId, onCriado }: { filialId: string; onCriado: (numero: number) => void }) {
  const [origem, setOrigem] = useState('TELEFONE');
  const [modalidade, setModalidade] = useState('ENTREGA');
  const [clienteNome, setClienteNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [end, setEnd] = useState({ logradouro: '', numero: '', complemento: '', bairro: '', referencia: '' });
  const [taxa, setTaxa] = useState('');
  const [pagamento, setPagamento] = useState('DINHEIRO');
  const [troco, setTroco] = useState('');
  const [previsao, setPrevisao] = useState('45');
  const [itens, setItens] = useState<Array<{ p: ProdutoResumo; quantidade: string; observacao: string }>>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const total = itens.reduce((s, i) => s + Number(i.p.precoVenda ?? 0) * (num(i.quantidade) || 0), 0);
  const salvar = async () => {
    setErro(null);
    if (clienteNome.trim().length < 2) { setErro('Informe o nome do cliente.'); return; }
    if (!itens.length) { setErro('Inclua ao menos um item.'); return; }
    setSalvando(true);
    try {
      const { data } = await api.post('/delivery/pedidos', {
        filialId, origem, modalidade, clienteNome: clienteNome.trim(), telefone: telefone || null,
        endereco: modalidade === 'ENTREGA' ? Object.fromEntries(Object.entries(end).filter(([, v]) => v.trim())) : null,
        taxaEntrega: taxa.trim() ? num(taxa) : null, pagamentoPrevisto: pagamento, trocoPara: pagamento === 'DINHEIRO' && troco.trim() ? num(troco) : null,
        previsaoMin: Number(previsao) || null,
        itens: itens.map((i) => ({ produtoId: i.p.id, quantidade: num(i.quantidade), observacao: i.observacao.trim() || null })),
      });
      onCriado(data.numero);
    } catch (e) { setErro(msgErro(e, 'Não foi possível criar o pedido.')); }
    finally { setSalvando(false); }
  };

  return (
    <Panel>
      <SectionTitle kicker="Novo pedido">Telefone, WhatsApp, balcão ou site</SectionTitle>
      <div className="grid gap-3 md:grid-cols-4">
        <select className={campo} value={origem} onChange={(e) => setOrigem(e.target.value)} aria-label="Origem">{['TELEFONE', 'WHATSAPP', 'BALCAO', 'SITE'].map((o) => <option key={o} value={o}>{ORIGEM[o]}</option>)}</select>
        <select className={campo} value={modalidade} onChange={(e) => setModalidade(e.target.value)} aria-label="Modalidade"><option value="ENTREGA">Entrega</option><option value="RETIRADA">Retirada na loja</option></select>
        <input className={campo} value={clienteNome} onChange={(e) => setClienteNome(e.target.value)} placeholder="Nome do cliente" aria-label="Nome do cliente" />
        <input className={campo} value={telefone} onChange={(e) => setTelefone(e.target.value)} placeholder="Telefone" aria-label="Telefone" />
      </div>
      {modalidade === 'ENTREGA' && (
        <div className="grid gap-3 md:grid-cols-6 mt-3">
          <input className={`${campo} md:col-span-2`} value={end.logradouro} onChange={(e) => setEnd({ ...end, logradouro: e.target.value })} placeholder="Rua" aria-label="Rua" />
          <input className={campo} value={end.numero} onChange={(e) => setEnd({ ...end, numero: e.target.value })} placeholder="Número" aria-label="Número" />
          <input className={campo} value={end.complemento} onChange={(e) => setEnd({ ...end, complemento: e.target.value })} placeholder="Complemento" aria-label="Complemento" />
          <input className={campo} value={end.bairro} onChange={(e) => setEnd({ ...end, bairro: e.target.value })} placeholder="Bairro" aria-label="Bairro" />
          <input className={campo} value={taxa} onChange={(e) => setTaxa(e.target.value)} placeholder="Taxa (vazio = do bairro)" aria-label="Taxa de entrega" />
          <input className={`${campo} md:col-span-6`} value={end.referencia} onChange={(e) => setEnd({ ...end, referencia: e.target.value })} placeholder="Ponto de referência" aria-label="Referência" />
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-4 mt-3">
        <select className={campo} value={pagamento} onChange={(e) => setPagamento(e.target.value)} aria-label="Pagamento"><option value="DINHEIRO">Dinheiro</option><option value="PIX">PIX</option><option value="CARTAO">Cartão na entrega</option></select>
        {pagamento === 'DINHEIRO' ? <input className={campo} value={troco} onChange={(e) => setTroco(e.target.value)} placeholder="Troco para" aria-label="Troco para" /> : <span />}
        <label className="flex items-center gap-2 text-[12px] text-white/60">Previsão (min)<input className={`${campo} w-20`} value={previsao} onChange={(e) => setPrevisao(e.target.value.replace(/\D/g, ''))} aria-label="Previsão em minutos" /></label>
      </div>
      <div className="mt-4 space-y-2">
        <BuscaProduto rotulo="Item" onEscolher={(p) => setItens((l) => [...l, { p, quantidade: '1', observacao: '' }])} />
        {itens.map((i, k) => (
          <div key={k} className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/80">
            <input className={`${campo} w-16`} value={i.quantidade} onChange={(e) => setItens((l) => l.map((x, j) => (j === k ? { ...x, quantidade: e.target.value } : x)))} aria-label="Quantidade" />
            <span className="min-w-[180px]">{i.p.nome}</span>
            <input className={`${campo} flex-1 min-w-[160px]`} value={i.observacao} onChange={(e) => setItens((l) => l.map((x, j) => (j === k ? { ...x, observacao: e.target.value } : x)))} placeholder="Observação (sem cebola…)" aria-label="Observação" />
            <span className="w-24 text-right">{formatBRL(Number(i.p.precoVenda ?? 0) * (num(i.quantidade) || 0))}</span>
            <button className="text-white/40 hover:text-red-300" onClick={() => setItens((l) => l.filter((_, j) => j !== k))} aria-label="Tirar item">✕</button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-4">
        <span className="text-[13px] text-white/70">Itens: <b className="text-white">{formatBRL(total)}</b> {modalidade === 'ENTREGA' && <span className="text-white/40">+ entrega</span>}</span>
        <button className={`${botao} ml-auto`} onClick={salvar} disabled={salvando}>{salvando ? 'Enviando…' : 'Criar e enviar à cozinha'}</button>
      </div>
      <div className="mt-2"><Aviso erro={erro} /></div>
    </Panel>
  );
}

function Receber({ pedido, onFechar, onRecebido }: { pedido: Pedido; onFechar: () => void; onRecebido: () => void }) {
  const [forma, setForma] = useState(pedido.prePago ? 'ONLINE' : pedido.pagamentoPrevisto === 'CARTAO' ? 'CARTAO_DEBITO' : pedido.pagamentoPrevisto ?? 'DINHEIRO');
  const [caixaId, setCaixaId] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [k] = useState(chave);
  useEffect(() => { api.get('/pdv/caixa/atual').then(({ data }) => setCaixaId(data?.id ?? null)).catch(() => setCaixaId(null)); }, []);
  const confirmar = async () => {
    setErro(null); setSalvando(true);
    try {
      await api.post(`/delivery/pedidos/${pedido.id}/receber`, { caixaId: caixaId ?? undefined, chave: k, pagamentos: forma === 'ONLINE' ? undefined : [{ forma, valor: pedido.total }] });
      onRecebido();
    } catch (e) { setErro(msgErro(e, 'Não foi possível receber.')); }
    finally { setSalvando(false); }
  };
  return (
    <Panel>
      <SectionTitle kicker={`Receber pedido #${pedido.numero}`} right={<button className={botao2} onClick={onFechar}>Fechar</button>}>{formatBRL(pedido.total)}</SectionTitle>
      {!caixaId && <p className="text-[12px] text-amber-300 mb-2">Nenhum caixa aberto neste usuário. Abra o caixa no PDV para receber em dinheiro.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select className={campo} value={forma} onChange={(e) => setForma(e.target.value)} aria-label="Forma de pagamento">
          {pedido.prePago && <option value="ONLINE">Pago online (iFood)</option>}
          <option value="DINHEIRO">Dinheiro</option><option value="PIX">PIX</option><option value="CARTAO_DEBITO">Cartão débito</option><option value="CARTAO_CREDITO">Cartão crédito</option>
        </select>
        <button className={botao} onClick={confirmar} disabled={salvando}>{salvando ? 'Registrando…' : 'Registrar venda'}</button>
      </div>
      <p className="text-[11.5px] text-white/40 mt-2">A venda sai pelo mesmo caminho do PDV (estoque, caixa e nota).</p>
      <div className="mt-2"><Aviso erro={erro} /></div>
    </Panel>
  );
}

function Entregadores() {
  const filiais = useFiliais();
  const [lista, setLista] = useState<Entregador[] | null>(null);
  const [form, setForm] = useState({ id: '', nome: '', telefone: '', veiculo: '', filialId: '', ativo: true });
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Entregador[]>('/delivery/entregadores').then(({ data }) => setLista(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar.'))); }, []);
  useEffect(carregar, [carregar]);
  const salvar = async () => {
    setErro(null); setOk(null);
    const corpo = { nome: form.nome, telefone: form.telefone || null, veiculo: form.veiculo || null, filialId: form.filialId || null, ativo: form.ativo };
    try {
      if (form.id) await api.put(`/delivery/entregadores/${form.id}`, corpo); else await api.post('/delivery/entregadores', corpo);
      setOk('Entregador salvo.'); setForm({ id: '', nome: '', telefone: '', veiculo: '', filialId: '', ativo: true }); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  };
  return (
    <Panel>
      <SectionTitle kicker="Entregadores">{form.id ? 'Editar entregador' : 'Cadastrar entregador'}</SectionTitle>
      <div className="flex flex-wrap gap-2">
        <input className={campo} value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Nome" aria-label="Nome" />
        <input className={campo} value={form.telefone} onChange={(e) => setForm({ ...form, telefone: e.target.value })} placeholder="Telefone" aria-label="Telefone" />
        <input className={campo} value={form.veiculo} onChange={(e) => setForm({ ...form, veiculo: e.target.value })} placeholder="Veículo (moto, bike…)" aria-label="Veículo" />
        <SeletorFilial value={form.filialId} onChange={(v) => setForm({ ...form, filialId: v })} filiais={filiais} todas />
        <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={form.ativo} onChange={(e) => setForm({ ...form, ativo: e.target.checked })} /> Ativo</label>
        <button className={botao} onClick={salvar}>Salvar</button>
        {form.id && <button className={botao2} onClick={() => setForm({ id: '', nome: '', telefone: '', veiculo: '', filialId: '', ativo: true })}>Novo</button>}
      </div>
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Nenhum entregador" description="Cadastre quem faz as entregas para escolher na saída do pedido." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Nome</th><th className={th}>Telefone</th><th className={th}>Veículo</th><th className={th}>Loja</th><th className={th}>Situação</th><th /></tr></thead>
          <tbody>{lista.map((e) => (
            <tr key={e.id} className={tr}><td className="py-2 pr-3">{e.nome}</td><td className="pr-3">{e.telefone ?? '—'}</td><td className="pr-3">{e.veiculo ?? '—'}</td>
              <td className="pr-3">{filiais.find((f) => f.id === e.filialId)?.nome ?? 'Todas'}</td><td className="pr-3"><Badge tone={e.ativo ? 'emerald' : 'neutral'}>{e.ativo ? 'Ativo' : 'Inativo'}</Badge></td>
              <td><button className="text-[#A78BFA] hover:underline" onClick={() => setForm({ id: e.id, nome: e.nome, telefone: e.telefone ?? '', veiculo: e.veiculo ?? '', filialId: e.filialId ?? '', ativo: e.ativo })}>Editar</button></td></tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

function Acerto() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [de, setDe] = useState(diasAtras(7));
  const [ate, setAte] = useState(hoje());
  const [lista, setLista] = useState<Array<{ entregadorId: string; nome: string; entregas: number; taxas: number; tempoMedioMin: number | null }> | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const carregar = useCallback(() => {
    const fim = new Date(`${ate}T00:00:00-03:00`); fim.setDate(fim.getDate() + 1);
    api.get('/delivery/acerto-entregadores', { params: { de: new Date(`${de}T00:00:00-03:00`).toISOString(), ate: fim.toISOString(), filialId: filialId || undefined } })
      .then(({ data }) => { setLista(data); setErro(null); }).catch((e) => setErro(msgErro(e, 'Não foi possível carregar o acerto.')));
  }, [de, ate, filialId]);
  useEffect(carregar, [carregar]);
  return (
    <Panel>
      <SectionTitle kicker="Acerto">Entregas e taxas por entregador</SectionTitle>
      <div className="flex flex-wrap gap-2 items-center">
        <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} todas />
        <input type="date" className={campo} value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" />
        <input type="date" className={campo} value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" />
      </div>
      <div className="mt-2"><Aviso erro={erro} /></div>
      {lista === null ? <Carregando /> : lista.length === 0 ? <EmptyState title="Sem entregas no período" description="Só entram pedidos entregues com entregador escolhido." /> : (
        <table className="w-full text-[12.5px] text-white/75 mt-3">
          <thead className="text-left text-white/40"><tr><th className={th}>Entregador</th><th className={th}>Entregas</th><th className={th}>Taxas</th><th className={th}>Tempo médio</th></tr></thead>
          <tbody>{lista.map((a) => <tr key={a.entregadorId} className={tr}><td className="py-2 pr-3">{a.nome}</td><td className="pr-3">{a.entregas}</td><td className="pr-3">{formatBRL(a.taxas)}</td><td className="pr-3">{a.tempoMedioMin != null ? `${a.tempoMedioMin} min` : '—'}</td></tr>)}</tbody>
        </table>
      )}
    </Panel>
  );
}
