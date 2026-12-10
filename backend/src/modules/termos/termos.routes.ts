/**
 * 10/12/2026 — Aceite dos Termos de Uso e da Política de Privacidade do NEXUS OS.
 *
 * Termos, item 3: "A aceitação eletrônica deverá ser registrada com identificação da versão
 * dos documentos, data e horário." Cada aceite vira uma linha em AceiteTermosNexus (quem,
 * qual versão, quando, IP e navegador). A aplicação nunca altera nem apaga essas linhas.
 *
 * - No cadastro da empresa: a caixa "Li e aceito" grava o aceite junto com a empresa.
 * - Empresas que já existiam, ou quando a versão muda: o gestor vê um aviso no sistema
 *   e aceita por POST /termos/aceitar.
 *
 * Para publicar uma versão nova dos documentos, troque as datas abaixo (e as páginas do site).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { ErroDeNegocio } from '../../lib/erros.js';

export const VERSAO_TERMOS = '2026-12-10';
export const VERSAO_PRIVACIDADE = '2026-12-10';
export const URL_TERMOS = 'https://www.nexusos.app.br/termos';
export const URL_PRIVACIDADE = 'https://www.nexusos.app.br/privacidade';
/** Política de Reembolso do plano anual (na Política de Cancelamento). Aceite no checkout do anual. */
export const VERSAO_REEMBOLSO_ANUAL = 'reembolso-anual-2026-12-10';
export const URL_CANCELAMENTO = 'https://www.nexusos.app.br/cancelamento';

/** Quem pode aceitar em nome da empresa (Termos, item 3, III: representar a empresa). */
export const CARGOS_QUE_ACEITAM = /^(GESTOR|ADMIN|ADMINISTRADOR|DONO|PROPRIETARIO)$/i;

type Cliente = Prisma.TransactionClient | typeof prisma;

export async function registrarAceite(
  db: Cliente,
  d: { empresaId: string; usuarioId: string | null; usuarioNome: string; usuarioEmail: string; canal: 'CADASTRO' | 'SISTEMA' | 'PLANO_ANUAL'; ip?: string | null; userAgent?: string | null; versaoTermos?: string },
) {
  return db.aceiteTermosNexus.create({
    data: {
      empresaId: d.empresaId,
      usuarioId: d.usuarioId,
      usuarioNome: d.usuarioNome.slice(0, 200),
      usuarioEmail: d.usuarioEmail.slice(0, 200),
      versaoTermos: d.versaoTermos ?? VERSAO_TERMOS,
      versaoPrivacidade: VERSAO_PRIVACIDADE,
      canal: d.canal,
      ip: d.ip?.slice(0, 100) ?? null,
      userAgent: d.userAgent?.slice(0, 300) ?? null,
    },
  });
}

/** Último aceite da versão atual (ou null se a empresa ainda não aceitou esta versão). */
export async function aceiteAtual(empresaId: string) {
  return prisma.aceiteTermosNexus.findFirst({
    where: { empresaId, versaoTermos: VERSAO_TERMOS, versaoPrivacidade: VERSAO_PRIVACIDADE },
    orderBy: { aceitoEm: 'desc' },
    select: { aceitoEm: true, usuarioNome: true, canal: true },
  });
}

export async function termosRoutes(app: FastifyInstance): Promise<void> {
  // Público: versões e links vigentes (o cadastro mostra os links).
  app.get('/termos/versao', async () => ({ versaoTermos: VERSAO_TERMOS, versaoPrivacidade: VERSAO_PRIVACIDADE, urlTermos: URL_TERMOS, urlPrivacidade: URL_PRIVACIDADE }));

  app.get('/termos/situacao', { preHandler: [(app as any).authenticate] }, async (req: FastifyRequest) => {
    const u = (req as any).usuarioValidado as { empresaId: string; cargo: string | null };
    const aceite = await aceiteAtual(u.empresaId);
    return {
      versaoTermos: VERSAO_TERMOS,
      versaoPrivacidade: VERSAO_PRIVACIDADE,
      urlTermos: URL_TERMOS,
      urlPrivacidade: URL_PRIVACIDADE,
      aceito: !!aceite,
      aceitoEm: aceite?.aceitoEm ?? null,
      aceitoPor: aceite?.usuarioNome ?? null,
      podeAceitar: CARGOS_QUE_ACEITAM.test((u.cargo ?? '').trim()),
    };
  });

  app.post('/termos/aceitar', { preHandler: [(app as any).authenticate] }, async (req: FastifyRequest) => {
    const v = (req as any).usuarioValidado as { id: string; empresaId: string; cargo: string | null };
    if (!CARGOS_QUE_ACEITAM.test((v.cargo ?? '').trim())) {
      throw new ErroDeNegocio('Só o gestor da empresa pode aceitar os termos em nome dela.', 403);
    }
    const usuario = await prisma.usuario.findFirst({ where: { id: v.id, empresaId: v.empresaId }, select: { nome: true, email: true } });
    if (!usuario) throw new ErroDeNegocio('Usuário não encontrado.', 404);
    const existente = await aceiteAtual(v.empresaId);
    if (existente) return { aceito: true, aceitoEm: existente.aceitoEm, jaAceito: true };
    const a = await registrarAceite(prisma, {
      empresaId: v.empresaId, usuarioId: v.id, usuarioNome: usuario.nome, usuarioEmail: usuario.email, canal: 'SISTEMA',
      ip: ipDoCliente(req), userAgent: String(req.headers['user-agent'] ?? ''),
    });
    return { aceito: true, aceitoEm: a.aceitoEm, jaAceito: false };
  });
}
