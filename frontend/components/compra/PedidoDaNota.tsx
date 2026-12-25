'use client';
/**
 * Plano da IA, Fase 3 — a nota do fornecedor ligada ao pedido já enviado.
 * Mostra os pedidos em aberto deste fornecedor, sugere o que mais combina e compara com a nota.
 * A pessoa confirma o pedido ou segue sem pedido; nada é gravado aqui.
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Aviso, Selo, estilos as s } from '@/components/produto/ui';
import { mensagemDeErro } from '@/lib/produto-ficha';
import { reais } from '@/lib/pedido-automatico';
import { comDiferenca, ficaPendente, textoPrecoMudou, textoQuantidades, textoSituacao, type Diferenca, type PedidoAberto } from '@/lib/nota-pedido';

export type VinculoPronto = { nItem: number; produtoId: string; fator: number };
export type PedidoEscolhido = { id: string; numero: string };

export default function PedidoDaNota({ base, corpo, filialId, vinculos, escolhido, aoEscolher, aoCarregar }: {
  /** De onde vem a nota: `/api/v1/compras/xml` com o arquivo, ou `/api/v1/compras/foto` com a nota conferida. */
  base: string; corpo: Record<string, unknown>; filialId: string; vinculos: VinculoPronto[]; escolhido: PedidoEscolhido | null;
  aoEscolher: (p: PedidoEscolhido | null) => void; aoCarregar: (carregando: boolean) => void;
}) {
  const [pedidos, setPedidos] = useState<PedidoAberto[]>([]);
  const [comparacao, setComparacao] = useState<Diferenca[] | null>(null);
  /** A pessoa já decidiu (pedido ou sem pedido): a sugestão não troca mais a escolha dela. */
  const [decidiu, setDecidiu] = useState(false);
  const [erro, setErro] = useState('');
  const compraId = escolhido?.id ?? null;
  const pergunta = JSON.stringify({ filialId, compraId, vinculos });

  useEffect(() => {
    let vivo = true;
    aoCarregar(true);
    const h = setTimeout(() => {
      api.post<{ pedidos: PedidoAberto[]; comparacao: Diferenca[] | null }>(`${base}/pedidos`, { ...corpo, ...JSON.parse(pergunta) })
        .then(({ data }) => {
          if (!vivo) return;
          setErro(''); setPedidos(data.pedidos); setComparacao(data.comparacao);
          const sugerido = data.pedidos.find((p) => p.sugerido);
          if (!decidiu && !compraId && sugerido) aoEscolher({ id: sugerido.id, numero: sugerido.numero ?? '' });
          else aoCarregar(false);
        })
        .catch((e) => { if (!vivo) return; setErro(mensagemDeErro(e)); setComparacao(null); aoCarregar(false); if (compraId) { setDecidiu(true); aoEscolher(null); } });
    }, 300);
    return () => { vivo = false; clearTimeout(h); };
    // As funções vêm do componente pai e mudam a cada desenho; a consulta depende só do que é perguntado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, corpo, pergunta, decidiu]);

  if (!pedidos.length) return erro ? <Aviso tom="erro">{erro}</Aviso> : null;
  const escolher = (p: PedidoAberto | null) => { setDecidiu(true); aoEscolher(p ? { id: p.id, numero: p.numero ?? '' } : null); };
  const diferentes = comDiferenca(comparacao ?? []);
  const iguais = (comparacao?.length ?? 0) - diferentes.length;

  return (
    <section aria-label="Pedido desta nota">
      <h4 className={s.secaoTitulo}>Pedido desta nota</h4>
      <p className={s.secaoDescricao}>Este fornecedor tem pedido em aberto. Escolha se a nota é de um deles.</p>
      <ul className={s.listaAvisos} role="radiogroup" aria-label="Pedido desta nota">
        {pedidos.map((p) => (
          <li key={p.id} className={s.linhaAviso}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
              <input type="radio" name="pedido-da-nota" checked={compraId === p.id} onChange={() => escolher(p)} />
              <strong>{`Pedido ${p.numero ?? ''} feito em ${new Date(p.dataCompra).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`}</strong>
            </label>
            {p.sugerido && <Selo tom="ok">Combina com a nota</Selo>}
            <span className={s.ajuda}>{p.status}</span>
            <span className={s.ajuda}>{`Produtos em comum: ${p.emComum}`}</span>
            <strong className={s.qtdAviso}>{`Falta chegar ${reais(p.valorPendente)}`}</strong>
          </li>
        ))}
        <li className={s.linhaAviso}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
            <input type="radio" name="pedido-da-nota" checked={!compraId} onChange={() => escolher(null)} />
            <strong>Seguir sem pedido</strong>
          </label>
          <span className={s.ajuda}>A nota cria uma compra nova e os pedidos continuam em aberto.</span>
        </li>
      </ul>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {compraId && comparacao && (diferentes.length === 0 ? <Aviso tom="ok">A nota está igual ao pedido.</Aviso> : (
        <section aria-label="Diferenças entre o pedido e a nota">
          <h4 className={s.secaoTitulo} style={{ marginTop: 'var(--pf-3)' }}>Diferenças entre o pedido e a nota</h4>
          <ul className={s.listaAvisos}>
            {diferentes.map((d) => {
              const situacao = textoSituacao(d);
              const preco = textoPrecoMudou(d);
              return (
                <li key={d.produtoId} className={s.linhaAviso}>
                  <span className={s.nomeAviso}><strong translate="no">{d.nome}</strong><span className={s.ajuda}>{textoQuantidades(d)}</span></span>
                  <Selo tom={situacao.tom}>{situacao.texto}</Selo>
                  {preco && <Selo tom="alerta">{preco}</Selo>}
                </li>
              );
            })}
          </ul>
          <p className={s.secaoDescricao}>
            {iguais > 0 && <span>{`Produtos iguais ao pedido: ${iguais}.`}</span>}{' '}
            {ficaPendente(diferentes) && <span>O que não veio continua pendente no pedido.</span>}{' '}
            <span>Vale o que está na nota.</span>
          </p>
        </section>
      ))}
    </section>
  );
}
