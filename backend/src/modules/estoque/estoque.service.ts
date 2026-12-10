import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { TipoMovEstoque, Origem } from '@prisma/client';
import { ErroDeNegocio, NaoEncontrado, Conflito } from '../../lib/erros.js';

type Tx = Prisma.TransactionClient;

export const ENTRADAS: TipoMovEstoque[] = ['ENTRADA', 'COMPRA', 'DEVOLUCAO', 'PRODUCAO'];
export const SAIDAS: TipoMovEstoque[] = ['SAIDA', 'VENDA', 'PERDA', 'AVARIA', 'CONSUMO_INSUMO', 'DESCARTE'];

/**
 * Garante que todo Produto ativo tenha uma linha de Estoque (quantidade 0)
 * em toda Filial da empresa, e vice-versa. Isso existe para que "produtos
 * sem estoque" (Seção 7/9) enxergue produtos/filiais recém-criados que
 * nunca tiveram uma movimentação — sem isso, eles simplesmente não
 * apareceriam em nenhum indicador porque não existiria linha de Estoque.
 *
 * Chame criarEstoqueParaProduto ao criar um Produto; criarEstoqueParaFilial
 * ao criar uma Filial. skipDuplicates protege contra corrida entre as duas.
 */
export async function criarEstoqueParaProduto(tx: Tx, empresaId: string, produtoId: string): Promise<void> {
  const filiais = await tx.filial.findMany({ where: { empresaId, status: 'ATIVO' }, select: { id: true } });
  if (filiais.length === 0) return;
  await tx.estoque.createMany({
    data: filiais.map((f: { id: string }) => ({ empresaId, filialId: f.id, produtoId, quantidade: 0, valorTotal: 0 })),
    skipDuplicates: true,
  });
}

export async function criarEstoqueParaFilial(tx: Tx, empresaId: string, filialId: string): Promise<void> {
  const produtos = await tx.produto.findMany({ where: { empresaId, status: 'ATIVO' }, select: { id: true } });
  if (produtos.length === 0) return;
  await tx.estoque.createMany({
    data: produtos.map((p: { id: string }) => ({ empresaId, filialId, produtoId: p.id, quantidade: 0, valorTotal: 0 })),
    skipDuplicates: true,
  });
}

export interface MovimentoInput {
  empresaId: string;
  filialId: string;
  produtoId: string;
  usuarioId?: string;
  tipo: TipoMovEstoque;
  quantidade: number; // quantidade positiva, com até 3 casas na unidade de estoque
  motivo?: string;
  documento?: string;
  origem: Origem;
  /** Custo unitário aplicado (padrão: custo atual do produto). Registrado na movimentação. */
  custoUnitario?: number;
  /** Baixa de componente pela venda de um KIT: o kit vendido (origem da movimentação). */
  kitProdutoId?: string | null;
  /** Entrada gerada por recebimento de compra (rastreio pedido → recebimento → movimentação). */
  recebimentoId?: string | null;
  /**
   * Desempenho (venda do PDV): o cadastro do produto já lido NESTA mesma
   * transação, para não ler de novo. Só é usado se for do mesmo produto e
   * da mesma empresa; senão, a leitura acontece normalmente.
   */
  produtoJaLido?: { id: string; empresaId: string; nome: string; custo: Prisma.Decimal; permiteEstoqueNegativo: boolean; estoqueMinimo: Prisma.Decimal };
  /** A filial já foi conferida (mesma empresa) nesta transação. */
  filialJaConferida?: boolean;
}

/**
 * P1 (deadlock no PDV) — trava as linhas de Estoque que a operação vai tocar,
 * TODAS de uma vez e SEMPRE na mesma ordem (filialId, produtoId).
 *
 * Antes, cada linha era travada no meio da transação, na ordem dos itens do
 * carrinho/compra. Duas vendas da mesma filial com os mesmos produtos em ordem
 * diferente travavam X e Y em ordens opostas e o PostgreSQL abortava uma delas
 * (40P01). Com a ordem fixa não há ciclo: quem chega depois só espera.
 *
 * Chamar no início da transação, antes de qualquer UPDATE em Estoque. Linhas
 * que ainda não existem não são criadas aqui. Devolve a quantidade lida já sob
 * trava, chaveada por `${filialId}:${produtoId}`.
 */
