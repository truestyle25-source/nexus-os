'use client';
// Chat com fornecedor pelo WhatsApp (10/12/2026): escolhe o fornecedor e
// conversa com ele. O pedido de compra enviado pelo WhatsApp e as respostas
// do fornecedor aparecem na mesma conversa.
import { ocultarTelefone } from '@/lib/privacidade';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import api, { getToken } from '@/lib/api';
import { mensagemDeErro } from '@/lib/produto-ficha';
import s from './chat.module.css';

type EstadoWhats = { conectado: boolean; modelo: string | null; modeloComVariavel: boolean };
type ItemConversa = {
  id: string; nome: string; razaoSocial: string; status: string; telefone: string;
  ultima: { direcao: string; conteudo: string | null; status: string; em: string } | null;
  janelaAberta: boolean; respondeu: boolean;
};
type Mensagem = { id: string; direcao: 'ENVIADA' | 'RECEBIDA'; telefone: string; nomeContato: string | null; tipo: string; conteudo: string | null; status: string; erro: string | null; origem: string; createdAt: string };
type Conversa = {
  fornecedor: { id: string; nome: string; razaoSocial: string; status: string };
  numeros: Array<{ telefone: string; rotulo: string }>;
  whatsapp: EstadoWhats;
  janela: { aberta: boolean; fechaEm: string | null };
  mensagens: Mensagem[];
};

const ATUALIZAR_MS = 10_000;
const STATUS_TEXTO: Record<string, string> = { ENVIANDO: 'enviando', ENVIADA: '✓ enviada', ENTREGUE: '✓✓ entregue', LIDA: '✓✓ lida', FALHOU: 'não enviada', RECEBIDA: '' };
const ORIGEM_TEXTO: Record<string, string> = { COMPRAS: 'Pedido de compra', CENTRAL: 'Central', CHAT_FORNECEDOR: '' };

