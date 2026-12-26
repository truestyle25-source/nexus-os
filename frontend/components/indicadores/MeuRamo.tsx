'use client';

/**
 * Indicadores › Meu ramo: saúde do negócio (todos os ramos) e os números próprios do ramo da
 * empresa. O servidor calcula tudo (GET /indicadores/ramo); aqui só se desenha. Sem dado, "—".
 */
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import api from '@/lib/api';
import { EmptyState, SectionTitle } from '@/components/ui';
import { mensagemErro } from '@/lib/dashboard';
import { textoDoValor, type IndicadoresRamo } from '@/lib/indicadores-ramo';

const CARD = 'rounded-[16px] border border-[var(--nx-border)] bg-[var(--nx-surface)]';
const COR_NOTA = { BOM: 'text-[var(--nx-green)]', RUIM: 'text-[var(--nx-red)]', NEUTRO: 'text-[var(--nx-ink-3)]' } as const;

type Cartao = IndicadoresRamo['saude'][number];

function CartaoIndicador({ c }: { c: Cartao }) {
  return (
    <article className={clsx(CARD, 'min-w-0 p-4 md:p-5')} data-indicador={c.id}>
      <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--nx-ink-3)]">{c.titulo}</h3>
      <p className="mt-2 text-[22px] font-bold leading-tight text-[var(--nx-ink)] md:text-[26px]">{textoDoValor(c.valor, c.formato)}</p>
      <p className="mt-2 text-[12px] leading-snug text-[var(--nx-ink-2)]">{c.detalhe}</p>
      {c.nota && <p className={clsx('mt-1.5 text-[12px] font-semibold leading-snug', COR_NOTA[c.tom])}>{c.nota}</p>}
    </article>
  );
}

function Grafico({ g }: { g: IndicadoresRamo['secoes'][number]['grafico'] }) {
  const maior = Math.max(...g.barras.map((b) => b.valor), 0);
  return (
    <section className={clsx(CARD, 'p-4 md:p-5')}>
      <h3 className="text-[14px] font-semibold text-[var(--nx-ink)]">{g.titulo}</h3>
      <p className="mt-1 text-[12px] text-[var(--nx-ink-3)]">{g.detalhe}</p>
      {g.barras.length === 0 ? <p className="mt-4 text-[12.5px] text-[var(--nx-ink-2)]">{g.vazio}</p> : (
        <ul className="mt-4 space-y-3">
          {g.barras.map((b) => (
            <li key={b.rotulo} className="grid grid-cols-[88px_minmax(0,1fr)_56px] items-center gap-3 text-[12.5px] md:grid-cols-[128px_minmax(0,1fr)_64px]">
              <span className="truncate text-[var(--nx-ink)]" title={b.rotulo}>{b.rotulo}</span>
              {/* Margem negativa: sem barra, e o número em vermelho diz quanto. */}
              <span aria-hidden="true" className="block h-2.5">
                <span className="block h-full rounded-r-[4px] bg-[var(--nx-accent)]" style={{ width: maior > 0 && b.valor > 0 ? `${(b.valor / maior) * 100}%` : 0 }} />
              </span>
              <span className={clsx('text-right font-semibold', b.valor < 0 ? 'text-[var(--nx-red)]' : 'text-[var(--nx-ink)]')}>{textoDoValor(b.valor, g.formato)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const grade = 'mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4';

export default function MeuRamo({ mes, filialId, onRamo }: { mes: string; filialId: string; onRamo: (nome: string) => void }) {
  const [dados, setDados] = useState<IndicadoresRamo | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    // Trocar de loja ou de mês rápido: a resposta da escolha anterior é descartada.
    let vivo = true;
    setDados(null);
    setErro(null);
    api.get<IndicadoresRamo>('/indicadores/ramo', { params: { mes, ...(filialId ? { filialId } : {}) } })
      .then(({ data }) => { if (vivo) { setDados(data); onRamo(data.secoes.map((s) => s.nome).join(' e ')); } })
      .catch((e) => { if (vivo) setErro(mensagemErro(e, 'Não foi possível carregar os indicadores do ramo.')); });
    return () => { vivo = false; };
  }, [mes, filialId, onRamo]);

  if (erro) return <EmptyState title="Indicadores indisponíveis" description={erro} />;
  if (!dados) {
    return (
      <div aria-busy="true" aria-label="Carregando indicadores" className="space-y-6">
        {[0, 1].map((n) => <div key={n} className={grade}>{[0, 1, 2, 3].map((i) => <div key={i} className={clsx(CARD, 'h-[132px] animate-pulse')} />)}</div>)}
      </div>
    );
  }
  return (
    <div className="space-y-7">
      <section>
        <SectionTitle kicker="Para todos os ramos">Saúde do negócio</SectionTitle>
        <div className={grade}>{dados.saude.map((c) => <CartaoIndicador key={c.id} c={c} />)}</div>
      </section>
      {dados.secoes.map((s) => (
        <section key={s.ramo}>
          <SectionTitle kicker="Só para o seu ramo">{s.nome}</SectionTitle>
          <div className={grade}>{s.cartoes.map((c) => <CartaoIndicador key={c.id} c={c} />)}</div>
          <div className="mt-3"><Grafico g={s.grafico} /></div>
        </section>
      ))}
    </div>
  );
}