export async function travarEstoquesEmOrdem(tx: Tx, pares: Array<{ filialId: string; produtoId: string }>): Promise<Map<string, number>> {
  const unicos = [...new Map(pares.map((p) => [`${p.filialId}:${p.produtoId}`, p])).values()];
  if (!unicos.length) return new Map();
  const linhas = await tx.$queryRaw<Array<{ filialId: string; produtoId: string; quantidade: Prisma.Decimal }>>`
    SELECT "filialId", "produtoId", "quantidade" FROM "Estoque"
    WHERE ("filialId", "produtoId") IN (${Prisma.join(unicos.map((p) => Prisma.sql`(${p.filialId}, ${p.produtoId})`))})
    ORDER BY "filialId", "produtoId"
    FOR UPDATE
  `;
  return new Map(linhas.map((l) => [`${l.filialId}:${l.produtoId}`, Number(l.quantidade)]));
}

/**
 * Movimentação de estoque com concorrência segura: o decremento usa
 * updateMany com a condição de quantidade atual na cláusula WHERE, então
 * duas requisições simultâneas não conseguem levar o estoque a negativo
 * (a segunda simplesmente não casa nenhuma linha e recebe Conflito).
 * TRANSFERENCIA não é aceita aqui — use transferirEstoque.
 */
