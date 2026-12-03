'use client';

import Link from 'next/link';
import LoginDuasEtapas from '@/components/conta/LoginDuasEtapas';

/**
 * Gerentes precisam do login em duas etapas (decisão do dono, 03/12/2026).
 * O servidor recusa as outras telas com EXIGE_DOIS_FATORES e o app traz a pessoa para cá.
 */
export default function DuasEtapasObrigatorio() {
  return (
    <main className="min-h-screen bg-[#0B0B14] text-white flex items-start justify-center p-6">
      <div className="w-full max-w-[560px] space-y-4 pt-10">
        <div>
          <div className="text-[11px] uppercase tracking-[0.18em] text-white/40">Segurança</div>
          <h1 className="text-[22px] font-bold mt-1">Ligue o login em duas etapas</h1>
          <p className="mt-2 text-[13px] text-white/60 leading-relaxed">
            Quem gerencia a loja vê dinheiro, notas e dados de clientes. Por isso, além da senha, o NEXUS pede um código do
            aplicativo autenticador do celular (Google Authenticator, Microsoft Authenticator ou outro). Leva um minuto.
          </p>
        </div>
        <div className="rounded-[16px] border border-white/[0.08] bg-[#1A1A2E] p-5">
          <LoginDuasEtapas />
        </div>
        <div className="flex items-center justify-between text-[12.5px]">
          <span className="text-white/45">Depois de ligar, guarde os códigos de recuperação.</span>
          <Link href="/" className="h-9 inline-flex items-center px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] font-semibold">Já liguei, continuar</Link>
        </div>
      </div>
    </main>
  );
}
