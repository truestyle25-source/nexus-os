// Nota do fornecedor ligada ao pedido e preço novo quando o custo sobe (plano da IA, Fase 3).
//
// O servidor compara, recebe e calcula; aqui ficam os textos e o que a pessoa marcou na tela.
import { fmtQtd, lerNumero } from './produto-ficha';
import { reais } from './pedido-automatico';

export type Situacao = 'IGUAL' | 'FALTOU' | 'SOBROU' | 'FORA_DO_PEDIDO' | 'NAO_VEIO';
export type Diferenca = { produtoId: string; nome: string; unidade: string; situacao: Situacao; pedido: number; nota: number; diferenca: number; precoPedido: number | null; precoNota: number | null; precoMudou: boolean };
export type PedidoAberto = { id: string; numero: string | null; status: string; dataCompra: string; itens: number; emComum: number; valorPendente: number; sugerido: boolean };
export type PrecoParaRever = { produtoId: string; nome: string; kit: boolean; fornada?: boolean; filialId: string | null; filial: string | null; custoAntes: number; custoAgora: number; preco: number; margemAntes: number; margemAgora: number; precoSugerido: number | null };
/** Preço em revisão: `texto` é o que está digitado. Sem margem antes, a pessoa precisa escolher o preço. */
export type PrecoRevisado = PrecoParaRever & { marcado: boolean; texto: string };

export const chaveDoPreco = (p: { produtoId: string; filialId: string | null }) => `${p.produtoId}:${p.filialId ?? ''}`;

export function textoSituacao(d: Diferenca): { texto: string; tom?: 'ok' | 'alerta' } {
  const q = `${fmtQtd(Math.abs(d.diferenca))} ${d.unidade}`;
  if (d.situacao === 'FALTOU') return { texto: `Faltou ${q}`, tom: 'alerta' };
  if (d.situacao === 'SOBROU') return { texto: `Veio a mais: ${q}`, tom: 'alerta' };
  if (d.situacao === 'FORA_DO_PEDIDO') return { texto: 'Não estava no pedido', tom: 'alerta' };
  if (d.situacao === 'NAO_VEIO') return { texto: 'Não veio', tom: 'alerta' };
  return { texto: 'Quantidade igual', tom: 'ok' };
}
export const textoQuantidades = (d: Diferenca) => `No pedido: ${fmtQtd(d.pedido)} ${d.unidade}. Na nota: ${fmtQtd(d.nota)} ${d.unidade}`;
export const textoPrecoMudou = (d: Diferenca) => (d.precoMudou ? `Preço mudou de ${reais(d.precoPedido ?? 0)} para ${reais(d.precoNota ?? 0)}` : null);
export const comDiferenca = (d: Diferenca[]) => d.filter((x) => x.situacao !== 'IGUAL' || x.precoMudou);
/** O que ainda vai ficar esperando no pedido depois desta nota. */
export const ficaPendente = (d: Diferenca[]) => d.some((x) => x.situacao === 'FALTOU' || x.situacao === 'NAO_VEIO');

/** Todos vêm desmarcados: nenhum preço muda sem a pessoa marcar. */
export const iniciarRevisao = (itens: PrecoParaRever[]): PrecoRevisado[] => itens.map((i) => ({ ...i, marcado: false, texto: i.precoSugerido == null ? '' : i.precoSugerido.toFixed(2).replace('.', ',') }));

const centavos = (n: number) => Math.round(n * 100) / 100;
export function precoDigitado(texto: string): number | null {
  const n = lerNumero(texto);
  return n != null && Number.isFinite(n) && n > 0 ? centavos(n) : null;
}
/** Por que o preço digitado não pode ir (mesmas regras do servidor); null = pode. */
export function erroDoPreco(p: PrecoRevisado): string | null {
  const n = precoDigitado(p.texto);
  if (n == null) return 'Informe o preço novo';
  if (n <= p.custoAgora) return 'Fica igual ou abaixo do custo';
  if (n < p.preco) return 'Menor que o preço atual';
  return null;
}
export const margemDoPreco = (preco: number, custo: number) => Math.round(((preco - custo) / preco) * 1000) / 10;
export const corpoDosPrecos = (lista: PrecoRevisado[]) => ({
  itens: lista.filter((p) => p.marcado).map((p) => ({ produtoId: p.produtoId, filialId: p.filialId, precoAtual: p.preco, precoNovo: precoDigitado(p.texto)! })),
});
export const textoMudarPrecos = (n: number) => (n === 1 ? 'Mudar 1 preço' : `Mudar ${n} preços`);

/** Unidade do produto novo: a da nota quando é de estoque; embalagem (CX, FD…) vira UN e pede a quantidade. */
export const UNIDADES_DE_ESTOQUE = ['UN', 'KG', 'G', 'L', 'ML', 'M'];
export const unidadeDoProdutoNovo = (daNota: string) => (UNIDADES_DE_ESTOQUE.includes(daNota.toUpperCase()) ? daNota.toUpperCase() : 'UN');