export async function aplicarMovimento(tx: Tx, input: MovimentoInput) {
  if (input.tipo === 'TRANSFERENCIA') {
    throw new ErroDeNegocio('Use /estoque/transferir para movimentações do tipo TRANSFERENCIA.', 400);
  }
  const reaproveita = input.produtoJaLido && input.produtoJaLido.id === input.produtoId && input.produtoJaLido.empresaId === input.empresaId;
  const produto = reaproveita ? input.produtoJaLido! : await tx.produto.findFirst({ where: { id: input.produtoId, empresaId: input.empresaId } });
  if (!produto) throw NaoEncontrado('Produto não encontrado nesta empresa.');
  if (!input.filialJaConferida) {
    const filial = await tx.filial.findFirst({ where: { id: input.filialId, empresaId: input.empresaId }, select: { id: true } });
    if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
  }

  // Leitura SOB TRAVA: saldoAnterior/saldoPosterior e valorTotal saem do saldo
  // real. Antes era uma leitura sem trava, e uma venda concorrente gravava a
  // cadeia de saldos errada (P1). Se a linha já foi travada por
  // travarEstoquesEmOrdem, este FOR UPDATE não espera nada.
  const [atual] = await tx.$queryRaw<Array<{ id: string; quantidade: Prisma.Decimal }>>`
    SELECT "id", "quantidade" FROM "Estoque"
    WHERE "filialId" = ${input.filialId} AND "produtoId" = ${input.produtoId}
    FOR UPDATE
  `;
  const qtdAtual = Number(atual?.quantidade ?? 0);

  let estoqueId: string;
  let novaQtd: number;
  let delta: number;

  if (ENTRADAS.includes(input.tipo)) {
    delta = input.quantidade;
    novaQtd = qtdAtual + input.quantidade;
    if (atual) {
      await tx.estoque.update({ where: { id: atual.id }, data: { quantidade: { increment: input.quantidade } } });
      estoqueId = atual.id;
    } else {
      const criado = await tx.estoque.create({
        data: { empresaId: input.empresaId, filialId: input.filialId, produtoId: input.produtoId, quantidade: novaQtd, valorTotal: 0 },
      });
      estoqueId = criado.id;
    }
  } else if (SAIDAS.includes(input.tipo)) {
    delta = -input.quantidade;
    novaQtd = qtdAtual - input.quantidade;
    // Estoque negativo só quando o cadastro do produto permite (Produto.permiteEstoqueNegativo).
    const permiteNegativo = produto.permiteEstoqueNegativo === true;
    if (novaQtd < 0 && !permiteNegativo) throw new ErroDeNegocio(`Estoque insuficiente para ${produto.nome}: tem ${qtdAtual}, precisa ${input.quantidade}.`, 400);
    if (!atual) {
      // Só chega aqui com estoque negativo permitido e sem linha de estoque na filial.
      const criado = await tx.estoque.create({ data: { empresaId: input.empresaId, filialId: input.filialId, produtoId: input.produtoId, quantidade: novaQtd, valorTotal: 0 } });
      estoqueId = criado.id;
    } else {
      const updated = await tx.estoque.updateMany({
        where: { filialId: input.filialId, produtoId: input.produtoId, ...(permiteNegativo ? { quantidade: qtdAtual } : { quantidade: { gte: input.quantidade } }) },
        data: { quantidade: { decrement: input.quantidade } },
      });
      if (updated.count !== 1) throw Conflito('Estoque foi alterado por outra operação. Tente novamente.');
      estoqueId = atual.id;
    }
  } else if (input.tipo === 'AJUSTE' || input.tipo === 'INVENTARIO') {
    // Nestes dois, "quantidade" é a contagem final, não um delta.
    novaQtd = input.quantidade;
    delta = novaQtd - qtdAtual;
    if (atual) {
      const updated = await tx.estoque.updateMany({ where: { id: atual.id, quantidade: qtdAtual }, data: { quantidade: novaQtd } });
      if (updated.count !== 1) throw Conflito('Estoque foi alterado por outra operação. Tente novamente.');
      estoqueId = atual.id;
    } else {
      if (novaQtd < 0) throw new ErroDeNegocio('Quantidade de ajuste/inventário não pode ser negativa.', 400);
      const criado = await tx.estoque.create({
        data: { empresaId: input.empresaId, filialId: input.filialId, produtoId: input.produtoId, quantidade: novaQtd, valorTotal: 0 },
      });
      estoqueId = criado.id;
    }
  } else {
    throw new ErroDeNegocio(`Tipo de movimentação não suportado: ${input.tipo}.`, 400);
  }

  const estoque = await tx.estoque.update({ where: { id: estoqueId }, data: { valorTotal: Math.max(0, novaQtd) * Number(produto.custo) } });
  const movimentacao = await tx.estoqueMovimentacao.create({
    data: {
      empresaId: input.empresaId,
      filialId: input.filialId,
      produtoId: input.produtoId,
      usuarioId: input.usuarioId,
      quantidade: delta,
      tipo: input.tipo,
      motivo: input.motivo,
      documento: input.documento,
      origem: input.origem,
      // Rastreabilidade: saldo da filial antes e depois e o custo aplicado.
      saldoAnterior: qtdAtual,
      saldoPosterior: novaQtd,
      custoUnitario: input.custoUnitario ?? Number(produto.custo),
      kitProdutoId: input.kitProdutoId ?? null,
      recebimentoId: input.recebimentoId ?? null,
    },
  });

  return { estoque, movimentacao, qtdAnterior: qtdAtual, qtdNova: novaQtd, estoqueMinimo: produto.estoqueMinimo };
}

/**
 * Desempenho (venda do PDV): baixa de estoque de VÁRIAS linhas de uma venda
 * com poucos comandos ao banco, com o MESMO resultado de chamar
 * `aplicarMovimento` (tipo VENDA) linha por linha, na mesma ordem:
 * - relê os saldos sob trava (as linhas já foram travadas em ordem fixa por
 *   `travarEstoquesEmOrdem` no começo da transação; aqui não há espera);
 * - confere linha a linha, na ordem do carrinho, o saldo e a regra de estoque
 *   negativo, com a mesma mensagem de erro;
 * - grava a quantidade e o valor de cada linha de Estoque num único UPDATE,
 *   com a mesma condição de concorrência (saldo suficiente ou saldo igual ao
 *   lido, quando o produto permite negativo);
 * - grava as movimentações num único INSERT, com os mesmos saldos antes/depois
 *   e custo, e horários em sequência para manter a ordem do extrato.
 * Produto sem linha de Estoque na filial vai pelo caminho normal
 * (`aplicarMovimento`), que sabe criar a linha.
 */
