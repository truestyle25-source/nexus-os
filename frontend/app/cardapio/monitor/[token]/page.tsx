'use client';

/**
 * Monitor da mesa: tela fixa onde o cliente vê o cardápio, pede, acompanha, chama o garçom e paga
 * a conta com PIX. Sem login (endereço próprio de cada mesa). O pedido só vai para a cozinha depois
 * que o garçom confirma; o PIX só vale depois de confirmado pelo provedor da loja.
 */
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConciergeBell, UtensilsCrossed, X } from 'lucide-react';
import { getApiBaseUrl } from '@/lib/api';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import s from './monitor.module.css';

type Escolha = { grupo: string; nome: string };
type Grupo = { grupo: string; obrigatorio: boolean; maximo: number; opcoes: Array<{ nome: string; preco: number }> };
type Item = { id: string; nome: string; descricao: string | null; grupo: string; preco: number; precoDe: number | null; foto: string | null; fotoGrande: string | null; opcoes: Grupo[] };
type Cardapio = { loja: string; filial: string; mesa: string; tema: 'ESCURO' | 'CLARO'; pix: boolean; email: boolean; destaques: string[]; itens: Item[] };
type Linha = { chave: string; item: Item; quantidade: number; escolhas: Escolha[] };
type ItemConta = { id: string; nome: string; quantidade: number; total: number; escolhas: string[]; observacao: string | null; cozinha: string | null; situacao: 'ABERTO' | 'PAGANDO' | 'PAGO' };
type Mesa = {
  pedidos: Array<{ id: string; status: string; motivo: string | null; itens: Array<{ nome: string; quantidade: number }> }>;
  itens: ItemConta[];
  conta: { subtotal: number; acrescimos: Array<{ nome: string; total: number }>; taxaPct: number; taxa: number; total: number; pago: number };
  comCaixa: boolean; pagamentoAberto: string | null; chamados: string[];
};
type Parte = { id: string; ordem: number; valor: number; paga: boolean; pix: { imagem: string; expiraEm: string } | null };
type Pagamento = { id: string; tipo: string; status: string; total: number; partes: Parte[] };
type Tela = 'espera' | 'cardapio' | 'pedidos' | 'conta' | 'pagar';
type Divisao = 'TUDO' | 'IGUAL' | 'ITENS';

const DESTAQUES = 'Destaques';
const PARADO_MS = 3 * 60_000;
const FASES = ['Enviado', 'Confirmado', 'Preparando', 'Pronto'];
const FASE_DA_COZINHA: Record<string, number> = { PENDENTE: 2, PREPARANDO: 3, PRONTO: 4, ENTREGUE: 4 };
const ROTULO_COZINHA: Record<string, string> = { PENDENTE: 'Confirmado', PREPARANDO: 'Preparando', PRONTO: 'Pronto', ENTREGUE: 'Servido' };
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const precoDaLinha = (l: Linha) => l.item.preco + l.escolhas.reduce((t, e) => t + (l.item.opcoes.find((g) => g.grupo === e.grupo)?.opcoes.find((o) => o.nome === e.nome)?.preco ?? 0), 0);
const junto = (...c: Array<string | false>) => c.filter(Boolean).join(' ');

/** Ajusta o desenho (feito para 1280 x 800) ao tamanho do monitor. */
function useZoom() {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const medir = () => setZoom(Math.max(0.6, Math.min(window.innerWidth / 1280, window.innerHeight / 740)));
    medir();
    window.addEventListener('resize', medir);
    return () => window.removeEventListener('resize', medir);
  }, []);
  return zoom;
}

