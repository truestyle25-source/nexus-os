'use client';
/**
 * Fase 4 · plano 4 — loja do clube no app: catálogo com o preço de membro, carrinho, retirada na
 * loja ou entrega em casa, PIX pelo app (o pedido só é liberado depois de pago) ou dinheiro.
 * O app nunca manda preço: o servidor calcula tudo na hora do pedido (preço do dia).
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clubApi, dataCurta, reais, type EnderecoEntrega, type InfoLoja, type PedidoLoja, type PixPedido, type ProdutoLoja, type TaxaEntregaLoja,
} from '@/lib/club/api';
import { AppClube, Caixa, Secao, SeletorClube, useMeusClubes, useSessaoClube } from '@/components/club/AppClube';
import { Aviso } from '@/components/club/ui';

const campo = 'w-full h-11 rounded-[12px] bg-[#12121F] border border-[#2A2A3E] px-3 text-[14px] text-white placeholder:text-[#5B5B7A] focus:border-[#7C3AED] focus:outline-none';
const chip = (ativo: boolean) => `h-10 px-4 rounded-full text-[13px] font-semibold border ${ativo ? 'bg-[#7C3AED] border-[#7C3AED] text-white' : 'border-[#2A2A3E] text-[#C9C9E0]'}`;
const COR_STATUS: Record<string, string> = {
  AGUARDANDO_PAGAMENTO: 'text-amber-300', RECEBIDO: 'text-sky-300', SEPARANDO: 'text-sky-300', PRONTO: 'text-emerald-300',
  SAIU_PARA_ENTREGA: 'text-emerald-300', CONCLUIDO: 'text-[#8B8BA7]', CANCELADO: 'text-red-300', EXPIRADO: 'text-red-300',
};
const normal = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export default function LojaDoClube() {
  const { eu, erro } = useSessaoClube();
  const { clubes, selecionado, clube, escolher } = useMeusClubes(!!eu);
  const [aba, setAba] = useState<'produtos' | 'pedidos'>('produtos');
  const [info, setInfo] = useState<InfoLoja | null>(null);
  const [modalidade, setModalidade] = useState<'RETIRADA' | 'ENTREGA'>('RETIRADA');
  const [filialId, setFilialId] = useState<string>('');
  const [produtos, setProdutos] = useState<ProdutoLoja[] | null>(null);
  const [carrinho, setCarrinho] = useState<Record<string, number>>({});
  const [fechando, setFechando] = useState(false);
  const [msg, setMsg] = useState<{ tom: 'erro' | 'ok'; texto: string } | null>(null);
  const [aberto, setAberto] = useState<{ pedido: PedidoLoja; pix: PixPedido | null } | null>(null);
  const [pedidos, setPedidos] = useState<PedidoLoja[] | null>(null);

  // Como a loja funciona (retirada/entrega/PIX).
  useEffect(() => {
    setInfo(null); setProdutos(null); setCarrinho({}); setAberto(null); setPedidos(null);
    if (!selecionado || clube?.status !== 'ATIVO') return;
    clubApi.loja(selecionado).then((i) => {
      setInfo(i);
      const m = i.retirada.ativa ? 'RETIRADA' : 'ENTREGA';
      setModalidade(m);
      setFilialId(m === 'RETIRADA' ? i.retirada.lojas[0]?.id ?? '' : i.entrega.filialId ?? '');
    }).catch((e) => setMsg({ tom: 'erro', texto: e.message }));
  }, [selecionado, clube?.status]);

  // Catálogo da filial escolhida (o estoque e o preço podem mudar por filial).
  useEffect(() => {
    if (!selecionado || !info?.ativa || !filialId) return;
    setProdutos(null);
    clubApi.catalogo(selecionado, filialId).then((c) => setProdutos(c.produtos)).catch((e) => setMsg({ tom: 'erro', texto: e.message }));
  }, [selecionado, info?.ativa, filialId]);

  const carregarPedidos = useCallback(() => {
    if (!selecionado) return;
    clubApi.pedidos(selecionado).then((r) => setPedidos(r.pedidos)).catch(() => setPedidos([]));
  }, [selecionado]);
  useEffect(() => { if (aba === 'pedidos') carregarPedidos(); }, [aba, carregarPedidos]);

  const mudarModalidade = (m: 'RETIRADA' | 'ENTREGA') => {
    if (!info) return;
    setModalidade(m);
    setFilialId(m === 'RETIRADA' ? info.retirada.lojas[0]?.id ?? '' : info.entrega.filialId ?? '');
    setCarrinho({});
  };
  const qtd = (id: string) => carrinho[id] ?? 0;
  const mudar = (id: string, delta: number) => setCarrinho((c) => {
    const n = Math.max(0, (c[id] ?? 0) + delta);
    const novo = { ...c };
    if (n) novo[id] = n; else delete novo[id];
    return novo;
  });
  const itens = useMemo(() => (produtos ?? []).filter((p) => qtd(p.id) > 0).map((p) => ({ p, q: qtd(p.id) })), [produtos, carrinho]); // eslint-disable-line react-hooks/exhaustive-deps
  const estimativa = itens.reduce((s, i) => s + i.p.precoFinal * i.q, 0);

  if (!eu) return <AppClube eu={eu} titulo="Loja" carregando={!erro}>{erro && <Aviso tom="erro">{erro}</Aviso>}</AppClube>;

  return (
    <AppClube eu={eu} titulo="Loja do clube">
      {clubes && clubes.length > 0 && <SeletorClube clubes={clubes} selecionado={selecionado} escolher={escolher} />}
      {clubes && clubes.length === 0 && <p className="text-[14px] text-[#8B8BA7]">Entre no clube de uma loja para fazer pedidos.</p>}
      {clube?.status === 'PENDENTE_VINCULO' && <div className="mt-4"><Aviso>A loja está confirmando o seu cadastro. Os pedidos ficam liberados depois.</Aviso></div>}
      {msg && <div className="mt-4"><Aviso tom={msg.tom}>{msg.texto}</Aviso></div>}
      {info && !info.ativa && <div className="mt-4"><Aviso>Esta loja ainda não recebe pedidos pelo app.</Aviso></div>}

      {info?.ativa && !aberto && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button type="button" className={chip(aba === 'produtos')} onClick={() => setAba('produtos')}>Produtos</button>
            <button type="button" className={chip(aba === 'pedidos')} onClick={() => setAba('pedidos')}>Meus pedidos</button>
          </div>

          {aba === 'produtos' && !fechando && (
            <>
              <div className="mt-4 flex flex-wrap gap-2">
                {info.retirada.ativa && <button type="button" className={chip(modalidade === 'RETIRADA')} onClick={() => mudarModalidade('RETIRADA')}>🏪 Retirar na loja</button>}
                {info.entrega.ativa && <button type="button" className={chip(modalidade === 'ENTREGA')} onClick={() => mudarModalidade('ENTREGA')}>🛵 Receber em casa</button>}
              </div>
              {modalidade === 'RETIRADA' && info.retirada.lojas.length > 1 && (
                <select value={filialId} onChange={(e) => { setFilialId(e.target.value); setCarrinho({}); }} className={`${campo} mt-3`} aria-label="Loja para retirar">
                  {info.retirada.lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}{l.cidade ? ` · ${l.cidade}` : ''}</option>)}
                </select>
              )}
              {modalidade === 'ENTREGA' && (
                <p className="mt-2 text-[12px] text-[#8B8BA7]">
                  {info.entrega.modo === 'DISTANCIA' && info.entrega.distancia ? (
                    <>Entrega feita pela própria loja. Taxa pela distância (pela rua): {info.entrega.distancia.fixa > 0 ? `${reais(info.entrega.distancia.fixa)} + ` : ''}{reais(info.entrega.distancia.porKm)} por km{info.entrega.distancia.raioMaxKm != null ? `, até ${info.entrega.distancia.raioMaxKm.toLocaleString('pt-BR')} km` : ''}.</>
                  ) : (<>
                  Entrega feita pela própria loja. Taxa: {info.entrega.bairros.map((b) => `${b.bairro} ${reais(b.taxa)}`).join(' · ') || '—'}
                  {info.entrega.taxaPadrao != null ? ` · outros bairros ${reais(info.entrega.taxaPadrao)}` : ''}
                  </>)}
                </p>
              )}

              <Secao titulo="Produtos">
                {produtos == null && <p className="text-[13px] text-[#8B8BA7]">Carregando…</p>}
                {produtos?.length === 0 && <p className="text-[13px] text-[#8B8BA7]">A loja ainda não colocou produtos aqui.</p>}
                <div className="grid grid-cols-2 gap-3">
                  {produtos?.map((p) => (
                    <Caixa key={p.id} className="p-3 flex flex-col">
                      {p.imagem ? <img src={p.imagem} alt="" className="w-full h-24 object-cover rounded-[12px] bg-[#12121F]" /> : <div className="w-full h-24 rounded-[12px] bg-[#12121F] flex items-center justify-center text-[28px]" aria-hidden="true">🛍️</div>}
                      <p className="mt-2 text-[13.5px] font-semibold leading-tight">{p.nome}</p>
                      {p.descricao && <p className="text-[11.5px] text-[#8B8BA7] line-clamp-2">{p.descricao}</p>}
                      <div className="mt-auto pt-2">
                        {p.precoFinal < p.preco && <p className="text-[11.5px] text-[#8B8BA7] line-through">{reais(p.preco)}</p>}
                        <p className="text-[16px] font-bold">{reais(p.precoFinal)}<span className="text-[11px] font-normal text-[#8B8BA7]"> /{p.unidade}</span></p>
                        {p.precoFinal < p.preco && <p className="text-[11px] text-emerald-300 font-semibold">Preço de membro</p>}
                        {!p.disponivel ? (
                          <p className="mt-2 text-[12px] text-red-300 font-semibold">Esgotado</p>
                        ) : qtd(p.id) ? (
                          <div className="mt-2 flex items-center justify-between rounded-[12px] bg-[#12121F] border border-[#2A2A3E]">
                            <button type="button" className="w-10 h-9 text-[18px]" onClick={() => mudar(p.id, -1)} aria-label={`Tirar ${p.nome}`}>−</button>
                            <span className="font-bold text-[14px]">{qtd(p.id)}</span>
                            <button type="button" className="w-10 h-9 text-[18px]" onClick={() => mudar(p.id, 1)} aria-label={`Mais ${p.nome}`}>+</button>
                          </div>
                        ) : (
                          <button type="button" className="mt-2 h-9 w-full rounded-[12px] bg-[#7C3AED] text-[13px] font-semibold" onClick={() => mudar(p.id, 1)}>Adicionar</button>
                        )}
                      </div>
                    </Caixa>
                  ))}
                </div>
              </Secao>
              {itens.length > 0 && (
                <div className="fixed left-0 right-0 bottom-[68px] px-4 z-20">
                  <button type="button" onClick={() => { setFechando(true); setMsg(null); }} className="mx-auto max-w-[528px] w-full h-12 rounded-[14px] bg-[#7C3AED] font-semibold text-[14px] flex items-center justify-between px-4 shadow-[0_12px_30px_rgba(124,58,237,0.45)]">
                    <span>{itens.reduce((s, i) => s + i.q, 0)} no carrinho</span><span>Continuar · {reais(estimativa)}</span>
                  </button>
                </div>
              )}
            </>
          )}

          {aba === 'produtos' && fechando && selecionado && (
            <Fechamento
              clubeId={selecionado} info={info} modalidade={modalidade} filialId={filialId} itens={itens} estimativa={estimativa}
              voltar={() => setFechando(false)}
              concluido={(r) => { setFechando(false); setCarrinho({}); setAberto(r); }}
            />
          )}

          {aba === 'pedidos' && (
            <Secao titulo="Meus pedidos">
              {pedidos == null && <p className="text-[13px] text-[#8B8BA7]">Carregando…</p>}
              {pedidos?.length === 0 && <p className="text-[13px] text-[#8B8BA7]">Você ainda não fez pedidos nesta loja.</p>}
              {!!pedidos?.length && (
                <Caixa>
                  {pedidos.map((p, i) => (
                    <button key={p.id} type="button" onClick={() => selecionado && clubApi.pedido(selecionado, p.id).then(setAberto).catch((e) => setMsg({ tom: 'erro', texto: e.message }))}
                      className={`w-full text-left flex items-center justify-between px-4 py-3 text-[14px] ${i ? 'border-t border-[#2A2A3E]' : ''}`}>
                      <span>
                        <span className="block font-semibold">Pedido {p.numero} · {reais(p.total)}</span>
                        <span className="block text-[12px] text-[#8B8BA7]">{dataCurta(p.criadoEm)} · {p.modalidade === 'ENTREGA' ? 'Entrega' : `Retirada${p.filial ? ` em ${p.filial}` : ''}`}</span>
                      </span>
                      <span className={`text-[12px] font-semibold ${COR_STATUS[p.status] ?? ''}`}>{p.statusRotulo}</span>
                    </button>
                  ))}
                </Caixa>
              )}
            </Secao>
          )}
        </>
      )}

      {aberto && selecionado && <DetalhePedido clubeId={selecionado} inicial={aberto} fechar={() => { setAberto(null); setAba('pedidos'); carregarPedidos(); }} />}
      {!info && clube?.status === 'ATIVO' && !msg && <p className="mt-4 text-[13px] text-[#8B8BA7]">Carregando…</p>}
      <p className="mt-6 text-center"><Link href="/club/inicio" className="text-[13px] text-[#A78BFA] font-semibold">← Voltar ao início</Link></p>
    </AppClube>
  );
}

function Fechamento({ clubeId, info, modalidade, filialId, itens, estimativa, voltar, concluido }: {
  clubeId: string; info: InfoLoja; modalidade: 'RETIRADA' | 'ENTREGA'; filialId: string; itens: Array<{ p: ProdutoLoja; q: number }>; estimativa: number;
  voltar: () => void; concluido: (r: { pedido: PedidoLoja; pix: PixPedido | null }) => void;
}) {
  const [pagamento, setPagamento] = useState<'PIX' | 'DINHEIRO'>(info.pix ? 'PIX' : 'DINHEIRO');
  const [troco, setTroco] = useState('');
  const porDistancia = modalidade === 'ENTREGA' && info.entrega.modo === 'DISTANCIA';
  const [end, setEnd] = useState<EnderecoEntrega>({ logradouro: '', numero: '', complemento: '', bairro: '', cidade: info.entrega.cidade ?? '', referencia: '' });
  // Por distância: o servidor mede a rota da loja até o endereço (espera o cliente parar de digitar).
  const [cotacao, setCotacao] = useState<{ chave: string; r?: TaxaEntregaLoja; erro?: string } | null>(null);
  const chaveCotacao = porDistancia && end.logradouro.trim().length >= 2 && end.numero.trim() && end.bairro.trim().length >= 2
    ? JSON.stringify([end.logradouro.trim(), end.numero.trim(), end.bairro.trim(), (end.cidade ?? '').trim()]) : null;
  const ultima = useRef<string | null>(null);
  useEffect(() => {
    if (!chaveCotacao) { ultima.current = null; setCotacao(null); return; }
    const t = setTimeout(() => {
      ultima.current = chaveCotacao;
      setCotacao({ chave: chaveCotacao });
      clubApi.taxaEntrega(clubeId, { logradouro: end.logradouro.trim(), numero: end.numero.trim(), bairro: end.bairro.trim(), ...((end.cidade ?? '').trim() ? { cidade: (end.cidade ?? '').trim() } : {}) })
        .then((r) => { if (ultima.current === chaveCotacao) setCotacao({ chave: chaveCotacao, r }); })
        .catch((e) => { if (ultima.current === chaveCotacao) setCotacao({ chave: chaveCotacao, erro: (e as Error).message }); });
    }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveCotacao, clubeId]);
  const cotacaoAtual = cotacao && cotacao.chave === chaveCotacao ? cotacao : null;
  const calculando = porDistancia && !!chaveCotacao && (!cotacaoAtual || (!cotacaoAtual.r && !cotacaoAtual.erro));
  const [telefone, setTelefone] = useState('');
  const [obs, setObs] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const taxa = porDistancia ? (cotacaoAtual?.r?.taxa ?? null) : modalidade === 'ENTREGA' && end.bairro.trim()
    ? info.entrega.bairros.find((b) => normal(b.bairro) === normal(end.bairro))?.taxa ?? info.entrega.taxaPadrao
    : modalidade === 'ENTREGA' ? null : 0;
  const loja = info.retirada.lojas.find((l) => l.id === filialId);

  async function enviar() {
    setErro(null); setEnviando(true);
    try {
      const r = await clubApi.pedir(clubeId, {
        modalidade, filialId: modalidade === 'RETIRADA' ? filialId : undefined, pagamento,
        trocoPara: pagamento === 'DINHEIRO' && troco.trim() ? Number(troco.replace(',', '.')) : null,
        endereco: modalidade === 'ENTREGA' ? { ...end, complemento: end.complemento || undefined, cidade: end.cidade?.trim() || undefined, referencia: end.referencia || undefined } : null,
        telefone: telefone.trim() || null, observacao: obs.trim() || null,
        itens: itens.map((i) => ({ produtoId: i.p.id, quantidade: i.q })),
      });
      concluido(r);
    } catch (e) { setErro((e as Error).message); } finally { setEnviando(false); }
  }

  return (
    <Secao titulo="Finalizar pedido" acao={<button type="button" onClick={voltar} className="text-[13px] font-semibold text-[#A78BFA]">← Voltar</button>}>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      <Caixa className="p-4 space-y-1">
        {itens.map((i) => (
          <div key={i.p.id} className="flex justify-between text-[13.5px]"><span>{i.q}× {i.p.nome}</span><span>{reais(i.p.precoFinal * i.q)}</span></div>
        ))}
        {modalidade === 'ENTREGA' && <div className="flex justify-between text-[13.5px] text-[#C9C9E0]">
          <span>Entrega{porDistancia && cotacaoAtual?.r?.distanciaKm != null ? ` (${cotacaoAtual.r.distanciaKm.toLocaleString('pt-BR')} km)` : ''}</span>
          <span>{taxa != null ? reais(taxa) : calculando ? 'calculando…' : porDistancia ? (cotacaoAtual?.erro ? 'indisponível' : 'informe o endereço') : 'informe o bairro'}</span>
        </div>}
        <div className="flex justify-between text-[15px] font-bold pt-2 border-t border-[#2A2A3E]"><span>Total</span><span>{reais(estimativa + (taxa ?? 0))}</span></div>
        <p className="text-[11.5px] text-[#8B8BA7]">O valor final é conferido pela loja na hora do pedido, com o preço de hoje.</p>
      </Caixa>

      {modalidade === 'RETIRADA' ? (
        <p className="mt-3 text-[13px] text-[#C9C9E0]">🏪 Retirada em <b>{loja?.nome ?? 'loja'}</b>. A loja avisa quando estiver pronto. O pedido fica guardado por {info.reservaHoras} h.</p>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="grid grid-cols-[1fr_96px] gap-2">
            <input className={campo} placeholder="Rua" value={end.logradouro} onChange={(e) => setEnd({ ...end, logradouro: e.target.value })} maxLength={120} />
            <input className={campo} placeholder="Nº" value={end.numero} onChange={(e) => setEnd({ ...end, numero: e.target.value })} maxLength={20} />
          </div>
          <input className={campo} placeholder="Complemento (opcional)" value={end.complemento} onChange={(e) => setEnd({ ...end, complemento: e.target.value })} maxLength={60} />
          <input className={campo} placeholder="Bairro" list="bairros-loja" value={end.bairro} onChange={(e) => setEnd({ ...end, bairro: e.target.value })} maxLength={60} />
          <datalist id="bairros-loja">{info.entrega.bairros.map((b) => <option key={b.bairro} value={b.bairro} />)}</datalist>
          {porDistancia && <input className={campo} placeholder="Cidade" value={end.cidade ?? ''} onChange={(e) => setEnd({ ...end, cidade: e.target.value })} maxLength={60} />}
          {!porDistancia && end.bairro.trim() && taxa == null && <p className="text-[12px] text-red-300">A loja não entrega neste bairro.</p>}
          {porDistancia && cotacaoAtual?.erro && <p className="text-[12px] text-red-300" role="alert">{cotacaoAtual.erro}</p>}
          {porDistancia && cotacaoAtual?.r?.aviso && <p className="text-[12px] text-[#8B8BA7]">{cotacaoAtual.r.aviso}</p>}
          <input className={campo} placeholder="Ponto de referência (opcional)" value={end.referencia} onChange={(e) => setEnd({ ...end, referencia: e.target.value })} maxLength={120} />
          <input className={campo} placeholder="Telefone para o entregador" inputMode="tel" value={telefone} onChange={(e) => setTelefone(e.target.value)} maxLength={20} />
        </div>
      )}

      <p className="mt-4 text-[12px] font-bold tracking-[0.12em] uppercase text-[#8B8BA7]">Pagamento</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {info.pix && <button type="button" className={chip(pagamento === 'PIX')} onClick={() => setPagamento('PIX')}>PIX pelo app</button>}
        <button type="button" className={chip(pagamento === 'DINHEIRO')} onClick={() => setPagamento('DINHEIRO')}>{modalidade === 'ENTREGA' ? 'Dinheiro na entrega' : 'Dinheiro na loja'}</button>
      </div>
      {pagamento === 'PIX' && <p className="mt-2 text-[12px] text-[#8B8BA7]">Você paga o PIX logo depois de confirmar. {modalidade === 'ENTREGA' ? 'A entrega só sai depois do pagamento.' : 'A loja separa depois do pagamento.'}</p>}
      {pagamento === 'DINHEIRO' && (
        <input className={`${campo} mt-2`} placeholder="Troco para quanto? (opcional)" inputMode="decimal" value={troco} onChange={(e) => setTroco(e.target.value)} />
      )}
      <input className={`${campo} mt-3`} placeholder="Observação para a loja (opcional)" value={obs} onChange={(e) => setObs(e.target.value)} maxLength={300} />
      <button type="button" disabled={enviando || (modalidade === 'ENTREGA' && taxa == null)} onClick={() => void enviar()}
        className="mt-4 h-12 w-full rounded-[14px] bg-[#7C3AED] font-semibold text-[15px] disabled:opacity-50">
        {enviando ? 'Enviando…' : pagamento === 'PIX' ? 'Confirmar e pagar com PIX' : 'Confirmar pedido'}
      </button>
    </Secao>
  );
}

function DetalhePedido({ clubeId, inicial, fechar }: { clubeId: string; inicial: { pedido: PedidoLoja; pix: PixPedido | null }; fechar: () => void }) {
  const [d, setD] = useState(inicial);
  const [ocupado, setOcupado] = useState(false);
  const [msg, setMsg] = useState<{ tom: 'erro' | 'ok'; texto: string } | null>(null);
  const p = d.pedido;
  const acao = async (fn: () => Promise<void>) => { setOcupado(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ tom: 'erro', texto: (e as Error).message }); } finally { setOcupado(false); } };
  const conferir = (novo = false) => acao(async () => {
    const r = await clubApi.pixPedido(clubeId, p.id, novo);
    setD(r);
    if (r.pedido.pago) setMsg({ tom: 'ok', texto: 'Pagamento confirmado. A loja já pode preparar o seu pedido.' });
    else if (!novo) setMsg({ tom: 'erro', texto: 'O pagamento ainda não chegou. Se já pagou, espere alguns segundos e confira de novo.' });
  });
  const cancelar = () => acao(async () => {
    if (!window.confirm(`Cancelar o pedido ${p.numero}?`)) return;
    await clubApi.cancelarPedido(clubeId, p.id);
    setD(await clubApi.pedido(clubeId, p.id));
  });
  const copiar = async () => { try { await navigator.clipboard.writeText(d.pix?.copiaECola ?? ''); setMsg({ tom: 'ok', texto: 'Código PIX copiado.' }); } catch { setMsg({ tom: 'erro', texto: 'Não foi possível copiar. Selecione o código e copie.' }); } };

  return (
    <Secao titulo={`Pedido ${p.numero}`} acao={<button type="button" onClick={fechar} className="text-[13px] font-semibold text-[#A78BFA]">Meus pedidos</button>}>
      {msg && <Aviso tom={msg.tom}>{msg.texto}</Aviso>}
      <Caixa className="p-4">
        <p className={`text-[15px] font-bold ${COR_STATUS[p.status] ?? ''}`}>{p.statusRotulo}</p>
        <p className="text-[12.5px] text-[#8B8BA7]">
          {p.modalidade === 'ENTREGA' ? `Entrega em ${p.endereco?.logradouro}, ${p.endereco?.numero} · ${p.endereco?.bairro}` : `Retirada em ${p.filial ?? 'loja'}`}
          {' · '}{p.pagamento === 'PIX' ? (p.pago ? 'PIX pago' : 'PIX') : `Dinheiro${p.trocoPara ? ` (troco para ${reais(p.trocoPara)})` : ''}`}
        </p>
        {p.canceladoMotivo && <p className="text-[12.5px] text-red-300 mt-1">{p.canceladoMotivo}</p>}
        <div className="mt-3 space-y-1">
          {p.itens.map((i, k) => <div key={k} className="flex justify-between text-[13.5px]"><span>{i.quantidade}× {i.nome}</span><span>{reais(i.total)}</span></div>)}
          {p.desconto > 0 && <div className="flex justify-between text-[13px] text-emerald-300"><span>Desconto de membro</span><span>− {reais(p.desconto)}</span></div>}
          {p.taxaEntrega > 0 && <div className="flex justify-between text-[13px] text-[#C9C9E0]"><span>Entrega{p.distanciaKm != null ? ` (${p.distanciaKm.toLocaleString('pt-BR')} km)` : ''}</span><span>{reais(p.taxaEntrega)}</span></div>}
          <div className="flex justify-between text-[15px] font-bold pt-2 border-t border-[#2A2A3E]"><span>Total</span><span>{reais(p.total)}</span></div>
        </div>
      </Caixa>

      {p.status === 'AGUARDANDO_PAGAMENTO' && (
        <Caixa className="p-4 mt-3 text-center">
          {d.pix ? (
            <>
              <p className="text-[14px] font-semibold">Pague {reais(d.pix.valor)} com PIX</p>
              {d.pix.qrCodeBase64 && <img src={d.pix.qrCodeBase64} alt="QR Code do PIX" className="mx-auto mt-3 w-[200px] h-[200px] rounded-[12px] bg-white p-2" />}
              <p className="mt-3 text-[11px] text-[#8B8BA7] break-all bg-[#12121F] rounded-[10px] p-2 select-all">{d.pix.copiaECola}</p>
              <button type="button" className="mt-2 h-10 w-full rounded-[12px] border border-[#2A2A3E] text-[13px] font-semibold" onClick={() => void copiar()}>Copiar código PIX</button>
              <p className="mt-2 text-[11.5px] text-[#8B8BA7]">Vale até {new Date(d.pix.expiraEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. O pedido só é liberado depois do pagamento.</p>
              <button type="button" disabled={ocupado} className="mt-3 h-11 w-full rounded-[12px] bg-[#7C3AED] text-[14px] font-semibold disabled:opacity-50" onClick={() => void conferir()}>Já paguei, conferir</button>
            </>
          ) : (
            <>
              <p className="text-[13px] text-[#C9C9E0]">O código PIX venceu.</p>
              <button type="button" disabled={ocupado} className="mt-3 h-11 w-full rounded-[12px] bg-[#7C3AED] text-[14px] font-semibold disabled:opacity-50" onClick={() => void conferir(true)}>Gerar novo PIX</button>
            </>
          )}
        </Caixa>
      )}
      {(p.status === 'RECEBIDO' || p.status === 'AGUARDANDO_PAGAMENTO') && !p.pago && (
        <button type="button" disabled={ocupado} onClick={() => void cancelar()} className="mt-3 h-11 w-full rounded-[12px] border border-red-500/40 text-red-300 text-[13px] font-semibold disabled:opacity-50">Cancelar pedido</button>
      )}
    </Secao>
  );
}
