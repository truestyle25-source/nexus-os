'use client';

import Link from 'next/link';
import { Panel, SectionTitle } from '@/components/ui';
import { formatBRL } from '@/lib/format';

/** 15/12 — prévia vinda do servidor (GET /assinatura → proximaLoja). */
export interface ProximaLojaInfo {
  permitido: boolean;
  maxLojas: number | null;
  lojasIncluidas: number;
  valor: number;
  totalAtual: number;
  novoTotal: number;
}

/**
 * Botão "Adicionar loja": mostra quanto a próxima loja soma à mensalidade antes de o cliente
 * ir ao cadastro da filial (Configurações › Empresa). O valor é confirmado de novo ao salvar.
 */
export default function AdicionarLoja({ proxima, lojas, planoNome }: { proxima: ProximaLojaInfo | null; lojas: number; planoNome: string | null }) {
  if (!proxima) return null;
  const dentroDoPlano = proxima.valor <= 0;
  return (
    <Panel>
      <SectionTitle kicker="Lojas">Adicionar loja</SectionTitle>
      {proxima.permitido ? (
        <>
          <p className="mt-3 text-[13px] text-white/70 leading-relaxed">
            Você tem {lojas} loja(s) que vendem. {dentroDoPlano
              ? `A próxima loja já está incluída no plano${planoNome ? ` ${planoNome}` : ''}, sem custo a mais.`
              : <>A próxima loja soma <b className="text-white">{formatBRL(proxima.valor)}/mês</b>: a mensalidade vai de {formatBRL(proxima.totalAtual)} para <b className="text-white">{formatBRL(proxima.novoTotal)}</b> a partir do próximo vencimento.</>}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link
              href="/configuracoes?aba=empresa&novaFilial=1"
              className="inline-flex h-10 items-center px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold"
            >
              Adicionar loja
            </Link>
            <span className="text-[11.5px] text-white/45">Você preenche os dados da loja e confirma o valor antes de salvar. Depósito (sem caixa) não é cobrado.</span>
          </div>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-white/70 leading-relaxed">
          O plano{planoNome ? ` ${planoNome}` : ''} vai até {proxima.maxLojas} loja(s) e você já tem {lojas}. Para abrir mais lojas, escolha o plano <b className="text-white">Rede</b> abaixo, que não tem limite de lojas.
        </p>
      )}
    </Panel>
  );
}