export default function MonitorDaMesa({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const zoom = useZoom();
  const [c, setC] = useState<Cardapio | null>(null);
  const [foraDoAr, setForaDoAr] = useState<string | null>(null);
  const [mesa, setMesa] = useState<Mesa | null>(null);
  const [tela, setTela] = useState<Tela>('espera');
  const [categoria, setCategoria] = useState('');
  const [montando, setMontando] = useState<Item | null>(null);
  const [carrinho, setCarrinho] = useState<Linha[]>([]);
  const [pagamento, setPagamento] = useState<Pagamento | null>(null);
  const [parteId, setParteId] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const chamar = useCallback(async <T,>(caminho = '', corpo?: unknown): Promise<T> => {
    const r = await fetch(`${getApiBaseUrl()}/publico/monitor/${encodeURIComponent(token)}${caminho}`, corpo === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d?.error ?? d?.message ?? 'Não foi possível falar com o restaurante. Chame o garçom.'), { status: r.status });
    return d as T;
  }, [token]);

  // O cardápio se renova sozinho: preço, item em falta e happy hour mudam durante o dia.
  useEffect(() => {
    const ler = () => chamar<Cardapio>().then((d) => { setC(d); setForaDoAr(null); }).catch((e) => { if (e.status === 404) { setC(null); setForaDoAr('Este monitor não está ligado a uma mesa.'); } else setForaDoAr(e.message); });
    ler();
    const t = setInterval(ler, 5 * 60_000);
    return () => clearInterval(t);
  }, [chamar]);
  // Sem cardápio (rede caiu ao ligar o monitor): tenta de novo logo.
  const semCardapio = !c;
  useEffect(() => {
    if (!semCardapio) return;
    const t = setInterval(() => { chamar<Cardapio>().then((d) => { setC(d); setForaDoAr(null); }).catch(falhaIgnorada('cardapio/monitor')); }, 15_000);
    return () => clearInterval(t);
  }, [semCardapio, chamar]);

  const lerMesa = useCallback(() => chamar<Mesa>('/mesa').then(setMesa).catch(falhaIgnorada('cardapio/monitor')), [chamar]);
  const naEspera = tela === 'espera';
  useEffect(() => { lerMesa(); const t = setInterval(lerMesa, naEspera ? 30_000 : 6_000); return () => clearInterval(t); }, [lerMesa, naEspera]);

  // O pagamento aberto continua na tela mesmo que o monitor reinicie.
  const pagamentoAberto = mesa?.pagamentoAberto;
  const pagamentoId = pagamento?.id;
  const jaRetomou = useRef(false);
  useEffect(() => {
    if (!mesa || jaRetomou.current) return;
    jaRetomou.current = true;
    if (!pagamentoAberto) return;
    chamar<Pagamento>(`/pagamentos/${pagamentoAberto}`).then((p) => { if (p.status !== 'AGUARDANDO') return; setPagamento(p); setParteId((p.partes.find((x) => !x.paga) ?? p.partes[0]).id); setTela('pagar'); }).catch(falhaIgnorada('cardapio/monitor'));
  }, [mesa, pagamentoAberto, chamar]);

  const parte = pagamento?.partes.find((p) => p.id === parteId) ?? null;
  const esperandoPix = tela === 'pagar' && !!parte && !parte.paga && pagamento?.status === 'AGUARDANDO';
  useEffect(() => {
    if (!esperandoPix || !pagamentoId) return;
    const t = setInterval(() => { chamar<Pagamento>(`/pagamentos/${pagamentoId}`).then(setPagamento).catch(falhaIgnorada('cardapio/monitor')); }, 5_000);
    return () => clearInterval(t);
  }, [esperandoPix, pagamentoId, chamar]);

  const inicio = useCallback(() => { setTela('espera'); setCarrinho([]); setMontando(null); setPagamento(null); setParteId(null); setAviso(null); setCategoria(''); }, []);
  // Parado: volta para a tela de espera (menos enquanto alguém está pagando).
  const ultimoToque = useRef(0);
  useEffect(() => {
    ultimoToque.current = Date.now();
    const tocou = () => { ultimoToque.current = Date.now(); };
    window.addEventListener('pointerdown', tocou); window.addEventListener('keydown', tocou);
    const t = setInterval(() => { if (!naEspera && !esperandoPix && Date.now() - ultimoToque.current > PARADO_MS) inicio(); }, 5_000);
    return () => { clearInterval(t); window.removeEventListener('pointerdown', tocou); window.removeEventListener('keydown', tocou); };
  }, [naEspera, esperandoPix, inicio]);
  useEffect(() => { if (!aviso) return; const t = setTimeout(() => setAviso(null), 9_000); return () => clearTimeout(t); }, [aviso]);

  const executar = async (fn: () => Promise<void>) => {
    if (ocupado) return;
    setOcupado(true); setAviso(null);
    try { await fn(); } catch (e) { setAviso(e instanceof Error ? e.message : 'Algo deu errado. Chame o garçom.'); } finally { setOcupado(false); }
  };
  const chamarGarcom = (motivo: 'ATENDENTE' | 'MAQUININHA' | 'DINHEIRO') => executar(async () => {
    await chamar('/chamar', { motivo });
    setAviso(motivo === 'MAQUININHA' ? 'O garçom já vem com a maquininha.' : motivo === 'DINHEIRO' ? 'O garçom já vem receber em dinheiro.' : 'O garçom já foi avisado.');
    lerMesa();
  });
  const enviarPedido = () => executar(async () => {
    await chamar('/pedidos', { itens: carrinho.map((l) => ({ produtoId: l.item.id, quantidade: l.quantidade, escolhas: l.escolhas })) });
    setCarrinho([]); await lerMesa(); setTela('pedidos');
  });
  const pagar = (corpo: unknown) => executar(async () => {
    const p = await chamar<Pagamento>('/pagamentos', corpo);
    setPagamento(p); setParteId(p.partes[0].id); setTela('pagar'); lerMesa();
  });
  const abrirParte = (id: string) => executar(async () => { if (pagamento) { setPagamento(await chamar<Pagamento>(`/pagamentos/${pagamento.id}/partes/${id}/pix`, {})); setParteId(id); } });
  const desistirDoPix = () => executar(async () => {
    if (!pagamento) return;
    try { await chamar(`/pagamentos/${pagamento.id}/cancelar`, {}); } catch (e) { setPagamento(await chamar<Pagamento>(`/pagamentos/${pagamento.id}`)); throw e; }
    setPagamento(null); setParteId(null); await lerMesa(); setTela('conta');
  });
  const continuarPagamento = () => executar(async () => {
    if (!mesa?.pagamentoAberto) return;
    const p = await chamar<Pagamento>(`/pagamentos/${mesa.pagamentoAberto}`);
    setPagamento(p); setParteId((p.partes.find((x) => !x.paga) ?? p.partes[0]).id); setTela('pagar');
  });

  const adicionar = (item: Item, quantidade: number, escolhas: Escolha[]) => {
    const chave = JSON.stringify([item.id, escolhas]);
    setCarrinho((l) => (l.some((x) => x.chave === chave) ? l.map((x) => (x.chave === chave ? { ...x, quantidade: Math.min(20, x.quantidade + quantidade) } : x)) : [...l, { chave, item, quantidade, escolhas }]));
    setMontando(null);
  };
  const mudar = (chave: string, d: number) => setCarrinho((l) => l.map((x) => (x.chave === chave ? { ...x, quantidade: Math.min(20, x.quantidade + d) } : x)).filter((x) => x.quantidade > 0));

  const categorias = useMemo(() => {
    const m = new Map<string, Item[]>();
    const destaques = (c?.destaques ?? []).map((id) => c?.itens.find((i) => i.id === id)).filter((i): i is Item => !!i);
    if (destaques.length) m.set(DESTAQUES, destaques);
    for (const i of c?.itens ?? []) m.set(i.grupo, [...(m.get(i.grupo) ?? []), i]);
    return m;
  }, [c]);

  const raiz = (conteudo: React.ReactNode) => <div className={junto(s.raiz, c?.tema === 'CLARO' ? s.claro : s.escuro)}><div className={s.palco} style={{ zoom }}>{conteudo}</div></div>;
  if (!c) return raiz(<div className={junto(s.centro, s.pago)}><UtensilsCrossed size={64} aria-hidden /><p style={{ fontSize: 24, margin: 0 }}>{foraDoAr ?? 'Abrindo o cardápio…'}</p></div>);

  const atual = categorias.has(categoria) ? categoria : [...categorias.keys()][0] ?? '';
  const itens = categorias.get(atual) ?? [];
  const comFoto = itens.some((i) => i.foto);
  const loja = c.filial && c.loja && c.filial.toLowerCase() !== 'matriz' ? c.filial : c.loja;
  const totalPedido = arred2(carrinho.reduce((t, l) => t + precoDaLinha(l) * l.quantidade, 0));
  const garcomAvisado = mesa?.chamados.includes('ATENDENTE');

  if (tela === 'espera') {
    const fotos = [...new Set([...(categorias.get(DESTAQUES) ?? []), ...c.itens].map((i) => i.fotoGrande).filter((f): f is string => !!f))].slice(0, 3);
    return raiz(
      <>
        <div className={s.espera}>
          <div className={s.esperaTexto}>
            <span className={s.mut} style={{ fontSize: 22, fontWeight: 600 }}>{c.loja}</span>
            <div>
              <h1 className={s.titulo}>Peça daqui mesmo</h1>
              <p className={s.mut} style={{ fontSize: 23, lineHeight: 1.45, maxWidth: 460, margin: '22px 0 36px' }}>Escolha no monitor, envie e acompanhe o preparo. Se preferir, é só chamar o garçom.</p>
              <div style={{ display: 'flex', gap: 14 }}>
                <button className={s.cheio} onClick={() => { setTela('cardapio'); lerMesa(); }}>Ver o cardápio</button>
                <button className={s.contorno} style={{ height: 72 }} disabled={ocupado} onClick={() => chamarGarcom('ATENDENTE')}>{garcomAvisado ? 'Garçom avisado' : 'Chamar garçom'}</button>
              </div>
            </div>
            <span className={s.mut} style={{ fontSize: 20 }}>Você está na <b style={{ color: 'var(--ink)' }}>mesa {c.mesa}</b></span>
          </div>
          {fotos.length === 3
            // eslint-disable-next-line @next/next/no-img-element
            ? <div className={s.esperaFotos}>{fotos.map((f) => <img key={f} src={f} alt="" />)}</div>
            : <div className={s.esperaIcone}><UtensilsCrossed size={220} strokeWidth={1.2} aria-hidden /></div>}
        </div>
        {aviso && <Aviso texto={aviso} fechar={() => setAviso(null)} />}
      </>,
    );
  }

  return raiz(
    <>
      <header className={s.topo}>
        <div className={s.loja}><b>{loja}</b><span className={s.mut} style={{ fontSize: 16 }}>Mesa {c.mesa}</span></div>
        {tela !== 'pagar' && (
          <nav style={{ display: 'flex', gap: 6 }}>
            {([['cardapio', 'Cardápio'], ['pedidos', 'Meus pedidos'], ['conta', 'Conta']] as const).map(([id, nome]) => (
              <button key={id} className={junto(s.aba, tela === id && s.abaOn)} aria-current={tela === id ? 'page' : undefined} onClick={() => { setTela(id); lerMesa(); }}>{nome}</button>
            ))}
          </nav>
        )}
        <button className={s.contorno} style={{ marginLeft: 'auto', height: 52, borderRadius: 14, fontSize: 18, display: 'flex', alignItems: 'center', gap: 10 }} disabled={ocupado} onClick={() => chamarGarcom('ATENDENTE')}>
          <ConciergeBell size={22} aria-hidden />{garcomAvisado ? 'Garçom avisado' : 'Chamar garçom'}
        </button>
      </header>

      {tela === 'cardapio' && (
        <div className={s.menu}>
          <nav aria-label="Categorias" className={s.cats}>
            {[...categorias.keys()].map((g) => <button key={g} className={junto(s.cat, g === atual && s.catOn)} aria-current={g === atual ? 'true' : undefined} onClick={() => setCategoria(g)}>{g}</button>)}
          </nav>
          <main className={s.lista} key={atual}>
            <h1 className={s.titulo} style={{ fontSize: 34 }}>{atual || 'Cardápio'}</h1>
            {itens.length === 0 && <p className={s.mut} style={{ fontSize: 19 }}>O cardápio está vazio agora. Chame o garçom.</p>}
            <div className={s.grade}>
              {itens.map((i) => (
                <button key={i.id} className={s.cartao} onClick={() => setMontando(i)}>
                  {comFoto && <Foto src={i.foto} />}
                  {atual === DESTAQUES && i.id === c.destaques[0] && comFoto && <span className={s.selo}>Mais pedido</span>}
                  <span className={s.cartaoTexto}>
                    <span className={s.cartaoNome}>{i.nome}</span>
                    {i.descricao && <span className={s.desc}>{i.descricao}</span>}
                    <span className={s.par} style={{ marginTop: 'auto', paddingTop: 12 }}>
                      <span style={{ fontSize: 21, fontWeight: 700 }}>{i.precoDe != null && <span className={s.de}>{formatBRL(i.precoDe)}</span>}{formatBRL(i.preco)}</span>
                      <span aria-hidden className={s.mais}>+</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </main>
          <aside aria-label="Seu pedido" className={s.pedido}>
            <h2 className={s.titulo} style={{ fontSize: 26 }}>Seu pedido</h2>
            <div className={s.rolar}>
              {carrinho.length === 0 && <p className={s.mut} style={{ margin: 0, fontSize: 18, lineHeight: 1.45 }}>Nada aqui ainda. Toque em um item do cardápio para começar.</p>}
              {carrinho.map((l) => (
                <div key={l.chave} className={s.linha}>
                  <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.25 }}>{l.item.nome}</div>
                  {l.escolhas.length > 0 && <div className={s.mut} style={{ fontSize: 15, lineHeight: 1.35 }}>{l.escolhas.map((e) => e.nome).join(', ')}</div>}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                    <button className={s.passo} aria-label={`Diminuir ${l.item.nome}`} onClick={() => mudar(l.chave, -1)}>−</button>
                    <span style={{ width: 32, textAlign: 'center', fontSize: 19, fontWeight: 700 }}>{l.quantidade}</span>
                    <button className={s.passo} aria-label={`Aumentar ${l.item.nome}`} onClick={() => mudar(l.chave, 1)}>+</button>
                    <span style={{ marginLeft: 'auto', fontSize: 18, fontWeight: 700 }}>{formatBRL(arred2(precoDaLinha(l) * l.quantidade))}</span>
                  </div>
                </div>
              ))}
            </div>
            {!!mesa?.conta.total && <div className={junto(s.par, s.mut)} style={{ fontSize: 17 }}><span>Já na conta</span><span>{formatBRL(mesa.conta.total)}</span></div>}
            <div className={s.par}><span style={{ fontSize: 19, fontWeight: 600 }}>Este pedido</span><span style={{ fontSize: 28, fontWeight: 700 }}>{formatBRL(totalPedido)}</span></div>
            <button className={s.cheio} disabled={!carrinho.length || ocupado} onClick={enviarPedido}>Fazer pedido</button>
            <span className={s.mut} style={{ fontSize: 15, textAlign: 'center' }}>O garçom confirma e a cozinha começa.</span>
          </aside>
        </div>
      )}

      {tela === 'pedidos' && <Pedidos mesa={mesa} pedirMais={() => setTela('cardapio')} />}
      {tela === 'conta' && <Conta mesa={mesa} numero={c.mesa} pix={c.pix} ocupado={ocupado} pagar={pagar} continuar={continuarPagamento} chamarGarcom={chamarGarcom} verCardapio={() => setTela('cardapio')} />}
      {tela === 'pagar' && pagamento && parte && (
        <Pagar
          pagamento={pagamento} parte={parte} ocupado={ocupado} comEmail={c.email} abrirParte={abrirParte} desistir={desistirDoPix} inicio={inicio}
          voltar={() => { setPagamento(null); setParteId(null); lerMesa(); setTela('conta'); }} chamarGarcom={() => chamarGarcom('ATENDENTE')}
          enviarEmail={(email) => chamar(`/pagamentos/${pagamento.id}/partes/${parte.id}/comprovante`, { email })}
        />
      )}

      {montando && <Montar item={montando} fechar={() => setMontando(null)} adicionar={adicionar} />}
      {aviso && <Aviso texto={aviso} fechar={() => setAviso(null)} />}
    </>,
  );
}

function Aviso({ texto, fechar }: { texto: string; fechar: () => void }) {
  return <div role="status" className={s.aviso}>{texto}<button className={s.avisoOk} onClick={fechar}>Ok</button></div>;
}

function Foto({ src }: { src: string | null }) {
  const [falhou, setFalhou] = useState(false);
  if (!src || falhou) return <span className={s.semFoto}><UtensilsCrossed size={44} strokeWidth={1.5} aria-hidden /></span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" loading="lazy" onError={() => setFalhou(true)} />;
}

function Montar({ item, fechar, adicionar }: { item: Item; fechar: () => void; adicionar: (i: Item, q: number, e: Escolha[]) => void }) {
  const [quantidade, setQuantidade] = useState(1);
  const [marcadas, setMarcadas] = useState<Escolha[]>([]);
  const marcar = (g: Grupo, nome: string) => setMarcadas((l) => {
    if (l.some((e) => e.grupo === g.grupo && e.nome === nome)) return l.filter((e) => !(e.grupo === g.grupo && e.nome === nome));
    const doGrupo = l.filter((e) => e.grupo === g.grupo);
    if (g.maximo === 1) return [...l.filter((e) => e.grupo !== g.grupo), { grupo: g.grupo, nome }];
    return doGrupo.length >= g.maximo ? l : [...l, { grupo: g.grupo, nome }];
  });
  // Na ordem do cadastro: escolher "Bacon, Queijo" ou "Queijo, Bacon" é o mesmo item no pedido.
  const escolhas = item.opcoes.flatMap((g) => g.opcoes.filter((o) => marcadas.some((e) => e.grupo === g.grupo && e.nome === o.nome)).map((o) => ({ grupo: g.grupo, nome: o.nome })));
  const falta = item.opcoes.find((g) => g.obrigatorio && !marcadas.some((e) => e.grupo === g.grupo));
  const total = arred2(precoDaLinha({ chave: '', item, quantidade, escolhas }) * quantidade);
  return (
    <div className={s.veu} onClick={fechar}>
      <section role="dialog" aria-label={`Montar ${item.nome}`} className={s.montar} style={item.opcoes.length ? undefined : { width: 860, height: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className={s.montarFoto}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {item.fotoGrande ? <img src={item.fotoGrande} alt="" /> : <span className={s.semFoto} style={{ height: 200, borderRadius: 22 }}><UtensilsCrossed size={72} strokeWidth={1.4} aria-hidden /></span>}
          <h2 className={s.titulo} style={{ fontSize: 34 }}>{item.nome}</h2>
          {item.descricao && <p className={s.mut} style={{ margin: 0, fontSize: 18, lineHeight: 1.45 }}>{item.descricao}</p>}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div className={s.par} style={{ padding: '26px 28px 0 36px' }}>
            <span style={{ fontSize: 28, fontWeight: 700 }}>{formatBRL(item.preco)}</span>
            <button className={s.passo} style={{ width: 54, height: 54, display: 'grid', placeItems: 'center' }} aria-label="Voltar ao cardápio" onClick={fechar}><X size={26} aria-hidden /></button>
          </div>
          <div className={s.rolar} style={{ padding: '16px 28px 20px 36px', display: 'flex', flexDirection: 'column', gap: 26 }}>
            {!item.opcoes.length && <p className={s.mut} style={{ fontSize: 18, margin: 0 }}>Escolha a quantidade e adicione ao pedido.</p>}
            {item.opcoes.map((g) => (
              <div key={g.grupo}>
                <div style={{ marginBottom: 12 }}><span style={{ fontSize: 20, fontWeight: 700 }}>{g.grupo}</span> <span className={s.mut} style={{ fontSize: 16, marginLeft: 6 }}>{g.obrigatorio ? (g.maximo > 1 ? `obrigatório, até ${g.maximo}` : 'escolha 1') : g.maximo > 1 ? `até ${g.maximo}` : 'se quiser'}</span></div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  {g.opcoes.map((o) => {
                    const on = marcadas.some((e) => e.grupo === g.grupo && e.nome === o.nome);
                    return <button key={o.nome} aria-pressed={on} className={junto(s.opcao, on && s.opcaoOn)} onClick={() => marcar(g, o.nome)}>{o.nome}{o.preco > 0 ? ` + ${formatBRL(o.preco)}` : ''}</button>;
                  })}
                </div>
              </div>
            ))}
          </div>
          <div style={{ padding: '20px 28px 28px 36px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <button className={s.passo} style={{ width: 62, height: 68, fontSize: 30 }} aria-label="Diminuir" disabled={quantidade <= 1} onClick={() => setQuantidade(quantidade - 1)}>−</button>
            <span style={{ width: 40, textAlign: 'center', fontSize: 26, fontWeight: 700 }}>{quantidade}</span>
            <button className={s.passo} style={{ width: 62, height: 68, fontSize: 30 }} aria-label="Aumentar" disabled={quantidade >= 20} onClick={() => setQuantidade(quantidade + 1)}>+</button>
            <button className={s.cheio} style={{ flex: 1, height: 68, marginLeft: 10, padding: '0 12px' }} disabled={!!falta} onClick={() => adicionar(item, quantidade, escolhas)}>{falta ? `Escolha: ${falta.grupo}` : `Adicionar ${formatBRL(total)}`}</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function Pedidos({ mesa, pedirMais }: { mesa: Mesa | null; pedirMais: () => void }) {
  const esperando = mesa?.pedidos.filter((p) => p.status === 'AGUARDANDO') ?? [];
  const recusados = mesa?.pedidos.filter((p) => p.status === 'RECUSADO') ?? [];
  const itens = mesa?.itens ?? [];
  // A barra mostra o que ainda falta chegar: a etapa mais atrasada do que está em andamento.
  const andando = itens.filter((i) => i.cozinha && i.cozinha !== 'ENTREGUE').map((i) => FASE_DA_COZINHA[i.cozinha!] ?? 2);
  const fase = esperando.length ? 1 : andando.length ? Math.min(...andando) : itens.length ? 4 : 0;
  const texto = esperando.length ? ['Pedido enviado', 'O garçom vai confirmar em instantes.'] : !itens.length ? ['Nenhum pedido ainda', 'Escolha no cardápio e envie. O andamento aparece aqui.']
    : andando.length ? [['', '', 'Pedido confirmado', 'Já está no preparo', 'Seu pedido está pronto'][fase], fase === 4 ? 'O garçom já está levando até a mesa.' : 'Avisamos aqui quando ficar pronto.'] : ['Tudo servido', 'Quer pedir mais alguma coisa?'];
  return (
    <main className={s.pagina}>
      <div className={s.par} style={{ alignItems: 'flex-end' }}>
        <div><h1 className={s.titulo} style={{ fontSize: 46 }}>{texto[0]}</h1><p className={s.mut} style={{ margin: '8px 0 0', fontSize: 20 }}>{texto[1]}</p></div>
        <button className={s.cheio} style={{ height: 64, fontSize: 20 }} onClick={pedirMais}>{itens.length || esperando.length ? 'Pedir mais' : 'Ver o cardápio'}</button>
      </div>
      {fase > 0 && <div className={s.fases}>{FASES.map((f, k) => <div key={f} className={k < fase ? s.feita : s.mut}><i />{f}</div>)}</div>}
      <div>
        {recusados.map((p) => <LinhaPedido key={p.id} titulo={p.itens.map((i) => `${i.quantidade}× ${i.nome}`).join(', ')} detalhe={p.motivo ? `Motivo: ${p.motivo}` : 'Fale com o garçom.'} fase="Não foi aceito" />)}
        {esperando.flatMap((p) => p.itens.map((i, k) => <LinhaPedido key={`${p.id}-${k}`} titulo={`${i.quantidade}× ${i.nome}`} fase="Enviado" />))}
        {[...itens].reverse().map((i) => <LinhaPedido key={i.id} titulo={`${i.quantidade}× ${i.nome}`} detalhe={[...i.escolhas, i.observacao].filter(Boolean).join(', ')} fase={i.cozinha ? ROTULO_COZINHA[i.cozinha] ?? 'Confirmado' : 'Confirmado'} total={i.total} />)}
      </div>
    </main>
  );
}

function LinhaPedido({ titulo, detalhe, fase, total }: { titulo: string; detalhe?: string; fase: string; total?: number }) {
  return (
    <div className={junto(s.linha, s.par)}>
      <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 21, fontWeight: 700 }}>{titulo}</div>{detalhe && <div className={s.mut} style={{ fontSize: 17 }}>{detalhe}</div>}</div>
      <span style={{ fontSize: 18, fontWeight: 600, color: fase === 'Pronto' ? 'var(--ok)' : 'var(--mut)' }}>{fase}</span>
      <span style={{ width: 120, textAlign: 'right', fontSize: 20, fontWeight: 700 }}>{total != null ? formatBRL(total) : ''}</span>
    </div>
  );
}

function Conta({ mesa, numero, pix, ocupado, pagar, continuar, chamarGarcom, verCardapio }: {
  mesa: Mesa | null; numero: string; pix: boolean; ocupado: boolean; pagar: (corpo: unknown) => void; continuar: () => void; chamarGarcom: (m: 'ATENDENTE' | 'MAQUININHA' | 'DINHEIRO') => void; verCardapio: () => void;
}) {
  const [divisao, setDivisao] = useState<Divisao>('TUDO');
  const [pessoas, setPessoas] = useState(2);
  const [meus, setMeus] = useState<Record<string, number>>({});
  const [servico, setServico] = useState(true);
  const conta = mesa?.conta;
  if (!mesa || !conta || !mesa.itens.length) {
    return <div className={junto(s.centro, s.pago)}><h1 className={s.titulo} style={{ fontSize: 42 }}>Nada na conta ainda</h1><p className={s.mut} style={{ margin: 0, fontSize: 20 }}>{mesa?.pedidos.some((p) => p.status === 'AGUARDANDO') ? 'Seu pedido entra na conta quando o garçom confirmar.' : 'O que você pedir aparece aqui, com o valor.'}</p><button className={s.cheio} onClick={verCardapio}>Ver o cardápio</button></div>;
  }
  const taxa = servico ? conta.taxa : 0;
  const total = arred2(conta.total - conta.taxa + taxa);
  const abertos = mesa.itens.filter((i) => i.situacao === 'ABERTO');
  const escolhidos = abertos.filter((i) => meus[i.id]).map((i) => ({ item: i, quantidade: Math.min(meus[i.id], i.quantidade) }));
  const meuConsumo = arred2(escolhidos.reduce((t, x) => t + arred2((x.item.total / x.item.quantidade) * x.quantidade), 0));
  const marcouTudo = divisao === 'ITENS' && abertos.length > 0 && abertos.length === escolhidos.length && escolhidos.every((x) => x.quantidade === x.item.quantidade);
  const agora = divisao === 'TUDO' || marcouTudo ? total : divisao === 'IGUAL' ? Math.floor((total * 100) / pessoas) / 100 : arred2(meuConsumo + (servico ? arred2(meuConsumo * (conta.taxaPct / 100)) : 0));
  const escolher = (i: ItemConta) => { if (i.situacao !== 'ABERTO') return; setMeus((m) => ({ ...m, [i.id]: m[i.id] ? 0 : i.quantidade })); };
  const quantos = (i: ItemConta, d: number) => setMeus((m) => ({ ...m, [i.id]: Math.max(0, Math.min(i.quantidade, (m[i.id] ?? 0) + d)) }));
  const enviar = () => pagar(divisao === 'ITENS' ? { tipo: 'ITENS', cobrarTaxa: servico, itens: escolhidos.map((x) => ({ itemId: x.item.id, quantidade: x.quantidade })) } : divisao === 'IGUAL' ? { tipo: 'IGUAL', pessoas, cobrarTaxa: servico } : { tipo: 'TUDO', cobrarTaxa: servico });
  const comGarcom = (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, flex: 'none' }}>
      <button className={s.contorno} style={{ height: 72, fontSize: 18, padding: '0 10px' }} disabled={ocupado} onClick={() => chamarGarcom('MAQUININHA')}>{mesa.chamados.includes('MAQUININHA') ? 'Maquininha a caminho' : 'Cartão com o garçom'}</button>
      <button className={s.contorno} style={{ height: 72, fontSize: 18, padding: '0 10px' }} disabled={ocupado} onClick={() => chamarGarcom('DINHEIRO')}>{mesa.chamados.includes('DINHEIRO') ? 'Garçom a caminho' : 'Dinheiro com o garçom'}</button>
    </div>
  );
  return (
    <div className={s.conta}>
      <main className={s.contaItens}>
        <h1 className={s.titulo} style={{ fontSize: 42 }}>Conta da mesa {numero}</h1>
        <div className={s.rolar}>
          {mesa.itens.map((i) => {
            const meu = Math.min(meus[i.id] ?? 0, i.quantidade);
            const porItem = divisao === 'ITENS' && pix && !mesa.comCaixa && !mesa.pagamentoAberto;
            const detalhe = i.situacao === 'PAGO' ? 'Já pago' : i.situacao === 'PAGANDO' ? 'Pagando agora' : i.escolhas.join(', ');
            const texto = <><span style={{ flex: 1, minWidth: 0 }}>{i.quantidade}× {i.nome}{detalhe && <span className={s.mut} style={{ display: 'block', fontSize: 16, fontWeight: 400 }}>{detalhe}</span>}</span></>;
            const valor = <span className={i.situacao === 'PAGO' ? s.mut : undefined}>{formatBRL(i.total)}</span>;
            if (!porItem || i.situacao !== 'ABERTO') return <div key={i.id} className={s.itemConta}>{texto}{valor}</div>;
            return (
              <div key={i.id} className={s.itemConta}>
                <button aria-pressed={meu > 0} aria-label={`${i.nome} é meu`} onClick={() => escolher(i)} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 16, textAlign: 'left', font: 'inherit' }}>
                  <span aria-hidden className={junto(s.caixinha, meu > 0 && s.caixinhaOn)}>{meu > 0 ? '✓' : ''}</span>{texto}
                </button>
                {meu > 0 && i.quantidade > 1 && Number.isInteger(i.quantidade) && (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button className={s.passo} aria-label={`Menos ${i.nome}`} onClick={() => quantos(i, -1)}>−</button><span style={{ minWidth: 58, textAlign: 'center', fontSize: 17 }}>{meu} de {i.quantidade}</span><button className={s.passo} aria-label={`Mais ${i.nome}`} onClick={() => quantos(i, 1)}>+</button>
                  </span>
                )}
                {valor}
              </div>
            );
          })}
          {conta.acrescimos.map((a) => <div key={a.nome} className={junto(s.itemConta, s.mut)}><span style={{ flex: 1 }}>{a.nome}</span>{formatBRL(a.total)}</div>)}
        </div>
        {conta.taxaPct > 0 && (
          <div className={junto(s.par, s.mut)} style={{ fontSize: 19 }}>
            <span>Serviço {conta.taxaPct.toLocaleString('pt-BR')}% (opcional)</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              {pix && !mesa.comCaixa && !mesa.pagamentoAberto && <button className={s.contorno} style={{ height: 44, fontSize: 16, padding: '0 16px', borderRadius: 12, color: 'var(--ink)' }} onClick={() => setServico(!servico)}>{servico ? 'Retirar' : 'Incluir'}</button>}{formatBRL(taxa)}
            </span>
          </div>
        )}
        <div className={s.par}><span style={{ fontSize: 24, fontWeight: 700 }}>{conta.pago > 0 ? 'Falta pagar' : 'Total'}</span><span style={{ fontSize: 42, fontWeight: 700 }}>{formatBRL(total)}</span></div>
      </main>
      <aside className={s.pagar}>
        {mesa.pagamentoAberto ? (
          <>
            <h2 className={s.titulo} style={{ fontSize: 30 }}>Pagamento em andamento</h2>
            <p className={s.mut} style={{ margin: 0, fontSize: 18, lineHeight: 1.45 }}>Já existe um PIX aberto para esta conta.</p>
            <button className={s.cheio} style={{ marginTop: 'auto' }} disabled={ocupado} onClick={continuar}>Continuar o pagamento</button>
          </>
        ) : mesa.comCaixa || !pix ? (
          <>
            <h2 className={s.titulo} style={{ fontSize: 30 }}>{mesa.comCaixa ? 'A conta já está no caixa' : 'Como vão pagar?'}</h2>
            <p className={s.mut} style={{ margin: 0, fontSize: 18, lineHeight: 1.45 }}>O garçom vem até a mesa para receber.</p>
            <div style={{ marginTop: 'auto' }}>{comGarcom}</div>
          </>
        ) : (
          <>
            <h2 className={s.titulo} style={{ fontSize: 30 }}>Quem paga o quê?</h2>
            {([['TUDO', 'A conta toda', 'Uma pessoa paga tudo'], ['IGUAL', 'Dividir igual', 'O mesmo valor para cada um'], ['ITENS', 'Cada um o seu', 'Marque ao lado o que é seu']] as const).map(([id, nome, frase]) => (
              <button key={id} aria-pressed={divisao === id} className={junto(s.divisao, divisao === id && s.opcaoOn)} onClick={() => setDivisao(id)}>{nome}<small>{frase}</small></button>
            ))}
            {divisao === 'IGUAL' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className={s.mut} style={{ fontSize: 18, marginRight: 'auto' }}>Pessoas</span>
                <button className={s.passo} aria-label="Menos pessoas" disabled={pessoas <= 2} onClick={() => setPessoas(pessoas - 1)}>−</button><span style={{ width: 32, textAlign: 'center', fontSize: 22, fontWeight: 700 }}>{pessoas}</span><button className={s.passo} aria-label="Mais pessoas" disabled={pessoas >= 20} onClick={() => setPessoas(pessoas + 1)}>+</button>
              </div>
            )}
            <div className={s.par} style={{ marginTop: 'auto' }}><span style={{ fontSize: 20, fontWeight: 600 }}>{divisao === 'IGUAL' ? 'Cada um paga' : 'Pagar agora'}</span><span style={{ fontSize: 34, fontWeight: 700 }}>{formatBRL(agora)}</span></div>
            <button className={s.cheio} disabled={ocupado || !(agora > 0)} onClick={enviar}>{ocupado ? 'Gerando o PIX…' : 'Pagar com PIX aqui'}</button>
            {comGarcom}
          </>
        )}
      </aside>
    </div>
  );
}

