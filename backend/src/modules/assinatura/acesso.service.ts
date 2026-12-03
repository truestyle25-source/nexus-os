/**
 * Etapa B (SaaS) — quem é dono da plataforma e qual o nível de acesso de cada empresa.
 *
 * O bloqueio por falta de pagamento só vale com ASSINATURA_BLOQUEIO=1 no servidor.
 * Sem essa variável, nada muda para ninguém (é assim que o sistema sobe hoje).
 * A empresa do dono da plataforma (PLATAFORMA_ADMIN_EMAILS) nunca é bloqueada.
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { nivelDeAcesso, type Acesso } from './planos.js';

export function bloqueioLigado(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ASSINATURA_BLOQUEIO === '1';
}

export function emailsAdminPlataforma(env: NodeJS.ProcessEnv = process.env): string[] {
  return String(env.PLATAFORMA_ADMIN_EMAILS ?? '')
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));
}

/** Cache curto (60 s) para não consultar o banco a cada requisição. */
const CACHE_MS = 60_000;
const cache = new Map<string, { ate: number; acesso: Acesso }>();

export function esquecerAcesso(empresaId?: string) {
  if (empresaId) cache.delete(empresaId);
  else cache.clear();
}

async function empresaDoDonoDaPlataforma(empresaId: string): Promise<boolean> {
  const emails = emailsAdminPlataforma();
  if (emails.length === 0) return false;
  const n = await prisma.usuario.count({ where: { empresaId, email: { in: emails }, status: 'ATIVO' } });
  return n > 0;
}

export async function acessoDaEmpresa(empresaId: string, agora = new Date()): Promise<Acesso> {
  const c = cache.get(empresaId);
  if (c && c.ate > agora.getTime()) return c.acesso;
  const acesso = await comoSistema('assinatura:acesso', async () => {
    const a = await prisma.assinatura.findUnique({ where: { empresaId }, select: { status: true, trialFim: true, atrasadaDesde: true, isenta: true } });
    // Empresa sem registro de assinatura (criada antes do cadastro automático): não bloqueia.
    if (!a) return { nivel: 'LIVRE', motivo: '', diasAtraso: 0, diasRestantesTeste: null } as Acesso;
    const isenta = a.isenta || (await empresaDoDonoDaPlataforma(empresaId));
    return nivelDeAcesso({ ...a, isenta }, agora);
  });
  cache.set(empresaId, { ate: agora.getTime() + CACHE_MS, acesso });
  return acesso;
}

/**
 * O usuário é administrador da plataforma? Confere o e-mail NO BANCO (não no token)
 * e exige o login em duas etapas ligado em produção: este acesso enxerga todos os clientes.
 */
export async function ehAdminPlataforma(usuarioId: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; motivo?: string }> {
  const emails = emailsAdminPlataforma(env);
  if (emails.length === 0) return { ok: false, motivo: 'Painel da plataforma desligado (PLATAFORMA_ADMIN_EMAILS vazio).' };
  const u = await comoSistema('plataforma:quem', () => prisma.usuario.findUnique({ where: { id: usuarioId }, select: { email: true, status: true, doisFatoresAtivoEm: true } }));
  if (!u || u.status !== 'ATIVO' || !emails.includes(u.email.toLowerCase())) return { ok: false, motivo: 'Acesso restrito ao dono da plataforma.' };
  if (env.NODE_ENV === 'production' && env.PLATAFORMA_EXIGIR_2FA !== '0' && !u.doisFatoresAtivoEm) {
    return { ok: false, motivo: 'Ligue o login em duas etapas (Minha conta) para abrir o painel da plataforma.' };
  }
  return { ok: true };
}