export async function baixarVendaEmLote(
  tx: Tx,
  input: {
    empresaId: string;
    filialId: string;
    usuarioId?: string;
    motivo: string;
    documento: string;
    origem: Origem;
    linhas: Array<{
      produto: { id: string; empresaId: string; nome: string; custo: Prisma.Decimal; permiteEstoqueNegativo: boolean; estoqueMinimo: Prisma.Decimal };
      quantidade: number;
    }>;
  },
): Promise<void> {
  if (!input.linhas.length) return;
  const ids = [...new Set(input.linhas.map((l) => l.produto.id))].sort();
  const atuais = await tx.$queryRaw<Array<{ id: string; produtoId: string; quantidade: Prisma.Decimal }>>`
    SELECT "id", "produtoId", "quantidade" FROM "Estoque"
    WHERE "filialId" = ${input.filialId} AND "produtoId" IN (${Prisma.join(ids)})
    ORDER BY "produtoId"
    FOR UPDATE
  `;
  const linhaPorProduto = new Map(atuais.map((a) => [a.produtoId, a]));

  type Estado = { estoqueId: string; lido: number; saldo: number; baixa: Prisma.Decimal; valorTotal: number; permiteNegativo: boolean };
  const estados = new Map<string, Estado>();
  const movimentos: Prisma.EstoqueMovimentacaoCreateManyInput[] = [];
  const inicio = Date.now();
  for (const linha of input.linhas) {
    const atual = linhaPorProduto.get(linha.produto.id);
    if (!atual) {
      // Sem linha de estoque na filial: caminho normal (cria a linha ou recusa).
      await aplicarMovimento(tx, {
        empresaId: input.empresaId, filialId: input.filialId, produtoId: linha.produto.id, usuarioId: input.usuarioId,
        tipo: 'VENDA', quantidade: linha.quantidade, motivo: input.motivo, documento: input.documento, origem: input.origem,
        produtoJaLido: linha.produto, filialJaConferida: true,
      });
      continue;
    }
    const permiteNegativo = linha.produto.permiteEstoqueNegativo === true;
    const estado = estados.get(linha.produto.id) ?? { estoqueId: atual.id, lido: Number(atual.quantidade), saldo: Number(atual.quantidade), baixa: new Prisma.Decimal(0), valorTotal: 0, permiteNegativo };
    const qtdAtual = estado.saldo;
    const novaQtd = qtdAtual - linha.quantidade;
    if (novaQtd < 0 && !permiteNegativo) throw new ErroDeNegocio(`Estoque insuficiente para ${linha.produto.nome}: tem ${qtdAtual}, precisa ${linha.quantidade}.`, 400);
    estado.saldo = novaQtd;
    estado.baixa = estado.baixa.plus(linha.quantidade);
    estado.valorTotal = Math.max(0, novaQtd) * Number(linha.produto.custo);
    estados.set(linha.produto.id, estado);
    movimentos.push({
      empresaId: input.empresaId,
      filialId: input.filialId,
      produtoId: linha.produto.id,
      usuarioId: input.usuarioId,
      quantidade: -linha.quantidade,
      tipo: 'VENDA',
      motivo: input.motivo,
      documento: input.documento,
      origem: input.origem,
      saldoAnterior: qtdAtual,
      saldoPosterior: novaQtd,
      custoUnitario: Number(linha.produto.custo),
      kitProdutoId: null,
      recebimentoId: null,
      createdAt: new Date(inicio + movimentos.length),
    });
  }
  if (!estados.size) return;

  const valores = [...estados.values()].map((e) => Prisma.sql`(${e.estoqueId}, ${e.baixa.toString()}::numeric, ${new Prisma.Decimal(e.valorTotal).toString()}::numeric, ${e.lido.toString()}::numeric, ${e.permiteNegativo})`);
  const alteradas = await tx.$executeRaw`
    UPDATE "Estoque" AS e
       SET "quantidade" = e."quantidade" - v.baixa,
           "valorTotal" = v.valor,
           "updatedAt" = CURRENT_TIMESTAMP
      FROM (VALUES ${Prisma.join(valores)}) AS v(id, baixa, valor, lido, negativo)
     WHERE e."id" = v.id
       AND (CASE WHEN v.negativo THEN e."quantidade" = v.lido ELSE e."quantidade" >= v.baixa END)
  `;
  if (alteradas !== estados.size) throw Conflito('Estoque foi alterado por outra operação. Tente novamente.');
  if (movimentos.length) await tx.estoqueMovimentacao.createMany({ data: movimentos });
}

