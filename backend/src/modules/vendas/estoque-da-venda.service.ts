/**
 * Estoque de uma venda: o que ela baixou, o que já voltou e o que ainda pode voltar.
 *
 * A fonte é sempre a movimentação gravada, nunca o item vendido:
 *  - produto sem controle de estoque não teve baixa, então não ganha saldo na volta;
 *  - KIT baixou os componentes, então são eles que voltam (o kit não tem estoque próprio);
 *  - embalagem (caixa, fardo) volta na unidade de estoque em que saiu;
 *  - a volta é na filial que baixou.
 *
 * Venda do PDV grava a baixa com `documento` = id da venda. Pedido de loja online grava com a
 * chave do pedido (`woo:order:…`, `ml:order:…`), que é a `idempotencyKey` da venda.
 */
import { Prisma, type Origem } from '@prisma/client';
import { NaoEncontrado } from '../../lib/erros.js';
import { aplicarMovimento, travarEstoquesEmOrdem } from '../estoque/estoque.service.js';
import { expandirKitParaVenda, produtoEhTipoKit } from '../produtos/kit.service.js';

type Tx = Prisma.TransactionClient;
type VendaDoEstoque = { id: string; empresaId: string; filialId: string; origem: string; idempotencyKey: string | null };

const arred3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

/** Venda criada pela importação de pedidos (WooCommerce, Shopify, Nuvemshop, Mercado Livre). */
export const ehPedidoDeLojaOnline = (v: { origem: string; idempotencyKey: string | null }) => v.origem === 'INTEGRACAO' && /^[a-z]+:order:/.test(v.idempotencyKey ?? '');

export const documentosDaVenda = (v: { id: string; origem: string; idempotencyKey: string | null }): string[] =>
  ehPedidoDeLojaOnline(v) ? [v.id, v.idempotencyKey!] : [v.id];

export interface SaldoDaVenda {
  produtoId: string;
  filialId: string;
  kitProdutoId: string | null;
  documento: string;
  /** Quanto a venda tirou do estoque. */
  baixado: number;
  /** Quanto ainda não voltou. */
  pendente: number;
}

/** Baixas da venda por produto, filial e kit, já descontado o que voltou. */
export async function saldoDeEstoqueDaVenda(tx: Tx, venda: VendaDoEstoque): Promise<SaldoDaVenda[]> {
  const grupos = await tx.estoqueMovimentacao.groupBy({
    by: ['produtoId', 'filialId', 'kitProdutoId', 'documento', 'tipo'],
    where: { empresaId: venda.empresaId, documento: { in: documentosDaVenda(venda) }, tipo: { in: ['VENDA', 'DEVOLUCAO'] } },
    _sum: { quantidade: true },
  });
  const linhas = new Map<string, SaldoDaVenda>();
  for (const g of grupos) {
    const chave = `${g.filialId}|${g.produtoId}|${g.kitProdutoId ?? ''}|${g.documento}`;
    const l = linhas.get(chave) ?? { produtoId: g.produtoId, filialId: g.filialId, kitProdutoId: g.kitProdutoId, documento: g.documento!, baixado: 0, pendente: 0 };
    const q = Math.abs(Number(g._sum.quantidade ?? 0));
    if (g.tipo === 'VENDA') { l.baixado = arred3(l.baixado + q); l.pendente = arred3(l.pendente + q); } else l.pendente = arred3(l.pendente - q);
    linhas.set(chave, l);
  }
  return [...linhas.values()].filter((l) => l.baixado > 0);
}

/** Devolve ao estoque tudo o que a venda ainda não devolveu (cancelamento). */
export async function estornarEstoqueDaVenda(tx: Tx, p: { venda: VendaDoEstoque; usuarioId: string; motivo: string; origem: Origem }): Promise<number> {
  const voltar = (await saldoDeEstoqueDaVenda(tx, p.venda)).filter((l) => l.pendente > 0);
  await travarEstoquesEmOrdem(tx, voltar);
  for (const l of voltar) {
    await aplicarMovimento(tx, {
      empresaId: p.venda.empresaId, filialId: l.filialId, produtoId: l.produtoId, usuarioId: p.usuarioId, tipo: 'DEVOLUCAO', quantidade: l.pendente,
      motivo: l.kitProdutoId ? `${p.motivo} (componente de kit)` : p.motivo, documento: l.documento, origem: p.origem,
      // Componente de kit volta marcado com o kit de origem (rastreio do estorno).
      kitProdutoId: l.kitProdutoId,
    });
  }
  return voltar.length;
}

/**
 * Devolve ao estoque a parte dos itens devolvidos pelo cliente. `vendida` e `jaDevolvida` são as
 * quantidades do item na venda; a baixa volta na mesma proporção, sem sobrar nem faltar no fim
 * (o arredondamento é sobre o acumulado, não sobre cada devolução).
 */
