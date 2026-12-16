'use client';

/**
 * Relatório pronto de uma área (16/12/2026, pedido do Samuel).
 *
 * As abas Vendas, Financeiro, Estoque, RH, DRE e Rentabilidade da tela
 * Relatórios mostravam todas o mesmo cartão de exemplo. Agora cada uma abre o
 * relatório da própria área, calculado na hora (GET /relatorios/pronto/:area),
 * com escolha de período e download em Excel ou CSV.
 */
import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import RelatorioCard, { type RelatorioGerado } from './RelatorioCard';

export type AreaRelatorio = 'vendas' | 'financeiro' | 'estoque' | 'rh' | 'dre' | 'rentabilidade';

interface RespostaPronto {
  titulo: string;
  kpis: RelatorioGerado['dados']['kpis'];
  tabela: RelatorioGerado['dados']['tabela'];
  grafico: RelatorioGerado['dados']['grafico'];
  insights: string[];
  totalNoPeriodo: number;
  periodo: { de: string | null; ate: string | null };
}

const PERIODOS = [
  { chave: 'mes', rotulo: 'Este mês' },
  { chave: 'mesAnterior', rotulo: 'Mês passado' },
  { chave: '30', rotulo: 'Últimos 30 dias' },
  { chave: 'ano', rotulo: 'Este ano' },
  { chave: 'tudo', rotulo: 'Tudo' },
] as const;
type Periodo = (typeof PERIODOS)[number]['chave'];

const DESCRICAO: Record<AreaRelatorio, string> = {
  vendas: 'Faturamento, ticket médio e as vendas do período.',
  financeiro: 'Receitas, despesas e resultado dos lançamentos do período.',
  estoque: 'Saldo atual de cada produto e o que está acabando.',
  rh: 'Equipe ativa, admissões, desligamentos, rotatividade e pessoas por setor.',
  dre: 'Demonstração do resultado: receita, custos, despesas e lucro (a mesma conta da tela DRE).',
  rentabilidade: 'Quanto cada produto vendeu, custou e deu de lucro, com a margem de cada um.',
};

/** Datas AAAA-MM-DD no horário do navegador (dia da loja). */
function intervalo(p: Periodo): { de?: string; ate?: string } {
  const hoje = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (p === 'tudo') return {};
  if (p === 'mes') return { de: iso(new Date(hoje.getFullYear(), hoje.getMonth(), 1)), ate: iso(hoje) };
  if (p === 'mesAnterior') return { de: iso(new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1)), ate: iso(new Date(hoje.getFullYear(), hoje.getMonth(), 0)) };
  if (p === 'ano') return { de: iso(new Date(hoje.getFullYear(), 0, 1)), ate: iso(hoje) };
  const ini = new Date(hoje);
  ini.setDate(ini.getDate() - 29);
  return { de: iso(ini), ate: iso(hoje) };
}

export default function RelatorioProntoArea({ area }: { area: AreaRelatorio }) {
  const [periodo, setPeriodo] = useState<Periodo>(area === 'estoque' ? 'tudo' : 'mes');
  const [dados, setDados] = useState<RespostaPronto | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const datas = useMemo(() => intervalo(periodo), [periodo]);
  const query = useMemo(() => {
    const ps = new URLSearchParams();
    if (datas.de) ps.set('de', datas.de);
    if (datas.ate) ps.set('ate', datas.ate);
    return ps.toString();
  }, [datas]);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setErro(null);
    api
      .get<RespostaPronto>(`/relatorios/pronto/${area}${query ? `?${query}` : ''}`)
      .then(({ data }) => { if (vivo) setDados(data); })
      .catch((e: unknown) => {
        if (!vivo) return;
        setDados(null);
        const msg = e instanceof Error ? e.message : '';
        setErro(/permiss/i.test(msg) ? 'Seu usuário não tem permissão para ver este relatório.' : msg || 'Não foi possível montar o relatório.');
      })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [area, query]);

  const relatorio: RelatorioGerado | null = dados
    ? {
        id: `pronto-${area}`,
        empresaId: '',
        perguntaOriginal: '',
        titulo: dados.titulo,
        tipo: area,
        dados: { kpis: dados.kpis, tabela: dados.tabela, grafico: dados.grafico, resumo: DESCRICAO[area] },
        insights: dados.insights,
        criadoEm: new Date().toISOString(),
      }
    : null;

  const exportar = async (formato: 'excel' | 'csv') =>
    (await api.get<{ base64: string; nome: string }>(`/relatorios/pronto/${area}?${query ? `${query}&` : ''}formato=${formato}`)).data;

  return (
    <section className="space-y-3" aria-label={`Relatório de ${area}`}>
      {area !== 'estoque' && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--nx-ink-3)] mr-1">Período</span>
          {PERIODOS.map((p) => (
            <button
              key={p.chave}
              type="button"
              aria-pressed={periodo === p.chave}
              onClick={() => setPeriodo(p.chave)}
              className={`h-8 px-3 rounded-full border text-[12px] transition-colors ${
                periodo === p.chave
                  ? 'bg-[var(--nx-accent)] border-[var(--nx-accent)] text-white'
                  : 'bg-[var(--nx-surface-2)] border-[var(--nx-border)] text-[var(--nx-ink-2)] hover:text-[var(--nx-ink)]'
              }`}
            >
              {p.rotulo}
            </button>
          ))}
        </div>
      )}
      {carregando && !relatorio ? (
        <p className="text-[12px] text-[var(--nx-ink-3)] py-6">Montando o relatório…</p>
      ) : erro ? (
        <p className="text-[12px] text-[var(--nx-red)] py-4" role="alert">{erro}</p>
      ) : relatorio ? (
        <div className={carregando ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <RelatorioCard relatorio={relatorio} exportar={exportar} selo="RELATÓRIO PRONTO • DADOS REAIS" />
        </div>
      ) : null}
    </section>
  );
}
