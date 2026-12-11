'use client';

/**
 * Fase 2 — divergências do financeiro: pagamento em dobro ou com valor diferente, cobrança paga no
 * provedor com o título ainda aberto, e cartão: o que a maquininha devia depositar × o extrato.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, KpiCard, Panel, SectionTitle } from '@/components/ui';
import { formatBRL, formatDate, formatDateTime } from '@/lib/format';
import { Aviso, Carregando, campo, diasAtras, hoje, msgErro, th, tr } from '../base';

type Cartao = { data: string; vendas: number; bruto: number; taxa: number; esperado: number; recebido: number | null; diferenca: number | null; status: string };
type Conciliacao = { adquirente: { nome: string; taxaDebito: number; taxaCredito: number; prazoDebitoDias: number; prazoCreditoDias: number } | null; semAdquirente: boolean; dias: Cartao[]; totais: { esperado: number; conciliado: number; aReceber: number; divergente: number; naoEncontrado: number } };
type Div = {
  pagamentos: Array<{ tipo: string; valorRecebido: number; origem: string; idPagamento: string | null; motivo: string | null; em: string; lancamento: { id: string; descricao: string; valor: number; status: string } | null }>;
  pagosNoProvedorEmAberto: Array<{ id: string; descricao: string; valor: number; cobrancaProvedor: string | null; cobrancaStatus: string | null }>;
};
const ST: Record<string, { r: string; t: 'emerald' | 'accent' | 'amber' | 'red' }> = { CONCILIADO: { r: 'Conciliado', t: 'emerald' }, A_RECEBER: { r: 'A receber', t: 'accent' }, DIVERGENTE: { r: 'Valor diferente', t: 'amber' }, NAO_ENCONTRADO: { r: 'Não caiu', t: 'red' } };

export default function Divergencias() {
  const [de, setDe] = useState(diasAtras(30));
  const [ate, setAte] = useState(hoje());
  const [c, setC] = useState<Conciliacao | null>(null);
  const [d, setD] = useState<Div | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const carregar = useCallback(() => {
    setC(null); setD(null); setErro(null);
    api.get('/financeiro/conciliacao-cartao', { params: { de, ate } }).then(({ data }) => setC(data)).catch((e) => setErro(msgErro(e, 'Não foi possível conciliar o cartão.')));
    api.get('/financeiro/divergencias', { params: { de, ate } }).then(({ data }) => setD(data)).catch((e) => setErro(msgErro(e, 'Não foi possível carregar as divergências.')));
  }, [de, ate]);
  useEffect(carregar, [carregar]);
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" className={campo} value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" />
          <input type="date" className={campo} value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" />
        </div>
        <div className="mt-2"><Aviso erro={erro} /></div>
      </Panel>

      <Panel>
        <SectionTitle kicker="Cartão × extrato">O que a maquininha devia depositar</SectionTitle>
        {c === null ? <Carregando /> : (
          <>
            {c.semAdquirente ? <p className="text-[12px] text-amber-300 mb-2">Cadastre a maquininha (taxas e prazos) em Configurações para a previsão ficar certa. Por enquanto: taxa 0, débito D+1, crédito D+30.</p>
              : c.adquirente && <p className="text-[12px] text-white/50 mb-2">{c.adquirente.nome}: débito {c.adquirente.taxaDebito}% em D+{c.adquirente.prazoDebitoDias}, crédito {c.adquirente.taxaCredito}% em D+{c.adquirente.prazoCreditoDias}.</p>}
            <div className="grid gap-3 grid-cols-2 md:grid-cols-5 mb-3">
              <KpiCard title="Esperado" value={formatBRL(c.totais.esperado)} />
              <KpiCard title="Conciliado" value={formatBRL(c.totais.conciliado)} />
              <KpiCard title="A receber" value={formatBRL(c.totais.aReceber)} />
              <KpiCard title="Valor diferente" value={formatBRL(c.totais.divergente)} />
              <KpiCard title="Não caiu" value={formatBRL(c.totais.naoEncontrado)} />
            </div>
            {c.dias.length === 0 ? <EmptyState title="Sem vendas no cartão no período" description="Importe o extrato em Conciliação bancária para comparar." /> : (
              <div className="overflow-x-auto"><table className="w-full text-[12.5px] text-white/75">
                <thead className="text-left text-white/40"><tr><th className={th}>Depósito previsto</th><th className={th}>Vendas</th><th className={th}>Bruto</th><th className={th}>Taxa</th><th className={th}>Esperado</th><th className={th}>No extrato</th><th className={th}>Diferença</th><th className={th}>Situação</th></tr></thead>
                <tbody>{c.dias.map((x) => <tr key={x.data} className={tr}><td className="py-2 pr-3">{formatDate(`${x.data}T12:00:00`)}</td><td className="pr-3">{x.vendas}</td><td className="pr-3">{formatBRL(x.bruto)}</td><td className="pr-3">{formatBRL(x.taxa)}</td><td className="pr-3">{formatBRL(x.esperado)}</td><td className="pr-3">{x.recebido != null ? formatBRL(x.recebido) : '—'}</td><td className="pr-3">{x.diferenca != null ? formatBRL(x.diferenca) : '—'}</td><td className="pr-3"><Badge tone={ST[x.status]?.t ?? 'neutral'}>{ST[x.status]?.r ?? x.status}</Badge></td></tr>)}</tbody>
              </table></div>
            )}
          </>
        )}
      </Panel>

      <Panel>
        <SectionTitle kicker="Recebimentos">Pagamentos em dobro ou com valor diferente</SectionTitle>
        {d === null ? <Carregando /> : d.pagamentos.length === 0 ? <p className="text-[12px] text-white/45">Nenhum no período.</p> : (
          <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Quando</th><th className={th}>O que houve</th><th className={th}>Lançamento</th><th className={th}>Valor do título</th><th className={th}>Recebido</th><th className={th}>Origem</th></tr></thead>
            <tbody>{d.pagamentos.map((p, i) => <tr key={i} className={tr}><td className="py-2 pr-3">{formatDateTime(p.em)}</td><td className="pr-3"><Badge tone={p.tipo === 'DUPLICADO' ? 'red' : 'amber'}>{p.tipo === 'DUPLICADO' ? 'Pago em dobro' : 'Valor diferente'}</Badge></td><td className="pr-3">{p.lancamento?.descricao ?? '—'}</td><td className="pr-3">{p.lancamento ? formatBRL(p.lancamento.valor) : '—'}</td><td className="pr-3">{formatBRL(p.valorRecebido)}</td><td className="pr-3">{p.origem}</td></tr>)}</tbody></table>
        )}
        {d && d.pagosNoProvedorEmAberto.length > 0 && (
          <>
            <p className="text-[12.5px] font-semibold text-white mt-4 mb-1">Pagos no provedor, ainda em aberto aqui</p>
            <table className="w-full text-[12.5px] text-white/75"><thead className="text-left text-white/40"><tr><th className={th}>Lançamento</th><th className={th}>Valor</th><th className={th}>Provedor</th><th className={th}>Situação lá</th></tr></thead>
              <tbody>{d.pagosNoProvedorEmAberto.map((f) => <tr key={f.id} className={tr}><td className="py-2 pr-3">{f.descricao}</td><td className="pr-3">{formatBRL(f.valor)}</td><td className="pr-3">{f.cobrancaProvedor ?? '—'}</td><td className="pr-3">{f.cobrancaStatus ?? '—'}</td></tr>)}</tbody></table>
          </>
        )}
      </Panel>
    </div>
  );
}
