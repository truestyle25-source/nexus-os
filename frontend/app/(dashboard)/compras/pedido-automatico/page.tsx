'use client';
// Compras › Montar pedido: a revisão do que a Reposição inteligente sugere, um pedido por fornecedor.
// Nada é gravado até "Criar pedidos", e o que nasce é rascunho: aprovar e enviar continuam na ficha da compra.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Aviso, Botao, Secao, Selo, cx, estilos as s } from '@/components/produto/ui';
import { mensagemDeErro, fmtQtd } from '@/lib/produto-ficha';
import { compraApi, novaChave } from '@/lib/compra-ficha';
import {
  agrupar, corpoDosPedidos, motivos, precoDe, quantidade, reais, revisar, textoCaixa, textoCobertura, textoCriados, textoCriar, textoItens, textoMinimo, textoMinimoDoItem, trocarFornecedor,
  type ItemRevisado, type PedidoCriado, type Sugestao,
} from '@/lib/pedido-automatico';

/** Limite de itens de uma compra (o mesmo do servidor). */
const MAX_ITENS = 300;

function Linha({ i, sugestao, mudar }: { i: ItemRevisado; sugestao: Sugestao; mudar: (novo: ItemRevisado) => void }) {
  const q = quantidade(i);
  const caixa = textoCaixa(i);
  const minimo = textoMinimoDoItem(i);
  const cobertura = textoCobertura(i);
  return (
    <li className={cx(s.itemPedido, i.fora && s.itemFora)}>
      <div className={s.nomeAviso}>
        <strong translate="no">{i.nome}</strong>
        <div className={s.motivoPedido}>
          {motivos(i).map((m) => <span key={m} className={s.ajuda}>{m}</span>)}
          {i.poucosDados && <span className={s.ajuda}>Poucos dados</span>}
          {i.urgente && <Selo tom="alerta">Acaba antes da entrega</Selo>}
        </div>
        {i.impedido && <span className={s.ajuda}>{`${i.impedido} não pode receber este pedido`}</span>}
      </div>
      <div className={cx(s.campo, q == null && !i.fora && s.erroCampo)}>
        <div className={s.campoQtd}>
          <input className={cx(s.entrada, s.entradaNumero)} inputMode="decimal" value={i.texto} disabled={i.fora} maxLength={12} aria-label={`Quantidade a pedir: ${i.nome}`}
            onChange={(e) => mudar({ ...i, texto: e.target.value, mexeu: true })} />
          <span className={s.ajuda} translate="no">{i.unidade}</span>
        </div>
        {q == null && !i.fora && <span className={s.erroTexto} role="alert">Informe a quantidade</span>}
        {caixa && <span className={caixa.alerta ? s.erroTexto : s.ajuda}>{caixa.texto}</span>}
        {minimo && <span className={s.erroTexto}>{minimo}</span>}
        {cobertura && <span className={s.ajuda}>{cobertura}</span>}
      </div>
      <select className={s.entrada} value={i.fornecedorId ?? ''} disabled={i.fora} aria-label={`Fornecedor do item: ${i.nome}`} onChange={(e) => mudar(trocarFornecedor(i, e.target.value))}>
        <option value="">Escolha o fornecedor</option>
        {sugestao.fornecedores.map((f) => <option key={f.id} value={f.id} translate="no">{f.nome}</option>)}
      </select>
      <div className={s.valorPedido}>{sugestao.mostraValores && i.fornecedorId && q != null ? reais(Math.round(q * precoDe(i) * 100) / 100) : ''}</div>
      <div className={s.fimItem}><Botao pequeno onClick={() => mudar({ ...i, fora: !i.fora })}>{i.fora ? 'Colocar de volta' : 'Tirar'}</Botao></div>
    </li>
  );
}

