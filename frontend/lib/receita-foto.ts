// Receita por foto (plano da IA, Fase 7).
//
// O servidor lê, liga ao estoque, calcula o custo e diz o que trava; aqui ficam os dados da conferência.
export type Modo = 'NA_HORA' | 'FORNADA';
export type Receita = { produtoId: string | null; modo: Modo | null; rendimento: number | null; trocar: boolean };
export type Ingrediente = { nItem: number; nome: string; /** Como está no papel: "2 xícaras". */ medida: string; quantidade: number | null; unidade: string | null; destino: 'EXISTENTE' | 'NOVO' | null; produtoId: string | null };
export type ConferenciaItem = {
  nItem: number; id: string; travas: string[]; avisos: string[]; parecidos: Array<{ id: string; nome: string; igual: boolean }>; ligado: { id: string; nome: string } | null;
  /** A medida do papel na unidade do estoque: "1 xícara" → 240 mL. */ sugestao?: { quantidade: number; unidade: string } | null;
  unidades: Array<{ simbolo: string; nome: string }>; porUnidade: string | null; custo?: number | null;
};
export type ConferenciaReceita = {
  receita: { id: string; travas: string[]; avisos: string[]; produto: { id: string; nome: string; unidade: string; ingredientesAtuais: number } | null; custoTotal?: number; custoPorUnidade?: number; preco?: number; semCusto?: number; pesoPorUnidade?: { gramas: number; semPeso: string[] } | null };
  itens: ConferenciaItem[];
};
export type LeituraReceita = { leituraId: string; titulo: string; rendimentoLido: string; geral: string[]; itens: Ingrediente[]; conferencia: ConferenciaReceita };
export type Resultado = { produtoId: string; produto: string; ingredientes: number; novos: number; modo: Modo; custoPorUnidade?: number };

export const ingredienteEmBranco = (itens: Ingrediente[]): Ingrediente => ({ nItem: Math.max(0, ...itens.map((i) => i.nItem)) + 1, nome: '', medida: '', quantidade: null, unidade: null, destino: null, produtoId: null });

type Conferivel = { id: string; travas: string[]; avisos: string[] };
export const conferido = (c: Conferivel, marcados: ReadonlySet<string>) => c.travas.length === 0 && marcados.has(c.id);
/** Sem trava nem aviso: pode ser marcado junto com os outros. O que tem aviso pede um olhar só dele. */
export const simples = (c: Conferivel) => c.travas.length === 0 && c.avisos.length === 0;

/** Trocar o produto ligado pode trocar mL por gramas. O que a pessoa digitou nunca é mexido. */
export function aplicarMedidas(itens: Ingrediente[], conferencias: ConferenciaItem[], digitados: ReadonlySet<number>): Ingrediente[] {
  const conf = new Map(conferencias.map((c) => [c.nItem, c.sugestao]));
  let mudou = false;
  const novos = itens.map((i) => {
    const s = conf.get(i.nItem);
    if (!s || digitados.has(i.nItem) || (s.quantidade === i.quantidade && s.unidade === i.unidade)) return i;
    mudou = true;
    return { ...i, quantidade: s.quantidade, unidade: s.unidade };
  });
  return mudou ? novos : itens;
}

/** O produto ligado aparece na lista mesmo quando veio da busca e o nome não se parece. */
export function opcoesDeLigacao(c: ConferenciaItem | undefined): Array<{ valor: string; texto: string }> {
  const parecidos = c?.parecidos ?? [];
  const lista = c?.ligado && !parecidos.some((p) => p.id === c.ligado!.id) ? [{ ...c.ligado, igual: false }, ...parecidos] : parecidos;
  return [
    ...lista.map((p) => ({ valor: `EXISTENTE|${p.id}`, texto: p.nome })),
    ...(lista.some((p) => p.igual) ? [] : [{ valor: 'NOVO|', texto: 'Cadastrar como ingrediente novo' }]),
    { valor: 'BUSCAR', texto: 'Procurar outro no estoque…' },
  ];
}

/** Margem sobre o preço de venda, em %. Sem preço ou com ingrediente sem custo, não há margem para mostrar. */
export function margemDaReceita(r: ConferenciaReceita['receita']): number | null {
  if (!r.preco || r.custoPorUnidade == null || r.semCusto) return null;
  return Math.round(((r.preco - r.custoPorUnidade) / r.preco) * 1000) / 10;
}

export const faltaConferir = (ingredientes: number, receita: boolean) => (ingredientes === 0 ? (receita ? 'Falta conferir o rendimento e o custo.' : 'Tudo conferido.') : ingredientes === 1 ? 'Falta conferir 1 ingrediente.' : `Faltam conferir ${ingredientes} ingredientes.`);
/** Uma frase por parte, para cada uma ser traduzida inteira. */
export function resumoDoResultado(r: Resultado): string[] {
  return [
    'Ficha técnica salva.',
    r.ingredientes === 1 ? '1 ingrediente.' : `${r.ingredientes} ingredientes.`,
    ...(r.novos === 0 ? [] : [r.novos === 1 ? '1 cadastrado agora, sem custo nem saldo.' : `${r.novos} cadastrados agora, sem custo nem saldo.`]),
  ];
}