export interface TransferenciaInput {
  empresaId: string;
  produtoId: string;
  filialOrigemId: string;
  filialDestinoId: string;
  quantidade: number;
  usuarioId?: string;
  motivo?: string;
  origem: Origem;
  /** Autorização (estoque.administrar) para transferir deixando a origem negativa — só vale se o produto permitir. */
  autorizadoNegativo?: boolean;
}

/**
 * Transferência entre filiais (Seção 9), em 2 passos desde a Fase 4 · 7.4:
 * 1. ENVIAR (esta função): a quantidade sai da origem na hora e fica "em trânsito" numa
 *    TransferenciaEstoque ENVIADA. Grava a linha de EstoqueMovimentacao da origem
 *    (delta negativo, filialDestinoId = destino).
 * 2. RECEBER (`receberTransferencia`): alguém da filial de destino confere a quantidade e
 *    só então ela entra no destino, com a linha de movimentação do destino (mesmo `documento`).
 * Ou CANCELAR (`cancelarTransferencia`) enquanto está em trânsito: a quantidade volta para a origem.
 */
export async function transferirEstoque(tx: Tx, input: TransferenciaInput) {
  if (input.filialOrigemId === input.filialDestinoId) {
    throw new ErroDeNegocio('Filial de origem e destino não podem ser a mesma.', 400);
  }
  const produto = await tx.produto.findFirst({ where: { id: input.produtoId, empresaId: input.empresaId } });
  if (!produto) throw NaoEncontrado('Produto não encontrado nesta empresa.');
  const [origem, destino] = await Promise.all([
    tx.filial.findFirst({ where: { id: input.filialOrigemId, empresaId: input.empresaId } }),
    tx.filial.findFirst({ where: { id: input.filialDestinoId, empresaId: input.empresaId } }),
  ]);
  if (!origem || !destino) throw NaoEncontrado('Filial de origem ou destino inválida para esta empresa.');

  // P1 — trava a linha da origem (a do destino só é tocada no recebimento).
  await travarEstoquesEmOrdem(tx, [{ filialId: input.filialOrigemId, produtoId: input.produtoId }]);
  const estoqueOrigem = await tx.estoque.findUnique({ where: { filialId_produtoId: { filialId: input.filialOrigemId, produtoId: input.produtoId } } });
  const qtdOrigemAtual = Number(estoqueOrigem?.quantidade ?? 0);
  const negativoAutorizado = produto.permiteTransferenciaNegativa === true && input.autorizadoNegativo === true;
  if (qtdOrigemAtual < input.quantidade && !negativoAutorizado) {
    throw new ErroDeNegocio(`Estoque insuficiente na filial de origem para ${produto.nome}: tem ${qtdOrigemAtual}, precisa ${input.quantidade}.`, 400);
  }
  if (!estoqueOrigem) {
    await tx.estoque.create({ data: { empresaId: input.empresaId, filialId: input.filialOrigemId, produtoId: input.produtoId, quantidade: 0, valorTotal: 0 } });
  }
  const decremento = await tx.estoque.updateMany({
    where: { filialId: input.filialOrigemId, produtoId: input.produtoId, ...(negativoAutorizado ? { quantidade: qtdOrigemAtual } : { quantidade: { gte: input.quantidade } }) },
    data: { quantidade: { decrement: input.quantidade } },
  });
  if (decremento.count !== 1) throw Conflito('Estoque de origem foi alterado por outra operação. Tente novamente.');

  const estoqueOrigemFinal = await tx.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: input.filialOrigemId, produtoId: input.produtoId } } });
  const custo = Number(produto.custo);
  await tx.estoque.update({ where: { id: estoqueOrigemFinal.id }, data: { valorTotal: Math.max(0, Number(estoqueOrigemFinal.quantidade)) * custo } });

  const documento = `TRANSF-${randomUUID()}`;
  const movOrigem = await tx.estoqueMovimentacao.create({
    data: {
      empresaId: input.empresaId,
      filialId: input.filialOrigemId,
      filialDestinoId: input.filialDestinoId,
      produtoId: input.produtoId,
      usuarioId: input.usuarioId,
      quantidade: -input.quantidade,
      tipo: 'TRANSFERENCIA',
      motivo: input.motivo,
      documento,
      origem: input.origem,
      saldoAnterior: qtdOrigemAtual,
      saldoPosterior: qtdOrigemAtual - input.quantidade,
      custoUnitario: custo,
    },
  });
  const transferencia = await tx.transferenciaEstoque.create({
    data: {
      empresaId: input.empresaId,
      documento,
      produtoId: input.produtoId,
      filialOrigemId: input.filialOrigemId,
      filialDestinoId: input.filialDestinoId,
      quantidade: input.quantidade,
      motivo: input.motivo,
      enviadoPorId: input.usuarioId,
    },
  });

  return {
    documento, transferencia, status: 'ENVIADA' as const, movOrigem, movDestino: null,
    qtdOrigemAntes: qtdOrigemAtual, qtdOrigemDepois: qtdOrigemAtual - input.quantidade,
  };
}

