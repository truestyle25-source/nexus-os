import type { FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, filtroDeFilial, GESTAO_COMPRAS } from '../../lib/escopo-filial.js';

/**
 * Fase 4 (isolamento por filial) — Compras seguem a mesma regra de PDV, vendas e estoque:
 *  - usuário com filial definida (e sem compras:administrar) vê e opera só os pedidos da sua filial;
 *  - quem não tem filial ou tem compras:administrar vê todas.
 * Pedido de outra filial responde como inexistente (404, mesma mensagem de outra empresa),
 * para não revelar que o pedido existe.
 */
export function limiteDeCompras(req: FastifyRequest): Promise<string | null> {
  return filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_COMPRAS);
}

/** Filtro de lista: limitado vê só a sua filial (pedir outra é 403); sem limite, vale a filial pedida. */
export async function filialDaListaDeCompras(req: FastifyRequest, pedida?: string | null): Promise<string | undefined> {
  return filtroDeFilial(await limiteDeCompras(req), pedida);
}

/** Criar/mover pedido para uma filial: limitado só na própria (403). */
export async function exigirFilialDeCompra(req: FastifyRequest, filialId: string | null | undefined): Promise<void> {
  exigirFilialPermitida(await limiteDeCompras(req), filialId);
}

/** Abrir/alterar um pedido pelo id: limitado só os da própria filial (404 para os das outras). */
export async function exigirCompraVisivel(req: FastifyRequest, compraId: string): Promise<void> {
  const limite = await limiteDeCompras(req);
  if (!limite) return;
  const c = await prisma.compra.findFirst({ where: { id: compraId, empresaId: req.user.empresaId }, select: { filialId: true } });
  if (!c || c.filialId !== limite) throw NaoEncontrado('Compra não encontrada nesta empresa.');
}
