/**
 * Fase 4 · plano 2 — rotas do cartão no PDV (maquininha Mercado Pago Point).
 * Mesmo modelo do PIX: o caixa pede, a maquininha cobra, o servidor confere no Mercado Pago.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { filialDoUsuario, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { prisma } from '../../lib/prisma.js';
import { cancelarCartaoPdv, cartaoDisponivel, cobrarCartaoPdv, consultarCartaoPdv } from './pagamento-cartao.js';
import { falhaIgnorada } from '../../lib/logger.js';

const Id = z.object({ id: z.string().regex(/^[a-z0-9]{20,40}$/) });

export async function cartaoRoutes(app: FastifyInstance): Promise<void> {
  const auth = (app as any).authenticate;

  app.get('/api/v1/pdv/cartao/disponivel', { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: FastifyRequest) => {
    return { disponivel: await cartaoDisponivel((req as any).user.empresaId) };
  });

  app.post('/api/v1/pdv/cartao/cobrar', { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const corpo = z.object({
      amount: z.number().positive().max(1_000_000),
      tipo: z.enum(['CREDITO', 'DEBITO']),
      parcelas: z.number().int().min(1).max(12).optional(),
      filialId: z.string().max(40).optional(),
    }).parse(req.body ?? {});
    const limite = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
    const usuario = await prisma.usuario.findFirst({ where: { id: user.id, empresaId: user.empresaId }, select: { filialId: true } });
    const r = await cobrarCartaoPdv({
      empresaId: user.empresaId, usuarioId: user.id, filialId: limite ?? corpo.filialId ?? usuario?.filialId ?? null,
      valor: corpo.amount, tipo: corpo.tipo, parcelas: corpo.parcelas ?? 1,
    });
    await registrarAuditoria({
      usuarioId: user.id, empresaId: user.empresaId, acao: 'CRIAR', entidade: 'CartaoCobranca', entidadeId: r.id,
      valorNovo: { valor: r.valor, tipo: r.tipo, parcelas: r.parcelas } as never, origem: 'MANUAL', ip: (req as any).ip,
    }).catch(falhaIgnorada('payments/cartao.routes'));
    return r;
  });

  app.post('/api/v1/pdv/cartao/:id/status', { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = Id.parse(req.params);
    return consultarCartaoPdv(user.empresaId, id, await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS));
  });

  app.post('/api/v1/pdv/cartao/:id/cancelar', { preHandler: [auth, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const { id } = Id.parse(req.params);
    return cancelarCartaoPdv(user.empresaId, id, await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS));
  });
}
