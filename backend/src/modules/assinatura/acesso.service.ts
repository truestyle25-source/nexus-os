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
import { prepararNovaLoja, prepararNovoUsuario } from './licenca.service.js';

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
  esquecerPlano(empresaId);
}

async function empresaDoDonoDaPlataforma(empresaId: string): Promise<boolean> {
  const emails = emailsAdminPlataforma();
  if (emails.length === 0) return false;
  const n = await prisma.usuario.count({ where: { empresaId, email: { in: emails }, status: 'ATIVO' } });
  return n > 0;
}

/** D7/D8 (SIM-C) — plano e ramo da empresa (cache curto), para módulos e limites no servidor. */
export interface PlanoEmpresa { plano: string | null; ramo: string | null; ramosExtras: string[]; adicionais: string[] }
const cachePlano = new Map<string, { ate: number } & PlanoEmpresa>();
export async function planoDaEmpresa(empresaId: string, agora = Date.now()): Promise<PlanoEmpresa> {
  const c = cachePlano.get(empresaId);
  if (c && c.ate > agora) return c;
  const r = await comoSistema('assinatura:plano', async () => {
    const [a, e] = await Promise.all([
      prisma.assinatura.findUnique({ where: { empresaId }, select: { plano: true, ramosExtras: true, adicionais: true } }),
      prisma.empresa.findUnique({ where: { id: empresaId }, select: { ramo: true } }),
    ]);
    return { plano: a?.plano ?? null, ramo: e?.ramo ?? null, ramosExtras: a?.ramosExtras ?? [], adicionais: a?.adicionais ?? [] };
  });
  cachePlano.set(empresaId, { ate: agora + CACHE_MS, ...r });
  return r;
}
export function esquecerPlano(empresaId?: string) {
  if (empresaId) cachePlano.delete(empresaId);
  else cachePlano.clear();
}

export async function acessoDaEmpresa(empresaId: string, agora = new Date()): Promise<Acesso> {
  const c = cache.get(empresaId);
  if (c && c.ate > agora.getTime()) return c.acesso;
  const acesso = await comoSistema('assinatura:acesso', async () => {
    const a = await prisma.assinatura.findUnique({ where: { empresaId }, select: { status: true, trialFim: true, atrasadaDesde: true, isenta: true, bloqueioManual: true, bloqueioMensagem: true, canceladaEm: true } });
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

/**
 * D8 (SIM-C), revisto em 04/12 — limite e cobrança ao crescer. Loja: recusa acima do máximo do
 * plano e pede confirmação quando passa das incluídas (409 CONFIRMAR_VALOR_EXTRA). Usuário:
 * acima do limite pede confirmação de R$ x por usuário a mais. Devolve o que fazer depois de
 * gravar (atualizar a mensalidade). `confirmado` vem do cabeçalho x-confirmar-valor-extra.
 */
export async function exigirLimiteDoPlano(empresaId: string, tipo: 'filiais' | 'usuarios', confirmado = false): Promise<() => Promise<void>> {
  return tipo === 'filiais' ? prepararNovaLoja(empresaId, confirmado) : prepararNovoUsuario(empresaId, confirmado);
}

/** 16/12/2026 — e-mails da equipe de suporte (só Chamados e Acesso às contas no NEXUS Admin). */
export function emailsEquipeSuporte(env: NodeJS.ProcessEnv = process.env): string[] {
  return String(env.PLATAFORMA_SUPORTE_EMAILS ?? '')
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));
}

/**
 * Papel no NEXUS Admin: dono (tudo) ou equipe de suporte (chamados e acesso às contas).
 * Mesmas travas do dono: e-mail conferido NO BANCO e login em duas etapas em produção.
 */
export async function papelNaPlataforma(usuarioId: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; admin: boolean; suporte: boolean; motivo?: string }> {
  const admins = emailsAdminPlataforma(env);
  const equipe = emailsEquipeSuporte(env);
  if (admins.length === 0 && equipe.length === 0) return { ok: false, admin: false, suporte: false, motivo: 'Painel da plataforma desligado (PLATAFORMA_ADMIN_EMAILS vazio).' };
  const u = await comoSistema('plataforma:quem', () => prisma.usuario.findUnique({ where: { id: usuarioId }, select: { email: true, status: true, doisFatoresAtivoEm: true } }));
  const email = u?.email.toLowerCase() ?? '';
  const admin = admins.includes(email);
  const suporte = admin || equipe.includes(email);
  if (!u || u.status !== 'ATIVO' || !suporte) return { ok: false, admin: false, suporte: false, motivo: 'Acesso restrito à equipe da plataforma.' };
  if (env.NODE_ENV === 'production' && env.PLATAFORMA_EXIGIR_2FA !== '0' && !u.doisFatoresAtivoEm) {
    return { ok: false, admin: false, suporte: false, motivo: 'Ligue o login em duas etapas (Minha conta) para abrir o painel da plataforma.' };
  }
  return { ok: true, admin, suporte };
}
