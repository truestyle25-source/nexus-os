import { Prisma } from '@prisma/client';
import type { StatusIdempotencia } from '@prisma/client';
import { prisma } from './prisma.js';
import { ErroDeNegocio } from './erros.js';

type Tx = Prisma.TransactionClient;

/**
 * FASE 2 PDV PRO — Idempotência transacional.
 *
 * REGRA: mesma chave = mesma operação. Nunca uma segunda venda.
 *
 * A chave é criada UMA vez no cliente para uma operação e mantida em todos os
 * retries (offline → sync). O banco é a fonte da verdade do "já processei isto?".
 *
 * A unicidade é @@unique([empresaId, key]). Duas requisições simultâneas com a
 * mesma chave disputam o INSERT: a segunda recebe P2002 (unique violation) e,
 * em vez de virar segunda venda, relê a linha existente e devolve o mesmo
 * resultado — é isso que impede o "duplo clique" e o "retry" de duplicar venda.
 */
export type IdemResult =
  | { duplicada: false; id: string; status: 'PROCESSANDO' }
  | { duplicada: true; id: string; status: StatusIdempotencia; responseStatus: number | null; responseBody: unknown };

export class IdempotencyEmUso extends ErroDeNegocio {
  constructor() {
    super('Esta venda já está sendo processada. Aguarde a confirmação antes de tentar novamente.', 409);
  }
}

/**
 * FASE 1 PDV PRO — TTL de PROCESSANDO com reconciliação segura.
 *
 * Sem isto, uma chave ficava em PROCESSANDO para sempre se o processo morresse
 * entre a aquisição e a conclusão (crash/OOM entre COMMIT e update da chave).
 * Todo retry devolvia 409 eternamente e a fila offline caía em DIVERGENCIA.
 *
 * Regra: NUNCA apaga a chave nem cria segunda venda. Antes de liberar novo
 * processamento, consulta a venda vinculada pela chave:
 * - venda existe → conclui CONFIRMADA com o desfecho real e devolve duplicada;
 * - sem venda e chave recente → 409 (outro terminal ainda processa);
 * - sem venda e chave velha (> TTL) → permite reprocessar com a MESMA chave.
 */
export const TTL_PROCESSANDO_MS = 15 * 60 * 1000;

export async function reconciliarProcessandoPresa(registro: {
  id: string;
  key: string;
  empresaId: string;
  updatedAt: Date;
  vendaId: string | null;
}): Promise<IdemResult | null> {
  const venda = registro.vendaId
    ? await prisma.venda.findFirst({ where: { id: registro.vendaId, empresaId: registro.empresaId }, select: { id: true } })
    : await prisma.venda.findFirst({ where: { empresaId: registro.empresaId, idempotencyKey: registro.key }, select: { id: true } });
  if (venda) {
    const concluida = await prisma.idempotencyKey.update({
      where: { id: registro.id },
      data: { status: 'CONFIRMADA', vendaId: venda.id, responseStatus: 201 },
    });
    return { duplicada: true, id: concluida.id, status: concluida.status, responseStatus: concluida.responseStatus, responseBody: concluida.responseBody };
  }
  if (Date.now() - registro.updatedAt.getTime() < TTL_PROCESSANDO_MS) return null;
  // TTL expirado sem venda: libera reprocessamento com a MESMA chave.
  // P2 — a retomada é condicional (compara o updatedAt lido): dois reenvios
  // simultâneos da mesma chave não podem retomar os dois; só um vence e o
  // outro recebe "já está sendo processada".
  const retomada = await prisma.idempotencyKey.updateMany({
    where: { id: registro.id, status: 'PROCESSANDO', updatedAt: registro.updatedAt },
    data: { updatedAt: new Date() },
  });
  if (retomada.count !== 1) throw new IdempotencyEmUso();
  return { duplicada: false, id: registro.id, status: 'PROCESSANDO' };
}

/**
 * P2 — chave REJEITADA com status 5xx (ou sem status) não é desfecho definitivo:
 * foi gravada por versões anteriores, que congelavam falhas internas ou
 * passageiras com a mensagem interna do servidor. Ela é tratada como
 * reprocessável e o corpo gravado NUNCA é devolvido.
 */
export function ehRejeicaoNaoDefinitiva(registro: { status: StatusIdempotencia; responseStatus: number | null }): boolean {
  return registro.status === 'REJEITADA' && (registro.responseStatus == null || registro.responseStatus >= 500);
}

async function reabrirRejeicaoNaoDefinitiva(registro: {
  id: string; key: string; empresaId: string; updatedAt: Date; vendaId: string | null;
}): Promise<IdemResult> {
  const venda = registro.vendaId
    ? await prisma.venda.findFirst({ where: { id: registro.vendaId, empresaId: registro.empresaId }, select: { id: true } })
    : await prisma.venda.findFirst({ where: { empresaId: registro.empresaId, idempotencyKey: registro.key }, select: { id: true } });
  if (venda) {
    const concluida = await prisma.idempotencyKey.update({
      where: { id: registro.id },
      data: { status: 'CONFIRMADA', vendaId: venda.id, responseStatus: 201, responseBody: Prisma.DbNull },
    });
    return { duplicada: true, id: concluida.id, status: concluida.status, responseStatus: concluida.responseStatus, responseBody: null };
  }
  // Condicional: só um reenvio simultâneo reabre a chave.
  const reaberta = await prisma.idempotencyKey.updateMany({
    where: { id: registro.id, status: 'REJEITADA', updatedAt: registro.updatedAt },
    data: { status: 'PROCESSANDO', responseStatus: null, responseBody: Prisma.DbNull, updatedAt: new Date() },
  });
  if (reaberta.count !== 1) throw new IdempotencyEmUso();
  return { duplicada: false, id: registro.id, status: 'PROCESSANDO' };
}

