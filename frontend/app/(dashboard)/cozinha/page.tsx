'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/api';

/**
 * Tela da cozinha (KDS) — etapa D. Mostra os pedidos dos produtos marcados "envia para a
 * cozinha", do mais antigo para o mais novo, com as escolhas e a observação. Um toque
 * avança: na fila → preparando → pronto. Atualiza sozinha a cada 5 segundos e toca um
 * aviso quando chega pedido novo.
 */
interface Pedido { id: string; mesa: string; nome: string; quantidade: number; escolhas: string[]; observacao: string | null; status: string; lancadoEm: string }

const minutos = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));

export default function CozinhaPage() {
  const [pedidos, setPedidos] = useState<Pedido[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const vistos = useRef<Set<string>>(new Set());
  const primeira = useRef(true);

  const carregar = useCallback(() => {
    api.get<Pedido[]>('/cozinha/pedidos').then(({ data }) => {
      const novos = data.filter((p) => !vistos.current.has(p.id));
      if (!primeira.current && novos.some((p) => p.status === 'PENDENTE')) {
        try { const ctx = new AudioContext(); const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.25); } catch { /* sem som */ }
      }
      data.forEach((p) => vistos.current.add(p.id));
      primeira.current = false;
      setPedidos(data); setErro(null);
    }).catch((e: any) => setErro(e?.message || 'Sem conexão.'));
  }, []);
  useEffect(() => { carregar(); const t = setInterval(carregar, 5000); const r = setInterval(() => setTick((n) => n + 1), 30000); return () => { clearInterval(t); clearInterval(r); }; }, [carregar]);

  async function avancar(p: Pedido) {
    setPedidos((l) => l?.map((x) => (x.id === p.id ? { ...x, status: x.status === 'PENDENTE' ? 'PREPARANDO' : x.status === 'PREPARANDO' ? 'PRONTO' : 'ENTREGUE' } : x)) ?? l);
    try { await api.post(`/cozinha/itens/${p.id}/avancar`, {}); } catch (e: any) { setErro(e?.message); }
    carregar();
  }

  const colunas: Array<{ status: string; titulo: string; cor: string }> = [
    { status: 'PENDENTE', titulo: 'Na fila', cor: 'border-amber-400/50' },
    { status: 'PREPARANDO', titulo: 'Preparando', cor: 'border-[#7C3AED]/60' },
    { status: 'PRONTO', titulo: 'Pronto para servir', cor: 'border-emerald-400/50' },
  ];

  return (
    <main className="p-4 md:p-6 min-h-screen">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-[22px] font-bold text-white">Cozinha</h1>
        <div className="text-[12px] text-white/40">{erro ? <span className="text-red-300">{erro}</span> : 'Atualiza sozinha · toque no pedido para avançar'}</div>
      </div>
      {!pedidos ? <div className="h-40 rounded-[16px] bg-white/[0.03] animate-pulse" /> : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {colunas.map((c) => {
            const lista = pedidos.filter((p) => p.status === c.status);
            return (
              <section key={c.status} aria-label={c.titulo}>
                <h2 className="text-[13px] uppercase tracking-wider text-white/50 mb-2">{c.titulo} ({lista.length})</h2>
                <div className="space-y-3">
                  {lista.length === 0 && <div className="rounded-[14px] border border-dashed border-white/10 p-4 text-[12.5px] text-white/30">Nada aqui.</div>}
                  {lista.map((p) => {
                    const min = minutos(p.lancadoEm);
                    return (
                      <button key={p.id} type="button" onClick={() => avancar(p)} className={`block w-full text-left rounded-[14px] border-2 ${c.cor} bg-[#1A1A2E] p-4 active:scale-[0.99] transition`}>
                        <div className="flex items-center justify-between">
                          <span className="text-[13px] font-semibold text-white/70">{p.mesa}</span>
                          <span className={`text-[13px] font-bold ${min >= 20 ? 'text-red-300' : min >= 10 ? 'text-amber-300' : 'text-white/50'}`}>{min} min</span>
                        </div>
                        <div className="mt-1 text-[20px] font-bold text-white leading-tight">{p.quantidade}× {p.nome}</div>
                        {p.escolhas.length > 0 && <div className="mt-1 text-[14px] text-[#C4B5FD]">{p.escolhas.join(' · ')}</div>}
                        {p.observacao && <div className="mt-1 text-[14px] font-semibold text-amber-200">⚠ {p.observacao}</div>}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
