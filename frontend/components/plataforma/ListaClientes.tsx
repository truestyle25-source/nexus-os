'use client';

import { useMemo, useState } from 'react';
import { Panel, EmptyState, Badge } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';
import { STATUS, RAMO, PLANO, Kpi, botao } from './comum';

/** NEXUS Admin › Clientes: todos os clientes, com plano, ramo, lojas, mensalidade, situação e uso. */
export interface LinhaCliente {
  id: string; nome: string; cnpj: string | null; cidade: string | null; estado: string | null; ramo: string | null; ramosExtras: string[];
  criadaEm: string; status: string; plano: string | null; valorMensal: number; mensalidadeCalculada: number | null; isenta: boolean;
  trialFim: string | null; proximaCobranca: string | null; atrasadaDesde: string | null;
  cobrancaAutomatica: boolean; nivelAcesso: string; bloqueioManual: string | null; bloqueioMotivo: string | null;
  usuarios: number; filiais: number; lojas: number; depositos: number; lojasIncluidas: number | null; lojasExtras: number; produtos: number;
  vendas30d: number; vendas15d: number; ultimoAcesso: string | null; emAberto: number;
  custoIaMes: number; usoIaMes: number; chamadosAbertos: number;
}
export interface Indicadores {
  empresas: number; ativas: number; teste: number; atrasadas: number; expiradas: number; canceladas: number; isentas: number; bloqueadas: number;
  mrr: number; receitaPrevista: number; pagantes: number; novasNoMes: number; canceladasNoMes: number; testesAcabandoSemana: number;
  inadimplencia: number; lojasCobradas: number; lojasAtivas: number; semUso30d: number; semVender15d: number; custoIaMes: number; chamadosAbertos: number;
}

const FILTROS: Array<{ id: string; rotulo: string; f: (l: LinhaCliente) => boolean }> = [
  { id: 'todos', rotulo: 'Todos', f: () => true },
  { id: 'atrasados', rotulo: 'Atrasados', f: (l) => l.status === 'ATRASADA' },
  { id: 'bloqueados', rotulo: 'Bloqueados', f: (l) => Boolean(l.bloqueioManual) || l.nivelAcesso === 'BLOQUEADO' },
  { id: 'teste', rotulo: 'Em teste', f: (l) => l.status === 'TRIAL' || l.status === 'EXPIRADA' },
  { id: 'MERCADO', rotulo: 'Mercado', f: (l) => l.ramo === 'MERCADO' || l.ramosExtras.includes('MERCADO') },
  { id: 'ROUPAS', rotulo: 'Roupas', f: (l) => l.ramo === 'ROUPAS' || l.ramosExtras.includes('ROUPAS') },
  { id: 'ALIMENTACAO', rotulo: 'Alimentação', f: (l) => l.ramo === 'ALIMENTACAO' || l.ramosExtras.includes('ALIMENTACAO') },
];

