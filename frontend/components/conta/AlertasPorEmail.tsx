'use client';

/**
 * Fase 4 · plano 6 — "Receber alertas por e-mail" em Minha conta.
 * Quem liga recebe um resumo com os alertas novos a cada ciclo das automações (no máximo um
 * e-mail a cada 15 minutos), no e-mail da própria conta. Desligado por padrão.
 */
import { useEffect, useState } from 'react';
import api from '@/lib/api';

export default function AlertasPorEmail() {
  const [ligado, setLigado] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ alertasPorEmail: boolean; email: string }>('/auth/me/alertas-email')
      .then(({ data }) => { setLigado(data.alertasPorEmail); setEmail(data.email); })
      .catch(() => setErro('Não foi possível carregar a preferência de alertas.'));
  }, []);

  async function alternar() {
    if (ligado === null) return;
    setSalvando(true); setErro(null);
    try {
      const { data } = await api.put<{ alertasPorEmail: boolean }>('/auth/me/alertas-email', { alertasPorEmail: !ligado });
      setLigado(data.alertasPorEmail);
    } catch (e: any) {
      setErro(e?.response?.data?.error || 'Não foi possível salvar.');
    } finally { setSalvando(false); }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13.5px] text-white font-medium">Receber alertas por e-mail</div>
        <p className="text-[11.5px] text-white/45 mt-1 leading-relaxed">
          Um resumo com os alertas novos que são para você (estoque, validade, metas, financeiro, compras), no máximo um e-mail a cada 15 minutos{email ? <>, em <span className="text-white/70">{email}</span></> : null}.
        </p>
        {erro && <p className="text-[12px] text-[var(--red)] mt-1">{erro}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={!!ligado}
        aria-label="Receber alertas por e-mail"
        disabled={ligado === null || salvando}
        onClick={() => void alternar()}
        className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${ligado ? 'bg-[var(--primary)] border-[var(--primary)]' : 'bg-[var(--card2)] border-[var(--border)]'}`}
      >
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${ligado ? 'left-6' : 'left-0.5'}`} />
      </button>
    </div>
  );
}
