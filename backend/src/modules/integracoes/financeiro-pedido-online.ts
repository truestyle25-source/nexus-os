/**
 * Pedido de loja online (Mercado Livre, WooCommerce, Shopify, Nuvemshop) no Financeiro.
 *
 * O pedido pago gera a mesma receita que a venda do caixa: categoria "vendas", paga, ligada à venda.
 * Regras:
 *  - só com pagamento confirmado pela loja (venda FINALIZADA). Pedido aguardando pagamento não lança
 *    nada; lança quando a loja confirmar;
 *  - só pedido feito depois de ligar a integração, a mesma regra da baixa de estoque: o histórico
 *    importado não vira dinheiro novo;
 *  - no máximo um lançamento por venda, e o cancelamento pela loja cancela o lançamento;
 *  - o valor é o total do pedido. Tarifas e repasse da plataforma não vêm no pedido importado.
 * Chamar dentro da transação que grava a venda, com a linha dela criada ou travada.
 */
import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export async function lancarPedidoOnline(tx: Tx, p: { empresaId: string; canal: string; pedidoId: string; venda: { id: string; filialId: string; total: unknown; createdAt: Date } }): Promise<void> {
  const valor = Number(p.venda.total);
  if (!(valor > 0)) return;
  const ja = await tx.financeiro.findFirst({ where: { empresaId: p.empresaId, vendaId: p.venda.id, tipo: 'RECEITA' }, select: { id: true } });
  if (ja) return;
  await tx.financeiro.create({
    data: {
      empresaId: p.empresaId, filialId: p.venda.filialId, tipo: 'RECEITA', categoria: 'vendas',
      descricao: `Venda ${p.venda.id} - pedido ${p.canal} ${p.pedidoId}`.slice(0, 255),
      valor, status: 'PAGO', vendaId: p.venda.id, origem: 'INTEGRACAO',
      // Receita na data da venda (a base do DRE); dinheiro na hora em que o pagamento foi confirmado aqui.
      createdAt: p.venda.createdAt, pagoEm: new Date(),
    },
  });
}

/** A loja cancelou o pedido: o que ele lançou no Financeiro deixa de valer. */
export async function cancelarLancamentosDoPedido(tx: Tx, empresaId: string, vendaId: string): Promise<void> {
  await tx.financeiro.updateMany({ where: { empresaId, vendaId, status: { not: 'CANCELADO' } }, data: { status: 'CANCELADO' } });
}