export interface RecebimentoInput {
  empresaId: string;
  transferenciaId: string;
  /** Quantidade conferida na chegada (0 até a enviada). Menor que a enviada = divergência, exige observação. */
  quantidadeRecebida: number;
  observacao?: string;
  usuarioId?: string;
  origem: Origem;
  /** Filial a que o usuário está limitado (null = sem limite). Só quem é do destino recebe. */
  limiteFilial: string | null;
}

/** Fase 4 · 7.4 — passo 2: o destino confere e a quantidade entra no estoque dele. */
export async function receberTransferencia(tx: Tx, input: RecebimentoInput) {
  const t = await tx.transferenciaEstoque.findFirst({ where: { id: input.transferenciaId, empresaId: input.empresaId } });
  if (!t) throw NaoEncontrado('Transferência não encontrada.');
  if (input.limiteFilial && input.limiteFilial !== t.filialDestinoId) {
    throw new ErroDeNegocio('Só quem é da filial de destino pode confirmar o recebimento.', 403);
  }
  if (t.status !== 'ENVIADA') throw Conflito(`Esta transferência já está ${t.status === 'RECEBIDA' ? 'recebida' : 'cancelada'}.`);
  const enviada = Number(t.quantidade);
  const recebida = input.quantidadeRecebida;
  if (recebida < 0 || recebida > enviada) {
    throw new ErroDeNegocio(`A quantidade recebida precisa ficar entre 0 e ${enviada}.`, 400);
  }
  const divergencia = Math.round((enviada - recebida) * 1000) / 1000;
  const observacao = input.observacao?.trim() || undefined;
  if (divergencia > 0 && !observacao) {
    throw new ErroDeNegocio(`Chegaram ${recebida} de ${enviada}. Explique a diferença na observação.`, 400);
  }

  // Reivindica a transferência: duas confirmações ao mesmo tempo → só uma passa.
  const marcada = await tx.transferenciaEstoque.updateMany({
    where: { id: t.id, status: 'ENVIADA' },
    data: { status: 'RECEBIDA', quantidadeRecebida: recebida, recebidoPorId: input.usuarioId, recebidoEm: new Date(), observacao },
  });
  if (marcada.count !== 1) throw Conflito('Esta transferência acabou de ser confirmada ou cancelada por outra pessoa.');

  const produto = await tx.produto.findFirstOrThrow({ where: { id: t.produtoId, empresaId: input.empresaId } });
  const custo = Number(produto.custo);
  await travarEstoquesEmOrdem(tx, [{ filialId: t.filialDestinoId, produtoId: t.produtoId }]);
  const atual = await tx.estoque.findUnique({ where: { filialId_produtoId: { filialId: t.filialDestinoId, produtoId: t.produtoId } } });
  const antes = Number(atual?.quantidade ?? 0);
  const estoqueDestino = atual
    ? await tx.estoque.update({ where: { id: atual.id }, data: { quantidade: { increment: recebida } } })
    : await tx.estoque.create({ data: { empresaId: input.empresaId, filialId: t.filialDestinoId, produtoId: t.produtoId, quantidade: recebida, valorTotal: 0 } });
  await tx.estoque.update({ where: { id: estoqueDestino.id }, data: { valorTotal: Math.max(0, Number(estoqueDestino.quantidade)) * custo } });

  const movDestino = await tx.estoqueMovimentacao.create({
    data: {
      empresaId: input.empresaId,
      filialId: t.filialDestinoId,
      filialDestinoId: t.filialOrigemId,
      produtoId: t.produtoId,
      usuarioId: input.usuarioId,
      quantidade: recebida,
      tipo: 'TRANSFERENCIA',
      motivo: divergencia > 0 ? `Recebido ${recebida} de ${enviada} — ${observacao}` : (t.motivo ?? undefined),
      documento: t.documento,
      origem: input.origem,
      saldoAnterior: antes,
      saldoPosterior: antes + recebida,
      custoUnitario: custo,
    },
  });
  const transferencia = await tx.transferenciaEstoque.findUniqueOrThrow({ where: { id: t.id } });
  return { transferencia, movDestino, divergencia };
}