/** Desfecho de uma chave já existente (caminho rápido e corrida do P2002). */
async function resolverExistente(registro: {
  id: string; key: string; empresaId: string; updatedAt: Date; vendaId: string | null;
  status: StatusIdempotencia; responseStatus: number | null; responseBody: unknown;
}): Promise<IdemResult> {
  if (registro.status === 'PROCESSANDO') {
    const reconciliada = await reconciliarProcessandoPresa(registro);
    if (reconciliada) return reconciliada;
    throw new IdempotencyEmUso();
  }
  if (ehRejeicaoNaoDefinitiva(registro)) return reabrirRejeicaoNaoDefinitiva(registro);
  return { duplicada: true, id: registro.id, status: registro.status, responseStatus: registro.responseStatus, responseBody: registro.responseBody };
}

/**
 * Adquire (ou recupera) o registro de idempotência.
 * Deve rodar FORA da transação principal da venda — ele coordena o acesso.
 */
export async function adquirirIdempotencia(input: {
  key: string;
  empresaId: string;
  filialId?: string | null;
  caixaId?: string | null;
  operadorId?: string | null;
}): Promise<IdemResult> {
  if (!input.key || input.key.length < 8) {
    throw new ErroDeNegocio('X-Idempotency-Key ausente ou inválida.', 400);
  }
  // Caminho rápido: relê primeiro para evitar depender do P2002 no caso comum.
  const existente = await prisma.idempotencyKey.findUnique({
    where: { empresaId_key: { empresaId: input.empresaId, key: input.key } },
  });
  if (existente) return resolverExistente(existente);

  try {
    const criada = await prisma.idempotencyKey.create({
      data: {
        key: input.key,
        empresaId: input.empresaId,
        filialId: input.filialId ?? null,
        caixaId: input.caixaId ?? null,
        operadorId: input.operadorId ?? null,
        status: 'PROCESSANDO',
      },
    });
    return { duplicada: false, id: criada.id, status: 'PROCESSANDO' };
  } catch (e: any) {
    // P2002 = unique violation: outra requisição simultânea criou a mesma chave.
    if (e?.code === 'P2002') {
      const atual = await prisma.idempotencyKey.findUnique({
        where: { empresaId_key: { empresaId: input.empresaId, key: input.key } },
      });
      if (!atual) throw e;
      return resolverExistente(atual);
    }
    throw e;
  }
}

/** Grava o desfecho da operação vinculada à chave. */
export async function concluirIdempotencia(
  id: string,
  resultado: { status: StatusIdempotencia; vendaId?: string | null; responseStatus: number; responseBody: unknown },
): Promise<void> {
  await prisma.idempotencyKey.update({
    where: { id },
    data: {
      status: resultado.status,
      vendaId: resultado.vendaId ?? null,
      responseStatus: resultado.responseStatus,
      responseBody: resultado.responseBody as Prisma.InputJsonValue,
    },
  });
}

/**
 * Marca a chave como PROCESSANDO dentro de uma transação (usado quando a
 * aquisição e a confirmação precisam compartilhar o mesmo TX). Mantido simples
 * de propósito: o acquire normal roda fora do TX.
 */
export async function marcarProcessando(tx: Tx, id: string): Promise<void> {
  await tx.idempotencyKey.update({ where: { id }, data: { status: 'PROCESSANDO' } });
}

/**
 * P1/P2 — a venda NÃO foi gravada por falha interna ou passageira (deadlock
 * esgotado, banco sem conexão, erro 5xx). A chave NÃO pode ficar congelada com
 * esse erro: o reenvio com a MESMA chave precisa reprocessar. A chave não é apagada; ela continua
 * PROCESSANDO e é marcada como vencida, então o próximo envio passa pela
 * reconciliação (procura a venda; sem venda, libera o reprocessamento).
 */
export async function liberarIdempotenciaParaReenvio(id: string): Promise<void> {
  await prisma.idempotencyKey.update({ where: { id }, data: { status: 'PROCESSANDO', responseStatus: null, responseBody: Prisma.DbNull, updatedAt: new Date(0) } });
}

/**
 * P2 — lançado dentro da transação da venda quando a chave já não está mais
 * PROCESSANDO no momento de confirmar (outro processamento da MESMA chave
 * confirmou antes). A transação é desfeita e a rota devolve o desfecho já
 * gravado: nunca uma segunda venda.
 */
export class IdempotenciaJaConcluida extends Error {
  constructor() {
    super('A chave de idempotência já foi concluída por outro processamento.');
    this.name = 'IdempotenciaJaConcluida';
  }
}
