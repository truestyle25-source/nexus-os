'use client';
// Faixa fixa enquanto a equipe está na conta de um cliente (16/12/2026).
import { useEffect, useState } from 'react';
import { modoSuporte, voltarAoAdmin, type ModoSuporte } from '@/lib/suporte-sessao';
import { clearToken } from '@/lib/api';

export default function BannerSuporte() {
  const [modo, setModo] = useState<ModoSuporte | null>(null);
  useEffect(() => { setModo(modoSuporte()); }, []);
  if (!modo) return null;
  const ate = new Date(modo.expiraEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  function voltar() {
    if (voltarAoAdmin()) window.location.href = '/plataforma';
    else { clearToken(); window.location.href = '/login'; }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-3 bg-amber-500 px-4 py-1.5 text-[12.5px] font-medium text-black">
      <span>Você está na conta de <b>{modo.empresaNome}</b> como Suporte NEXUS ({modo.nivel === 'VER' ? 'só ver' : 'ver e mexer'}), com a permissão do cliente, até {ate}. Tudo fica na auditoria dele.</span>
      <button type="button" onClick={voltar} className="h-7 rounded-[8px] bg-black/85 px-3 text-[12px] text-white">Voltar ao NEXUS Admin</button>
    </div>
  );
}
