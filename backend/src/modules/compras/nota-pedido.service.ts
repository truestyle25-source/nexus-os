/**
 * Fase 3 (IA de compras) — a nota do fornecedor (XML) ligada ao pedido que já foi enviado.
 *
 * Antes, o XML sempre criava uma compra nova e o pedido ficava aberto para sempre. Com o
 * parâmetro `estoque.notaLigadaAoPedido` ligado, a pessoa pode escolher o pedido: a nota é
 * recebida DENTRO dele, com o preço e a quantidade da nota, e o que não veio segue pendente.
 *
 * O pedido costuma estar na unidade do estoque (24 UN) e a nota na embalagem (2 CX × 12), por
 * isso toda comparação é feita na unidade base.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { parametroBooleano } from '../parametros/parametros.service.js';
import { ROTULO_STATUS, numeroExibido } from './compra.service.js';

type Tx = Prisma.TransactionClient;
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const arred3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

export const CHAVE_NOTA_PEDIDO = 'estoque.notaLigadaAoPedido';
export const notaLigadaAoPedido = (empresaId: string) => parametroBooleano(empresaId, CHAVE_NOTA_PEDIDO);

/** Pedidos que ainda esperam mercadoria (rascunho e aguardando aprovação ainda não foram pedidos). */
const EM_ABERTO = ['SOLICITADA', 'APROVADA', 'ENVIADA', 'PEDIDO', 'PARCIAL'] as const;
const statusEmAberto = (exigeAprovacao: boolean) => EM_ABERTO.filter((s) => !exigeAprovacao || s !== 'SOLICITADA');

export type Situacao = 'IGUAL' | 'FALTOU' | 'SOBROU' | 'FORA_DO_PEDIDO' | 'NAO_VEIO';
/** Uma linha (da nota ou do pedido) na unidade base; `valor` = total da linha já com desconto. */
export interface LinhaBase { produtoId: string; quantidade: number; valor: number }
export interface Diferenca {
  produtoId: string; situacao: Situacao; pedido: number; nota: number; diferenca: number;
  precoPedido: number | null; precoNota: number | null; precoMudou: boolean;
}

/** Compara, produto a produto, o que falta chegar do pedido com o que veio na nota. */
export function compararNotaComPedido(pedido: LinhaBase[], nota: LinhaBase[]): Diferenca[] {
  const somar = (linhas: LinhaBase[]) => {
    const m = new Map<string, { quantidade: number; valor: number }>();
    for (const l of linhas) {
      const a = m.get(l.produtoId) ?? { quantidade: 0, valor: 0 };
      m.set(l.produtoId, { quantidade: a.quantidade + l.quantidade, valor: a.valor + l.valor });
    }
    return m;
  };
  const doPedido = somar(pedido.filter((l) => l.quantidade > 0));
  const daNota = somar(nota.filter((l) => l.quantidade > 0));
  return [...new Set([...daNota.keys(), ...doPedido.keys()])].map((produtoId) => {
    const p = doPedido.get(produtoId);
    const n = daNota.get(produtoId);
    const qp = arred3(p?.quantidade ?? 0);
    const qn = arred3(n?.quantidade ?? 0);
    const precoPedido = p ? p.valor / p.quantidade : null;
    const precoNota = n ? n.valor / n.quantidade : null;
    const situacao: Situacao = !p ? 'FORA_DO_PEDIDO' : !n ? 'NAO_VEIO' : qn < qp ? 'FALTOU' : qn > qp ? 'SOBROU' : 'IGUAL';
    return {
      produtoId, situacao, pedido: qp, nota: qn, diferenca: arred3(qn - qp), precoPedido, precoNota,
      // Diferença de centavos na linha inteira é arredondamento da nota, não preço novo.
      precoMudou: precoPedido != null && precoNota != null && Math.abs(precoNota - precoPedido) * qn > 0.02,
    };
  });
}

