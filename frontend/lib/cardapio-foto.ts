// Cardápio por foto (plano da IA, Fase 6).
//
// O servidor lê, compara com o cadastro e diz o que trava cada item; aqui ficam os dados da conferência.
export type Destino = 'NOVO' | 'PRECO' | 'MANTER';
export type ItemCardapio = { nItem: number; grupo: string; nome: string; descricao: string; tamanho: string; preco: number | null; porQuilo: boolean; pronto: boolean; destino: Destino | null; produtoId: string | null };
export type Parecido = { id: string; nome: string; preco: number; igual: boolean };
export type Conferencia = { nItem: number; id: string; travas: string[]; avisos: string[]; parecidos: Parecido[] };
export type LeituraCardapio = { leituraId: string; itens: ItemCardapio[]; geral: string[]; conferencias: Conferencia[] };
export type Resultado = { criados: number; atualizados: number; mantidos: number; categoriasNovas: string[] };

/** Itens na ordem do cardápio, juntos por seção. */
export function porGrupo(itens: ItemCardapio[]): Array<{ grupo: string; itens: ItemCardapio[] }> {
  const m = new Map<string, ItemCardapio[]>();
  for (const i of itens) m.set(i.grupo, [...(m.get(i.grupo) ?? []), i]);
  return [...m].map(([grupo, lista]) => ({ grupo, itens: lista }));
}
export const itemEmBranco = (itens: ItemCardapio[], grupo: string): ItemCardapio => ({ nItem: Math.max(0, ...itens.map((i) => i.nItem)) + 1, grupo, nome: '', descricao: '', tamanho: '', preco: null, porQuilo: false, pronto: false, destino: null, produtoId: null });

export const conferido = (c: Conferencia, marcados: ReadonlySet<string>) => c.travas.length === 0 && marcados.has(c.id);
/** Sem trava nem aviso: pode ser marcado junto com os outros da seção. O que tem aviso pede um olhar só dele. */
export const simples = (c: Conferencia) => c.travas.length === 0 && c.avisos.length === 0;

/** Itens com nome igual ao de um produto cadastrado e que ainda esperam decisão. */
export const iguaisSemDecisao = (itens: ItemCardapio[], conf: ReadonlyMap<number, Conferencia>) => itens.filter((i) => !i.destino && conf.get(i.nItem)?.parecidos[0]?.igual);
export function decidirIguais(itens: ItemCardapio[], conf: ReadonlyMap<number, Conferencia>, destino: 'PRECO' | 'MANTER'): ItemCardapio[] {
  const alvo = new Set(iguaisSemDecisao(itens, conf).map((i) => i.nItem));
  return itens.map((i) => (alvo.has(i.nItem) ? { ...i, destino, produtoId: conf.get(i.nItem)!.parecidos[0].id } : i));
}

export const faltaConferir = (n: number) => (n === 0 ? 'Tudo conferido.' : n === 1 ? 'Falta conferir 1 item.' : `Faltam conferir ${n} itens.`);
/** Uma frase por parte, para cada uma ser traduzida inteira. */
export function resumoDoResultado(r: Resultado): string[] {
  const frase = (n: number, um: string, varios: string) => (n === 0 ? [] : [n === 1 ? um : varios]);
  return [
    'Cardápio salvo.',
    ...frase(r.criados, '1 item cadastrado.', `${r.criados} itens cadastrados.`),
    ...frase(r.atualizados, '1 preço atualizado.', `${r.atualizados} preços atualizados.`),
    ...frase(r.mantidos, '1 item sem mudança.', `${r.mantidos} itens sem mudança.`),
  ];
}