function Revisao() {
  const router = useRouter();
  const pedida = useSearchParams().get('filial') ?? undefined;
  const [sugestao, setSugestao] = useState<Sugestao | null>(null);
  const [itens, setItens] = useState<ItemRevisado[]>([]);
  const [desligada, setDesligada] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState('');
  const [criados, setCriados] = useState<PedidoCriado[] | null>(null);
  // Uma chave por sugestão carregada: clicar de novo ou reenviar depois de uma queda não cria outro pedido.
  const chave = useRef('');
  const leitura = useRef(0);

  const carregar = useCallback(async (filialId?: string) => {
    const vez = ++leitura.current;
    setCarregando(true); setErro('');
    try {
      const r = await compraApi.sugestaoPedidos(filialId);
      if (vez !== leitura.current) return; // trocou de filial antes desta resposta
      chave.current = novaChave();
      setDesligada(!r.ligado);
      if (r.ligado) { setSugestao(r); setItens(revisar(r.itens)); }
    } catch (e) { if (vez === leitura.current) setErro(mensagemDeErro(e)); } finally { if (vez === leitura.current) setCarregando(false); }
  }, []);
  useEffect(() => { void carregar(pedida); }, [carregar, pedida]);

  const { grupos, semFornecedor } = useMemo(() => agrupar(itens, sugestao?.fornecedores ?? []), [itens, sugestao]);
  const comPedido = grupos.filter((g) => g.ativos);
  const invalido = comPedido.some((g) => g.ativos > MAX_ITENS || g.itens.some((i) => !i.fora && quantidade(i) == null));
  const mudar = (novo: ItemRevisado) => setItens((l) => l.map((i) => (i.produtoId === novo.produtoId ? novo : i)));

  async function criar() {
    if (!sugestao || criando) return;
    setCriando(true); setErro('');
    try {
      setCriados((await compraApi.criarPedidosAutomaticos(corpoDosPedidos(sugestao.filial.id, grupos), chave.current)).compras);
      window.scrollTo({ top: 0 });
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setCriando(false); }
  }

  const linhas = (l: ItemRevisado[]) => <ul className={s.listaAvisos}>{l.map((i) => <Linha key={i.produtoId} i={i} sugestao={sugestao!} mudar={mudar} />)}</ul>;

  return (
    <div className={s.ficha}>
      <header className={s.cabecalho}>
        <div>
          <h1 className={s.titulo}>Montar pedido</h1>
          <div className={s.subtitulo}>{criados ? 'Agora é só abrir cada pedido para aprovar e enviar ao fornecedor.' : 'Confira o que falta comprar. Nada é criado antes de você confirmar.'}</div>
        </div>
        <div className={s.acoes}>
          {sugestao && !criados && sugestao.filiais.length > 1 && (
            <select className={s.entrada} style={{ width: 'auto' }} aria-label="Filial" value={sugestao.filial.id} disabled={carregando || criando} onChange={(e) => void carregar(e.target.value)}>
              {sugestao.filiais.map((f) => <option key={f.id} value={f.id} translate="no">{f.nome}</option>)}
            </select>
          )}
          <Botao onClick={() => router.push('/compras')}>Voltar para Compras</Botao>
        </div>
      </header>

      {criados ? (
        <Secao titulo={textoCriados(criados.length)} descricao="Nada foi enviado ainda.">
          <ul className={s.listaAvisos}>
            {criados.map((c) => (
              <li key={c.id} className={s.linhaAviso}>
                <span className={s.nomeAviso}><strong translate="no">{`${c.numero} · ${c.fornecedor}`}</strong><span className={s.ajuda}>{textoItens(c.itens)}</span></span>
                {c.abaixoDoMinimo && <Selo tom="alerta">Abaixo do pedido mínimo</Selo>}
                {c.valorTotal != null && <strong>{reais(c.valorTotal)}</strong>}
                <Botao pequeno primario onClick={() => router.push(`/compras/${c.id}`)}>Abrir pedido</Botao>
              </li>
            ))}
          </ul>
        </Secao>
      ) : carregando ? <Aviso>Calculando o que falta comprar…</Aviso> : (
        <>
          {desligada && <Aviso>Para usar esta tela, ligue a Reposição inteligente em Configurações › Estoque.</Aviso>}
          {sugestao && !desligada && (
            <>
              {!itens.length && <Aviso tom="ok">Nada para comprar agora. O estoque desta filial está coberto.</Aviso>}
              {grupos.map((g) => {
                const minimo = textoMinimo(g);
                return (
                  <Secao key={g.fornecedor.id} titulo={g.fornecedor.nome} descricao={textoItens(g.ativos)} acoes={sugestao.mostraValores ? <strong>{reais(g.total)}</strong> : undefined}>
                    {minimo && <div className={s.espacoAbaixo}><Aviso>{minimo}</Aviso></div>}
                    {g.ativos > MAX_ITENS && <div className={s.espacoAbaixo}><Aviso tom="erro">{`Um pedido aceita até ${MAX_ITENS} itens. Tire alguns para continuar.`}</Aviso></div>}
                    {linhas(g.itens)}
                  </Secao>
                );
              })}
              {semFornecedor.length > 0 && <Secao titulo="Sem fornecedor" descricao="Escolha o fornecedor para o produto entrar em um pedido.">{linhas(semFornecedor)}</Secao>}
              {sugestao.jaPedidos.length > 0 && (
                <Secao titulo="Já está em um rascunho" descricao="Estes produtos não entram de novo.">
                  <ul className={s.listaAvisos}>
                    {sugestao.jaPedidos.map((j) => (
                      <li key={j.produtoId} className={s.linhaAviso}>
                        <strong className={s.nomeAviso} translate="no">{j.nome}</strong>
                        <span className={s.ajuda} translate="no">{`${fmtQtd(j.quantidade)} ${j.unidade}`}</span>
                        {j.pedidos.map((p) => <Botao key={p.id} pequeno onClick={() => router.push(`/compras/${p.id}`)}>{`Abrir ${p.numero ?? 'pedido'}`}</Botao>)}
                      </li>
                    ))}
                  </ul>
                </Secao>
              )}
            </>
          )}
          {erro && <Aviso tom="erro">{erro}</Aviso>}
          {(erro || itens.length > 0) && (
            <div className={s.acoes} style={{ justifyContent: 'flex-end' }}>
              {erro && <Botao desabilitado={criando} onClick={() => void carregar(sugestao?.filial.id ?? pedida)}>Atualizar sugestão</Botao>}
              {itens.length > 0 && !desligada && <span className={s.ajuda}>Os pedidos nascem como rascunho. Nada é enviado ao fornecedor agora.</span>}
              {itens.length > 0 && !desligada && <Botao primario desabilitado={criando || invalido || !comPedido.length} onClick={() => void criar()}>{criando ? 'Criando…' : textoCriar(comPedido.length)}</Botao>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function PedidoAutomaticoPage() {
  return <Suspense fallback={null}><Revisao /></Suspense>;
}
