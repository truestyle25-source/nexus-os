'use client';
/**
 * Plano da IA, Fase 7 — a foto da receita vira a ficha técnica do produto.
 * 1) foto, imagem ou PDF → a IA copia os ingredientes;
 * 2) a pessoa diz o produto, como é feito e quanto rende (sem isso não salva), e liga cada ingrediente ao estoque;
 * 3) vê o custo por unidade e salva tudo de uma vez. Nada muda no cadastro antes disso.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { Alternador, Aviso, Botao, CampoSelecao, CampoTexto, Metrica, Secao, cx, estilos } from './ui';
import { EscolherPaginas, PainelFoto } from '@/components/foto/Paginas';
import css from '@/components/compra/EntradaFoto.module.css';
import { fmtNum, fmtPct, mensagemDeErro } from '@/lib/produto-ficha';
import { mostrarNumero, numeroDigitado } from '@/lib/nota-foto';
import type { Foto } from '@/lib/arquivo-nota';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import {
  aplicarMedidas, conferido, faltaConferir, ingredienteEmBranco, margemDaReceita, opcoesDeLigacao, simples,
  type ConferenciaReceita, type Ingrediente, type LeituraReceita, type Modo, type Receita, type Resultado,
} from '@/lib/receita-foto';

/** Páginas que cabem numa leitura; 0 quando o recurso está desligado, fora do plano ou sem permissão. */
export function useReceitaFoto(podeEditar: boolean): number {
  const [maximas, setMaximas] = useState(0);
  useEffect(() => {
    if (!podeEditar) return;
    let vivo = true;
    api.get<{ ligada: boolean; configurada: boolean; fotosMaximas: number }>('/receita/foto/situacao')
      .then(({ data }) => { if (vivo) setMaximas(data.ligada && data.configurada ? data.fotosMaximas : 0); })
      .catch(falhaIgnorada('receita-foto-situacao'));
    return () => { vivo = false; };
  }, [podeEditar]);
  return podeEditar ? maximas : 0;
}

/** Guarda o texto enquanto a pessoa digita; ao sair do campo mostra o número que valeu. */
function Numero({ rotulo, valor, casas, ajuda, onChange }: { rotulo: string; valor: number | null; casas: number; ajuda?: string; onChange: (v: number | null) => void }) {
  const [texto, setTexto] = useState<string | null>(null);
  return (
    <div onBlur={() => setTexto(null)}>
      <CampoTexto l={12} numero rotulo={rotulo} ajuda={ajuda} valor={texto ?? mostrarNumero(valor, 0)} onChange={(t) => { setTexto(t); const n = numeroDigitado(t); onChange(n == null ? null : Math.round(n * 10 ** casas) / 10 ** casas); }} />
    </div>
  );
}

function BuscaProduto({ rotulo, inicial = '', fora, aoEscolher, aoDesistir }: { rotulo: string; inicial?: string; fora?: string | null; aoEscolher: (p: { id: string; nome: string }) => void; aoDesistir?: () => void }) {
  const [termo, setTermo] = useState(inicial);
  const [lista, setLista] = useState<Array<{ id: string; nome: string }> | null>(null);
  const [erro, setErro] = useState('');
  useEffect(() => {
    if (termo.trim().length < 2) { setLista(null); return; }
    let vivo = true;
    const h = setTimeout(() => {
      api.get<{ produtos: Array<{ id: string; nome: string }> }>('/produtos', { params: { search: termo.trim(), status: 'ATIVO', take: 8, sortBy: 'nome', sortOrder: 'asc' } })
        .then(({ data }) => { if (vivo) { setErro(''); setLista((data.produtos ?? []).filter((p) => p.id !== fora).slice(0, 8)); } })
        .catch((e) => { if (vivo) setErro(mensagemDeErro(e)); });
    }, 300);
    return () => { vivo = false; clearTimeout(h); };
  }, [termo, fora]);
  return (
    <div className={css.campos} style={{ gap: 'var(--pf-2)' }}>
      <CampoTexto l={12} rotulo={rotulo} valor={termo} maxLength={80} placeholder="Digite o nome ou o código" onChange={setTermo} />
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {lista?.length === 0 && <span style={{ fontSize: 13 }}>Nenhum produto encontrado.</span>}
      <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
        {lista?.map((p) => <Botao key={p.id} pequeno onClick={() => aoEscolher({ id: p.id, nome: p.nome })}>{p.nome}</Botao>)}
        {aoDesistir && <Botao pequeno onClick={aoDesistir}>Cancelar busca</Botao>}
      </div>
    </div>
  );
}

