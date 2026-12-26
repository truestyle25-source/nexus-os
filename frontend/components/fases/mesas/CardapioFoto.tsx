'use client';
/**
 * Plano da IA, Fase 6 — a foto do cardápio vira os itens.
 * 1) foto, imagem ou PDF (até 4 páginas) → a IA copia o que está impresso;
 * 2) confere ao lado da foto, seção por seção; item sem preço, repetido ou já cadastrado trava até decidir;
 * 3) salva tudo de uma vez. Nada vira produto antes disso.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { Alternador, Aviso, Botao, CampoSelecao, CampoTexto, Secao, cx, estilos } from '@/components/produto/ui';
import { EscolherPaginas, PainelFoto } from '@/components/foto/Paginas';
import css from '@/components/compra/EntradaFoto.module.css';
import { mensagemDeErro } from '@/lib/produto-ficha';
import { mostrarNumero, numeroDigitado } from '@/lib/nota-foto';
import type { Foto } from '@/lib/arquivo-nota';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import {
  conferido, decidirIguais, faltaConferir, iguaisSemDecisao, itemEmBranco, porGrupo, resumoDoResultado, simples,
  type Conferencia, type Destino, type ItemCardapio, type LeituraCardapio, type Resultado,
} from '@/lib/cardapio-foto';

/** Guarda o texto enquanto a pessoa digita; ao sair do campo mostra o preço que valeu. */
function Preco({ valor, onChange }: { valor: number | null; onChange: (v: number | null) => void }) {
  const [texto, setTexto] = useState<string | null>(null);
  return (
    <div onBlur={() => setTexto(null)}>
      <CampoTexto l={12} numero rotulo="Preço (R$)" valor={texto ?? mostrarNumero(valor)} onChange={(t) => { setTexto(t); const n = numeroDigitado(t); onChange(n == null ? null : Math.round(n * 100) / 100); }} />
    </div>
  );
}
/** O nome da seção só vale ao sair do campo: no meio da digitação ele poderia se juntar a outra seção. */
function NomeDoGrupo({ valor, onChange }: { valor: string; onChange: (v: string) => void }) {
  const [texto, setTexto] = useState<string | null>(null);
  return (
    <div onBlur={() => { if (texto != null && texto.trim() !== valor) onChange(texto.trim()); setTexto(null); }}>
      <CampoTexto l={12} rotulo="Categoria" maxLength={80} placeholder="Sem categoria" valor={texto ?? valor} onChange={setTexto} />
    </div>
  );
}

/** Quantas páginas cabem na leitura; 0 = botão escondido (desligada, sem IA, fora do ramo ou sem permissão). */
export function useCardapioFoto(podeCriar: boolean): number {
  const [maximas, setMaximas] = useState(0);
  useEffect(() => {
    if (!podeCriar) return;
    let vivo = true;
    api.get<{ ligada: boolean; configurada: boolean; fotosMaximas: number }>('/produtos/cardapio-foto/situacao')
      .then(({ data }) => { if (vivo) setMaximas(data.ligada && data.configurada ? data.fotosMaximas : 0); })
      .catch(falhaIgnorada('cardapio-foto-situacao'));
    return () => { vivo = false; };
  }, [podeCriar]);
  return podeCriar ? maximas : 0;
}