function exportarPlanilha(linhas: LinhaCliente[]) {
  const cab = ['Cliente', 'CNPJ', 'Cidade', 'UF', 'Ramo', 'Complementos de ramo', 'Plano', 'Situação', 'Lojas', 'Depósitos', 'Usuários', 'Mensalidade', 'Em aberto', 'Vendas 30 dias', 'Último acesso'];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const corpo = linhas.map((l) => [l.nome, l.cnpj, l.cidade, l.estado, l.ramo ? RAMO[l.ramo] : '', l.ramosExtras.map((r) => RAMO[r] ?? r).join(' + '), l.plano ? PLANO[l.plano] : '', STATUS[l.status]?.rotulo ?? l.status, l.lojas, l.depositos, l.usuarios, String(l.valorMensal).replace('.', ','), String(l.emAberto).replace('.', ','), l.vendas30d, l.ultimoAcesso ? formatDate(l.ultimoAcesso) : ''].map(esc).join(';'));
  const blob = new Blob(['﻿' + [cab.map(esc).join(';'), ...corpo].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `clientes-nexus-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  URL.revokeObjectURL(url);
}

export default function ListaClientes({ empresas, indicadores, aoAbrir }: { empresas: LinhaCliente[]; indicadores: Indicadores; aoAbrir: (id: string) => void }) {
  const [filtro, setFiltro] = useState('todos');
  const [busca, setBusca] = useState('');
  const linhas = useMemo(() => {
    const t = busca.trim().toLowerCase();
    const digitos = t.replace(/\D/g, '');
    const f = FILTROS.find((x) => x.id === filtro)!.f;
    return empresas.filter((l) => f(l) && (!t || l.nome.toLowerCase().includes(t) || (digitos.length >= 3 && (l.cnpj ?? '').includes(digitos))));
  }, [empresas, filtro, busca]);
  const k = indicadores;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Kpi rotulo="Receita mensal (MRR)" valor={formatBRL(k.mrr)} nota={k.receitaPrevista > k.mrr ? `${formatBRL(k.receitaPrevista)} com a tabela de hoje` : undefined} />
        <Kpi rotulo="Clientes pagando" valor={String(k.pagantes)} nota={k.novasNoMes ? `+${k.novasNoMes} novo(s) no mês` : undefined} tom="bom" />
        <Kpi rotulo="Em teste grátis" valor={String(k.teste)} nota={k.testesAcabandoSemana ? `${k.testesAcabandoSemana} acaba(m) esta semana` : undefined} />
        <Kpi rotulo="Atrasados" valor={String(k.atrasadas)} nota={k.inadimplencia ? `${formatBRL(k.inadimplencia)} em aberto` : undefined} tom={k.inadimplencia ? 'ruim' : undefined} />
        <Kpi rotulo="Lojas cobradas" valor={String(k.lojasCobradas)} nota={`de ${k.lojasAtivas} lojas ativas`} />
        <Kpi rotulo="Sem vender há 15 dias" valor={String(k.semVender15d)} nota={k.semVender15d ? 'risco de cancelar' : undefined} tom={k.semVender15d ? 'ruim' : undefined} />
      </div>

      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nome ou CNPJ" aria-label="Buscar cliente"
            className="h-9 w-full md:w-64 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]" />
          {FILTROS.map((f) => (
            <button key={f.id} type="button" onClick={() => setFiltro(f.id)} aria-pressed={filtro === f.id}
              className={`h-8 px-3 rounded-[10px] border text-[12px] ${filtro === f.id ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-white/10 text-white/55 hover:text-white'}`}>
              {f.rotulo}
            </button>
          ))}
          <div className="flex-1" />
          <button type="button" className={botao} onClick={() => exportarPlanilha(linhas)} disabled={!linhas.length}>Exportar planilha</button>
        </div>
        {linhas.length === 0 ? (
          <EmptyState className="mt-4" title="Nenhum cliente neste filtro" description="Troque o filtro ou a busca." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="text-left text-[11px] uppercase text-white/35">
                  <th className="py-2 pr-3 font-medium">Cliente</th><th className="py-2 pr-3 font-medium">Ramo(s)</th><th className="py-2 pr-3 font-medium">Plano</th>
                  <th className="py-2 pr-3 font-medium">Lojas</th><th className="py-2 pr-3 font-medium">Mensalidade</th><th className="py-2 pr-3 font-medium">Situação</th>
                  <th className="py-2 pr-3 font-medium">Uso</th><th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {linhas.map((l) => {
                  const st = STATUS[l.status] ?? { rotulo: l.status, tom: 'neutral' as const };
                  return (
                    <tr key={l.id} className="border-t border-white/[0.05] text-white/75 align-top">
                      <td className="py-2.5 pr-3">
                        <button type="button" onClick={() => aoAbrir(l.id)} className="font-semibold text-white hover:underline text-left">{l.nome}</button>
                        <div className="text-[11px] text-white/35">{l.cidade ? `${l.cidade}/${l.estado ?? ''}` : '—'}{l.cnpj ? ` · ${l.cnpj}` : ''}</div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {l.ramo ? <Badge tone="accent">{RAMO[l.ramo] ?? l.ramo}</Badge> : <span className="text-white/35">—</span>}
                          {l.ramosExtras.map((r) => <Badge key={r} tone="neutral">+ {RAMO[r] ?? r}</Badge>)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">{l.plano ? PLANO[l.plano] ?? l.plano : l.status === 'TRIAL' ? 'Teste grátis' : 'Sem plano'}</td>
                      <td className="py-2.5 pr-3">
                        {l.lojas}
                        <div className="text-[11px] text-white/35">
                          {l.lojasIncluidas != null ? (l.lojasExtras ? `${l.lojasIncluidas} incluída(s) + ${l.lojasExtras} extra(s)` : 'dentro do plano') : ''}
                          {l.depositos ? `${l.lojasIncluidas != null ? ' · ' : ''}${l.depositos} depósito(s)` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="font-semibold text-white">{l.plano ? formatBRL(l.valorMensal) : '—'}</span>
                        <div className="text-[11px] text-white/35">
                          {l.isenta ? 'isenta' : l.status === 'ATRASADA' && l.atrasadaDesde ? `atrasada desde ${formatDate(l.atrasadaDesde)}`
                            : l.status === 'TRIAL' && l.trialFim ? `teste até ${formatDate(l.trialFim)}`
                            : l.proximaCobranca ? `vence ${formatDate(l.proximaCobranca)}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {l.bloqueioManual
                            ? <Badge tone="red">{l.bloqueioManual === 'BLOQUEADO' ? 'Bloqueada por você' : 'Só leitura (você)'}</Badge>
                            : <Badge tone={st.tom}>{st.rotulo}</Badge>}
                          {l.isenta && <Badge tone="neutral">Isenta</Badge>}
                        </div>
                        {l.bloqueioMotivo && <div className="text-[11px] text-white/35">&ldquo;{l.bloqueioMotivo}&rdquo;</div>}
                        {l.chamadosAbertos > 0 && <div className="text-[11px] text-amber-300">{l.chamadosAbertos} chamado(s) aberto(s)</div>}
                      </td>
                      <td className={`py-2.5 pr-3 ${l.vendas30d === 0 ? 'text-amber-300' : ''}`}>
                        {l.vendas30d} vendas/30d
                        <div className="text-[11px] text-white/35">{l.ultimoAcesso ? `último acesso ${formatDate(l.ultimoAcesso)}` : 'nunca entrou'}</div>
                      </td>
                      <td className="py-2.5 text-right"><button type="button" onClick={() => aoAbrir(l.id)} className={botao}>Abrir</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
