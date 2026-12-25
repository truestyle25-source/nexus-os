'use client';
/**
 * Plano da IA, Fase 3 — o custo subiu nesta entrada: mostra o preço que mantém a margem.
 * Tudo vem desmarcado; só muda o preço que a pessoa marcar.
 */
import { useState } from 'react';
import { api } from '@/lib/api';
import { Aviso, Botao, Selo, estilos as s } from '@/components/produto/ui';
import { fmtNum, mensagemDeErro } from '@/lib/produto-ficha';
import { reais } from '@/lib/pedido-automatico';
import { chaveDoPreco, corpoDosPrecos, erroDoPreco, iniciarRevisao, margemDoPreco, precoDigitado, textoMudarPrecos, type PrecoParaRever } from '@/lib/nota-pedido';

export default function PrecosParaRever({ compraId, itens, podeMudar, aoTerminar }: { compraId: string; itens: PrecoParaRever[]; podeMudar: boolean; aoTerminar: (alterados: number) => void }) {
  const [lista, setLista] = useState(() => iniciarRevisao(itens));
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const marcados = lista.filter((p) => p.marcado);
  const invalido = marcados.some((p) => erroDoPreco(p));
  const possiveis = lista.filter((p) => !erroDoPreco(p));
  const todos = possiveis.length > 0 && possiveis.every((p) => p.marcado);
  const mudar = (chave: string, m: Partial<(typeof lista)[number]>) => setLista((l) => l.map((p) => (chaveDoPreco(p) === chave ? { ...p, ...m } : p)));

  async function aplicar() {
    if (!marcados.length || invalido || ocupado) return;
    setOcupado(true); setErro('');
    try {
      const { data } = await api.post<{ alterados: number }>(`/api/v1/compras/${compraId}/precos-para-rever`, corpoDosPrecos(lista));
      aoTerminar(data.alterados);
    } catch (e) { setErro(mensagemDeErro(e)); setOcupado(false); }
  }

  return (
    <section aria-label="O custo subiu">
      <h4 className={s.secaoTitulo}>O custo subiu</h4>
      <p className={s.secaoDescricao}>{podeMudar ? 'O preço sugerido mantém a margem que você tinha. Marque só o que quer mudar.' : 'O preço sugerido mantém a margem de antes. Peça a quem edita produtos para mudar.'}</p>
      {podeMudar && possiveis.length > 1 && (
        <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', margin: 'var(--pf-2) 0', cursor: 'pointer' }}>
          <input type="checkbox" checked={todos} onChange={() => setLista((l) => l.map((p) => ({ ...p, marcado: !todos && !erroDoPreco(p) })))} />
          <span>Marcar todos</span>
        </label>
      )}
      <ul className={s.listaAvisos}>
        {lista.map((p) => {
          const chave = chaveDoPreco(p);
          const novo = precoDigitado(p.texto);
          const problema = p.marcado ? erroDoPreco(p) : null;
          const nome = p.filial ? `${p.nome} · ${p.filial}` : p.nome;
          return (
            <li key={chave} className={s.linhaPreco}>
              <label className={s.marcaPreco}>
                {podeMudar && <input type="checkbox" checked={p.marcado} aria-label={`Mudar o preço de ${nome}`} onChange={() => mudar(chave, { marcado: !p.marcado })} />}
                <span className={s.nomeAviso}>
                  <strong translate="no">{nome}</strong>
                  <span className={s.ajuda}>{`Custo: de ${reais(p.custoAntes)} para ${reais(p.custoAgora)}`}</span>
                </span>
                {p.kit && <Selo>Kit</Selo>}
                {p.fornada && <Selo>Fornada</Selo>}
              </label>
              <span className={s.ajuda}>{`Preço atual: ${reais(p.preco)}`}<br />{`Margem: de ${fmtNum(p.margemAntes, 1)}% para ${fmtNum(p.margemAgora, 1)}%`}</span>
              <span>
                <span className={s.campoQtd}>
                  <span>Novo R$</span>
                  <input className={s.entrada} style={{ width: 110 }} inputMode="decimal" value={p.texto} readOnly={!podeMudar} aria-label={`Preço novo de ${nome}`} aria-invalid={!!problema}
                    onChange={(e) => mudar(chave, { texto: e.target.value, marcado: true })} />
                </span>
                {problema ? <span className={s.erroTexto} role="alert">{problema}</span>
                  : novo && novo > p.custoAgora ? <span className={s.ajuda}>{`Margem nova: ${fmtNum(margemDoPreco(novo, p.custoAgora), 1)}%`}</span>
                    : p.precoSugerido == null && <span className={s.ajuda}>Já era vendido sem margem</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      <div className={s.acoes} style={{ justifyContent: 'flex-end', marginTop: 'var(--pf-3)' }}>
        <Botao desabilitado={ocupado} onClick={() => aoTerminar(0)}>{podeMudar ? 'Manter os preços' : 'Concluir'}</Botao>
        {podeMudar && <Botao primario desabilitado={!marcados.length || invalido || ocupado} onClick={() => void aplicar()}>{ocupado ? 'Mudando…' : marcados.length ? textoMudarPrecos(marcados.length) : 'Mudar preços'}</Botao>}
      </div>
    </section>
  );
}
