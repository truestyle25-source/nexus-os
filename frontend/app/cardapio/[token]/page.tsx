'use client';

/**
 * Cardápio público do QR, no celular do cliente. Sem login: vê o cardápio, manda o pedido (que só vai
 * para a cozinha depois que o garçom confirma), acompanha o que pediu e chama o garçom.
 * A conta da mesa e o PIX ficam só no monitor: o QR impresso pode ser fotografado por qualquer um.
 */
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConciergeBell, UtensilsCrossed, X } from 'lucide-react';
import { getApiBaseUrl } from '@/lib/api';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import { DESTAQUES, arred2, juntarNoPedido, junto, porCategoria, precoDaLinha, useMontagem, type Escolha, type Item, type Linha } from '../comum';
import s from './celular.module.css';

type Cardapio = { loja: string; filial: string; mesa: string | null; tema: 'ESCURO' | 'CLARO'; permitePedido: boolean; destaques: string[]; itens: Item[] };
type ItemPedido = { nome: string; quantidade: number; escolhas: string[]; total: number | null; cozinha: string | null; cancelado: boolean; pago: boolean };
type Pedido = { id: string; status: string; motivo: string | null; createdAt: string; itens: ItemPedido[] };
type Motivo = 'ATENDENTE' | 'MAQUININHA' | 'DINHEIRO';

const FASES = ['Enviado', 'Confirmado', 'Preparando', 'Pronto'];
const FASE_DA_COZINHA: Record<string, number> = { PENDENTE: 2, PREPARANDO: 3, PRONTO: 4, ENTREGUE: 5 };
const VALIDADE_MS = 6 * 60 * 60_000;

/** 1 enviado, 2 confirmado, 3 preparando, 4 pronto, 5 servido: vale o item mais atrasado. */
function faseDo(p: Pedido) {
  if (p.status !== 'ACEITO') return 1;
  const andamento = p.itens.filter((i) => !i.cancelado).map((i) => (i.cozinha ? FASE_DA_COZINHA[i.cozinha] ?? 2 : 2));
  return andamento.length ? Math.min(...andamento) : 2;
}
function resumoDo(p: Pedido): [string, string] {
  if (p.status === 'RECUSADO') return ['Pedido não aceito', p.motivo ? `Motivo: ${p.motivo}` : 'Fale com o garçom.'];
  if (p.itens.length > 0 && p.itens.every((i) => i.cancelado)) return ['Pedido cancelado', 'Fale com o garçom se tiver dúvida.'];
  return ([['Pedido enviado', 'O garçom vai confirmar em instantes.'], ['Pedido confirmado', 'Já foi para a cozinha.'], ['Já está no preparo', 'Avisamos aqui quando ficar pronto.'], ['Seu pedido está pronto', 'O garçom já está levando até a mesa.'], ['Pedido servido', 'Bom apetite!']] as Array<[string, string]>)[faseDo(p) - 1];
}
const terminou = (p: Pedido) => p.status === 'RECUSADO' || (p.itens.length > 0 && p.itens.every((i) => i.cancelado || i.pago));

/** Os pedidos feitos neste celular, para não sumirem se a página for recarregada. */
const guardados = (token: string): string[] => {
  try { return (JSON.parse(localStorage.getItem(`nx-cardapio:${token}`) ?? '[]') as Array<{ id: string; em: number }>).filter((p) => Date.now() - p.em < VALIDADE_MS).map((p) => p.id); } catch { return []; }
};
const guardar = (token: string, id: string) => {
  try { const l = JSON.parse(localStorage.getItem(`nx-cardapio:${token}`) ?? '[]') as Array<{ id: string; em: number }>; localStorage.setItem(`nx-cardapio:${token}`, JSON.stringify([...l.filter((p) => Date.now() - p.em < VALIDADE_MS), { id, em: Date.now() }].slice(-10))); } catch (e) { falhaIgnorada('cardapio/guardar')(e); }
};

