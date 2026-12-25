'use client';
// Faixa no topo de Compras: o que acaba antes de o fornecedor entregar. Só aparece com a "Reposição
// inteligente" ligada em Configurações e quando há algo novo para avisar.
import { useEffect, useState } from 'react';
import { Botao, Secao, Selo, estilos as s } from '@/components/produto/ui';
import { fmtQtd } from '@/lib/produto-ficha';
import { compraApi } from '@/lib/compra-ficha';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import { CHAVE_VISTOS, avisosNovos, lerVistos, marcarVistos, textoAcaba, textoEntrega, textoTitulo, type AvisoReposicao as Item } from '@/lib/avisos-reposicao';

const NA_FAIXA = 5;

/** `montar` (só para quem pode criar pedido) abre a revisão da filial. Sem aviso na tela, `aoFicarSemAviso` pede o botão no topo. */
export default function AvisoReposicao({ aoFicarSemAviso, montar }: { aoFicarSemAviso: (sem: boolean) => void; montar?: (filialId: string) => void }) {
  const [itens, setItens] = useState<Item[]>([]);
  const [ligado, setLigado] = useState(false);
  const [todos, setTodos] = useState(false);
  useEffect(() => aoFicarSemAviso(ligado && !itens.length), [aoFicarSemAviso, ligado, itens.length]);
  useEffect(() => {
    let vivo = true;
    // O aviso é um extra: se falhar, a tela de Compras segue igual.
    compraApi.avisosReposicao()
      .then((r) => { if (!vivo) return; setLigado(r.ligado); setItens(avisosNovos(r.itens, lerVistos(localStorage.getItem(CHAVE_VISTOS)))); })
      .catch(falhaIgnorada('compras: aviso de reposição'));
    return () => { vivo = false; };
  }, []);
  if (!itens.length) return null;

  function jaVi() {
    try { localStorage.setItem(CHAVE_VISTOS, JSON.stringify(marcarVistos(itens, lerVistos(localStorage.getItem(CHAVE_VISTOS))))); }
    catch (e) { falhaIgnorada('compras: guardar avisos vistos')(e); }
    setItens([]);
  }
  const variasLojas = new Set(itens.map((i) => i.filialId)).size > 1;

  return (
    <Secao titulo={textoTitulo(itens.length)} descricao="Pela média de vendas dos últimos 30 dias, já contando o que está a caminho."
      acoes={<>
        {itens.length > NA_FAIXA && <Botao pequeno onClick={() => setTodos(!todos)}>{todos ? 'Ver menos' : 'Ver todos'}</Botao>}
        <Botao pequeno onClick={jaVi} titulo="Esconde estes avisos por 7 dias neste aparelho. O produto volta antes se acabar.">Já vi</Botao>
        {montar && <Botao pequeno primario onClick={() => montar(itens[0].filialId)}>Montar pedido</Botao>}
      </>}>
      <ul className={s.listaAvisos}>
        {(todos ? itens : itens.slice(0, NA_FAIXA)).map((i) => (
          <li key={i.produtoId} className={s.linhaAviso}>
            <span className={s.nomeAviso}>
              <strong translate="no">{i.nome}</strong>
              {(variasLojas || i.fornecedor) && <span className={s.ajuda} translate="no">{[variasLojas && i.filial, i.fornecedor].filter(Boolean).join(' · ')}</span>}
            </span>
            <Selo tom={i.dias === 0 ? 'erro' : 'alerta'}>{textoAcaba(i)}</Selo>
            <span className={s.ajuda}>{textoEntrega(i)}</span>
            {i.aCaminho > 0 && <span className={s.ajuda}>{`${fmtQtd(i.aCaminho)} ${i.unidade} a caminho`}</span>}
            {i.poucosDados && <Selo>Poucos dados</Selo>}
            {i.sugerido > 0 && <strong className={s.qtdAviso}>{`Comprar ${fmtQtd(i.sugerido)} ${i.unidade}`}</strong>}
          </li>
        ))}
      </ul>
    </Secao>
  );
}
