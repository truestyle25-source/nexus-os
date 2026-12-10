import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { conversa, enviarNoChat, listarConversas } from './chat-fornecedor.service.js';

/** Chat com fornecedor pelo WhatsApp (lista de conversas, conversa e envio). */
export async function chatFornecedorRoutes(app: FastifyInstance) {
  const ver = [app.authenticate, await permissaoMiddleware('fornecedores', 'visualizar')];
  const limiteEnvio = createRateLimiter(60, 60_000, { nome: 'chat-fornecedor', chaveExtra: (req: any) => (req.user?.empresaId ? `e:${req.user.empresaId}` : null) });
  const enviar = [app.authenticate, await permissaoMiddleware('fornecedores', 'editar'), limiteEnvio];

  app.get('/fornecedores/chat/conversas', { preHandler: ver }, async (req: FastifyRequest) => listarConversas(req.user.empresaId));

  app.get('/fornecedores/:id/chat', { preHandler: ver }, async (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    return conversa(req.user.empresaId, id);
  });

  app.post('/fornecedores/:id/chat', { preHandler: enviar }, async (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    const corpo = z.object({ texto: z.string().min(1).max(4096), telefone: z.string().max(30).optional() }).parse(req.body);
    return enviarNoChat(req.user.empresaId, req.user.id, id, corpo);
  });
}
