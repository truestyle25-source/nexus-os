/**
 * Frete, IPI e ST no custo de entrada — cada empresa escolhe em Configurações › Estoque (a regra
 * depende do regime tributário dela; quem confirma é o contador da loja). Tudo nasce desligado.
 *
 * O IPI e a ST são os de cada produto na nota (XML). O frete é o da nota ou o digitado na compra,
 * dividido entre os itens pelo valor ou pela quantidade. O valor inteiro vai para a compra toda: em
 * entrega parcial, cada unidade leva a sua parte e o que falta chegar leva o resto.
 * A conta a pagar e o preço do fornecedor não mudam: aqui só muda o custo do produto.
 */
import type { Prisma } from '@prisma/client';
import { valoresEfetivos } from '../parametros/parametros.service.js';

export const CHAVE_CUSTO_FRETE = 'estoque.custoComFrete';
export const CHAVE_CUSTO_IPI = 'estoque.custoComIpi';
export const CHAVE_CUSTO_ST = 'estoque.custoComSt';
export const CHAVE_FRETE_POR_QUANTIDADE = 'estoque.freteDivididoPorQuantidade';

export interface ItemDoRateio { id: string; produtoId: string; valor: number; quantidadeBase: number }
export interface Acrescimos { frete: number; ipi: ReadonlyMap<string, number>; st: ReadonlyMap<string, number>; fretePorQuantidade: boolean }

/** Quanto somar ao custo de UMA unidade do estoque, por item da compra. */
export function acrescimoPorUnidade(itens: ItemDoRateio[], a: Acrescimos): Map<string, number> {
  const validos = itens.filter((i) => i.quantidadeBase > 0);
  const soma = (f: (i: ItemDoRateio) => number) => validos.reduce((s, i) => s + f(i), 0);
  // Nota só com brindes (valor zero): sem valor para dividir, vale a quantidade.
  const peso = a.fretePorQuantidade || soma((i) => Math.max(0, i.valor)) <= 0 ? (i: ItemDoRateio) => i.quantidadeBase : (i: ItemDoRateio) => Math.max(0, i.valor);
  const pesoTotal = soma(peso);
  const baseDoProduto = new Map<string, number>();
  for (const i of validos) baseDoProduto.set(i.produtoId, (baseDoProduto.get(i.produtoId) ?? 0) + i.quantidadeBase);
  return new Map(validos.map((i) => {
    const frete = pesoTotal > 0 ? (a.frete * peso(i)) / pesoTotal / i.quantidadeBase : 0;
    const impostos = ((a.ipi.get(i.produtoId) ?? 0) + (a.st.get(i.produtoId) ?? 0)) / baseDoProduto.get(i.produtoId)!;
    return [i.id, frete + impostos];
  }));
}

type NotaGuardada = { pedido?: unknown; totais?: { frete?: number }; itens?: Array<{ produtoId?: string; ipi?: number; st?: number }> };
type ItemDaCompra = { id: string; produtoId: string; quantidade: Prisma.Decimal; valorUnit: Prisma.Decimal; desconto: Prisma.Decimal; fatorAplicado: Prisma.Decimal | null };

/** Lê a escolha da empresa e monta o acréscimo dos itens. Tudo desligado: devolve null e nada é lido. */
export async function acrescimosDoRecebimento(tx: Prisma.TransactionClient, p: {
  empresaId: string; compraId: string; frete: number; itens: ItemDaCompra[]; notaFiscalId?: string | null; recebidos: ReadonlySet<string>;
}): Promise<Map<string, number> | null> {
  const v = await valoresEfetivos(p.empresaId);
  const ligado = (chave: string) => v[chave]?.valor === true;
  const [comFrete, comIpi, comSt] = [ligado(CHAVE_CUSTO_FRETE), ligado(CHAVE_CUSTO_IPI), ligado(CHAVE_CUSTO_ST)];
  if (!comFrete && !comIpi && !comSt) return null;

  const notas = (await tx.compraNotaFiscal.findMany({ where: { empresaId: p.empresaId, compraId: p.compraId }, select: { id: true, dadosFiscais: true, _count: { select: { recebimentos: true } } } }))
    .map((n) => ({ id: n.id, jaEntrou: n._count.recebimentos > 0, dados: (n.dadosFiscais ?? {}) as NotaGuardada }));
  // Nota que entrou dentro de um pedido vale só para os itens que ela trouxe; as outras, para a compra toda.
  const ligadas = notas.filter((n) => n.dados.pedido);
  const desta = ligadas.find((n) => n.id === p.notaFiscalId && !n.jaEntrou);
  const fontes = desta ? [desta] : notas.filter((n) => !n.dados.pedido);
  const freteDe = (l: typeof notas) => l.reduce((s, n) => s + Number(n.dados.totais?.frete ?? 0), 0);
  const frete = desta ? freteDe([desta]) : Math.max(0, p.frete - freteDe(ligadas));
  const porProduto = (campo: 'ipi' | 'st') => {
    const m = new Map<string, number>();
    for (const n of fontes) for (const i of n.dados.itens ?? []) if (i.produtoId) m.set(i.produtoId, (m.get(i.produtoId) ?? 0) + Number(i[campo] ?? 0));
    return m;
  };
  const itens = (desta ? p.itens.filter((i) => p.recebidos.has(i.id)) : p.itens).map((i) => ({
    id: i.id, produtoId: i.produtoId, valor: Number(i.quantidade) * Number(i.valorUnit) - Number(i.desconto),
    quantidadeBase: Number(i.quantidade) * (Number(i.fatorAplicado ?? 0) > 0 ? Number(i.fatorAplicado) : 1),
  }));
  return acrescimoPorUnidade(itens, {
    frete: comFrete ? frete : 0, ipi: comIpi ? porProduto('ipi') : new Map(), st: comSt ? porProduto('st') : new Map(), fretePorQuantidade: ligado(CHAVE_FRETE_POR_QUANTIDADE),
  });
}
