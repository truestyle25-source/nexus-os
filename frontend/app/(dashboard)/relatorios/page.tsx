'use client';

import { useEffect, useState } from 'react';
import { pode, usePermissoes } from '@/lib/permissoes';
import ModuleHeader from '@/components/ModuleHeader';
import {
  TabsPill,
  Panel,
  SectionTitle,
} from '@/components/ui';
import IaCriadoraRelatorios from '@/components/relatorios/IaCriadoraRelatorios';
import PainelDono from '@/components/fases/gestao/PainelDono';
import FormularioDisc from '@/components/relatorios/FormularioDisc';
import RelatorioProntoArea, { type AreaRelatorio } from '@/components/relatorios/RelatorioProntoArea';

/**
 * Central de Relatórios — estrutura do Layout Mestre + gerador por IA
 * (Seção 33): a barra IA NEXUS cria relatórios reais via POST
 * /relatorios/ia/criar, renderiza o card com gráfico/insights/tabela e
 * permite exportar em CSV/Excel.
 *
 * A aba DISC é a única que não é um relatório de leitura: é a FONTE dos dados
 * de "PERFIL DISC" do Radar Organizacional. O questionário vem pronto do
 * backend (`GET /radar/disc/questionario`) e o cálculo dos percentuais roda no
 * servidor — o front apenas envia respostas e mostra o que voltou.
 *
 * 16/12/2026: as abas Vendas, Financeiro, Estoque, RH, DRE e Rentabilidade
 * abrem cada uma o relatório pronto da área (RelatorioProntoArea); a IA NEXUS
 * fica abaixo, para outros recortes. A tela abre no Painel do dono.
 */
const TABS = [
  'Painel do dono',
  'Vendas',
  'Financeiro',
  'Estoque',
  'RH',
  'DRE',
  'Rentabilidade',
  'DISC',
] as const;

type Tab = (typeof TABS)[number];

const AREA_DA_ABA: Record<Exclude<Tab, 'Painel do dono' | 'DISC'>, AreaRelatorio> = {
  Vendas: 'vendas',
  Financeiro: 'financeiro',
  Estoque: 'estoque',
  RH: 'rh',
  DRE: 'dre',
  Rentabilidade: 'rentabilidade',
};

/** Fase 5 (C-10): permissão que cada aba pede no servidor (Vendas e Estoque seguem o acesso da tela). */
const EXIGE_ABA: Partial<Record<Tab, string>> = {
  'Painel do dono': 'financeiro:visualizar',
  Financeiro: 'financeiro:visualizar',
  DRE: 'financeiro:visualizar',
  Rentabilidade: 'financeiro:visualizar',
  RH: 'rh:visualizar',
  DISC: 'rh:visualizar',
};

export default function RelatoriosPage() {
  const [tab, setTab] = useState<Tab>('Painel do dono');
  const permissoes = usePermissoes();
  const abas = TABS.filter((t) => !EXIGE_ABA[t] || pode(permissoes, EXIGE_ABA[t]!));
  // Sem o Painel do dono, a tela abre na primeira aba que o cargo pode ver.
  useEffect(() => {
    if (permissoes !== undefined && !abas.includes(tab)) setTab(abas[0] ?? 'Vendas');
  }, [permissoes]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader
        kicker="Gestão"
        title="Relatórios"
        subtitle="Cada aba abre o relatório pronto da área, com os dados reais da empresa, período à escolha e download em Excel ou CSV."
      />

      <TabsPill
        fixa
        variant="loose"
        items={abas.map((t) => ({ key: t, label: t }))}
        value={tab}
        onChange={setTab}
      />

      {permissoes === undefined || !abas.includes(tab) ? null : tab === 'Painel do dono' ? (
        <PainelDono />
      ) : tab === 'DISC' ? (
        <Panel>
          <SectionTitle kicker="Central de Relatórios • Avaliação DISC">
            Avaliação de perfil comportamental
          </SectionTitle>
          <p className="mt-2 text-[12px] text-[var(--nx-ink-2)]">
            Questionário pronto, aplicado ao funcionário escolhido. O resultado fica
            disponível na seção <strong className="text-[var(--nx-ink)]">PERFIL DISC</strong> do Radar
            Organizacional e substitui a avaliação anterior, que continua no histórico.
          </p>
          <FormularioDisc />
        </Panel>
      ) : (
        <>
          {/* key: trocar de aba monta o relatório da nova área do zero. */}
          <RelatorioProntoArea key={tab} area={AREA_DA_ABA[tab]} />
          <div className="pt-2">
            <p className="mb-2 text-[11px] uppercase tracking-[0.14em] text-[var(--nx-ink-3)]">
              Precisa de outro recorte? Pergunte à IA NEXUS
            </p>
            <IaCriadoraRelatorios tab={tab} semExemplo />
          </div>
        </>
      )}

      <p className="text-[11px] text-[var(--nx-ink-3)]">
        Sem números fictícios: tudo é calculado sobre os dados reais da empresa,
        no período escolhido, e cada relatório pode ser baixado em Excel ou CSV.
      </p>
    </main>
  );
}
