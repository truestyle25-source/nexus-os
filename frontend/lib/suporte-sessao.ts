// Entrar na conta do cliente como "Suporte NEXUS" (16/12/2026), só com a permissão dele.
// A sessão do NEXUS Admin fica guardada neste navegador e volta com "Voltar ao NEXUS Admin".
import { saveToken } from '@/lib/api';

const CHAVE_ADMIN = 'nexus_sessao_admin';
const CHAVE_MODO = 'nexus_modo_suporte';

export interface ModoSuporte { empresaNome: string; nivel: 'VER' | 'COMPLETO'; expiraEm: string }

export function entrarComoSuporte(r: { token: string; usuario: { empresaId: string } & Record<string, unknown>; empresaNome: string; nivel: 'VER' | 'COMPLETO'; expiraEm: string }) {
  // Guarda a sessão do admin só na primeira entrada (entrar de novo não sobrescreve).
  if (!localStorage.getItem(CHAVE_ADMIN)) {
    localStorage.setItem(CHAVE_ADMIN, JSON.stringify({
      token: localStorage.getItem('nexus_token'),
      companyId: localStorage.getItem('nexus_companyId'),
      user: localStorage.getItem('nexus_user'),
    }));
  }
  saveToken(r.token);
  localStorage.setItem('nexus_companyId', r.usuario.empresaId);
  localStorage.setItem('nexus_user', JSON.stringify(r.usuario));
  localStorage.setItem(CHAVE_MODO, JSON.stringify({ empresaNome: r.empresaNome, nivel: r.nivel, expiraEm: r.expiraEm } satisfies ModoSuporte));
}

export function modoSuporte(): ModoSuporte | null {
  if (typeof window === 'undefined') return null;
  try { return JSON.parse(localStorage.getItem(CHAVE_MODO) ?? 'null'); } catch { return null; }
}

/** Volta para a sessão do NEXUS Admin. false = não havia sessão guardada (precisa entrar de novo). */
export function voltarAoAdmin(): boolean {
  const guardada = localStorage.getItem(CHAVE_ADMIN);
  localStorage.removeItem(CHAVE_MODO);
  localStorage.removeItem(CHAVE_ADMIN);
  try {
    const s = JSON.parse(guardada ?? 'null') as { token: string | null; companyId: string | null; user: string | null } | null;
    if (!s?.token) return false;
    saveToken(s.token);
    if (s.companyId) localStorage.setItem('nexus_companyId', s.companyId);
    if (s.user) localStorage.setItem('nexus_user', s.user);
    return true;
  } catch {
    return false;
  }
}
