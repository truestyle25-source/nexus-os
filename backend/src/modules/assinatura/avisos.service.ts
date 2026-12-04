/**
 * NEXUS Admin (04/12/2026) — avisos do dono da plataforma para os clientes.
 * Um aviso vale para uma empresa (empresaClienteId) ou para todas (nulo), entre `inicio` e `fim`.
 * A tabela é da plataforma (só sistema); o cliente recebe só título, texto e nível.
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';

const CACHE_MS = 60_000;
let cache: { ate: number; lista: Array<{ id: string; empresaClienteId: string | null; titulo: string; texto: string; nivel: string; fim: Date | null }> } | null = null;

export function esquecerAvisos() { cache = null; }

export async function avisosAtivos(empresaId: string, agora = new Date()) {
  if (!cache || cache.ate < agora.getTime()) {
    const lista = await comoSistema('plataforma:avisos', () => prisma.avisoPlataforma.findMany({
      where: { ativo: true, inicio: { lte: agora }, OR: [{ fim: null }, { fim: { gt: agora } }] },
      orderBy: { inicio: 'desc' }, take: 50,
      select: { id: true, empresaClienteId: true, titulo: true, texto: true, nivel: true, fim: true },
    }));
    cache = { ate: agora.getTime() + CACHE_MS, lista };
  }
  return cache.lista
    .filter((a) => (!a.empresaClienteId || a.empresaClienteId === empresaId) && (!a.fim || a.fim > agora))
    .slice(0, 3)
    .map(({ id, titulo, texto, nivel }) => ({ id, titulo, texto, nivel }));
}
