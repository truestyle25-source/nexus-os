/** O que o cardápio do celular (QR) e o do monitor da mesa têm em comum. */
import { useState } from 'react';

export type Escolha = { grupo: string; nome: string };
export type Grupo = { grupo: string; obrigatorio: boolean; maximo: number; opcoes: Array<{ nome: string; preco: number }> };
export type Item = { id: string; nome: string; descricao: string | null; grupo: string; preco: number; precoDe: number | null; foto: string | null; fotoGrande: string | null; opcoes: Grupo[] };
export type Linha = { chave: string; item: Item; quantidade: number; escolhas: Escolha[] };

export const DESTAQUES = 'Destaques';
export const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const junto = (...c: Array<string | false>) => c.filter(Boolean).join(' ');
export const precoDaLinha = (l: Pick<Linha, 'item' | 'escolhas'>) => l.item.preco + l.escolhas.reduce((t, e) => t + (l.item.opcoes.find((g) => g.grupo === e.grupo)?.opcoes.find((o) => o.nome === e.nome)?.preco ?? 0), 0);

/** Itens por categoria, na ordem do cardápio, com os mais pedidos na frente. */
export function porCategoria(itens: Item[], destaques: string[]) {
  const m = new Map<string, Item[]>();
  const primeiros = destaques.map((id) => itens.find((i) => i.id === id)).filter((i): i is Item => !!i);
  if (primeiros.length) m.set(DESTAQUES, primeiros);
  for (const i of itens) m.set(i.grupo, [...(m.get(i.grupo) ?? []), i]);
  return m;
}

/** Põe o item no pedido; o mesmo item com as mesmas escolhas soma na linha que já existe. */
export function juntarNoPedido(linhas: Linha[], item: Item, quantidade: number, escolhas: Escolha[]): Linha[] {
  const chave = JSON.stringify([item.id, escolhas]);
  if (!linhas.some((x) => x.chave === chave)) return [...linhas, { chave, item, quantidade, escolhas }];
  return linhas.map((x) => (x.chave === chave ? { ...x, quantidade: Math.min(20, x.quantidade + quantidade) } : x));
}

/** Quantidade e opções enquanto o cliente monta o item. */
export function useMontagem(item: Item) {
  const [quantidade, setQuantidade] = useState(1);
  const [marcadas, setMarcadas] = useState<Escolha[]>([]);
  const marcada = (g: Grupo, nome: string) => marcadas.some((e) => e.grupo === g.grupo && e.nome === nome);
  const marcar = (g: Grupo, nome: string) => setMarcadas((l) => {
    if (l.some((e) => e.grupo === g.grupo && e.nome === nome)) return l.filter((e) => !(e.grupo === g.grupo && e.nome === nome));
    if (g.maximo === 1) return [...l.filter((e) => e.grupo !== g.grupo), { grupo: g.grupo, nome }];
    return l.filter((e) => e.grupo === g.grupo).length >= g.maximo ? l : [...l, { grupo: g.grupo, nome }];
  });
  // Na ordem do cadastro: escolher "Bacon, Queijo" ou "Queijo, Bacon" é o mesmo item no pedido.
  const escolhas = item.opcoes.flatMap((g) => g.opcoes.filter((o) => marcada(g, o.nome)).map((o) => ({ grupo: g.grupo, nome: o.nome })));
  const falta = item.opcoes.find((g) => g.obrigatorio && !marcadas.some((e) => e.grupo === g.grupo));
  return { quantidade, setQuantidade, escolhas, marcada, marcar, falta, total: arred2(precoDaLinha({ item, escolhas }) * quantidade) };
}
