// Pedido automático (plano da IA, Fase 2): a revisão antes de criar os pedidos.
//
// O servidor calcula o que falta e define preços; aqui ficam as mudanças que a pessoa faz na tela
// (quantidade, tirar item, trocar fornecedor), o agrupamento por fornecedor e os textos. Nada é gravado
// até a confirmação.
import { fmtNum, fmtQtd, lerNumero } from './produto-ficha';

export type Caixa = { unidade: string; quantidade: number };
export type ItemSugerido = {
  produtoId: string; nome: string; sku: string | null; unidade: string;
  mediaDia: number; saldo: number; aCaminho: number; diasDeEstoque: number | null; poucosDados: boolean; urgente: boolean;
  emRascunho: number; emPedidos: number; necessario: number; quantidade: number; fornecedorId: string | null;
  /** Fornecedor do cadastro que não pode receber este item (bloqueado, inativo ou suspenso). */
  impedido: string | null;
  caixaPadrao: Caixa | null; custo?: number;
  opcoes: Array<{ fornecedorId: string; minimo: number | null; caixa: Caixa | null; preco?: number }>;
};
export type FornecedorDaSugestao = { id: string; nome: string; prazoEntregaDias: number | null; pedidoMinimo?: number | null };
export type Sugestao = {
  filial: { id: string; nome: string }; filiais: Array<{ id: string; nome: string }>; coberturaDias: number; periodoDias: number; mostraValores: boolean;
  itens: ItemSugerido[]; fornecedores: FornecedorDaSugestao[];
  jaPedidos: Array<{ produtoId: string; nome: string; unidade: string; quantidade: number; pedidos: Array<{ id: string; numero: string | null }> }>;
};
export type PedidoCriado = { id: string; numero: string | null; fornecedor: string; itens: number; valorTotal?: number; abaixoDoMinimo: boolean };
export type CorpoPedidos = { filialId: string; pedidos: Array<{ fornecedorId: string; itens: Array<{ produtoId: string; quantidade: number; emPedidos: number }> }> };

/** Item em revisão: a sugestão mais o que a pessoa mudou. `texto` é o que está digitado na quantidade. */
export type ItemRevisado = ItemSugerido & { texto: string; mexeu: boolean; fora: boolean };

const arred = (n: number, casas: number) => Math.round((n + Number.EPSILON) * 10 ** casas) / 10 ** casas;
const digitavel = (n: number) => String(n).replace('.', ',');

/** Mesma regra do servidor (pedido-automatico.service.ts): o que falta, o mínimo do item e caixas inteiras. */
export function quantidadeDoPedido(necessario: number, p: { caixa?: Caixa | null; minimo?: number | null }): number {
  if (necessario <= 0) return 0;
  const base = Math.max(necessario, p.minimo ?? 0);
  const caixa = p.caixa?.quantidade ?? 0;
  return caixa > 0 ? arred(Math.ceil(arred(base / caixa, 6)) * caixa, 3) : arred(base, 3);
}

export const revisar = (itens: ItemSugerido[]): ItemRevisado[] => itens.map((i) => ({ ...i, texto: digitavel(i.quantidade), mexeu: false, fora: false }));

const opcao = (i: ItemSugerido) => i.opcoes.find((o) => o.fornecedorId === i.fornecedorId);
/** Sem vínculo com o fornecedor escolhido valem a embalagem do cadastro do produto e o custo. */
export const caixaDe = (i: ItemSugerido): Caixa | null => { const o = opcao(i); return o ? o.caixa : i.caixaPadrao; };
export const precoDe = (i: ItemSugerido): number => opcao(i)?.preco ?? i.custo ?? 0;

/** Trocar o fornecedor refaz a conta da caixa e do mínimo, a não ser que a pessoa já tenha digitado a quantidade. */
export function trocarFornecedor(i: ItemRevisado, fornecedorId: string): ItemRevisado {
  const novo = { ...i, fornecedorId: fornecedorId || null };
  return i.mexeu ? novo : { ...novo, texto: digitavel(quantidadeDoPedido(i.necessario, { caixa: caixaDe(novo), minimo: opcao(novo)?.minimo })) };
}

/** Quantidade digitada, ou null se não serve (vazia, zero, negativa ou com mais de 3 casas). */
export function quantidade(i: ItemRevisado): number | null {
  const n = lerNumero(i.texto);
  return n != null && Number.isFinite(n) && n > 0 && Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6 ? n : null;
}

