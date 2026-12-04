'use client';

import type { ReactNode } from 'react';
import type { BadgeTone } from '@/components/ui';

/** Peças pequenas do NEXUS Admin (04/12/2026), no mesmo visual das telas do sistema. */

export const STATUS: Record<string, { rotulo: string; tom: BadgeTone }> = {
  TRIAL: { rotulo: 'Teste', tom: 'accent' },
  ATIVA: { rotulo: 'Em dia', tom: 'emerald' },
  ATRASADA: { rotulo: 'Atrasada', tom: 'red' },
  EXPIRADA: { rotulo: 'Teste vencido', tom: 'amber' },
  CANCELADA: { rotulo: 'Cancelada', tom: 'neutral' },
  SEM_ASSINATURA: { rotulo: 'Sem assinatura', tom: 'neutral' },
};
export const RAMO: Record<string, string> = { MERCADO: 'Mercado', ROUPAS: 'Roupas', ALIMENTACAO: 'Alimentação', OUTRO: 'Outro' };
export const PLANO: Record<string, string> = { ESSENCIAL: 'Essencial', COMPLETO: 'Completo', REDE: 'Rede' };
export const ADICIONAL: Record<string, string> = { ia: 'IA NEXUS', clube: 'NEXUS CLUB', canais: 'Marketplaces e WhatsApp' };

export const campo = 'h-9 w-full rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';
export const botao = 'h-8 px-3 rounded-[10px] border border-white/10 text-[12px] text-white/75 hover:text-white hover:border-white/25 disabled:opacity-40';
export const botaoPrimario = 'h-8 px-3 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-[12px] font-semibold text-white disabled:opacity-40';
export const botaoPerigo = 'h-8 px-3 rounded-[10px] border border-red-500/40 text-[12px] text-red-300 hover:bg-red-500/10 disabled:opacity-40';

export function Kpi({ rotulo, valor, nota, tom }: { rotulo: string; valor: string; nota?: string; tom?: 'bom' | 'ruim' }) {
  return (
    <div className="bg-[#1A1A2E] rounded-[14px] border border-white/[0.06] p-4">
      <div className="text-[11px] uppercase text-white/40">{rotulo}</div>
      <div className="text-[20px] font-bold mt-1 text-white">{valor}</div>
      {nota && <div className={`text-[11.5px] mt-0.5 ${tom === 'bom' ? 'text-emerald-300' : tom === 'ruim' ? 'text-red-300' : 'text-white/40'}`}>{nota}</div>}
    </div>
  );
}

export function Linha({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-white/[0.05] first:border-t-0 py-2 text-[12.5px]">
      <span className="text-white/50">{rotulo}</span>
      <span className="text-white/85 text-right">{children}</span>
    </div>
  );
}

/** Janela simples com título, corpo e botões. */
export function Janela({ titulo, children, aoFechar, rodape }: { titulo: string; children: ReactNode; aoFechar: () => void; rodape?: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={titulo}>
      <div className="w-full max-w-lg max-h-[90vh] overflow-auto rounded-[18px] bg-[#1A1A2E] border border-white/10 p-5">
        <div className="text-[16px] font-bold text-white">{titulo}</div>
        <div className="mt-4 space-y-3 text-[13px]">{children}</div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={aoFechar} className={botao}>Fechar</button>
          {rodape}
        </div>
      </div>
    </div>
  );
}

export function Rotulo({ texto, children }: { texto: string; children: ReactNode }) {
  return (
    <label className="block text-[12px] text-white/60">
      {texto}
      <div className="mt-1">{children}</div>
    </label>
  );
}

export function msgErro(e: any, padrao: string): string {
  return e?.message || padrao;
}
