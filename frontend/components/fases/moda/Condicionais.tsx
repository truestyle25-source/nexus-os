'use client';

/** Moda › Condicionais: peças que o cliente leva para provar; devolução, troca e compra pelo caixa. */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { campo, botao, botao2, th, tr, msgErro, num, chave, Aviso, Carregando, BuscaCliente, BuscaProduto, useFiliais, SeletorFilial, type ClienteResumo, type ProdutoResumo } from '../base';
import { falhaIgnorada } from '@/lib/falha-ignorada';

type Filtro = 'ABERTA' | 'vencidas' | 'ENCERRADA';

export default function Condicionais() {
  const [filtro, setFiltro] = useState<Filtro>('ABERTA');
  const [lista, setLista] = useState<any[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [nova, setNova] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(() => {
    setErro(null);
    const params = filtro === 'vencidas' ? { vencidas: true } : { status: filtro };
    api.get('/condicionais', { params }).then(({ data }) => setLista(data)).catch((e) => { setLista([]); setErro(msgErro(e, 'Não foi possível listar.')); });
  }, [filtro]);
  useEffect(() => { setLista(null); carregar(); }, [carregar]);
  const atual = lista?.find((c) => c.id === sel) ?? null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
      <Panel>
        <SectionTitle kicker="Condicionais" right={<button type="button" className={botao} onClick={() => { setNova(true); setSel(null); }}>Nova</button>}>Peças com clientes</SectionTitle>
        <div className="mt-3 flex gap-1">
          {([['ABERTA', 'Abertas'], ['vencidas', 'Vencidas'], ['ENCERRADA', 'Encerradas']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFiltro(k)} className={`h-8 px-3 rounded-[10px] text-[12px] ${filtro === k ? 'bg-[#7C3AED]/25 text-white' : 'text-white/60 hover:text-white'}`}>{l}</button>
          ))}
        </div>
        <Aviso erro={erro} />
        <div className="mt-3 space-y-1 max-h-[520px] overflow-y-auto">
          {!lista ? <Carregando altura="h-16" /> : lista.length === 0 ? <p className="text-[12px] text-white/40 px-1">Nenhuma condicional.</p> : lista.map((c) => (
            <button key={c.id} type="button" onClick={() => { setSel(c.id); setNova(false); }}
              className={`w-full text-left rounded-[10px] px-3 py-2 text-[12.5px] ${sel === c.id ? 'bg-[#7C3AED]/25 text-white' : 'text-white/75 hover:bg-white/[0.04]'}`}>
              <div className="flex justify-between gap-2"><span className="font-semibold">{c.documento} · {c.cliente?.nome ?? '—'}</span>{c.vencida ? <Badge tone="red">Vencida</Badge> : <Badge tone={c.status === 'ABERTA' ? 'accent' : 'neutral'}>{c.status === 'ABERTA' ? 'Aberta' : 'Encerrada'}</Badge>}</div>
              <div className="text-[11px] text-white/40">{c.pecasComCliente} peça(s) · {formatBRL(c.valorComCliente)} · prazo {formatDate(c.prazo)}</div>
            </button>
          ))}
        </div>
      </Panel>
      {nova ? <NovaCondicional aoCriar={(id) => { setNova(false); setFiltro('ABERTA'); carregar(); setSel(id); }} /> : atual ? <Detalhe c={atual} aoMudar={carregar} /> : (
        <Panel><EmptyState title="Escolha uma condicional" description="O cliente leva as peças para provar em casa. Na volta, marque o que voltou e o que ele comprou: a compra vai para o caixa como uma venda normal." /></Panel>
      )}
    </div>
  );
}