export type Grupo = { fornecedor: FornecedorDaSugestao; itens: ItemRevisado[]; ativos: number; total: number; faltaParaMinimo: number };
export function agrupar(itens: ItemRevisado[], fornecedores: FornecedorDaSugestao[]): { grupos: Grupo[]; semFornecedor: ItemRevisado[] } {
  const grupos = fornecedores.map((fornecedor) => {
    const dele = itens.filter((i) => i.fornecedorId === fornecedor.id);
    const ativos = dele.filter((i) => !i.fora);
    // Cada item arredondado em centavos só no total, como o servidor faz.
    const total = arred(ativos.reduce((s, i) => s + (quantidade(i) ?? 0) * precoDe(i), 0), 2);
    return { fornecedor, itens: dele, ativos: ativos.length, total, faltaParaMinimo: ativos.length ? Math.max(0, arred((fornecedor.pedidoMinimo ?? 0) - total, 2)) : 0 };
  }).filter((g) => g.itens.length);
  return { grupos, semFornecedor: itens.filter((i) => !i.fornecedorId) };
}

/** O que vai para o servidor: só itens com fornecedor e não retirados. Preço não vai: quem define é o servidor. */
export function corpoDosPedidos(filialId: string, grupos: Grupo[]): CorpoPedidos {
  return {
    filialId,
    pedidos: grupos.filter((g) => g.ativos).map((g) => ({ fornecedorId: g.fornecedor.id, itens: g.itens.filter((i) => !i.fora).map((i) => ({ produtoId: i.produtoId, quantidade: quantidade(i)!, emPedidos: i.emPedidos })) })),
  };
}

const dias = (n: number) => (n === 1 ? '1 dia' : `${n} dias`);
const reais = (n: number) => `R$ ${fmtNum(n)}`;

/** Por que esta quantidade: média, saldo, a caminho e quanto ainda dura. */
export function motivos(i: ItemSugerido): string[] {
  return [
    `Vende ${fmtQtd(i.mediaDia)} por dia`, i.saldo <= 0 ? 'Acabou' : `Em estoque: ${fmtQtd(i.saldo)} ${i.unidade}`,
    ...(i.saldo > 0 ? [`Dura ${dias(i.diasDeEstoque ?? 0)}`] : []),
    ...(i.aCaminho > 0 ? [`${fmtQtd(i.aCaminho)} ${i.unidade} a caminho`] : ['Nada a caminho']),
    ...(i.emRascunho > 0 ? [`${fmtQtd(i.emRascunho)} ${i.unidade} em rascunho`] : []),
  ];
}
/** Quantos dias o estoque dura depois que o pedido (e o que já foi pedido) chegar. */
export function textoCobertura(i: ItemRevisado): string {
  const q = quantidade(i);
  return q == null || !(i.mediaDia > 0) ? '' : `Com o pedido, dura ${dias(Math.floor(arred((Math.max(0, i.saldo) + i.aCaminho + i.emRascunho + q) / i.mediaDia, 3)))}`;
}
export function textoCaixa(i: ItemRevisado): { texto: string; alerta: boolean } | null {
  const caixa = caixaDe(i); const q = quantidade(i);
  if (!caixa || q == null) return null;
  const n = arred(q / caixa.quantidade, 6);
  return Number.isInteger(n) ? { texto: `${n} ${caixa.unidade} com ${fmtQtd(caixa.quantidade)}`, alerta: false } : { texto: `Não fecha a caixa de ${fmtQtd(caixa.quantidade)}`, alerta: true };
}
export function textoMinimoDoItem(i: ItemRevisado): string | null {
  const minimo = opcao(i)?.minimo; const q = quantidade(i);
  return minimo && q != null && q < minimo ? `O mínimo deste item é ${fmtQtd(minimo)}` : null;
}
export const textoMinimo = (g: Grupo) => (g.faltaParaMinimo > 0 ? `Pedido mínimo de ${reais(g.fornecedor.pedidoMinimo!)}: faltam ${reais(g.faltaParaMinimo)}` : null);
export const textoItens = (n: number) => `Itens no pedido: ${n}`;
export const textoCriar = (n: number) => (n === 1 ? 'Criar 1 pedido' : `Criar ${n} pedidos`);
export const textoCriados = (n: number) => (n === 1 ? '1 pedido criado como rascunho' : `${n} pedidos criados como rascunho`);
export { reais };