export async function devolverItensAoEstoque(tx: Tx, p: {
  venda: VendaDoEstoque; usuarioId: string; motivo: string;
  itens: Array<{ produtoId: string; quantidade: number; vendida: number; jaDevolvida: number }>;
}): Promise<void> {
  const baixas = await saldoDeEstoqueDaVenda(tx, p.venda);
  const voltas: Array<SaldoDaVenda & { quantidade: number }> = [];
  if (baixas.length) {
    for (const i of p.itens) {
      for (const b of baixas) {
        if (b.kitProdutoId ? b.kitProdutoId !== i.produtoId : b.produtoId !== i.produtoId) continue;
        const ate = arred3((b.baixado * (i.jaDevolvida + i.quantidade)) / i.vendida);
        const antes = arred3((b.baixado * i.jaDevolvida) / i.vendida);
        const quantidade = Math.min(arred3(ate - antes), b.pendente);
        if (quantidade > 0) voltas.push({ ...b, quantidade });
      }
    }
  } else {
    // Venda antiga, sem a baixa gravada: volta o próprio produto, se ele controla estoque.
    const produtos = await tx.produto.findMany({ where: { empresaId: p.venda.empresaId, id: { in: p.itens.map((i) => i.produtoId) }, controlaEstoque: true }, select: { id: true, tipoProdutoId: true } });
    for (const i of p.itens) {
      const produto = produtos.find((x) => x.id === i.produtoId);
      if (!produto || await produtoEhTipoKit(tx, p.venda.empresaId, produto.tipoProdutoId)) continue;
      voltas.push({ produtoId: i.produtoId, filialId: p.venda.filialId, kitProdutoId: null, documento: p.venda.id, baixado: 0, pendente: 0, quantidade: i.quantidade });
    }
  }
  await travarEstoquesEmOrdem(tx, voltas);
  for (const v of voltas) {
    await aplicarMovimento(tx, {
      empresaId: p.venda.empresaId, filialId: v.filialId, produtoId: v.produtoId, usuarioId: p.usuarioId, tipo: 'DEVOLUCAO', quantidade: v.quantidade,
      motivo: (v.kitProdutoId ? `${p.motivo} (componente de kit)` : p.motivo).slice(0, 300), documento: v.documento, origem: 'MANUAL', kitProdutoId: v.kitProdutoId,
    });
  }
}

/** Baixa os itens de um pedido de loja online: KIT baixa os componentes; sem controle de estoque não baixa. */
export async function baixarPedidoOnline(tx: Tx, p: {
  empresaId: string; filialId: string; usuarioId: string; motivo: string; documento: string;
  itens: Array<{ produtoId: string; quantidade: number }>;
}): Promise<void> {
  const produtos = new Map((await tx.produto.findMany({ where: { empresaId: p.empresaId, id: { in: p.itens.map((i) => i.produtoId) } }, select: { id: true, nome: true, controlaEstoque: true, tipoProdutoId: true } })).map((x) => [x.id, x]));
  const baixas: Array<{ produtoId: string; quantidade: number; kitProdutoId: string | null; custoUnitario?: number }> = [];
  for (const i of p.itens) {
    const produto = produtos.get(i.produtoId);
    if (!produto) throw NaoEncontrado('Produto do pedido não encontrado nesta empresa.');
    if (await produtoEhTipoKit(tx, p.empresaId, produto.tipoProdutoId)) {
      const { componentes } = await expandirKitParaVenda(tx, p.empresaId, produto, i.quantidade);
      const controlados = new Set((await tx.produto.findMany({ where: { empresaId: p.empresaId, id: { in: componentes.map((c) => c.produtoId) }, controlaEstoque: true }, select: { id: true } })).map((x) => x.id));
      for (const c of componentes) if (controlados.has(c.produtoId) && c.quantidadeBaixa > 0) baixas.push({ produtoId: c.produtoId, quantidade: c.quantidadeBaixa, kitProdutoId: produto.id, custoUnitario: c.custoUnitario });
    } else if (produto.controlaEstoque) {
      baixas.push({ produtoId: i.produtoId, quantidade: i.quantidade, kitProdutoId: null });
    }
  }
  await travarEstoquesEmOrdem(tx, baixas.map((b) => ({ filialId: p.filialId, produtoId: b.produtoId })));
  for (const b of baixas) {
    await aplicarMovimento(tx, {
      empresaId: p.empresaId, filialId: p.filialId, produtoId: b.produtoId, usuarioId: p.usuarioId, tipo: 'VENDA', quantidade: b.quantidade,
      motivo: p.motivo, documento: p.documento, origem: 'INTEGRACAO', kitProdutoId: b.kitProdutoId, custoUnitario: b.custoUnitario,
    });
  }
}