type ItemDoPedido = { produtoId: string; quantidade: unknown; quantidadeRecebida: unknown; fatorAplicado: unknown; valorUnit: unknown; desconto: unknown };
/** O que ainda falta chegar de um item do pedido, na unidade base. */
export function pendenteNaBase(i: ItemDoPedido): LinhaBase {
  const q = Number(i.quantidade);
  const fator = Number(i.fatorAplicado ?? 0) > 0 ? Number(i.fatorAplicado) : 1;
  const falta = Math.max(0, q - Number(i.quantidadeRecebida));
  const liquido = q > 0 ? (q * Number(i.valorUnit) - Number(i.desconto)) / q : Number(i.valorUnit);
  return { produtoId: i.produtoId, quantidade: falta * fator, valor: falta * liquido };
}

/**
 * Pedidos em aberto do fornecedor da nota, do que mais combina para o que menos combina.
 * O primeiro vem marcado como sugerido quando tem ao menos um produto da nota.
 */
export async function pedidosDaNota(p: { empresaId: string; fornecedorId: string | null; filialId: string; linhas: LinhaBase[]; compraId?: string | null }) {
  if (!p.fornecedorId) return { pedidos: [], comparacao: null };
  const empresa = await prisma.empresa.findUnique({ where: { id: p.empresaId }, select: { comprasExigeAprovacao: true } });
  const compras = await prisma.compra.findMany({
    where: {
      empresaId: p.empresaId, fornecedorId: p.fornecedorId, filialId: p.filialId, origem: { not: 'IMPORTADO' },
      status: { in: statusEmAberto(empresa?.comprasExigeAprovacao ?? false) },
    },
    orderBy: { dataCompra: 'desc' }, take: 50,
    include: { itens: { include: { produto: { select: { nome: true, unidade: true, unidadeBase: { select: { simbolo: true } } } } } } },
  });
  const naNota = new Set(p.linhas.map((l) => l.produtoId));
  const lista = compras
    .map((c) => {
      const pendentes = c.itens.map(pendenteNaBase).filter((l) => l.quantidade > 0);
      const produtos = new Set(pendentes.map((l) => l.produtoId));
      return {
        id: c.id, numero: numeroExibido(c.numero), status: ROTULO_STATUS[c.status] ?? c.status, dataCompra: c.dataCompra,
        itens: produtos.size, emComum: [...produtos].filter((id) => naNota.has(id)).length,
        valorPendente: arred2(pendentes.reduce((s, l) => s + l.valor, 0)),
      };
    })
    .filter((c) => c.itens > 0)
    .sort((a, b) => b.emComum - a.emComum || b.dataCompra.getTime() - a.dataCompra.getTime());
  const pedidos = lista.map((c, i) => ({ ...c, sugerido: i === 0 && c.emComum > 0 }));

  const escolhido = p.compraId ? compras.find((c) => c.id === p.compraId) : undefined;
  if (p.compraId && !escolhido) throw NaoEncontrado('Este pedido não está mais em aberto para esta filial.');
  if (!escolhido) return { pedidos, comparacao: null };
  const nomes = new Map(escolhido.itens.map((i) => [i.produtoId, { nome: i.produto.nome, unidade: i.produto.unidadeBase?.simbolo ?? i.produto.unidade }]));
  const faltam = [...naNota].filter((id) => !nomes.has(id));
  for (const x of faltam.length ? await prisma.produto.findMany({ where: { empresaId: p.empresaId, id: { in: faltam } }, select: { id: true, nome: true, unidade: true, unidadeBase: { select: { simbolo: true } } } }) : []) {
    nomes.set(x.id, { nome: x.nome, unidade: x.unidadeBase?.simbolo ?? x.unidade });
  }
  const comparacao = compararNotaComPedido(escolhido.itens.map(pendenteNaBase), p.linhas)
    .filter((d) => nomes.has(d.produtoId))
    .map((d) => ({ ...d, ...nomes.get(d.produtoId)! }));
  return { pedidos, comparacao };
}

export interface ItemDaNota {
  produtoId: string; quantidade: number; valorUnit: number; unidadeCompra: string; fatorAplicado: number; quantidadeBase: number; desconto: number; observacao: string;
}

