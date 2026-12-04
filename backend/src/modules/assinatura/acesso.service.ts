/**
 * Etapa B (SaaS) — quem é dono da plataforma e qual o nível de acesso de cada empresa.
 *
 * O bloqueio por falta de pagamento só vale com ASSINATURA_BLOQUEIO=1 no servidor.
 * Sem essa variável, nada muda para ninguém (é assim que o sistema sobe hoje).
 * A empresa do dono da plataforma (PLATAFORMA_ADMIN_EMAILS) nunca é bloqueada.
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { CATALOGO_PLANOS, ehPlano, limitesDoPlano, nivelDeAcesso, type Acesso } from './planos.js';
import { ErroDeNegocio } from '../../lib/erros.js';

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
const cachePlano = new Map<string, { ate: number; plano: string | null; ramo: string | null }>();
export async function planoDaEmpresa(empresaId: string, agora = Date.now()): Promise<{ plano: string | null; ramo: string | null }> {
  const c = cachePlano.get(empresaId);
  if (c && c.ate > agora) return c;
  const r = await comoSistema('assinatura:plano', async () => {
    const [a, e] = await Promise.all([
      prisma.assinatura.findUnique({ where: { empresaId }, select: { plano: true } }),
      prisma.empresa.findUnique({ where: { id: empresaId }, select: { ramo: true } }),
    ]);
    return { plano: a?.plano ?? null, ramo: e?.ramo ?? null };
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

/**
 * D8 (SIM-C) — limite de lojas e de usuários do plano, conferido ao criar. Conta só os ativos.
 * Recusa com 403 e uma mensagem que leva à tela Assinatura.
 */
export async function exigirLimiteDoPlano(empresaId: string, tipo: 'filiais' | 'usuarios'): Promise<void> {
  const { plano } = await planoDaEmpresa(empresaId);
  const limite = limitesDoPlano(plano)[tipo];
  if (limite == null) return;
  const atual = tipo === 'filiais'
    ? await prisma.filial.count({ where: { empresaId, status: 'ATIVO' } })
    : await prisma.usuario.count({ where: { empresaId, status: 'ATIVO' } });
  if (atual >= limite) {
    const nome = ehPlano(plano) ? CATALOGO_PLANOS[plano].nome : 'atual';
    const coisa = tipo === 'filiais' ? (limite === 1 ? '1 loja' : `${limite} lojas`) : `${limite} usuários ativos`;
    throw new ErroDeNegocio(`O plano ${nome} permite até ${coisa}. Para ${tipo === 'filiais' ? 'abrir outra loja' : 'cadastrar mais pessoas'}, mude de plano na tela Assinatura.`, 403);
  }
}
