import { ErroDeNegocio } from './erros.js';

/**
 * P1 (deadlock no PDV) — nova tentativa limitada para falhas de concorrência
 * do PostgreSQL: 40P01 (deadlock detected) e 40001 (serialization failure).
 *
 * Nesses dois casos o PostgreSQL já desfez a transação inteira, então repetir
 * a transação do zero é seguro: nada foi gravado. Só a função passada é
 * repetida; ela precisa conter a transação COMPLETA e nenhum efeito externo.
 */

/** true quando o erro (Prisma ou driver) é deadlock ou falha de serialização. */
export function ehFalhaDeConcorrencia(e: unknown): boolean {
  const erro = e as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  if (!erro) return false;
  // P2034 = "Transaction failed due to a write conflict or a deadlock" (Prisma).
  if (erro.code === 'P2034') return true;
  if (erro.meta?.code === '40P01' || erro.meta?.code === '40001') return true;
  const mensagem = typeof erro.message === 'string' ? erro.message : '';
  return /\b40P01\b|\b40001\b|deadlock detected|could not serialize access/i.test(mensagem);
}

/** As novas tentativas acabaram: resposta 503 com mensagem genérica, sem detalhe interno. */
export class ConcorrenciaEsgotada extends ErroDeNegocio {
  constructor() {
    super('O estoque está sendo atualizado por outra venda neste momento. Tente novamente em instantes.', 503);
    this.name = 'ConcorrenciaEsgotada';
  }
}

export const NOVAS_TENTATIVAS_CONCORRENCIA = 3;

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executa `fn`; em 40P01/40001 tenta de novo até `novasTentativas` vezes, com
 * espera curta e aleatória crescente. Esgotadas, lança ConcorrenciaEsgotada.
 * Qualquer outro erro sobe sem nova tentativa.
 */
export async function comRetryDeConcorrencia<T>(
  fn: (tentativa: number) => Promise<T>,
  opcoes: { novasTentativas?: number; esperaBaseMs?: number; aoRepetir?: (tentativa: number, erro: unknown) => void } = {},
): Promise<T> {
  const novasTentativas = opcoes.novasTentativas ?? NOVAS_TENTATIVAS_CONCORRENCIA;
  const esperaBaseMs = opcoes.esperaBaseMs ?? 25;
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      return await fn(tentativa);
    } catch (e) {
      if (!ehFalhaDeConcorrencia(e)) throw e;
      if (tentativa >= novasTentativas) throw new ConcorrenciaEsgotada();
      opcoes.aoRepetir?.(tentativa + 1, e);
      await esperar(esperaBaseMs * (tentativa + 1) + Math.floor(Math.random() * esperaBaseMs * 2));
    }
  }
}