const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function quando(iso: string) {
  const d = new Date(iso);
  const hoje = new Date();
  if (d.toDateString() === hoje.toDateString()) return hora(iso);
  const ontem = new Date(hoje.getTime() - 86_400_000);
  if (d.toDateString() === ontem.toDateString()) return 'ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
function dia(iso: string) {
  const d = new Date(iso);
  const hoje = new Date();
  if (d.toDateString() === hoje.toDateString()) return 'Hoje';
  if (d.toDateString() === new Date(hoje.getTime() - 86_400_000).toDateString()) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
}
const formatarTelefone = (t: string) => {
  const m = t.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : `+${t}`;
};
/** "Modelo nome (texto)" (como o servidor guarda o envio por modelo) → só o texto, com o selo "Modelo aprovado". */
function corpoDa(m: Mensagem): { rotulo: string | null; texto: string } {
  const c = m.conteudo ?? `[${m.tipo}]`;
  if (m.direcao === 'ENVIADA' && m.tipo === 'template') {
    const r = c.match(/^Modelo [a-z0-9_]+(?: \(([\s\S]*)\))?$/);
    return { rotulo: 'Modelo aprovado', texto: r?.[1] || c };
  }
  if (m.direcao === 'ENVIADA' && m.tipo === 'document') return { rotulo: 'Documento (PDF)', texto: c };
  return { rotulo: null, texto: c };
}
const iniciais = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

function ChatFornecedor() {
  const router = useRouter();
  const params = useSearchParams();
  const [lista, setLista] = useState<ItemConversa[]>([]);
  const [semNumero, setSemNumero] = useState(0);
  const [whats, setWhats] = useState<EstadoWhats | null>(null);
  const [termo, setTermo] = useState('');
  const [selecionado, setSelecionado] = useState<string | null>(params.get('fornecedor'));
  const [conversa, setConversa] = useState<Conversa | null>(null);
  const [numero, setNumero] = useState('');
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');
  const [carregandoLista, setCarregandoLista] = useState(true);
  const fim = useRef<HTMLDivElement>(null);
  const ultimaQtd = useRef(0);
  const atualRef = useRef<string | null>(selecionado);
  atualRef.current = selecionado;

  useEffect(() => { if (!getToken()) router.replace('/'); }, [router]);

  const carregarLista = useCallback(async () => {
    try {
      const { data } = await api.get<{ whatsapp: EstadoWhats; conversas: ItemConversa[]; semNumero: number }>('/fornecedores/chat/conversas');
      setLista(data.conversas); setSemNumero(data.semNumero); setWhats(data.whatsapp);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setCarregandoLista(false); }
  }, []);

  const carregarConversa = useCallback(async (id: string) => {
    try {
      const { data } = await api.get<Conversa>(`/fornecedores/${id}/chat`);
      if (atualRef.current !== id) return; // trocou de fornecedor enquanto carregava
      setConversa(data);
      setNumero((n) => n || data.numeros[0]?.telefone || '');
    } catch (e) { setErro(mensagemDeErro(e)); }
  }, []);

  useEffect(() => { carregarLista(); }, [carregarLista]);
  useEffect(() => {
    setConversa(null); setNumero(''); setErro(''); ultimaQtd.current = 0;
    if (selecionado) carregarConversa(selecionado);
  }, [selecionado, carregarConversa]);
  // Atualiza sozinho (respostas do fornecedor e status de entrega chegam pelo webhook).
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      carregarLista();
      if (selecionado) carregarConversa(selecionado);
    }, ATUALIZAR_MS);
    return () => clearInterval(t);
  }, [selecionado, carregarLista, carregarConversa]);
  useEffect(() => {
    const qtd = conversa?.mensagens.length ?? 0;
    if (qtd !== ultimaQtd.current) { fim.current?.scrollIntoView({ block: 'end' }); ultimaQtd.current = qtd; }
  }, [conversa]);

  const filtrados = useMemo(() => {
    const t = termo.trim().toLowerCase();
    return t ? lista.filter((c) => `${c.nome} ${c.razaoSocial} ${c.telefone}`.toLowerCase().includes(t)) : lista;
  }, [lista, termo]);

  function escolher(id: string) {
    setSelecionado(id);
    router.replace(`/chat?fornecedor=${id}`, { scroll: false });
  }

  async function enviar() {
    if (!selecionado || !texto.trim() || enviando) return;
    setEnviando(true); setErro('');
    try {
      const { data } = await api.post<{ status: string; erro?: string }>(`/fornecedores/${selecionado}/chat`, { texto, telefone: numero || undefined });
      if (data.status === 'FALHOU') setErro(data.erro ?? 'A Meta recusou a mensagem.');
      else setTexto('');
      await Promise.all([carregarConversa(selecionado), carregarLista()]);
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally { setEnviando(false); }
  }

  const janelaAberta = !!conversa?.janela.aberta;
  const usaModelo = !janelaAberta && !!conversa?.whatsapp.modelo;
  const bloqueado = !whats?.conectado || (!janelaAberta && !conversa?.whatsapp.modelo);
  const fechaEm = conversa?.janela.fechaEm ? new Date(conversa.janela.fechaEm) : null;
  const horasRestantes = fechaEm ? Math.max(0, Math.round((fechaEm.getTime() - Date.now()) / 3_600_000)) : 0;

  const grupos: Array<{ dia: string; itens: Mensagem[] }> = [];
  for (const m of conversa?.mensagens ?? []) {
    const d = dia(m.createdAt);
    if (grupos.at(-1)?.dia !== d) grupos.push({ dia: d, itens: [] });
    grupos.at(-1)!.itens.push(m);
  }

  return (
    <div style={{ padding: 24, maxWidth: 1400, margin: '0 auto', color: 'var(--nx-ink)' }} className="nxm-pad">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Chat com fornecedores</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--nx-ink-2)' }}>Converse pelo WhatsApp da empresa. Pedidos de compra enviados pelo WhatsApp e as respostas aparecem aqui.</p>
        </div>
        {whats && !whats.conectado && (
          <Link href="/central-integracoes" style={{ fontSize: 12, color: 'var(--nx-amber)', textDecoration: 'none', border: '1px solid var(--nx-amber)', borderRadius: 10, padding: '8px 12px' }}>
            WhatsApp não conectado · conectar na Central de Integrações →
          </Link>
        )}
      </div>

      <div className={`${s.tela} ${selecionado ? s.comConversa : s.semConversa}`}>
        <aside className={s.lista} aria-label="Fornecedores">
          <div className={s.busca}><input placeholder="Buscar fornecedor…" value={termo} onChange={(e) => setTermo(e.target.value)} aria-label="Buscar fornecedor" /></div>
          <div className={s.itens}>
            {carregandoLista && <div className={s.rodapeLista}>Carregando…</div>}
            {!carregandoLista && filtrados.length === 0 && (
              <div className={s.rodapeLista}>{lista.length ? 'Nenhum fornecedor encontrado.' : 'Nenhum fornecedor com WhatsApp no cadastro.'}</div>
            )}
            {filtrados.map((c) => (
              <button key={c.id} type="button" className={`${s.item} ${selecionado === c.id ? s.itemAtivo : ''}`} onClick={() => escolher(c.id)}>
                <span className={s.avatar} aria-hidden>{iniciais(c.nome)}</span>
                <span className={s.itemTexto}>
                  <span className={s.itemTopo}>
                    <span className={s.itemNome}>{c.nome}</span>
                    {c.ultima && <span className={s.itemHora}>{quando(c.ultima.em)}</span>}
                  </span>
                  <span className={s.itemPrevia}>
                    {c.ultima ? `${c.ultima.direcao === 'ENVIADA' ? 'Você: ' : ''}${c.ultima.conteudo ?? ''}` : ocultarTelefone(c.telefone)}
                  </span>
                </span>
                {c.respondeu && <span className={s.ponto} title="Fornecedor respondeu" />}
              </button>
            ))}
          </div>
          {semNumero > 0 && <div className={s.rodapeLista}>{semNumero} fornecedor(es) sem WhatsApp no cadastro não aparecem aqui. <Link href="/fornecedores" style={{ color: 'var(--nx-accent)' }}>Completar cadastro</Link></div>}
        </aside>

        <section className={s.conversa} aria-label="Conversa">
          {!selecionado ? (
            <div className={s.vazio}>Escolha um fornecedor na lista para ver a conversa e mandar mensagem.</div>
          ) : !conversa ? (
            <div className={s.vazio}>{erro || 'Carregando conversa…'}</div>
          ) : (
            <>
              <div className={s.topo}>
                <button type="button" className={s.voltar} onClick={() => { setSelecionado(null); router.replace('/chat', { scroll: false }); }} aria-label="Voltar à lista">←</button>
                <span className={s.avatar} aria-hidden>{iniciais(conversa.fornecedor.nome)}</span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className={s.topoNome}>{conversa.fornecedor.nome}</div>
                  <div className={s.topoSub}>
                    <Link href={`/fornecedores/${conversa.fornecedor.id}`} style={{ color: 'inherit' }}>Abrir cadastro</Link>
                    {conversa.fornecedor.razaoSocial !== conversa.fornecedor.nome ? ` · ${conversa.fornecedor.razaoSocial}` : ''}
                  </div>
                </div>
                {conversa.numeros.length > 1 ? (
                  <select value={numero} onChange={(e) => setNumero(e.target.value)} aria-label="Número do fornecedor">
                    {conversa.numeros.map((n) => <option key={n.telefone} value={n.telefone}>{n.rotulo}: {formatarTelefone(n.telefone)}</option>)}
                  </select>
                ) : <span className={s.topoSub}>{formatarTelefone(conversa.numeros[0]?.telefone ?? '')}</span>}
                <span className={`${s.selo} ${janelaAberta ? s.seloAberta : s.seloFechada}`} title="Regra da Meta: texto livre só até 24 h depois da última mensagem do fornecedor">
                  {janelaAberta ? `Conversa aberta · ${horasRestantes} h` : 'Fora das 24 h'}
                </span>
              </div>

              <div className={s.mensagens}>
                {grupos.length === 0 && (
                  <div className={s.vazio}>Ainda não há mensagens com este fornecedor.<br />A primeira mensagem sai como modelo aprovado da Meta; quando ele responder, a conversa fica livre por 24 h.</div>
                )}
                {grupos.map((g) => (
                  <div key={g.dia} style={{ display: 'contents' }}>
                    <div className={s.dia}>{g.dia}</div>
                    {g.itens.map((m) => (
                      <div key={m.id} className={`${s.balao} ${m.direcao === 'RECEBIDA' ? s.recebida : s.enviada} ${m.status === 'FALHOU' ? s.falhou : ''}`}>
                        {(() => {
                          const corpo = corpoDa(m);
                          const rotulos = [m.direcao === 'ENVIADA' && ORIGEM_TEXTO[m.origem] !== '' ? ORIGEM_TEXTO[m.origem] ?? m.origem : null, corpo.rotulo].filter(Boolean);
                          return <>{rotulos.length > 0 && <div className={s.origem}>{rotulos.join(' · ')}</div>}{corpo.texto}</>;
                        })()}
                        {m.erro && m.status === 'FALHOU' && <div className={s.erroMsg}>{m.erro}</div>}
                        <div className={s.meta}><span>{hora(m.createdAt)}</span>{m.direcao === 'ENVIADA' && <span>{STATUS_TEXTO[m.status] ?? m.status}</span>}</div>
                      </div>
                    ))}
                  </div>
                ))}
                <div ref={fim} />
              </div>

              <div className={s.envio}>
                {!conversa.whatsapp.conectado ? (
                  <div className={s.aviso}>O WhatsApp da empresa não está conectado. Conecte na <Link href="/central-integracoes" style={{ color: 'inherit' }}>Central de Integrações</Link>.</div>
                ) : !janelaAberta && !conversa.whatsapp.modelo ? (
                  <div className={s.aviso}>O fornecedor não escreveu nas últimas 24 h: a Meta só deixa mandar um <b>modelo aprovado</b>. Cadastre o &quot;Modelo para chamar fornecedor&quot; na Central › WhatsApp (avançado), ou peça para ele mandar uma mensagem primeiro.</div>
                ) : usaModelo ? (
                  <div className={s.aviso}>Fora das 24 h: vai como o modelo aprovado <b>{conversa.whatsapp.modelo}</b>{conversa.whatsapp.modeloComVariavel ? ', com o seu texto dentro' : ' (texto fixo do modelo; o que você digitar não vai)'}. Quando o fornecedor responder, a conversa fica livre.</div>
                ) : null}
                {erro && <div className={s.avisoErro} role="alert">{erro}</div>}
                <div className={s.linhaEnvio}>
                  <textarea
                    value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={4096} rows={1}
                    placeholder={bloqueado ? 'Envio indisponível' : 'Escreva a mensagem…'}
                    disabled={bloqueado || enviando} aria-label="Mensagem" title="Enter envia · Shift+Enter quebra linha"
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(); } }}
                  />
                  <button type="button" className={s.enviar} onClick={enviar} disabled={bloqueado || enviando || !texto.trim()}>{enviando ? 'Enviando…' : 'Enviar'}</button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense fallback={null}><ChatFornecedor /></Suspense>;
}
