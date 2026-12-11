'use client';

/** Acompanhamento público do pedido de entrega (link enviado ao cliente). Sem login. */
import { use, useEffect, useState } from 'react';
import { getApiBaseUrl } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

type Situacao = { numero: number; loja: string; status: string; modalidade: string; previsaoEm: string | null; pedidoEm: string; etapas: Array<{ status: string; em: string }> };

const NOME: Record<string, string> = { RECEBIDO: 'Pedido recebido', CONFIRMADO: 'Confirmado', PREPARANDO: 'Em preparo', PRONTO: 'Pronto', SAIU: 'Saiu para entrega', ENTREGUE: 'Entregue', CANCELADO: 'Cancelado' };

export default function Acompanhar({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [s, setS] = useState<Situacao | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    const carregar = () => fetch(`${getApiBaseUrl()}/publico/delivery/${encodeURIComponent(token)}`)
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error ?? 'Pedido não encontrado.'); return d as Situacao; })
      .then((d) => { if (vivo) { setS(d); setErro(null); } }).catch((e) => vivo && setErro(e.message));
    carregar();
    const t = setInterval(carregar, 20_000);
    return () => { vivo = false; clearInterval(t); };
  }, [token]);

  const passos = s ? (s.modalidade === 'ENTREGA' ? ['RECEBIDO', 'PREPARANDO', 'PRONTO', 'SAIU', 'ENTREGUE'] : ['RECEBIDO', 'PREPARANDO', 'PRONTO', 'ENTREGUE']) : [];
  const atual = s ? passos.indexOf(s.status === 'CONFIRMADO' ? 'RECEBIDO' : s.status) : -1;

  return (
    <main className="min-h-screen bg-[#0B0B14] text-white">
      <div className="max-w-[480px] mx-auto px-4 py-8 space-y-5">
        {erro && !s && <p className="text-center text-[14px] text-red-300 mt-16">{erro}</p>}
        {!s && !erro && <div className="h-40 rounded-[14px] bg-white/[0.04] animate-pulse" />}
        {s && (
          <>
            <header>
              <p className="text-[12px] uppercase tracking-wider text-[#A78BFA]">{s.loja}</p>
              <h1 className="text-[22px] font-semibold">Pedido #{s.numero}</h1>
              <p className="text-[13px] text-white/55">Feito em {formatDateTime(s.pedidoEm)}{s.previsaoEm && !['ENTREGUE', 'CANCELADO'].includes(s.status) ? ` · previsão ${new Date(s.previsaoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
            </header>
            {s.status === 'CANCELADO' ? <p className="rounded-[12px] bg-red-500/10 p-3 text-[14px] text-red-200">Este pedido foi cancelado. Fale com a loja se tiver dúvida.</p> : (
              <ol className="space-y-3">
                {passos.map((p, i) => {
                  const feito = i <= atual;
                  const quando = s.etapas.filter((e) => e.status === p).pop()?.em;
                  return (
                    <li key={p} className="flex items-center gap-3">
                      <span className={`h-7 w-7 rounded-full flex items-center justify-center text-[12px] ${feito ? 'bg-[#7C3AED] text-white' : 'border border-white/20 text-white/40'}`}>{feito ? '✓' : i + 1}</span>
                      <span className={`text-[14px] ${feito ? 'text-white' : 'text-white/45'}`}>{p === 'ENTREGUE' && s.modalidade !== 'ENTREGA' ? 'Retirado' : NOME[p]}</span>
                      {quando && <span className="ml-auto text-[12px] text-white/40">{new Date(quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>}
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="text-[11.5px] text-white/35">Esta página atualiza sozinha.</p>
          </>
        )}
      </div>
    </main>
  );
}
