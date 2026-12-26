'use client';

/** Moda › Crediário: carteira da loja, limite do cliente (com análise explicada), parcelas, recebimento e carnê. */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge, KpiCard } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { campo, botao, botao2, th, tr, msgErro, num, chave, Aviso, Carregando, BuscaCliente, abrirBase64, type ClienteResumo } from '../base';

const FORMAS = [
  { v: 'DINHEIRO', l: 'Dinheiro' }, { v: 'PIX', l: 'PIX' }, { v: 'CARTAO_DEBITO', l: 'Cartão de débito' },
  { v: 'CARTAO_CREDITO', l: 'Cartão de crédito' }, { v: 'TRANSFERENCIA', l: 'Transferência' },
];

export default function Crediario() {
  const [carteira, setCarteira] = useState<any>(null);
  const [cliente, setCliente] = useState<ClienteResumo | null>(null);
  useEffect(() => { api.get('/crediario/carteira').then(({ data }) => setCarteira(data)).catch(() => setCarteira({ erro: true })); }, []);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard title="A receber" value={carteira && !carteira.erro ? formatBRL(carteira.aReceber) : '—'} />
        <KpiCard title="Vencido" value={carteira && !carteira.erro ? formatBRL(carteira.vencido) : '—'} />
        <KpiCard title="Inadimplência" value={carteira && !carteira.erro ? `${String(carteira.inadimplenciaPct).replace('.', ',')}%` : '—'} />
        <KpiCard title="Recebido no mês" value={carteira && !carteira.erro ? formatBRL(carteira.recebidoNoPeriodo) : '—'} />
      </div>
      {carteira && !carteira.erro && (
        <Panel>
          <SectionTitle kicker="Carteira">Atraso por faixa</SectionTitle>
          <div className="mt-3 grid grid-cols-2 md:grid-cols-5 gap-2 text-[12.5px]">
            {[['aVencer', 'A vencer'], ['1-30', '1 a 30 dias'], ['31-60', '31 a 60 dias'], ['61-90', '61 a 90 dias'], ['90+', 'Mais de 90 dias']].map(([k, l]) => (
              <div key={k} className="rounded-[10px] bg-[#121221] border border-white/[0.06] px-3 py-2">
                <div className="text-white/45 text-[11px]">{l}</div>
                <div className={`font-bold ${k === 'aVencer' ? 'text-white' : 'text-amber-300'}`}>{formatBRL(carteira.faixas?.[k] ?? 0)}</div>
              </div>
            ))}
          </div>
        </Panel>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4">
        <Panel>
          <SectionTitle kicker="Cliente">Abrir o crediário</SectionTitle>
          <div className="mt-3"><BuscaCliente onEscolher={setCliente} /></div>
          {cliente && <p className="mt-3 text-[12.5px] text-white/70">Selecionado: <strong className="text-white">{cliente.nome}</strong></p>}
          <p className="mt-3 text-[11.5px] text-white/40">No caixa, a venda no crediário usa a forma "Outro" com a referência CRED-n (n = número de parcelas, ex.: CRED-3).</p>
        </Panel>
        {cliente ? <Extrato cliente={cliente} /> : <Panel><EmptyState title="Escolha o cliente" description="Veja o limite, o que está em aberto, receba parcelas e imprima o carnê." /></Panel>}
      </div>
    </div>
  );
}

function Extrato({ cliente }: { cliente: ClienteResumo }) {
  const [dados, setDados] = useState<any>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [renda, setRenda] = useState('');
  const [limite, setLimite] = useState('');
  const [avisos, setAvisos] = useState(false);
  const [bloquear, setBloquear] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [analise, setAnalise] = useState<any>(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(() => {
    setErro(null);
    api.get(`/crediario/clientes/${cliente.id}`).then(({ data }) => {
      setDados(data);
      const c = data.cadastro;
      setLimite(c ? String(Number(c.limite)).replace('.', ',') : '');
      setRenda(c?.rendaInformada != null ? String(Number(c.rendaInformada)).replace('.', ',') : '');
      setAvisos(Boolean(c?.aceitaAvisos)); setBloquear(Boolean(c?.bloqueioManual)); setMotivo(c?.motivoBloqueio ?? '');
      setAnalise(c?.analise ?? null);
    }).catch((e) => setErro(msgErro(e, 'Não foi possível abrir o crediário do cliente.')));
  }, [cliente.id]);
  useEffect(() => { setDados(null); setOk(null); carregar(); }, [carregar]);

  async function analisar() {
    setErro(null);
    try { const { data } = await api.post(`/crediario/clientes/${cliente.id}/analise`, { rendaInformada: renda ? num(renda) : null }); setAnalise(data); if (!limite) setLimite(String(data.limiteSugerido)); }
    catch (e) { setErro(msgErro(e, 'Não foi possível analisar.')); }
  }
  async function salvar() {
    setSalvando(true); setErro(null); setOk(null);
    try {
      await api.put(`/crediario/clientes/${cliente.id}`, { limite: num(limite || '0'), rendaInformada: renda ? num(renda) : null, aceitaAvisos: avisos, bloquear, motivoBloqueio: bloquear ? motivo : null });
      setOk('Crediário do cliente salvo.'); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); } finally { setSalvando(false); }
  }

  if (!dados) return <Panel>{erro ? <Aviso erro={erro} /> : <Carregando />}</Panel>;
  const cad = dados.cadastro;
  return (
    <div className="space-y-4">
      <Panel>
        <SectionTitle kicker={cliente.nome} right={cad ? <Badge tone={cad.status === 'ATIVO' ? 'emerald' : 'red'}>{cad.status === 'ATIVO' ? 'Liberado' : 'Bloqueado'}</Badge> : <Badge>Sem crediário</Badge>}>Limite e situação</SectionTitle>
        <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-3 text-[12.5px]">
          <div><div className="text-white/45 text-[11px]">Limite</div><div className="text-white font-bold">{formatBRL(Number(cad?.limite ?? 0))}</div></div>
          <div><div className="text-white/45 text-[11px]">Em aberto</div><div className="text-white font-bold">{formatBRL(dados.saldoDevedor)}</div></div>
          <div><div className="text-white/45 text-[11px]">Disponível</div><div className="text-emerald-300 font-bold">{formatBRL(dados.disponivel)}</div></div>
          <div><div className="text-white/45 text-[11px]">Maior atraso</div><div className={dados.maiorAtrasoDias ? 'text-amber-300 font-bold' : 'text-white font-bold'}>{dados.maiorAtrasoDias} dia(s)</div></div>
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2 items-end">
          <label className="text-[11.5px] text-white/55">Renda informada pelo cliente<input value={renda} onChange={(e) => setRenda(e.target.value)} inputMode="decimal" className={`${campo} w-full mt-1`} /></label>
          <label className="text-[11.5px] text-white/55">Limite aprovado<input value={limite} onChange={(e) => setLimite(e.target.value)} inputMode="decimal" className={`${campo} w-full mt-1`} /></label>
          <button type="button" className={botao2} onClick={() => void analisar()}>Sugerir limite</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-4 text-[12.5px] text-white/70">
          <label className="flex items-center gap-2"><input type="checkbox" checked={avisos} onChange={(e) => setAvisos(e.target.checked)} /> Cliente aceita lembrete de parcela no WhatsApp</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={bloquear} onChange={(e) => setBloquear(e.target.checked)} /> Bloquear novas compras</label>
        </div>
        {bloquear && <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo do bloqueio" className={`${campo} w-full mt-2`} />}
        {analise?.criterios && (
          <div className="mt-4 rounded-[10px] bg-[#121221] border border-white/[0.06] p-3">
            <div className="text-[12px] text-white/70 mb-2">Sugestão: <strong className="text-white">{formatBRL(analise.limiteSugerido)}</strong></div>
            <ul className="space-y-1 text-[12px] text-white/60">
              {analise.criterios.map((c: any) => <li key={c.criterio}>{c.criterio}: <span className="text-white/85">{c.valor ?? '—'}</span> · {c.efeito}</li>)}
            </ul>
            <p className="mt-2 text-[11px] text-white/40">{analise.aviso}</p>
          </div>
        )}
        <div className="mt-3 flex items-center gap-3"><button type="button" className={botao} disabled={salvando} onClick={() => void salvar()}>Salvar</button><Aviso erro={erro} ok={ok} /></div>
      </Panel>
      {dados.contratos.length === 0 ? <Panel><EmptyState title="Nenhuma compra no crediário" description="Quando o cliente comprar no crediário, as parcelas aparecem aqui." /></Panel> :
        dados.contratos.map((c: any) => <Contrato key={c.id} c={c} aoMudar={carregar} />)}
    </div>
  );
}

function Contrato({ c, aoMudar }: { c: any; aoMudar: () => void }) {
  const [receber, setReceber] = useState<any>(null);
  const [valor, setValor] = useState('');
  const [forma, setForma] = useState('DINHEIRO');
  const [dispensar, setDispensar] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [idem, setIdem] = useState(chave());

  async function carne() {
    try { const { data } = await api.get(`/crediario/contratos/${c.id}/carne`); abrirBase64(data); } catch (e) { setErro(msgErro(e, 'Não foi possível gerar o carnê.')); }
  }
  async function confirmar() {
    setEnviando(true); setErro(null); setOk(null);
    try {
      const { data } = await api.post(`/crediario/parcelas/${receber.id}/receber`, { valor: num(valor), forma, dispensarEncargos: dispensar }, { headers: { 'x-idempotency-key': idem } });
      setOk(data.duplicado ? 'Este recebimento já tinha sido feito.' : 'Parcela recebida.'); setReceber(null); setIdem(chave()); aoMudar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível receber.')); } finally { setEnviando(false); }
  }
  async function estornar(id: string) {
    const motivo = window.prompt('Motivo do estorno (mínimo 5 letras):');
    if (!motivo) return;
    try { await api.post(`/crediario/recebimentos/${id}/estornar`, { motivo }); setOk('Recebimento estornado.'); aoMudar(); } catch (e) { setErro(msgErro(e, 'Não foi possível estornar.')); }
  }

  return (
    <Panel>
      <SectionTitle kicker={`Contrato nº ${c.numero} · ${formatDate(c.createdAt)}`} right={<div className="flex gap-2 items-center"><Badge tone={c.status === 'QUITADO' ? 'emerald' : c.status === 'CANCELADO' ? 'neutral' : 'accent'}>{c.status}</Badge><button type="button" className={botao2} onClick={() => void carne()}>Carnê (PDF)</button></div>}>
        {formatBRL(Number(c.valorTotal))} em {c.parcelas}x
      </SectionTitle>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-white/45 text-left"><th className={th}>Parcela</th><th className={th}>Vencimento</th><th className={`${th} text-right`}>Valor</th><th className={`${th} text-right`}>Saldo</th><th className={`${th} text-right`}>Devido hoje</th><th className={th}>Situação</th><th className="py-2" /></tr></thead>
          <tbody>
            {c.itens.map((p: any) => (
              <tr key={p.id} className={tr}>
                <td className="py-2 pr-3 text-white">{String(p.numero).padStart(2, '0')}/{String(c.parcelas).padStart(2, '0')}</td>
                <td className="py-2 pr-3 text-white/70">{formatDate(p.vencimento)}</td>
                <td className="py-2 pr-3 text-right text-white/70">{formatBRL(Number(p.valor))}</td>
                <td className="py-2 pr-3 text-right text-white">{formatBRL(p.saldo)}</td>
                <td className="py-2 pr-3 text-right text-white">{p.status === 'ABERTA' ? formatBRL(p.devidoHoje) : '—'}{p.encargosHoje && (p.encargosHoje.multa + p.encargosHoje.juros) > 0 ? <span className="block text-[10.5px] text-amber-300">multa {formatBRL(p.encargosHoje.multa)} · juros {formatBRL(p.encargosHoje.juros)}</span> : null}</td>
                <td className="py-2 pr-3"><Badge tone={p.status === 'PAGA' ? 'emerald' : p.status === 'CANCELADA' ? 'neutral' : 'amber'}>{p.status}</Badge></td>
                <td className="py-2 text-right">
                  {p.status === 'ABERTA' && c.status === 'ABERTO' && <button type="button" className={botao2} onClick={() => { setReceber(p); setValor(String(p.devidoHoje).replace('.', ',')); setDispensar(false); }}>Receber</button>}
                  {p.recebimentos?.filter((r: any) => !r.estornadoEm).map((r: any) => r.forma === 'DEVOLUCAO' ? (
                    <span key={r.id} className="block mt-1 text-[11px] text-white/40">abatido por devolução {formatBRL(Number(r.total))}</span>
                  ) : (
                    <button key={r.id} type="button" className="block ml-auto mt-1 text-[11px] text-white/40 hover:text-red-300" onClick={() => void estornar(r.id)}>estornar {formatBRL(Number(r.total))}</button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {receber && (
        <div className="mt-3 rounded-[10px] bg-[#121221] border border-white/10 p-3 flex flex-wrap items-end gap-2">
          <span className="text-[12.5px] text-white/70 mr-2">Receber parcela {receber.numero}</span>
          <input value={valor} onChange={(e) => setValor(e.target.value)} inputMode="decimal" className={`${campo} w-28`} aria-label="Valor recebido" />
          <select value={forma} onChange={(e) => setForma(e.target.value)} className={campo} aria-label="Forma">{FORMAS.map((f) => <option key={f.v} value={f.v}>{f.l}</option>)}</select>
          <label className="flex items-center gap-2 text-[12px] text-white/60"><input type="checkbox" checked={dispensar} onChange={(e) => setDispensar(e.target.checked)} /> Dispensar multa e juros (supervisor)</label>
          <button type="button" className={botao} disabled={enviando || !(num(valor) > 0)} onClick={() => void confirmar()}>Confirmar</button>
          <button type="button" className={botao2} onClick={() => setReceber(null)}>Cancelar</button>
          {forma === 'DINHEIRO' && <span className="w-full text-[11px] text-white/40">Em dinheiro, precisa do seu caixa aberto: o valor entra na gaveta.</span>}
        </div>
      )}
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
    </Panel>
  );
}