/**
 * Põe os itens da nota dentro do pedido (com a compra travada): cada item da nota vira um item
 * do pedido com o preço dela, e a quantidade correspondente sai do que estava pendente. O que
 * faltou continua pendente; o que veio a mais ou fora do pedido entra e fica anotado.
 * Os totais passam a ser: já lançado + esta nota + o que ainda falta chegar.
 */
export async function conciliarComPedido(tx: Tx, p: {
  empresaId: string; compraId: string; filialId: string; fornecedorId: string; usuarioId: string;
  itens: ItemDaNota[]; totalDaNota: number; frete: number; podeAprovar: boolean;
}) {
  await tx.$queryRaw`SELECT "id" FROM "Compra" WHERE "id" = ${p.compraId} AND "empresaId" = ${p.empresaId} FOR UPDATE`;
  const compra = await tx.compra.findFirst({
    where: { id: p.compraId, empresaId: p.empresaId },
    include: {
      empresa: { select: { comprasExigeAprovacao: true } },
      itens: { orderBy: { id: 'asc' }, include: { produto: { select: { nome: true, unidade: true, unidadeBase: { select: { simbolo: true } } } }, _count: { select: { recebimentos: true } } } },
      notasFiscais: { select: { dadosFiscais: true } },
    },
  });
  if (!compra) throw NaoEncontrado('Pedido não encontrado nesta empresa.');
  const exige = compra.empresa.comprasExigeAprovacao;
  if (!(statusEmAberto(exige) as string[]).includes(compra.status)) {
    throw new ErroDeNegocio(`O pedido ${numeroExibido(compra.numero) ?? ''} está "${ROTULO_STATUS[compra.status] ?? compra.status}" e não recebe mais esta nota. Escolha outro pedido ou siga sem pedido.`, 409);
  }
  if (compra.fornecedorId !== p.fornecedorId) throw new ErroDeNegocio('Este pedido é de outro fornecedor.', 422);
  if (compra.filialId !== p.filialId) throw new ErroDeNegocio('Este pedido é de outra filial. Escolha a filial do pedido ou siga sem pedido.', 422);

  const diferencas = compararNotaComPedido(
    compra.itens.map(pendenteNaBase),
    p.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidadeBase, valor: i.quantidade * i.valorUnit - i.desconto })),
  );
  if (!diferencas.some((d) => d.pedido > 0 && d.nota > 0)) throw new ErroDeNegocio('Nenhum produto desta nota está pendente no pedido escolhido. Escolha outro pedido ou siga sem pedido.', 422);
  // A aprovação valeu para o pedido como ele era: passou dele, quem dá entrada precisa poder aprovar.
  const passou = diferencas.some((d) => d.situacao === 'SOBROU' || d.situacao === 'FORA_DO_PEDIDO' || (d.precoMudou && d.precoNota! > d.precoPedido!));
  if (exige && !p.podeAprovar && passou) {
    throw new ErroDeNegocio('A nota passou do pedido aprovado (quantidade, produto ou preço maior). Peça a quem aprova compras para dar esta entrada, ou siga sem pedido para mandar à aprovação.', 409);
  }

  const original = compra.itens.map((i) => ({
    produtoId: i.produtoId, quantidade: Number(i.quantidade), quantidadeRecebida: Number(i.quantidadeRecebida), unidade: i.unidadeCompra,
    fator: Number(i.fatorAplicado ?? 1), valorUnit: Number(i.valorUnit), desconto: Number(i.desconto),
  }));

  // Tira do pendente o que a nota trouxe.
  const trazido = new Map<string, number>();
  for (const i of p.itens) trazido.set(i.produtoId, (trazido.get(i.produtoId) ?? 0) + i.quantidadeBase);
  for (const i of compra.itens) {
    const veio = trazido.get(i.produtoId) ?? 0;
    const falta = pendenteNaBase(i);
    if (veio <= 0 || falta.quantidade <= 0) continue;
    const usado = Math.min(veio, falta.quantidade);
    trazido.set(i.produtoId, arred3(veio - usado));
    const fator = Number(i.fatorAplicado ?? 0) > 0 ? Number(i.fatorAplicado) : 1;
    const recebida = Number(i.quantidadeRecebida);
    const restoBase = arred3(falta.quantidade - usado);
    const resto = arred3(restoBase / fator);
    // Resto que não cabe em 3 casas na embalagem (faltam 7 UN de uma caixa de 12) segue pendente na unidade do estoque.
    const cabe = Math.abs(resto * fator - restoBase) < 0.0005;
    const q = Number(i.quantidade);
    const desconto = (quantidade: number) => (q > 0 ? arred2((Number(i.desconto) * quantidade) / q) : 0);
    const nova = arred3(recebida + (cabe ? resto : 0));
    if (nova > 0 || i._count.recebimentos > 0) {
      await tx.compraItem.update({ where: { id: i.id }, data: { quantidade: nova, quantidadeBase: arred3(nova * fator), desconto: desconto(nova) } });
    } else {
      await tx.compraItem.delete({ where: { id: i.id } });
    }
    if (!cabe) {
      await tx.compraItem.create({
        data: {
          compraId: compra.id, produtoId: i.produtoId, quantidade: restoBase, unidadeCompra: i.produto.unidadeBase?.simbolo ?? i.produto.unidade, fatorAplicado: 1,
          quantidadeBase: restoBase, valorUnit: Number((Number(i.valorUnit) / fator).toFixed(6)), desconto: desconto(restoBase / fator), observacao: i.observacao,
        },
      });
    }
  }
  const criados: Array<{ compraItemId: string; quantidadeRecebida: number }> = [];
  for (const i of p.itens) {
    const c = await tx.compraItem.create({ data: { ...i, compraId: compra.id }, select: { id: true, quantidade: true } });
    criados.push({ compraItemId: c.id, quantidadeRecebida: Number(c.quantidade) });
  }

  const depois = await tx.compraItem.findMany({ where: { compraId: compra.id } });
  const daNota = new Set(criados.map((c) => c.compraItemId));
  const liquido = (i: (typeof depois)[number]) => Number(i.quantidade) * Number(i.valorUnit) - Number(i.desconto);
  const valorProdutos = arred2(depois.reduce((s, i) => s + liquido(i), 0));
  const falta = arred2(depois.filter((i) => !daNota.has(i.id)).reduce((s, i) => s + pendenteNaBase(i).valor, 0));
  const jaLancado = Number((await tx.financeiro.aggregate({ where: { empresaId: p.empresaId, compraId: compra.id, tipo: 'DESPESA' }, _sum: { valor: true } }))._sum.valor ?? 0);
  const valorTotal = arred2(jaLancado + p.totalDaNota + falta);
  // O frete previsto no pedido dá lugar ao das notas, que é o cobrado de verdade.
  const temOutraNota = compra.notasFiscais.some((n) => (n.dadosFiscais as { pedido?: unknown } | null)?.pedido);
  const frete = arred2((temOutraNota ? Number(compra.frete) : 0) + p.frete);
  const ajuste = arred2(valorTotal - valorProdutos - frete);
  await tx.compra.update({
    where: { id: compra.id },
    data: { valorProdutos, valorTotal, frete, outrasDespesas: Math.max(0, ajuste), desconto: Math.max(0, -ajuste), atualizadoPorId: p.usuarioId, atualizadoEm: new Date() },
  });
  return { compra, criados, diferencas, original: { valorTotal: Number(compra.valorTotal), itens: original } };
}

/** Frase curta com o que não bateu, para a nota fiscal da compra. */
export function resumoDasDiferencas(d: Diferenca[]): string | null {
  const n = (f: (x: Diferenca) => boolean) => d.filter(f).length;
  const partes = [
    [n((x) => x.situacao === 'FALTOU' || x.situacao === 'NAO_VEIO'), 'com falta'], [n((x) => x.situacao === 'SOBROU'), 'com sobra'],
    [n((x) => x.situacao === 'FORA_DO_PEDIDO'), 'fora do pedido'], [n((x) => x.precoMudou), 'com preço diferente'],
  ].filter(([q]) => Number(q) > 0).map(([q, t]) => `${q} ${t}`);
  return partes.length ? `Diferenças para o pedido (produtos): ${partes.join(', ')}.` : null;
}