export default function ReceitaFoto({ fotosMaximas, iniciais, produto, podeCriar, aoFechar, aoConcluir }: {
  fotosMaximas: number; /** Arquivos já escolhidos fora daqui (conversa da IA). */ iniciais?: File[]; /** Aberta pela ficha de um produto: ele já vem escolhido. */ produto?: { id: string; nome: string }; podeCriar: boolean;
  aoFechar: () => void; aoConcluir: (r: Resultado) => void;
}) {
  /** Só valem até a primeira leitura: "Usar outra foto" começa sem eles. */
  const [recebidos, setRecebidos] = useState(iniciais);
  const [fotos, setFotos] = useState<Foto[]>([]);
  const [lida, setLida] = useState<Pick<LeituraReceita, 'leituraId' | 'titulo' | 'rendimentoLido' | 'geral'> | null>(null);
  const [dados, setDados] = useState<{ receita: Receita; itens: Ingrediente[] } | null>(null);
  const [conferencia, setConferencia] = useState<ConferenciaReceita | null>(null);
  /** O que a conferência da tela descreve: enquanto for outro, não dá para marcar nem salvar. */
  const [comparados, setComparados] = useState<typeof dados>(null);
  const [marcados, setMarcados] = useState<ReadonlySet<string>>(new Set());
  /** Quantidades mexidas à mão: a medida padrão não passa por cima. */
  const [digitados, setDigitados] = useState<ReadonlySet<number>>(new Set());
  const [buscando, setBuscando] = useState<number | 'produto' | null>(null);
  const [ocupado, setOcupado] = useState<'' | 'lendo' | 'salvando'>('');
  const [erro, setErro] = useState('');

  async function ler() {
    setErro(''); setOcupado('lendo');
    try {
      const { data } = await api.post<LeituraReceita>('/receita/foto/ler', { fotos: fotos.map((f) => f.base64), produtoId: produto?.id ?? null });
      const novos = { receita: { produtoId: produto?.id ?? null, modo: null, rendimento: null, trocar: false }, itens: data.itens };
      setLida(data); setDados(novos); setComparados(novos); setConferencia(data.conferencia); setMarcados(new Set()); setDigitados(new Set()); setBuscando(produto ? null : 'produto');
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(''); }
  }
  // Cada correção volta ao servidor, que compara de novo com o estoque e refaz o custo.
  useEffect(() => {
    if (!lida || !dados?.itens.length || dados === comparados) return;
    let vivo = true;
    const h = setTimeout(() => {
      api.post<{ conferencia: ConferenciaReceita }>('/receita/foto/conferir', { leituraId: lida.leituraId, ...dados })
        .then(({ data }) => { if (!vivo) return;
          setErro(''); setConferencia(data.conferencia); setComparados(dados);
          const itens = aplicarMedidas(dados.itens, data.conferencia.itens, digitados);
          if (itens !== dados.itens) setDados({ ...dados, itens });
        })
        .catch((e) => { if (vivo) setErro(mensagemDeErro(e)); });
    }, 400);
    return () => { vivo = false; clearTimeout(h); };
  }, [dados, comparados, lida, digitados]);
  const conf = useMemo(() => new Map(conferencia?.itens.map((c) => [c.nItem, c])), [conferencia]);

  if (!dados || !lida || !conferencia) {
    return (
      <div className={estilos.ficha}>
        <EscolherPaginas papel="receita" titulo="Receita por foto" descricao="Fotografe a receita impressa ou escrita à mão, reta e com boa luz. A IA copia os ingredientes e você confere antes de salvar a ficha técnica."
          rotulo="Fotos da receita" ler="Ler a receita" lendo="Lendo a receita…" ocupado={ocupado === 'lendo'} erro={erro} iniciais={recebidos} fotosMaximas={fotosMaximas} fotos={fotos} aoMudar={setFotos} aoLer={() => void ler()} aoFechar={aoFechar}
          rodape={`Uma receita por vez, em até ${fotosMaximas} páginas. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.`} />
      </div>
    );
  }

  const { receita, itens } = dados;
  const cr = conferencia.receita;
  const comparando = dados !== comparados;
  const receitaOk = conferido(cr, marcados);
  const abertos = itens.filter((i) => { const c = conf.get(i.nItem); return !c || !conferido(c, marcados); });
  const prontos = comparando ? [] : conferencia.itens.filter((c) => simples(c) && !marcados.has(c.id)).map((c) => c.id);
  const mudaReceita = (p: Partial<Receita>) => setDados({ receita: { ...receita, ...p }, itens });
  const mudaItem = (nItem: number, p: Partial<Ingrediente>) => setDados({ receita, itens: itens.map((i) => (i.nItem === nItem ? { ...i, ...p } : i)) });
  const digitar = (nItem: number, p: Partial<Ingrediente>) => { setDigitados((x) => new Set(x).add(nItem)); mudaItem(nItem, p); };
  const marcar = (ids: string[], sim: boolean) => setMarcados((x) => { const n = new Set(x); for (const id of ids) if (sim) n.add(id); else n.delete(id); return n; });
  const proximo = () => document.querySelector('[data-item="aberto"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  /** Com ingrediente travado o custo ainda não é o da receita inteira. */
  const parcial = conferencia.itens.some((c) => c.travas.length > 0);
  const margem = parcial ? null : margemDaReceita(cr);

  async function salvar() {
    if (!lida || !conferencia || !itens.length || comparando || abertos.length || !receitaOk || ocupado) return;
    setErro(''); setOcupado('salvando');
    try {
      const { data } = await api.post<Resultado>('/receita/foto/gravar', { leituraId: lida.leituraId, receita, itens, confirmados: [cr.id, ...conferencia.itens.map((c) => c.id)] });
      aoConcluir(data);
    } catch (e) {
      setErro(mensagemDeErro(e)); setOcupado('');
      setComparados(null); // o cadastro pode ter mudado: compara de novo
    }
  }

  const recados = (c: { travas: string[]; avisos: string[] } | undefined, ok: boolean) => [...(c?.travas ?? []).map((texto) => ({ texto, trava: true })), ...(c?.avisos ?? []).map((texto) => ({ texto, trava: false }))]
    .map(({ texto, trava }) => <div key={texto} className={cx(css.duvida, !trava && ok && css.conferida)}><span>{texto}</span></div>);

  return (
    <div className={estilos.ficha}>
      <Secao titulo="Confira a receita com a foto" descricao="A ficha técnica só muda quando você marcar tudo como conferido e salvar."
        acoes={<><Botao pequeno onClick={() => { setDados(null); setLida(null); setConferencia(null); setRecebidos(undefined); setFotos([]); setErro(''); }}>Usar outra foto</Botao><Botao pequeno onClick={aoFechar}>Fechar</Botao></>}>
        <div className={css.lado}>
          <PainelFoto fotos={fotos} rotulo="Foto da receita" />
          <div className={css.campos}>
            {lida.geral.length > 0 && <Aviso>{lida.geral.map((g) => <div key={g}>{`Sobre a foto: ${g}`}</div>)}</Aviso>}

            <section className={cx(css.item, css.itemCardapio, receitaOk && css.itemPronto)} aria-label="Rendimento e custo" data-item={receitaOk ? 'conferido' : 'aberto'}>
              {buscando === 'produto'
                ? <BuscaProduto rotulo="De qual produto é esta receita?" inicial={receita.produtoId ? '' : lida.titulo} aoDesistir={receita.produtoId ? () => setBuscando(null) : undefined} aoEscolher={(p) => { setBuscando(null); mudaReceita({ produtoId: p.id, trocar: false }); }} />
                : (
                  <div className={css.topoItem}>
                    <strong>{cr.produto?.nome ?? produto?.nome ?? ''}</strong>
                    {!produto && <Botao pequeno onClick={() => setBuscando('produto')}>Trocar o produto</Botao>}
                  </div>
                )}
              <Numero rotulo="Quanto rende essa receita?" casas={3} valor={receita.rendimento} onChange={(v) => mudaReceita({ rendimento: v })}
                ajuda={lida.rendimentoLido ? `Na receita está escrito: “${lida.rendimentoLido}”. Confirme digitando o número.` : 'Quantas unidades saem da receita inteira.'} />
              <CampoSelecao l={12} rotulo="Como é feito?" valor={receita.modo ?? ''} vazio="Escolha" onChange={(v) => mudaReceita({ modo: (v || null) as Modo | null })}
                opcoes={[{ valor: 'FORNADA', texto: 'Em fornada: faz antes e deixa pronto (pão, bolo, salgado)' }, { valor: 'NA_HORA', texto: 'Na hora: monta a cada venda (lanche, prato, suco)' }]}
                ajuda={receita.modo === 'FORNADA' ? 'O botão Produzir baixa os ingredientes, e a venda baixa o produto pronto.' : receita.modo === 'NA_HORA' ? 'Cada venda baixa os ingredientes de 1 unidade.' : undefined} />
              {!!cr.produto?.ingredientesAtuais && <Alternador l={12} rotulo="Trocar a ficha técnica atual por esta" ligado={receita.trocar} onChange={(v) => mudaReceita({ trocar: v })} />}
              {(cr.custoPorUnidade != null || cr.pesoPorUnidade) && (
                <div className={estilos.metricas}>
                  {cr.pesoPorUnidade && <Metrica rotulo="Peso de cada unidade" valor={`${mostrarNumero(cr.pesoPorUnidade.gramas, 0)} g`} ajuda={cr.pesoPorUnidade.semPeso.length ? `Sem contar: ${cr.pesoPorUnidade.semPeso.join(', ')}` : 'Antes de assar ou fritar'} />}
                  {cr.custoPorUnidade != null && <>
                  <Metrica rotulo="Custo da receita" valor={`R$ ${fmtNum(cr.custoTotal ?? 0)}`} ajuda={parcial ? 'Parcial: falta acertar ingredientes' : cr.semCusto ? 'Há ingrediente sem custo' : undefined} />
                  <Metrica rotulo="Custo por unidade" valor={`R$ ${fmtNum(cr.custoPorUnidade, cr.custoPorUnidade < 1 ? 4 : 2)}`} />
                  {!!cr.preco && <Metrica rotulo="Preço de venda" valor={`R$ ${fmtNum(cr.preco)}`} ajuda="Não muda com o custo" />}
                  {margem != null && <Metrica rotulo="Margem bruta" valor={fmtPct(margem)} ajuda="(preço − custo) ÷ preço" />}
                  </>}
                </div>
              )}
              {recados(cr, receitaOk)}
              <div className={css.topoItem}>
                <span />
                <Botao pequeno primario={!receitaOk} desabilitado={comparando || cr.travas.length > 0} onClick={() => marcar([cr.id], !receitaOk)}>{receitaOk ? 'Receita conferida ✓' : 'Conferi a receita'}</Botao>
              </div>
            </section>

            <div className={css.topoGrupo}><strong>Ingredientes da receita inteira</strong>{prontos.length > 1 && <Botao onClick={() => marcar(prontos, true)}>{`Conferi os ${prontos.length} sem aviso`}</Botao>}</div>
            {itens.map((i, k) => {
              const c = conf.get(i.nItem);
              const ok = !!c && conferido(c, marcados);
              const unidades = c?.unidades ?? [];
              return (
                <section key={i.nItem} className={cx(css.item, css.itemCardapio, ok && css.itemPronto)} aria-label={i.nome || `Ingrediente ${k + 1}`} data-item={ok ? 'conferido' : 'aberto'}>
                  <div className={css.linhaCardapio}>
                    <CampoTexto l={12} rotulo="Ingrediente" maxLength={150} valor={i.nome} onChange={(v) => mudaItem(i.nItem, { nome: v })} />
                    <Numero rotulo="Quantidade" casas={6} valor={i.quantidade} onChange={(v) => digitar(i.nItem, { quantidade: v })} />
                    <CampoSelecao l={12} rotulo="Unidade" valor={i.unidade ?? ''} vazio="Escolha" onChange={(v) => digitar(i.nItem, { unidade: v || null })}
                      opcoes={[...(i.unidade && !unidades.some((u) => u.simbolo === i.unidade) ? [{ valor: i.unidade, texto: i.unidade }] : []), ...unidades.map((u) => ({ valor: u.simbolo, texto: u.simbolo }))]} />
                  </div>
                  {buscando === i.nItem
                    ? <BuscaProduto rotulo="Procurar no estoque" inicial={i.nome} fora={receita.produtoId} aoDesistir={() => setBuscando(null)} aoEscolher={(p) => { setBuscando(null); mudaItem(i.nItem, { destino: 'EXISTENTE', produtoId: p.id }); }} />
                    : (
                      <CampoSelecao l={12} rotulo="No estoque é" valor={i.destino ? `${i.destino}|${i.produtoId ?? ''}` : ''} vazio="Escolha o produto"
                        onChange={(v) => {
                          if (v === 'BUSCAR') { setBuscando(i.nItem); return; }
                          const [destino, id] = v.split('|');
                          mudaItem(i.nItem, { destino: (destino || null) as Ingrediente['destino'], produtoId: id || null });
                        }}
                        opcoes={opcoesDeLigacao(c).filter((o) => podeCriar || o.valor !== 'NOVO|')} />
                    )}
                  <span style={{ fontSize: 12, opacity: 0.75, display: 'flex', flexWrap: 'wrap', gap: '2px var(--pf-3)' }}>
                    {i.medida && <span>{`Na receita: ${i.medida}`}</span>}
                    {c?.porUnidade && <span>{`Por unidade: ${c.porUnidade}`}</span>}
                    {c?.custo != null && c.custo > 0 && <span>{`Custo: R$ ${fmtNum(c.custo)}`}</span>}
                  </span>
                  {c?.sugestao && (c.sugestao.quantidade !== i.quantidade || c.sugestao.unidade !== i.unidade) && <div><Botao pequeno onClick={() => mudaItem(i.nItem, c.sugestao!)}>{`Usar a medida padrão: ${mostrarNumero(c.sugestao.quantidade, 0)} ${c.sugestao.unidade}`}</Botao></div>}
                  {recados(c, ok)}
                  <div className={css.topoItem}>
                    <Botao pequeno onClick={() => setDados({ receita, itens: itens.filter((x) => x.nItem !== i.nItem) })}>Tirar da lista</Botao>
                    <Botao pequeno primario={!ok} desabilitado={comparando || !c || c.travas.length > 0} onClick={() => c && marcar([c.id], !ok)}>{ok ? 'Conferido ✓' : 'Conferi'}</Botao>
                  </div>
                </section>
              );
            })}
            <div><Botao pequeno desabilitado={itens.length >= 100} onClick={() => setDados({ receita, itens: [...itens, ingredienteEmBranco(itens)] })}>+ Ingrediente que faltou</Botao></div>
            {erro && <Aviso tom="erro">{erro}</Aviso>}
            <div className={css.rodape}>
              <span role="status" style={{ fontSize: 13 }}>{!itens.length ? 'A lista está vazia.' : comparando ? 'Comparando com o estoque…' : faltaConferir(abertos.length, !receitaOk)}</span>
              <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
                {(abertos.length > 0 || !receitaOk) && <Botao onClick={proximo}>Próximo item</Botao>}
                <Botao primario desabilitado={!itens.length || comparando || abertos.length > 0 || !receitaOk || !!ocupado} onClick={() => void salvar()}>{ocupado === 'salvando' ? 'Salvando…' : 'Salvar a ficha técnica'}</Botao>
              </div>
            </div>
          </div>
        </div>
      </Secao>
    </div>
  );
}