/** Fase 4 · 7.4 — desfaz um envio ainda em trânsito: a quantidade volta para a origem. */
export async function cancelarTransferencia(tx: Tx, input: {
  empresaId: string; transferenciaId: string; usuarioId?: string; origem: Origem; limiteFilial: string | null; motivo?: string;
}) {
  const t = await tx.transferenciaEstoque.findFirst({ where: { id: input.transferenciaId, empresaId: input.empresaId } });
  if (!t) throw NaoEncontrado('Transferência não encontrada.');
  if (input.limiteFilial && input.limiteFilial !== t.filialOrigemId) {
    throw new ErroDeNegocio('Só quem é da filial de origem pode cancelar o envio.', 403);
  }
  const marcada = await tx.transferenciaEstoque.updateMany({
    where: { id: t.id, status: 'ENVIADA' },
    data: { status: 'CANCELADA', canceladoPorId: input.usuarioId, canceladoEm: new Date(), observacao: input.motivo?.trim() || undefined },
  });
  if (marcada.count !== 1) throw Conflito('Só dá para cancelar uma transferência que ainda está em trânsito.');

  const produto = await tx.produto.findFirstOrThrow({ where: { id: t.produtoId, empresaId: input.empresaId } });
  const custo = Number(produto.custo);
  const qtd = Number(t.quantidade);
  await travarEstoquesEmOrdem(tx, [{ filialId: t.filialOrigemId, produtoId: t.produtoId }]);
  const atual = await tx.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: t.filialOrigemId, produtoId: t.produtoId } } });
  const antes = Number(atual.quantidade);
  const estoque = await tx.estoque.update({ where: { id: atual.id }, data: { quantidade: { increment: qtd } } });
  await tx.estoque.update({ where: { id: estoque.id }, data: { valorTotal: Math.max(0, Number(estoque.quantidade)) * custo } });
  const movimentacao = await tx.estoqueMovimentacao.create({
    data: {
      empresaId: input.empresaId,
      filialId: t.filialOrigemId,
      filialDestinoId: t.filialDestinoId,
      produtoId: t.produtoId,
      usuarioId: input.usuarioId,
      quantidade: qtd,
      tipo: 'TRANSFERENCIA',
      motivo: `Envio cancelado${input.motivo?.trim() ? ` — ${input.motivo.trim()}` : ''}`,
      documento: t.documento,
      origem: input.origem,
      saldoAnterior: antes,
      saldoPosterior: antes + qtd,
      custoUnitario: custo,
    },
  });
  const transferencia = await tx.transferenciaEstoque.findUniqueOrThrow({ where: { id: t.id } });
  return { transferencia, movimentacao };
}
