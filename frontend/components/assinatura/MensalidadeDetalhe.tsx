'use client';

import { Panel, SectionTitle, Badge } from '@/components/ui';
import { formatBRL } from '@/lib/format';

/**
 * 04/12 — o que a empresa paga, item por item: plano, lojas a mais, ramo extra, usuários
 * extras, adicionais e desconto. Os valores vêm do servidor (tabela de preços do NEXUS).
 */
export interface MensalidadeInfo {
  plano: string | null;
  itens: Array<{ descricao: string; quantidade: number; unitario: number; total: number }>;
  subtotal: number;
  desconto: number;
  total: number;
  ciclo: 'MENSAL' | 'ANUAL';
  valorCobranca: number;
  lojasIncluidas: number;
  lojasExtras: number;
  maxLojas: number | null;
  limiteUsuarios: number | null;
}

export const NOME_RAMO: Record<string, string> = {
  MERCADO: 'Mercado', ROUPAS: 'Roupas e calçados', ALIMENTACAO: 'Restaurante e lanchonete', OUTRO: 'Outro tipo de loja',
};

export default function MensalidadeDetalhe({
  mensalidade, lojas, depositos, ramo, ramosExtras, ramoTravado,
}: {
  mensalidade: MensalidadeInfo | null;
  lojas: number;
  depositos: number;
  ramo: string | null;
  ramosExtras: string[];
  ramoTravado: boolean;
}) {
  return (
    <Panel>
      <SectionTitle kicker="Mensalidade">O que você paga</SectionTitle>
      {!mensalidade ? (
        <p className="mt-4 text-[12.5px] text-white/50">Você ainda não escolheu um plano. O valor aparece aqui, item por item, assim que escolher.</p>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-[11px] uppercase text-white/35">
                  <th className="py-2 pr-3 font-medium">Item</th>
                  <th className="py-2 pr-3 font-medium text-right">Qtd.</th>
                  <th className="py-2 pr-3 font-medium text-right">Cada</th>
                  <th className="py-2 font-medium text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {mensalidade.itens.map((i) => (
                  <tr key={i.descricao} className="border-t border-white/[0.05] text-white/80">
                    <td className="py-2.5 pr-3">{i.descricao}</td>
                    <td className="py-2.5 pr-3 text-right">{i.quantidade}</td>
                    <td className="py-2.5 pr-3 text-right">{formatBRL(i.unitario)}</td>
                    <td className="py-2.5 text-right">{formatBRL(i.total)}</td>
                  </tr>
                ))}
                {mensalidade.desconto > 0 && (
                  <tr className="border-t border-white/[0.05] text-emerald-300">
                    <td className="py-2.5 pr-3" colSpan={3}>Desconto</td>
                    <td className="py-2.5 text-right">− {formatBRL(mensalidade.desconto)}</td>
                  </tr>
                )}
                <tr className="border-t border-white/[0.12]">
                  <td className="py-3 pr-3 font-semibold text-white" colSpan={3}>Total por mês</td>
                  <td className="py-3 text-right text-[16px] font-bold text-white">{formatBRL(mensalidade.total)}</td>
                </tr>
                {mensalidade.ciclo === 'ANUAL' && (
                  <tr><td colSpan={4} className="pb-2 text-right text-[12px] text-white/50">Cobrado uma vez por ano: {formatBRL(mensalidade.valorCobranca)}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5 text-[11.5px]">
            <Badge tone="neutral">{lojas} loja(s) que vendem · {mensalidade.lojasIncluidas} incluída(s){mensalidade.maxLojas ? ` · até ${mensalidade.maxLojas}` : ''}</Badge>
            {depositos > 0 && <Badge tone="neutral">{depositos} depósito(s) · não cobrados</Badge>}
            <Badge tone="neutral">{mensalidade.limiteUsuarios ? `até ${mensalidade.limiteUsuarios} usuários` : 'usuários sem limite'}</Badge>
            {ramo && <Badge tone="accent">Ramo: {NOME_RAMO[ramo] ?? ramo}</Badge>}
            {ramosExtras.map((r) => <Badge key={r} tone="accent">+ {NOME_RAMO[r] ?? r}</Badge>)}
          </div>
        </>
      )}
      <ul className="mt-4 space-y-1.5 text-[12px] text-white/50 leading-relaxed">
        <li>• Abrir uma loja além das incluídas soma à mensalidade; o valor aparece antes de você confirmar. Depósito (sem caixa) não é cobrado.</li>
        <li>• {ramoTravado ? 'O ramo faz parte do plano contratado. Para trocar ou somar outro ramo (ex.: mercado com lanchonete), abra um chamado em Ajuda.' : 'Durante o teste grátis você pode trocar o ramo em Primeiros passos. Depois de contratar, a troca é feita pelo suporte.'}</li>
      </ul>
    </Panel>
  );
}
