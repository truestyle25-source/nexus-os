// Entrada de nota por foto (plano da IA, Fase 5).
//
// O servidor lê, faz as contas e decide o que está em dúvida; aqui ficam os dados da tela de conferência.
import { lerNumero } from './produto-ficha';

export type ItemFoto = { nItem: number; codigo: string; ean: string | null; descricao: string; ncm: string | null; unidade: string; quantidade: number | null; valorUnit: number | null; valorProdutos: number | null; desconto: number; ipi: number };
export type BoletoFoto = { numero: string | null; vencimento: string | null; valor: number | null };
export type NotaFoto = {
  chave: string; numero: string; serie: string; dataEmissao: string | null;
  emitente: { documento: string; nome: string; ie: string | null }; destinatarioDocumento: string | null;
  itens: ItemFoto[];
  totais: { produtos: number | null; desconto: number; frete: number; seguro: number; outras: number; ipi: number; st: number; total: number | null };
  duplicatas: BoletoFoto[];
};
export type Duvida = { id: string; campo: string; motivo: string; impeditiva: boolean };
export type Leitura = { leituraId: string; nota: NotaFoto; duvidas: Duvida[] };

export const LADO_ENVIO = 2600;
export const FOTO_BYTES_MAXIMOS = 5 * 1024 * 1024;

/** Reduz mantendo a proporção; foto menor que o limite fica do tamanho que está. */
export function medidasDeEnvio(largura: number, altura: number, lado = LADO_ENVIO): { largura: number; altura: number } {
  const escala = Math.min(1, lado / Math.max(largura, altura));
  return { largura: Math.round(largura * escala), altura: Math.round(altura * escala) };
}

export const soDigitos = (v: string, max: number) => v.replace(/\D/g, '').slice(0, max);
/** Chave em grupos de 4, como vem impressa na nota. */
export const mostrarChave = (c: string) => c.replace(/(\d{4})(?=\d)/g, '$1 ');
export const mostrarDocumento = (d: string) => (d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d);

/** Mostra todas as casas que a nota traz (preço de unidade pode ter mais de duas). */
export const mostrarNumero = (v: number | null, casas = 2) => (v == null ? '' : v.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: 10 }));
export function numeroDigitado(texto: string): number | null {
  const n = lerNumero(texto);
  return n != null && n >= 0 && n <= 999_999_999 ? n : null;
}

/** O que ainda trava: precisa corrigir, ou ainda não foi marcado como conferido com o valor de agora. */
export const duvidasAbertas = (duvidas: Duvida[], conferidas: ReadonlySet<string>) => duvidas.filter((d) => d.impeditiva || !conferidas.has(d.id));

export function porCampo(duvidas: Duvida[]): Map<string, Duvida[]> {
  const m = new Map<string, Duvida[]>();
  for (const d of duvidas) m.set(d.campo, [...(m.get(d.campo) ?? []), d]);
  return m;
}

export const itemVazio = (itens: ItemFoto[]): ItemFoto => ({ nItem: Math.max(0, ...itens.map((i) => i.nItem)) + 1, codigo: '', ean: null, descricao: '', ncm: null, unidade: 'UN', quantidade: null, valorUnit: null, valorProdutos: null, desconto: 0, ipi: 0 });

/** Só as conferências que ainda valem seguem para o servidor. */
export const confirmacoes = (duvidas: Duvida[], conferidas: ReadonlySet<string>) => duvidas.filter((d) => !d.impeditiva && conferidas.has(d.id)).map((d) => d.id);
export const textoFalta = (n: number) => (n === 0 ? 'Tudo conferido.' : n === 1 ? 'Falta conferir 1 ponto.' : `Faltam conferir ${n} pontos.`);
