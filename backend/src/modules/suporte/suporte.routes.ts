/**
 * Etapa F · S7 — suporte dentro do sistema.
 *
 * O cliente abre um chamado (com a tela onde estava) e acompanha a resposta.
 * O dono da plataforma vê os chamados de todas as empresas no painel e responde.
 * Prazo de resposta: problema e fiscal em 8 horas, o resto em 24 horas.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { enviarEmail } from '../../lib/email.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { emailsAdminPlataforma, papelNaPlataforma } from '../assinatura/acesso.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

export const CATEGORIAS_CHAMADO = ['DUVIDA', 'PROBLEMA', 'FISCAL', 'COBRANCA', 'SUGESTAO'] as const;
const HORA = 3_600_000;
export function prazoDoChamado(categoria: string, agora = new Date()): Date {
  return new Date(agora.getTime() + (categoria === 'PROBLEMA' || categoria === 'FISCAL' ? 8 : 24) * HORA);
}
const LIMITE_ABERTOS = 10;

export async function suporteRoutes(app: FastifyInstance) {
  const autenticado = { preHandler: [(app as any).authenticate] };
  const id = z.object({ id: z.string().min(1) });

  app.post('/suporte/chamados', autenticado, async (req: any, reply) => {
    const d = z.object({
      categoria: z.enum(CATEGORIAS_CHAMADO), assunto: z.string().trim().min(3).max(120),
      mensagem: z.string().trim().min(10).max(4000), tela: z.string().max(120).optional().nullable(),
    }).parse(req.body);
    const abertos = await prisma.chamadoSuporte.count({ where: { empresaId: req.user.empresaId, status: 'ABERTO' } });
    if (abertos >= LIMITE_ABERTOS) throw new ErroDeNegocio(`Sua empresa já tem ${abertos} chamados abertos. Aguarde a resposta deles antes de abrir outro.`, 429);
    const c = await prisma.chamadoSuporte.create({
      data: { empresaId: req.user.empresaId, usuarioId: req.user.id, categoria: d.categoria, assunto: d.assunto, mensagem: d.mensagem, tela: d.tela ?? null, prazo: prazoDoChamado(d.categoria) },
    });
    // Aviso ao dono da plataforma em segundo plano: só assunto e empresa, nunca o texto inteiro.
    const destinos = emailsAdminPlataforma();
    if (destinos.length) {
      void prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { nome: true } }).then((e) => Promise.all(destinos.map((para) => enviarEmail({
        para, assunto: `[NEXUS] Novo chamado (${d.categoria}): ${d.assunto}`.slice(0, 180),
        texto: `Empresa: ${e?.nome ?? '-'}\nAssunto: ${d.assunto}\nResponda no painel Plataforma › Chamados.`,
        html: `<p>Empresa: <b>${(e?.nome ?? '-').replace(/</g, '&lt;')}</b></p><p>Assunto: ${d.assunto.replace(/</g, '&lt;')}</p><p>Responda no painel Plataforma › Chamados.</p>`,
      })))).catch(falhaIgnorada('suporte/suporte.routes'));
    }
    return reply.status(201).send(c);
  });

  // Cada pessoa vê os próprios chamados (a mensagem pode ter detalhe que só ela deve ver).
  // naoLidas = mensagens da equipe que a pessoa ainda não abriu (conversa de 16/12/2026).
  app.get('/suporte/chamados', autenticado, async (req: any) => {
    const lista = await prisma.chamadoSuporte.findMany({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 50 });
    const naoLidas = await prisma.mensagemChamado.groupBy({ by: ['chamadoId'], where: { empresaId: req.user.empresaId, chamadoId: { in: lista.map((c) => c.id) }, autor: 'SUPORTE', lidaEm: null }, _count: { _all: true } });
    const mapa = new Map(naoLidas.map((n) => [n.chamadoId, n._count._all]));
    return lista.map((c) => ({ ...c, naoLidas: mapa.get(c.id) ?? 0 }));
  });

  app.post('/suporte/chamados/:id/fechar', autenticado, async (req: any) => {
    const r = await prisma.chamadoSuporte.updateMany({ where: { id: id.parse(req.params).id, empresaId: req.user.empresaId, usuarioId: req.user.id }, data: { status: 'FECHADO' } });
    if (!r.count) throw NaoEncontrado('Chamado não encontrado.');
    return { ok: true };
  });

  // ---- Painel da plataforma (dono e equipe de suporte) ----
  const soAdmin = async (req: any, reply: any) => {
    const r = await papelNaPlataforma(req.user.id);
    if (!r.ok) return reply.status(403).send({ error: r.motivo });
  };
  const admin = { preHandler: [(app as any).authenticate, soAdmin] };

  app.get('/plataforma/chamados', admin, async (req: any) => {
    const q = z.object({ status: z.enum(['ABERTO', 'RESPONDIDO', 'FECHADO', 'TODOS']).default('ABERTO') }).parse(req.query);
    return comoSistema('plataforma:chamados', async () => {
      const chamados = await prisma.chamadoSuporte.findMany({
        where: q.status === 'TODOS' ? {} : { status: q.status }, orderBy: [{ prazo: 'asc' }], take: 200,
        include: { empresa: { select: { nome: true } } },
      });
      const usuarios = new Map((await prisma.usuario.findMany({ where: { id: { in: [...new Set(chamados.map((c) => c.usuarioId))] } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
      const contagem = await prisma.mensagemChamado.groupBy({ by: ['chamadoId', 'autor'], where: { chamadoId: { in: chamados.map((c) => c.id) } }, _count: { _all: true }, _max: { createdAt: true } });
      const naoLidas = await prisma.mensagemChamado.groupBy({ by: ['chamadoId'], where: { chamadoId: { in: chamados.map((c) => c.id) }, autor: 'CLIENTE', lidaEm: null }, _count: { _all: true } });
      const nl = new Map(naoLidas.map((n) => [n.chamadoId, n._count._all]));
      const ultima = new Map<string, Date>();
      const total = new Map<string, number>();
      for (const g of contagem) {
        total.set(g.chamadoId, (total.get(g.chamadoId) ?? 0) + g._count._all);
        const d = g._max.createdAt;
        if (d && (!ultima.get(g.chamadoId) || d > ultima.get(g.chamadoId)!)) ultima.set(g.chamadoId, d);
      }
      const agora = Date.now();
      return chamados.map(({ empresa, ...c }) => ({
        ...c, empresaNome: empresa.nome, usuarioNome: usuarios.get(c.usuarioId) ?? '—', atrasado: c.status === 'ABERTO' && c.prazo.getTime() < agora,
        mensagens: total.get(c.id) ?? 0, naoLidas: nl.get(c.id) ?? 0, ultimaMensagemEm: ultima.get(c.id) ?? c.respondidoEm ?? c.createdAt,
      }));
    });
  });

  app.post('/plataforma/chamados/:id/responder', admin, async (req: any) => {
    const d = z.object({ resposta: z.string().trim().min(3).max(4000), fechar: z.boolean().default(false) }).parse(req.body);
    const cid = id.parse(req.params).id;
    return comoSistema('plataforma:chamado-resposta', async () => {
      const c = await prisma.chamadoSuporte.findUnique({ where: { id: cid } });
      if (!c) throw NaoEncontrado('Chamado não encontrado.');
      await prisma.chamadoSuporte.update({ where: { id: cid }, data: { resposta: d.resposta, respondidoEm: new Date(), status: d.fechar ? 'FECHADO' : 'RESPONDIDO' } });
      await registrarAuditoria({ usuarioId: req.user.id, empresaId: c.empresaId, acao: 'EDITAR', entidade: 'ChamadoSuporte', entidadeId: cid, valorNovo: { status: d.fechar ? 'FECHADO' : 'RESPONDIDO' }, origem: 'MANUAL', ip: req.ip, contexto: 'Resposta do suporte da plataforma' });
      return { ok: true };
    });
  });
}