export default function CardapioFoto({ fotosMaximas, iniciais, podeMudarPreco, aoFechar, aoConcluir }: { fotosMaximas: number; /** Arquivos já escolhidos fora daqui (conversa da IA). */ iniciais?: File[]; podeMudarPreco: boolean; aoFechar: () => void; aoConcluir: (frases: string[]) => void }) {
  /** Só valem até a primeira leitura: "Usar outra foto" começa sem eles. */
  const [recebidos, setRecebidos] = useState(iniciais);
  const [fotos, setFotos] = useState<Foto[]>([]);
  const [leituraId, setLeituraId] = useState('');
  const [itens, setItens] = useState<ItemCardapio[] | null>(null);
  const [geral, setGeral] = useState<string[]>([]);
  const [conferencias, setConferencias] = useState<Conferencia[]>([]);
  const [marcados, setMarcados] = useState<ReadonlySet<string>>(new Set());
  /** A lista que a conferência da tela descreve: enquanto for outra, não dá para marcar nem salvar. */
  const [comparados, setComparados] = useState<ItemCardapio[] | null>(null);
  const [ocupado, setOcupado] = useState<'' | 'lendo' | 'salvando'>('');
  const [erro, setErro] = useState('');

  async function ler() {
    setErro(''); setOcupado('lendo');
    try {
      const { data } = await api.post<LeituraCardapio>('/cardapio/foto/ler', { fotos: fotos.map((f) => f.base64) });
      setLeituraId(data.leituraId); setItens(data.itens); setComparados(data.itens); setConferencias(data.conferencias); setGeral(data.geral); setMarcados(new Set());
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(''); }
  }
  // Cada correção volta ao servidor, que compara de novo com o cadastro.
  useEffect(() => {
    if (!itens?.length || itens === comparados) return;
    let vivo = true;
    const h = setTimeout(() => {
      api.post<{ conferencias: Conferencia[] }>('/cardapio/foto/conferir', { leituraId, itens })
        .then(({ data }) => { if (vivo) { setErro(''); setConferencias(data.conferencias); setComparados(itens); } })
        .catch((e) => { if (vivo) setErro(mensagemDeErro(e)); });
    }, 400);
    return () => { vivo = false; clearTimeout(h); };
  }, [itens, comparados, leituraId]);

  const conf = useMemo(() => new Map(conferencias.map((c) => [c.nItem, c])), [conferencias]);
  if (!itens) {
    return (
      <div className={estilos.ficha}>
        <EscolherPaginas papel="cardapio" titulo="Cardápio por foto" descricao="Fotografe o cardápio inteiro, reto e com boa luz, ou envie o PDF. A IA monta a lista e você confere antes de cadastrar."
          rotulo="Fotos do cardápio" ler="Ler o cardápio" lendo="Lendo o cardápio…" ocupado={ocupado === 'lendo'} erro={erro} iniciais={recebidos} fotosMaximas={fotosMaximas} fotos={fotos} aoMudar={setFotos} aoLer={() => void ler()} aoFechar={aoFechar}
          rodape={`Até ${fotosMaximas} páginas por vez. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.`} />
      </div>
    );
  }

  const comparando = itens !== comparados;
  const abertos = itens.filter((i) => { const c = conf.get(i.nItem); return !c || !conferido(c, marcados); });
  const iguais = comparando ? [] : iguaisSemDecisao(itens, conf);
  const muda = (nItem: number, p: Partial<ItemCardapio>) => setItens((l) => l && l.map((i) => (i.nItem === nItem ? { ...i, ...p } : i)));
  const marcar = (ids: string[], sim: boolean) => setMarcados((x) => { const n = new Set(x); for (const id of ids) if (sim) n.add(id); else n.delete(id); return n; });
  const proximo = () => document.querySelector('[data-item="aberto"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });

  async function salvar() {
    if (!itens?.length || comparando || abertos.length || ocupado) return;
    setErro(''); setOcupado('salvando');
    try {
      const { data } = await api.post<Resultado>('/cardapio/foto/gravar', { leituraId, itens, confirmados: conferencias.map((c) => c.id) });
      aoConcluir(resumoDoResultado(data));
    } catch (e) {
      setErro(mensagemDeErro(e)); setOcupado('');
      setComparados(null); // o cadastro pode ter mudado: compara de novo
    }
  }

  const desenharItem = (i: ItemCardapio, k: number) => {
    const c = conf.get(i.nItem);
    const ok = !!c && conferido(c, marcados);
    const existente = i.destino === 'PRECO' || i.destino === 'MANTER';
    return (
      <section key={i.nItem} className={cx(css.item, css.itemCardapio, ok && css.itemPronto)} aria-label={i.nome || `Item ${k + 1}`} data-item={ok ? 'conferido' : 'aberto'}>
        <div className={css.linhaCardapio}>
          <CampoTexto l={12} rotulo="Nome" maxLength={150} valor={i.nome} onChange={(v) => muda(i.nItem, { nome: v })} />
          <CampoTexto l={12} rotulo="Tamanho" maxLength={30} valor={i.tamanho} onChange={(v) => muda(i.nItem, { tamanho: v })} />
          <Preco valor={i.preco} onChange={(v) => muda(i.nItem, { preco: v })} />
        </div>
        {!existente && <CampoTexto l={12} rotulo="Descrição" maxLength={500} valor={i.descricao} onChange={(v) => muda(i.nItem, { descricao: v })} />}
        {!!c?.parecidos.length && (
          <CampoSelecao l={12} rotulo="Já existe no cadastro" valor={i.destino ? `${i.destino}|${i.produtoId ?? ''}` : ''} vazio="Escolha o que fazer"
            onChange={(v) => { const [destino, id] = v.split('|'); muda(i.nItem, { destino: (destino || null) as Destino | null, produtoId: id || null }); }}
            opcoes={[
              ...c.parecidos.flatMap((p) => [
                ...(podeMudarPreco ? [{ valor: `PRECO|${p.id}`, texto: `É “${p.nome}”: trocar o preço de ${formatBRL(p.preco)}` }] : []),
                { valor: `MANTER|${p.id}`, texto: `É “${p.nome}”: não mudar nada` },
              ]),
              ...(c.parecidos.some((p) => p.igual) ? [] : [{ valor: 'NOVO|', texto: 'É outro produto: cadastrar' }]),
            ]} />
        )}
        {!existente && (
          <div className={css.opcoesItem}>
            <Alternador l={12} rotulo="Vem pronto (controla estoque)" ligado={i.pronto} onChange={(v) => muda(i.nItem, { pronto: v })} />
            <Alternador l={12} rotulo="Vendido por quilo" ligado={i.porQuilo} onChange={(v) => muda(i.nItem, { porQuilo: v })} />
          </div>
        )}
        {[...(c?.travas ?? []).map((texto) => ({ texto, trava: true })), ...(c?.avisos ?? []).map((texto) => ({ texto, trava: false }))].map(({ texto, trava }) => (
          <div key={texto} className={cx(css.duvida, !trava && ok && css.conferida)}><span>{texto}</span></div>
        ))}
        <div className={css.topoItem}>
          <Botao pequeno onClick={() => setItens((l) => l && l.filter((x) => x.nItem !== i.nItem))}>Tirar da lista</Botao>
          <Botao pequeno primario={!ok} desabilitado={comparando || !c || c.travas.length > 0} onClick={() => c && marcar([c.id], !ok)}>{ok ? 'Conferido ✓' : 'Conferi'}</Botao>
        </div>
      </section>
    );
  };

  return (
    <div className={estilos.ficha}>
      <Secao titulo="Confira o cardápio com a foto" descricao="Compare nome e preço com a foto. Só entra no cadastro o que você marcar como conferido."
        acoes={<><Botao pequeno onClick={() => { setItens(null); setComparados(null); setRecebidos(undefined); setFotos([]); setErro(''); }}>Usar outra foto</Botao><Botao pequeno onClick={aoFechar}>Fechar</Botao></>}>
        <div className={css.lado}>
          <PainelFoto fotos={fotos} rotulo="Foto do cardápio" />
          <div className={css.campos}>
            {geral.length > 0 && <Aviso>{geral.map((g) => <div key={g}>{`Sobre a foto: ${g}`}</div>)}</Aviso>}
            {iguais.length > 1 && (
              <Aviso>
                <span>{`${iguais.length} itens já estão cadastrados com o mesmo nome.`}</span>
                <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap', marginTop: 'var(--pf-2)' }}>
                  {podeMudarPreco && <Botao pequeno onClick={() => setItens(decidirIguais(itens, conf, 'PRECO'))}>Usar os preços da foto</Botao>}
                  <Botao pequeno onClick={() => setItens(decidirIguais(itens, conf, 'MANTER'))}>Deixar como estão</Botao>
                </div>
              </Aviso>
            )}
            {porGrupo(itens).map((g) => {
              const prontos = comparando ? [] : g.itens.flatMap((i) => { const c = conf.get(i.nItem); return c && simples(c) && !marcados.has(c.id) ? [c.id] : []; });
              return (
                <div key={g.grupo} role="group" aria-label={g.grupo || 'Sem categoria'} className={css.campos}>
                  <div className={css.topoGrupo}>
                    <NomeDoGrupo valor={g.grupo} onChange={(v) => setItens(itens.map((i) => (i.grupo === g.grupo ? { ...i, grupo: v } : i)))} />
                    {prontos.length > 1 && <Botao onClick={() => marcar(prontos, true)}>{`Conferi os ${prontos.length} sem aviso`}</Botao>}
                  </div>
                  {g.itens.map(desenharItem)}
                  <div><Botao pequeno desabilitado={itens.length >= 300} onClick={() => { const ultimo = itens.lastIndexOf(g.itens[g.itens.length - 1]); setItens([...itens.slice(0, ultimo + 1), itemEmBranco(itens, g.grupo), ...itens.slice(ultimo + 1)]); }}>+ Item que faltou</Botao></div>
                </div>
              );
            })}
            {erro && <Aviso tom="erro">{erro}</Aviso>}
            <div className={css.rodape}>
              <span role="status" style={{ fontSize: 13 }}>{!itens.length ? 'A lista está vazia.' : comparando ? 'Comparando com o cadastro…' : faltaConferir(abertos.length)}</span>
              <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
                {abertos.length > 0 && <Botao onClick={proximo}>Próximo item</Botao>}
                <Botao primario desabilitado={!itens.length || comparando || abertos.length > 0 || !!ocupado} onClick={() => void salvar()}>{ocupado === 'salvando' ? 'Salvando…' : 'Salvar no cardápio'}</Botao>
              </div>
            </div>
          </div>
        </div>
      </Secao>
    </div>
  );
}
