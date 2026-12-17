'use client';

/**
 * 10/12/2026 — Aviso para o gestor aceitar os Termos de Uso e a Política de Privacidade.
 * Aparece só quando a empresa ainda não aceitou a versão atual e o usuário pode aceitar
 * em nome dela (gestor). O aceite fica gravado no servidor com versão, data, hora e IP.
 */
import { useEffect, useState } from 'react';
import api, { getToken } from '@/lib/api';
import { falhaIgnorada } from '@/lib/falha-ignorada';

interface Situacao {
  aceito: boolean;
  podeAceitar: boolean;
  urlTermos: string;
  urlPrivacidade: string;
  versaoTermos: string;
}

export default function AceiteTermosModal() {
  const [sit, setSit] = useState<Situacao | null>(null);
  const [marcado, setMarcado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');

  useEffect(() => {
    if (!getToken()) return;
    let vivo = true;
    api.get<Situacao>('/termos/situacao')
      .then(({ data }) => { if (vivo && data) setSit(data); })
      .catch(falhaIgnorada('AceiteTermosModal'));
    return () => { vivo = false; };
  }, []);

  if (!sit || sit.aceito || !sit.podeAceitar) return null;

  const aceitar = async () => {
    setEnviando(true);
    setErro('');
    try {
      await api.post('/termos/aceitar', {});
      setSit({ ...sit, aceito: true });
    } catch {
      setErro('Não foi possível registrar agora. Tente de novo em instantes.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="aceite-termos-titulo"
      style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(5,5,10,.72)', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{ maxWidth: 480, width: "100%", padding: 26, background: "var(--nx-surface, #15151f)", border: "1px solid var(--nx-border, #2a2a3a)", borderRadius: 16, boxShadow: "0 24px 60px rgba(0,0,0,.5)", color: "var(--nx-ink, #f4f4f5)" }}>
        <h2 id="aceite-termos-titulo" style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>Termos de Uso e Política de Privacidade</h2>
        <p style={{ fontSize: 14, opacity: 0.8, lineHeight: 1.6, marginBottom: 16 }}>
          Para continuar usando o NEXUS OS, leia e aceite os documentos abaixo em nome da sua empresa.
        </p>
        <p style={{ fontSize: 14, marginBottom: 16, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <a href={sit.urlTermos} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--nx-accent)', textDecoration: 'underline' }}>Termos de Uso</a>
          <a href={sit.urlPrivacidade} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--nx-accent)', textDecoration: 'underline' }}>Política de Privacidade</a>
        </p>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, marginBottom: 18, cursor: 'pointer' }}>
          <input type="checkbox" checked={marcado} onChange={(e) => setMarcado(e.target.checked)} style={{ marginTop: 3, width: 16, height: 16 }} />
          <span>Li e aceito os Termos de Uso e a Política de Privacidade.</span>
        </label>
        {erro && <p style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{erro}</p>}
        <button type="button" className="admin-primary" disabled={!marcado || enviando} onClick={aceitar}
          style={{ width: '100%', padding: '10px 16px', borderRadius: 10, opacity: !marcado || enviando ? 0.5 : 1 }}>
          {enviando ? 'Registrando...' : 'Aceitar e continuar'}
        </button>
      </div>
    </div>
  );
}