function Pagar({ pagamento, parte, ocupado, comEmail, abrirParte, desistir, voltar, inicio, chamarGarcom, enviarEmail }: {
  pagamento: Pagamento; parte: Parte; ocupado: boolean; comEmail: boolean; abrirParte: (id: string) => void; desistir: () => void; voltar: () => void; inicio: () => void; chamarGarcom: () => void; enviarEmail: (email: string) => Promise<unknown>;
}) {
  const [emailAberto, setEmailAberto] = useState(false);
  // Guarda de qual parte já foi mandado (cada pessoa tem o seu comprovante).
  const [enviado, setEnviado] = useState<string | null>(null);
  const dividida = pagamento.partes.length > 1;
  const proxima = pagamento.partes.find((p) => !p.paga);
  const algumaPaga = pagamento.partes.some((p) => p.paga);

  if (parte.paga) {
    const acabou = pagamento.status === 'PAGO' || !proxima;
    return (
      <main className={junto(s.centro, s.pago)}>
        <svg aria-hidden width="110" height="110" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M7.5 12.5l3 3 6-6.5" /></svg>
        <h1 className={s.titulo} style={{ fontSize: 54 }}>{acabou ? 'Pagamento recebido' : `Parte ${parte.ordem} paga`}</h1>
        <p className={s.mut} style={{ margin: 0, fontSize: 22 }}>{acabou ? 'Obrigado pela visita. Volte sempre!' : `Faltam ${pagamento.partes.filter((p) => !p.paga).length} de ${pagamento.partes.length} partes.`}</p>
        {comEmail && (enviado === parte.id
          ? <p role="status" style={{ margin: 0, fontSize: 20, fontWeight: 600, color: 'var(--ok)' }}>Comprovante enviado. Confira seu e-mail.</p>
          : <div style={{ marginTop: 8 }}><p style={{ margin: '0 0 14px', fontSize: 20, fontWeight: 600 }}>Quer o comprovante por e-mail?</p><button className={s.contorno} onClick={() => setEmailAberto(true)}>Digitar meu e-mail</button></div>)}
        <button className={s.cheio} style={{ marginTop: 10 }} disabled={ocupado} onClick={() => (acabou ? inicio() : abrirParte(proxima!.id))}>{acabou ? (comEmail && enviado !== parte.id ? 'Não, obrigado' : 'Terminar') : 'Próxima pessoa'}</button>
        {emailAberto && <PedirEmail fechar={() => setEmailAberto(false)} enviar={async (e) => { await enviarEmail(e); setEnviado(parte.id); setEmailAberto(false); }} />}
      </main>
    );
  }
  if (pagamento.status !== 'AGUARDANDO') {
    return <main className={junto(s.centro, s.pago)}><h1 className={s.titulo} style={{ fontSize: 46 }}>O tempo do PIX acabou</h1><p className={s.mut} style={{ margin: 0, fontSize: 21, maxWidth: 620, lineHeight: 1.45 }}>Nada foi cobrado. Se você já pagou, espere um instante e chame o garçom: o pagamento aparece para ele.</p><button className={s.cheio} onClick={voltar}>Voltar à conta</button></main>;
  }
  return (
    <main className={s.centro}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <div className={s.qr}>{parte.pix ? <img src={parte.pix.imagem} alt="QR Code do PIX" /> : <div style={{ height: '100%', display: 'grid', placeItems: 'center', color: '#1D1628', textAlign: 'center', fontSize: 20 }}><div><p>Este código venceu.</p><button className={s.cheio} disabled={ocupado} onClick={() => abrirParte(parte.id)}>Gerar outro</button></div></div>}</div>
      <div style={{ flex: 1, maxWidth: 540, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {dividida && <span style={{ fontSize: 21, fontWeight: 600, color: 'var(--mut)' }}>Pessoa {parte.ordem} de {pagamento.partes.length}</span>}
        <h1 className={s.titulo} style={{ fontSize: 46 }}>Aponte o celular para pagar</h1>
        <span style={{ fontSize: 60, fontWeight: 700, lineHeight: 1 }}>{formatBRL(parte.valor)}</span>
        <p className={s.mut} style={{ margin: 0, fontSize: 20, lineHeight: 1.5 }}>Abra o aplicativo do seu banco, escolha PIX e leia o código. Esta tela muda sozinha quando o pagamento cair.</p>
        <div>{algumaPaga ? <button className={s.contorno} disabled={ocupado} onClick={chamarGarcom}>Acertar o resto com o garçom</button> : <button className={s.contorno} disabled={ocupado} onClick={desistir}>Voltar à conta</button>}</div>
      </div>
    </main>
  );
}

const TECLAS = ['1234567890', 'qwertyuiop', 'asdfghjkl_', 'zxcvbnm.-@'].flatMap((l) => [...l]);

/** E-mail do comprovante (só para quem quiser). Teclado na tela: o monitor da mesa costuma não ter um. */
function PedirEmail({ fechar, enviar }: { fechar: () => void; enviar: (email: string) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const valido = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email.trim());
  const mandar = async () => {
    if (!valido || enviando) return;
    setEnviando(true); setErro(null);
    try { await enviar(email.trim()); } catch (e) { setErro(e instanceof Error ? e.message : 'Não foi possível enviar.'); setEnviando(false); }
  };
  return (
    <div className={s.veu}>
      <section role="dialog" aria-label="Comprovante por e-mail" className={s.email} style={{ textAlign: 'left' }}>
        <div className={s.par}><h2 className={s.titulo} style={{ fontSize: 30 }}>Para qual e-mail?</h2><button className={s.passo} style={{ width: 54, height: 54, display: 'grid', placeItems: 'center' }} aria-label="Fechar" onClick={fechar}><X size={26} aria-hidden /></button></div>
        {/* inputMode none: quem tem teclado digita; no toque, vale o teclado desta tela (sem abrir outro por cima) */}
        <input autoFocus aria-label="Seu e-mail" inputMode="none" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={120} placeholder="nome@email.com" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') mandar(); }} />
        <div className={s.teclado}>
          {TECLAS.map((t) => <button key={t} className={s.tecla} onClick={() => setEmail((x) => (x + t).slice(0, 120))}>{t}</button>)}
          {['@gmail.com', '@hotmail.com', '.com', '.br'].map((t) => <button key={t} className={s.tecla} style={{ gridColumn: t.startsWith('@') ? 'span 3' : 'span 1', fontSize: 18 }} onClick={() => setEmail((x) => (t.startsWith('@') ? x.split('@')[0] + t : x + t).slice(0, 120))}>{t}</button>)}
          <button className={s.tecla} style={{ gridColumn: 'span 2', fontSize: 18 }} onClick={() => setEmail((x) => x.slice(0, -1))}>Apagar</button>
        </div>
        {erro && <p role="alert" style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{erro}</p>}
        <div className={s.par}><span className={s.mut} style={{ fontSize: 16 }}>Usamos seu e-mail só para mandar este comprovante.</span><button className={s.cheio} disabled={!valido || enviando} onClick={mandar}>{enviando ? 'Enviando…' : 'Enviar comprovante'}</button></div>
      </section>
    </div>
  );
}
