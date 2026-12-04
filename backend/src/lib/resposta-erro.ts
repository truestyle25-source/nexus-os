import { Prisma } from '@prisma/client';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from './erros.js';

/**
 * P2 — regra ÚNICA "erro → resposta pública" (Seção 45).
 *
 * Usada pelo tratador global do servidor (server.ts) e pela idempotência das
 * vendas. Antes, a idempotência gravava `e.message` bruto na chave e o reenvio
 * com a mesma chave devolvia a mensagem interna do Prisma (caminho de arquivo,
 * trecho de código), mesmo com a 1ª resposta já limpa pelo tratador global.
 *
 * Ordem (idêntica à do tratador global até o P2):
 *  0. Capacidade esgotada (P2028/P2024) -> 503 com Retry-After (passageiro).
 *  1. Zod -> 400 com os issues.
 *  2. ErroDeNegocio -> o status escolhido pela rota.
 *  3. Prisma conhecido: P2002 -> 409, P2025 -> 404, sem detalhe do banco.
 *  4. Erro com statusCode 4xx (erros do Fastify) -> o próprio status.
 *  5. `new Error('mensagem')` deliberado -> 400 com a mensagem.
 *  6. Qualquer outra coisa -> 500 genérico com a referência da requisição.
 *
 * `tipo`:
 *  - 'cliente'    : recusa definitiva (4xx) — repetir igual dá o mesmo resultado.
 *  - 'sobrecarga' : passageiro — tentar de novo pode dar certo.
 *  - 'interno'    : 5xx — falha do servidor; nunca é desfecho definitivo da operação.
 *  - 'indisponivel': 503 de FuncionalidadeNaoConfigurada — funcionalidade não configurada (PIX, cartão, fiscal,
 *                    IA sem provedor). Não é defeito: vai para o log como aviso (plano 7.1). Para a
 *                    idempotência vale como 'interno' (não é desfecho definitivo da operação).
 */
export interface RespostaDeErro {
  status: number;
  corpo: Record<string, unknown>;
  tipo: 'cliente' | 'sobrecarga' | 'interno' | 'indisponivel';
  headers?: Record<string, string>;
}

export function classificarErro(error: unknown, referencia?: string): RespostaDeErro {
  const e = error as { name?: unknown; message?: unknown; statusCode?: unknown; issues?: unknown } | null | undefined;
  if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2028' || error.code === 'P2024')) {
    return { status: 503, tipo: 'sobrecarga', headers: { 'Retry-After': '2' }, corpo: { error: 'Sistema ocupado no momento. Tente novamente em instantes.', referencia } };
  }
  if (e?.name === 'ZodError') {
    return { status: 400, tipo: 'cliente', corpo: { error: 'Dados inválidos.', detalhes: e.issues } };
  }
  if (error instanceof ErroDeNegocio) {
    return { status: error.status, tipo: error.status < 500 ? 'cliente' : error instanceof FuncionalidadeNaoConfigurada ? 'indisponivel' : 'interno', corpo: { ...(error.extra ?? {}), error: error.message } };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') return { status: 409, tipo: 'cliente', corpo: { error: 'Registro duplicado.' } };
    if (error.code === 'P2025') return { status: 404, tipo: 'cliente', corpo: { error: 'Registro não encontrado.' } };
  }
  if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
    return { status: e.statusCode, tipo: 'cliente', corpo: { error: e.message } };
  }
  if (error instanceof Error && error.constructor === Error) {
    return { status: 400, tipo: 'cliente', corpo: { error: error.message } };
  }
  return { status: 500, tipo: 'interno', corpo: { error: 'Erro interno do servidor.', referencia } };
}