export default function CardapioPublico({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [c, setC] = useState<Cardapio | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tela, setTela] = useState<'cardapio' | 'pedidos'>('cardapio');
  const [montando, setMontando] = useState<Item | null>(null);
  const [revendo, setRevendo] = useState(false);
  const [carrinho, setCarrinho] = useState<Linha[]>([]);
  const [obs, setObs] = useState('');
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [categoria, setCategoria] = useState('');

  const chamar = useCallback(async <T,>(caminho = '', corpo?: unknown): Promise<T> => {
    const r = await fetch(`${getApiBaseUrl()}/publico/cardapio/${encodeURIComponent(token)}${caminho}`, corpo === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error ?? d?.message ?? 'Não foi possível falar com o restaurante. Chame o garçom.');
    return d as T;
  }, [token]);

  useEffect(() => { chamar<Cardapio>().then(setC).catch((e) => setErro(e.message)); }, [chamar]);

  const pedidosRef = useRef<Pedido[]>([]);
  const lerPedidos = useCallback(async () => {
    const ids = guardados(token);
    const lidos = await Promise.all(ids.map((id) => {
      const atual = pedidosRef.current.find((p) => p.id === id);
      return atual && terminou(atual) ? atual : chamar<Pedido>(`/pedidos/${id}`).catch(() => atual ?? null);
    }));
    pedidosRef.current = lidos.filter((p): p is Pedido => !!p).reverse();
    setPedidos(pedidosRef.current);
  }, [token, chamar]);
  useEffect(() => {
    const ler = () => { if (document.visibilityState === 'visible') lerPedidos().catch(falhaIgnorada('cardapio/pedidos')); };
    ler();
    const t = setInterval(ler, 8_000);
    document.addEventListener('visibilitychange', ler);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', ler); };
  }, [lerPedidos]);
  useEffect(() => { if (!aviso) return; const t = setTimeout(() => setAviso(null), 8_000); return () => clearTimeout(t); }, [aviso]);

  const categorias = useMemo(() => [...porCategoria(c?.itens ?? [], c?.destaques ?? [])], [c]);
  // A categoria marcada em cima acompanha a rolagem; a tocada fica marcada até o cliente rolar com o dedo.
  const tocada = useRef(false);
  useEffect(() => {
    if (tela !== 'cardapio' || !categorias.length) return;
    const aoRolar = () => {
      if (tocada.current) return;
      const passadas = [...document.querySelectorAll<HTMLElement>('[data-categoria]')].filter((x) => x.getBoundingClientRect().top < 120);
      setCategoria((passadas.at(-1) ?? document.querySelector<HTMLElement>('[data-categoria]'))?.dataset.categoria ?? '');
    };
    aoRolar();
    const soltar = () => { tocada.current = false; };
    window.addEventListener('scroll', aoRolar, { passive: true });
    window.addEventListener('touchmove', soltar, { passive: true }); window.addEventListener('wheel', soltar, { passive: true });
    return () => { window.removeEventListener('scroll', aoRolar); window.removeEventListener('touchmove', soltar); window.removeEventListener('wheel', soltar); };
  }, [tela, categorias]);
  const barra = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = barra.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (b && barra.current) barra.current.scrollTo({ left: b.offsetLeft - 60, behavior: 'smooth' });
  }, [categoria]);

  const executar = async (fn: () => Promise<void>) => {
    if (ocupado) return;
    setOcupado(true); setAviso(null);
    try { await fn(); } catch (e) { setAviso(e instanceof Error ? e.message : 'Algo deu errado. Chame o garçom.'); } finally { setOcupado(false); }
  };
  const enviar = () => executar(async () => {
    const r = await chamar<{ id: string }>('/pedidos', { observacao: obs.trim() || null, itens: carrinho.map((l) => ({ produtoId: l.item.id, quantidade: l.quantidade, escolhas: l.escolhas })) });
    guardar(token, r.id); setCarrinho([]); setObs(''); setRevendo(false); setTela('pedidos'); window.scrollTo(0, 0);
    await lerPedidos();
  });
  const chamarGarcom = (motivo: Motivo) => executar(async () => {
    await chamar('/chamar', { motivo });
    setAviso(motivo === 'MAQUININHA' ? 'O garçom já vem com a maquininha.' : motivo === 'DINHEIRO' ? 'O garçom já vem receber em dinheiro.' : 'O garçom já foi avisado.');
  });
  const mudar = (chave: string, d: number) => {
    const l = carrinho.map((x) => (x.chave === chave ? { ...x, quantidade: Math.min(20, x.quantidade + d) } : x)).filter((x) => x.quantidade > 0);
    setCarrinho(l); if (!l.length) setRevendo(false);
  };

  const raiz = (conteudo: React.ReactNode) => <div className={junto(s.raiz, c?.tema === 'CLARO' ? s.claro : s.escuro)}>{conteudo}</div>;
  if (!c) return raiz(<main className={junto(s.miolo, s.vazio)}><UtensilsCrossed size={44} aria-hidden /><p role={erro ? 'alert' : 'status'}>{erro ?? 'Abrindo o cardápio…'}</p></main>);

  const loja = c.filial && c.loja && c.filial.toLowerCase() !== 'matriz' ? c.filial : c.loja;
  const total = arred2(carrinho.reduce((t, l) => t + precoDaLinha(l) * l.quantidade, 0));
  const quantos = carrinho.reduce((t, l) => t + l.quantidade, 0);
  const comFoto = c.itens.some((i) => i.foto);

  return raiz(
    <>
      <header className={junto(s.miolo, s.topo)}>
        <div className={s.par}>
          <div style={{ minWidth: 0 }}><h1>{loja}</h1><p className={s.mut} style={{ marginTop: 2 }}>{c.mesa ? `Mesa ${c.mesa}` : 'Cardápio'}</p></div>
          {c.mesa && <button className={s.contorno} disabled={ocupado} onClick={() => chamarGarcom('ATENDENTE')}><ConciergeBell size={19} aria-hidden />Chamar garçom</button>}
        </div>
        {!c.permitePedido && <p className={s.mut} style={{ marginTop: 10 }}>Para pedir, fale com o garçom.</p>}
      </header>

      {tela === 'cardapio' && (
        <>
          {categorias.length > 1 && (
            <nav className={s.cats} aria-label="Categorias"><div className={s.miolo} ref={barra}>
              {categorias.map(([g]) => <button key={g} className={junto(s.cat, g === categoria && s.catOn)} aria-current={g === categoria ? 'true' : undefined} onClick={() => { tocada.current = true; setCategoria(g); document.querySelector(`[data-categoria="${CSS.escape(g)}"]`)?.scrollIntoView({ behavior: 'smooth' }); }}>{g}</button>)}
            </div></nav>
          )}
          <main className={s.miolo}>
            {categorias.length === 0 && <div className={s.vazio}><UtensilsCrossed size={44} aria-hidden /><p>O cardápio está vazio agora.</p></div>}
            {categorias.map(([g, itens]) => (
              <section key={g} data-categoria={g} className={s.secao}>
                <h2>{g}</h2>
                {g === DESTAQUES && comFoto ? (
                  <div className={s.trilho}>
                    {itens.map((i, k) => (
                      <button key={i.id} className={s.destaque} onClick={() => setMontando(i)}>
                        <Foto src={i.fotoGrande ?? i.foto} />
                        {k === 0 && <span className={s.selo}>Mais pedido</span>}
                        <span className={s.destaqueTexto}><span className={s.nome}>{i.nome}</span><Preco item={i} /></span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className={s.itens}>
                    {itens.map((i) => (
                      <button key={i.id} className={s.item} onClick={() => setMontando(i)}>
                        <span className={s.itemTexto}><span className={s.nome}>{i.nome}</span>{i.descricao && <span className={s.desc}>{i.descricao}</span>}<Preco item={i} /></span>
                        {i.foto ? <Foto src={i.foto} /> : c.permitePedido && <span aria-hidden className={s.mais}>+</span>}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </main>
        </>
      )}
      {tela === 'pedidos' && <Pedidos pedidos={pedidos} ocupado={ocupado} chamarGarcom={chamarGarcom} verCardapio={() => setTela('cardapio')} />}

      {c.permitePedido && (
        <footer className={s.rodape}><div className={s.miolo}>
          {carrinho.length > 0 && <button className={junto(s.cheio, s.verPedido)} onClick={() => setRevendo(true)}><span>Ver pedido ({quantos})</span><span>{formatBRL(total)}</span></button>}
          <nav className={s.abas}>
            {([['cardapio', 'Cardápio'], ['pedidos', 'Meus pedidos']] as const).map(([id, nome]) => <button key={id} className={junto(s.aba, tela === id && s.abaOn)} aria-current={tela === id ? 'page' : undefined} onClick={() => { setTela(id); window.scrollTo(0, 0); }}>{nome}</button>)}
          </nav>
        </div></footer>
      )}

      {montando && <Montar item={montando} podePedir={c.permitePedido} fechar={() => setMontando(null)} adicionar={(i, q, e) => { setCarrinho((l) => juntarNoPedido(l, i, q, e)); setMontando(null); }} />}
      {revendo && (
        <Folha nome="Seu pedido" fechar={() => setRevendo(false)} pe={<button className={s.cheio} style={{ flex: 1 }} disabled={ocupado} onClick={enviar}>{ocupado ? 'Enviando…' : `Fazer pedido ${formatBRL(total)}`}</button>}>
          <div className={s.corpo}>
            <h2 style={{ fontSize: 24 }}>Seu pedido</h2>
            <div>
              {carrinho.map((l) => (
                <div key={l.chave} className={s.linha}>
                  <p className={s.nome}>{l.item.nome}</p>
                  {l.escolhas.length > 0 && <p className={s.mut} style={{ fontSize: 15 }}>{l.escolhas.map((e) => e.nome).join(', ')}</p>}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
                    <button className={s.passo} aria-label={`Diminuir ${l.item.nome}`} onClick={() => mudar(l.chave, -1)}>−</button>
                    <b style={{ width: 32, textAlign: 'center' }}>{l.quantidade}</b>
                    <button className={s.passo} aria-label={`Aumentar ${l.item.nome}`} disabled={l.quantidade >= 20} onClick={() => mudar(l.chave, 1)}>+</button>
                    <b style={{ marginLeft: 'auto', fontSize: 17 }}>{formatBRL(arred2(precoDaLinha(l) * l.quantidade))}</b>
                  </div>
                </div>
              ))}
            </div>
            <input className={s.campo} value={obs} onChange={(e) => setObs(e.target.value)} maxLength={200} placeholder="Observação, por exemplo: sem cebola" aria-label="Observação para o garçom" />
            <p className={s.mut} style={{ fontSize: 15 }}>O garçom confirma e a cozinha começa.</p>
          </div>
        </Folha>
      )}
      {aviso && <div role="status" className={s.aviso}>{aviso}<button className={s.avisoOk} onClick={() => setAviso(null)}>Ok</button></div>}
    </>,
  );
}

function Foto({ src }: { src: string | null }) {
  const [falhou, setFalhou] = useState(false);
  if (!src || falhou) return <span className={s.semFoto} style={{ minWidth: 104 }}><UtensilsCrossed size={32} strokeWidth={1.5} aria-hidden /></span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" loading="lazy" onError={() => setFalhou(true)} />;
}

function Preco({ item }: { item: Item }) {
  return <span className={s.preco}>{item.precoDe != null && <span className={s.de}>{formatBRL(item.precoDe)}</span>}{formatBRL(item.preco)}</span>;
}

/** Folha que sobe de baixo; o fundo não rola e Esc ou o toque fora fecham. */
function Folha({ nome, fechar, pe, children }: { nome: string; fechar: () => void; pe: React.ReactNode; children: React.ReactNode }) {
  const aoFechar = useRef(fechar);
  useEffect(() => { aoFechar.current = fechar; });
  useEffect(() => {
    const antes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') aoFechar.current(); };
    window.addEventListener('keydown', tecla);
    return () => { document.body.style.overflow = antes; window.removeEventListener('keydown', tecla); };
  }, []);
  return (
    <div className={s.veu} onClick={fechar}>
      <section role="dialog" aria-modal="true" aria-label={nome} className={s.folha} onClick={(e) => e.stopPropagation()}>
        <button className={s.fechar} aria-label="Fechar" onClick={fechar}><X size={22} aria-hidden /></button>
        <div className={s.rolar}>{children}</div>
        {pe && <div className={s.pe}>{pe}</div>}
      </section>
    </div>
  );
}

function Montar({ item, podePedir, fechar, adicionar }: { item: Item; podePedir: boolean; fechar: () => void; adicionar: (i: Item, q: number, e: Escolha[]) => void }) {
  const { quantidade, setQuantidade, escolhas, marcada, marcar, falta, total } = useMontagem(item);
  return (
    <Folha nome={item.nome} fechar={fechar} pe={podePedir && (
      <>
        <button className={s.passo} aria-label="Diminuir" disabled={quantidade <= 1} onClick={() => setQuantidade(quantidade - 1)}>−</button>
        <b style={{ width: 28, textAlign: 'center', fontSize: 18 }}>{quantidade}</b>
        <button className={s.passo} aria-label="Aumentar" disabled={quantidade >= 20} onClick={() => setQuantidade(quantidade + 1)}>+</button>
        <button className={s.cheio} style={{ flex: 1, marginLeft: 6, padding: '0 10px' }} disabled={!!falta} onClick={() => adicionar(item, quantidade, escolhas)}>{falta ? `Escolha: ${falta.grupo}` : `Adicionar ${formatBRL(total)}`}</button>
      </>
    )}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {item.fotoGrande && <img src={item.fotoGrande} alt="" className={s.capa} />}
      <div className={s.corpo}>
        <div>
          <h2 style={{ fontSize: 25, paddingRight: item.fotoGrande ? 0 : 52 }}>{item.nome}</h2>
          {item.descricao && <p className={s.mut} style={{ marginTop: 6, lineHeight: 1.45 }}>{item.descricao}</p>}
          <p style={{ marginTop: 8, fontSize: 20 }}><Preco item={item} /></p>
        </div>
        {item.opcoes.map((g) => (
          <div key={g.grupo}>
            <h3 style={{ fontSize: 18, display: 'inline' }}>{g.grupo}</h3> <span className={s.mut} style={{ fontSize: 15 }}>{g.obrigatorio ? (g.maximo > 1 ? `obrigatório, até ${g.maximo}` : 'escolha 1') : g.maximo > 1 ? `até ${g.maximo}` : 'se quiser'}</span>
            <div className={s.opcoes}>{g.opcoes.map((o) => <button key={o.nome} aria-pressed={marcada(g, o.nome)} className={junto(s.opcao, marcada(g, o.nome) && s.opcaoOn)} onClick={() => marcar(g, o.nome)}>{o.nome}{o.preco > 0 ? ` + ${formatBRL(o.preco)}` : ''}</button>)}</div>
          </div>
        ))}
      </div>
    </Folha>
  );
}

function Pedidos({ pedidos, ocupado, chamarGarcom, verCardapio }: { pedidos: Pedido[]; ocupado: boolean; chamarGarcom: (m: Motivo) => void; verCardapio: () => void }) {
  if (!pedidos.length) return <main className={junto(s.miolo, s.vazio)}><h2 style={{ fontSize: 26 }}>Nenhum pedido ainda</h2><p className={s.mut}>Escolha no cardápio e envie. O andamento aparece aqui.</p><button className={s.cheio} onClick={verCardapio}>Ver o cardápio</button></main>;
  const aPagar = arred2(pedidos.flatMap((p) => p.itens).filter((i) => !i.cancelado && !i.pago).reduce((t, i) => t + (i.total ?? 0), 0));
  return (
    <main className={s.miolo} style={{ maxWidth: 640 }}>
      {pedidos.map((p) => {
        const [titulo, texto] = resumoDo(p);
        const cancelado = p.status === 'RECUSADO' || p.itens.every((i) => i.cancelado);
        const fase = faseDo(p);
        return (
          <section key={p.id} className={s.cartao}>
            <h2 style={{ fontSize: 22 }}>{titulo}</h2>
            <p className={s.mut} style={{ marginTop: 4 }}>{texto}</p>
            {!cancelado && fase < 5 && <div className={s.fases}>{FASES.map((f, k) => <div key={f} className={k < fase ? s.feita : s.mut}><i />{f}</div>)}</div>}
            {p.itens.map((i, k) => (
              <div key={k} className={junto(s.linha, s.par)} style={i.cancelado ? { opacity: 0.6 } : undefined}>
                <div style={{ minWidth: 0 }}><p className={s.nome}>{i.quantidade}× {i.nome}</p>{i.escolhas.length > 0 && <p className={s.mut} style={{ fontSize: 15 }}>{i.escolhas.join(', ')}</p>}</div>
                <b style={{ whiteSpace: 'nowrap' }}>{i.cancelado ? 'Cancelado' : i.pago ? 'Pago' : i.total != null ? formatBRL(i.total) : ''}</b>
              </div>
            ))}
          </section>
        );
      })}
      {aPagar > 0 && (
        <section style={{ padding: '24px 0 0' }}>
          <div className={s.par}><h2 style={{ fontSize: 20 }}>Pedido neste celular</h2><b style={{ fontSize: 22 }}>{formatBRL(aPagar)}</b></div>
          <p className={s.mut} style={{ margin: '6px 0 16px', fontSize: 15 }}>A conta da mesa pode ter mais itens e a taxa de serviço. O garçom traz o total.</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <button className={s.contorno} style={{ minHeight: 54 }} disabled={ocupado} onClick={() => chamarGarcom('MAQUININHA')}>Pagar no cartão</button>
            <button className={s.contorno} style={{ minHeight: 54 }} disabled={ocupado} onClick={() => chamarGarcom('DINHEIRO')}>Pagar em dinheiro</button>
          </div>
        </section>
      )}
    </main>
  );
}