function NovaCondicional({ aoCriar }: { aoCriar: (id: string) => void }) {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [cliente, setCliente] = useState<ClienteResumo | null>(null);
  const [prazo, setPrazo] = useState('3');
  const [itens, setItens] = useState<Array<{ p: ProdutoResumo; q: string }>>([]);
  const [obs, setObs] = useState('');
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { if (!filialId && filiais.length === 1) setFilialId(filiais[0].id); }, [filiais, filialId]);
  const total = itens.reduce((t, i) => t + Number(i.p.precoVenda ?? 0) * (num(i.q) || 0), 0);

  async function salvar() {
    setEnviando(true); setErro(null);
    try {
      const { data } = await api.post('/condicionais', { filialId, clienteId: cliente!.id, prazoDias: Number(prazo), observacoes: obs || null, termoAceito: termo, itens: itens.map((i) => ({ produtoId: i.p.id, quantidade: num(i.q) })) });
      aoCriar(data.id);
    } catch (e) { setErro(msgErro(e, 'Não foi possível abrir a condicional.')); } finally { setEnviando(false); }
  }

  return (
    <Panel>
      <SectionTitle kicker="Nova condicional">Peças que o cliente vai levar</SectionTitle>
      <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
        <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} />
        <label className="text-[12px] text-white/60 flex items-center gap-2">Prazo para voltar <input value={prazo} onChange={(e) => setPrazo(e.target.value.replace(/\D/g, ''))} className={`${campo} w-16 text-right`} /> dia(s)</label>
      </div>
      <div className="mt-3">{cliente ? <p className="text-[12.5px] text-white/70">Cliente: <strong className="text-white">{cliente.nome}</strong> <button type="button" className="ml-2 text-white/40 hover:text-white" onClick={() => setCliente(null)}>trocar</button></p> : <BuscaCliente onEscolher={setCliente} />}</div>
      <div className="mt-3"><BuscaProduto onEscolher={(p) => setItens((xs) => xs.some((x) => x.p.id === p.id) ? xs : [...xs, { p, q: '1' }])} rotulo="Peça" /></div>
      {itens.length > 0 && (
        <table className="w-full mt-3 text-[12.5px]">
          <tbody>
            {itens.map((i, k) => (
              <tr key={i.p.id} className={tr}>
                <td className="py-2 pr-3 text-white">{i.p.nome}</td>
                <td className="py-2 pr-3 text-right text-white/60">{formatBRL(Number(i.p.precoVenda ?? 0))}</td>
                <td className="py-2 pr-3 w-20"><input value={i.q} onChange={(e) => setItens((xs) => xs.map((x, j) => (j === k ? { ...x, q: e.target.value } : x)))} className={`${campo} w-16 text-right`} aria-label="Quantidade" /></td>
                <td className="py-2 text-right"><button type="button" className="text-white/40 hover:text-red-300" onClick={() => setItens((xs) => xs.filter((_, j) => j !== k))}>remover</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t border-white/10"><td className="py-2 pr-3 text-white/55">Valor com o cliente</td><td className="py-2 pr-3 text-right text-white font-bold">{formatBRL(total)}</td><td colSpan={2} /></tr></tfoot>
        </table>
      )}
      <input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observações (opcional)" className={`${campo} w-full mt-3`} />
      <label className="mt-3 flex items-start gap-2 text-[12px] text-white/65"><input type="checkbox" checked={termo} onChange={(e) => setTermo(e.target.checked)} className="mt-0.5" /> O cliente aceitou o termo de responsabilidade pelas peças (devolver no prazo, sem uso e com etiqueta).</label>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className={botao} disabled={enviando || !filialId || !cliente || !itens.length || !termo} onClick={() => void salvar()}>Abrir condicional</button>
        <Aviso erro={erro} />
      </div>
      <p className="mt-2 text-[11px] text-white/40">As peças saem do estoque da loja enquanto estão com o cliente.</p>
    </Panel>
  );
}

function Detalhe({ c, aoMudar }: { c: any; aoMudar: () => void }) {
  const [qtd, setQtd] = useState<Record<string, string>>({});
  const [incluir, setIncluir] = useState<Array<{ p: ProdutoResumo; q: string }>>([]);
  const [forma, setForma] = useState('DINHEIRO');
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { setQtd({}); setIncluir([]); setErro(null); setOk(null); }, [c.id]);
  const marcadas = c.itens.filter((i: any) => num(qtd[i.id] ?? '0') > 0).map((i: any) => ({ itemId: i.id, quantidade: num(qtd[i.id]) }));
  const valorMarcado = c.itens.reduce((t: number, i: any) => t + Number(i.preco) * (num(qtd[i.id] ?? '0') || 0), 0);

  async function devolver() {
    setEnviando(true); setErro(null); setOk(null);
    try {
      await api.post(`/condicionais/${c.id}/devolver`, { devolver: marcadas, incluir: incluir.map((i) => ({ produtoId: i.p.id, quantidade: num(i.q) })) });
      setOk(incluir.length ? 'Troca registrada.' : 'Peças devolvidas ao estoque.'); setQtd({}); setIncluir([]); aoMudar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível registrar.')); } finally { setEnviando(false); }
  }
  async function comprar() {
    setEnviando(true); setErro(null); setOk(null);
    try {
      const cx = await api.get('/pdv/caixa/atual').then(({ data }) => data).catch(falhaIgnorada('fases/moda/Condicionais', null));
      const valor = Math.round(valorMarcado * 100) / 100;
      await api.post(`/condicionais/${c.id}/comprar`, { itens: marcadas, caixaId: cx?.id ?? cx?.caixa?.id ?? undefined, formaPagamento: forma, pagamentos: [{ forma, valor }] }, { headers: { 'x-idempotency-key': chave() } });
      setOk(`Venda de ${formatBRL(valor)} registrada no caixa.`); setQtd({}); aoMudar();
    } catch (e) { setErro(msgErro(e, 'A venda foi recusada; as peças seguem com o cliente.')); } finally { setEnviando(false); }
  }

  return (
    <Panel>
      <SectionTitle kicker={`${c.documento} · prazo ${formatDate(c.prazo)}`} right={c.vencida ? <Badge tone="red">Vencida</Badge> : undefined}>{c.cliente?.nome ?? '—'}{c.cliente?.telefone ? <span className="text-white/40 text-[12px] font-normal"> · {c.cliente.telefone}</span> : null}</SectionTitle>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-white/45 text-left"><th className={th}>Peça</th><th className={`${th} text-right`}>Preço</th><th className={`${th} text-right`}>Levou</th><th className={`${th} text-right`}>Voltou</th><th className={`${th} text-right`}>Comprou</th><th className={`${th} text-right`}>Com o cliente</th>{c.status === 'ABERTA' && <th className="py-2 font-medium text-right">Marcar</th>}</tr></thead>
          <tbody>
            {c.itens.map((i: any) => (
              <tr key={i.id} className={tr}>
                <td className="py-2 pr-3 text-white">{i.produto}<span className="text-white/35"> {i.sku ? `· ${i.sku}` : ''}</span></td>
                <td className="py-2 pr-3 text-right text-white/70">{formatBRL(Number(i.preco))}</td>
                <td className="py-2 pr-3 text-right text-white/70">{Number(i.quantidade)}</td>
                <td className="py-2 pr-3 text-right text-white/70">{Number(i.devolvida)}</td>
                <td className="py-2 pr-3 text-right text-white/70">{Number(i.vendida)}</td>
                <td className="py-2 pr-3 text-right text-white font-semibold">{i.pendente}</td>
                {c.status === 'ABERTA' && <td className="py-2 text-right">{i.pendente > 0 && <input value={qtd[i.id] ?? ''} onChange={(e) => setQtd((q) => ({ ...q, [i.id]: e.target.value }))} placeholder="0" className={`${campo} w-16 text-right`} aria-label={`Quantidade de ${i.produto}`} />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.status === 'ABERTA' && (
        <div className="mt-4 space-y-3">
          <div>
            <div className="text-[12px] text-white/55 mb-1">Trocar por outra peça (opcional)</div>
            <BuscaProduto onEscolher={(p) => setIncluir((xs) => [...xs, { p, q: '1' }])} rotulo="Peça nova" />
            {incluir.map((i, k) => <div key={k} className="mt-1 text-[12px] text-white/70">+ {i.p.nome} <input value={i.q} onChange={(e) => setIncluir((xs) => xs.map((x, j) => (j === k ? { ...x, q: e.target.value } : x)))} className={`${campo} w-14 h-7 text-right ml-2`} /> <button type="button" className="ml-2 text-white/40 hover:text-red-300" onClick={() => setIncluir((xs) => xs.filter((_, j) => j !== k))}>remover</button></div>)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={botao2} disabled={enviando || (!marcadas.length && !incluir.length)} onClick={() => void devolver()}>{incluir.length ? 'Registrar troca' : 'Voltaram para a loja'}</button>
            <span className="text-white/30">ou</span>
            <select value={forma} onChange={(e) => setForma(e.target.value)} className={campo} aria-label="Forma de pagamento">
              <option value="DINHEIRO">Dinheiro</option><option value="PIX">PIX</option><option value="CARTAO_DEBITO">Cartão de débito</option><option value="CARTAO_CREDITO">Cartão de crédito</option>
            </select>
            <button type="button" className={botao} disabled={enviando || !marcadas.length} onClick={() => void comprar()}>Cliente comprou ({formatBRL(valorMarcado)})</button>
          </div>
          <p className="text-[11px] text-white/40">Marque a quantidade em cada peça. "Cliente comprou" faz a venda no seu caixa aberto, com a nota como no PDV.</p>
        </div>
      )}
      <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
    </Panel>
  );
}
