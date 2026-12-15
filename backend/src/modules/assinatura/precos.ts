/**
 * Cobrança por loja, por ramo e por adicional (04/12/2026, aprovado pelo dono).
 *
 * Tudo aqui é função pura (sem banco), para ser testado sem servidor. A tabela de preços
 * fica no banco (ConfigPlataforma, chave "precos") e é editada no NEXUS Admin; quando não
 * há tabela gravada, vale a TABELA_PADRAO abaixo (com os preços de plano do ambiente,
 * PLANO_*_PRECO, para não quebrar quem já usa essas variáveis).
 *
 * Regras:
 *  - cada plano inclui 1 ramo e um número de lojas; loja a mais é cobrada à parte;
 *  - loja marcada como depósito (não abre caixa) não é cobrada;
 *  - 10/12/2026: todo plano inclui só 1 loja; no Rede, a loja a mais fica mais barata por faixa
 *    (2ª–10ª, 11ª–30ª, 31ª em diante);
 *  - complemento de outro ramo, usuário extra e adicionais (no Essencial) somam ao total;
 *  - desconto em % (dado no Admin) vale sobre o total; anual = paga N meses e leva 12.
 */
import { CATALOGO_PLANOS, ehPlano, PLANOS, precoDoPlano, type Plano } from './planos.js';

export interface FaixaLoja {
  /** Última loja da faixa (contando todas as lojas cobradas); null = sem fim. */
  ate: number | null;
  preco: number;
}

export interface PrecoPlano {
  preco: number;
  lojasIncluidas: number;
  /** Máximo de lojas que vendem; null = sem limite. */
  maxLojas: number | null;
  usuarios: number | null;
  /** Preço da loja a mais, por faixa. Uma faixa só = preço único. */
  lojaExtra: FaixaLoja[];
}

export const ADICIONAIS = ['ia', 'clube', 'canais'] as const;
export type Adicional = (typeof ADICIONAIS)[number];
export const NOME_ADICIONAL: Record<Adicional, string> = {
  ia: 'IA NEXUS',
  clube: 'NEXUS CLUB (fidelidade e loja)',
  canais: 'Marketplaces, WhatsApp e entrega por km',
};
/** Telas (endereços do menu) que cada adicional libera no Essencial. */
export const MODULOS_DO_ADICIONAL: Record<Adicional, string[]> = {
  ia: ['ia'],
  clube: [],
  canais: ['central-integracoes'],
};

export interface TabelaPrecos {
  planos: Record<Plano, PrecoPlano>;
  ramoExtra: number;
  usuarioExtra: number;
  adicionais: Record<Adicional, number>;
  /** Pagamento anual: quantos meses paga para levar 12. */
  anualMesesPagos: number;
}

export function tabelaPadrao(env: NodeJS.ProcessEnv = process.env): TabelaPrecos {
  return {
    planos: {
      ESSENCIAL: { preco: precoDoPlano('ESSENCIAL', env), lojasIncluidas: 1, maxLojas: 3, usuarios: 5, lojaExtra: [{ ate: null, preco: 129.9 }] },
      COMPLETO: { preco: precoDoPlano('COMPLETO', env), lojasIncluidas: 1, maxLojas: 5, usuarios: 15, lojaExtra: [{ ate: null, preco: 199.9 }] },
      REDE: {
        preco: precoDoPlano('REDE', env), lojasIncluidas: 1, maxLojas: null, usuarios: null,
        lojaExtra: [{ ate: 10, preco: 199.9 }, { ate: 30, preco: 179.9 }, { ate: null, preco: 159.9 }],
      },
    },
    ramoExtra: 99.9,
    usuarioExtra: 9.9,
    adicionais: { ia: 49.9, clube: 69.9, canais: 59.9 },
    anualMesesPagos: 10,
  };
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: unknown, padrao: number) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100000 ? n : padrao; };

/**
 * Junta a tabela gravada com a padrão (campo faltando ou inválido = padrão). Protege o
 * cálculo de uma tabela gravada pela metade ou de uma versão antiga.
 */
export function normalizarTabela(gravada: unknown, env: NodeJS.ProcessEnv = process.env): TabelaPrecos {
  const p = tabelaPadrao(env);
  const g = (gravada && typeof gravada === 'object' ? gravada : {}) as any;
  const planos = {} as Record<Plano, PrecoPlano>;
  for (const id of PLANOS) {
    const gp = g.planos?.[id] ?? {};
    const pp = p.planos[id];
    const faixas = Array.isArray(gp.lojaExtra) && gp.lojaExtra.length
      ? gp.lojaExtra.map((f: any) => ({ ate: f?.ate == null ? null : Math.max(1, Math.floor(num(f.ate, 1))), preco: r2(num(f?.preco, 0)) }))
      : pp.lojaExtra;
    // A última faixa sempre vai até o fim; as outras em ordem crescente.
    faixas.sort((a: FaixaLoja, b: FaixaLoja) => (a.ate ?? Infinity) - (b.ate ?? Infinity));
    faixas[faixas.length - 1] = { ...faixas[faixas.length - 1], ate: null };
    planos[id] = {
      preco: r2(num(gp.preco, pp.preco)),
      lojasIncluidas: Math.max(1, Math.floor(num(gp.lojasIncluidas, pp.lojasIncluidas))),
      maxLojas: gp.maxLojas === null ? null : gp.maxLojas === undefined ? pp.maxLojas : Math.max(1, Math.floor(num(gp.maxLojas, pp.maxLojas ?? 1))),
      usuarios: gp.usuarios === null ? null : gp.usuarios === undefined ? pp.usuarios : Math.max(1, Math.floor(num(gp.usuarios, pp.usuarios ?? 1))),
      lojaExtra: faixas,
    };
  }
  const adicionais = {} as Record<Adicional, number>;
  for (const a of ADICIONAIS) adicionais[a] = r2(num(g.adicionais?.[a], p.adicionais[a]));
  return {
    planos,
    ramoExtra: r2(num(g.ramoExtra, p.ramoExtra)),
    usuarioExtra: r2(num(g.usuarioExtra, p.usuarioExtra)),
    adicionais,
    anualMesesPagos: Math.min(12, Math.max(1, Math.floor(num(g.anualMesesPagos, p.anualMesesPagos)))),
  };
}

export interface ItemMensalidade {
  descricao: string;
  quantidade: number;
  unitario: number;
  total: number;
}

export interface Contratacao {
  plano: string | null | undefined;
  /** Lojas que vendem (ativas e não depósito). */
  lojas: number;
  ramosExtras?: string[] | null;
  adicionais?: string[] | null;
  usuariosExtras?: number | null;
  descontoPercentual?: number | null;
  ciclo?: string | null;
}

export interface Mensalidade {
  plano: Plano | null;
  itens: ItemMensalidade[];
  subtotal: number;
  desconto: number;
  /** Valor por mês. */
  total: number;
  ciclo: 'MENSAL' | 'ANUAL';
  /** Valor de cada cobrança (mês, ou o ano inteiro no anual). */
  valorCobranca: number;
  lojasIncluidas: number;
  lojasExtras: number;
  maxLojas: number | null;
  limiteUsuarios: number | null;
}

/** Preço das lojas a mais (da loja nº `lojasIncluidas + 1` até a nº `lojas`), por faixa. */
export function custoLojasExtras(lojas: number, pp: PrecoPlano): Array<{ quantidade: number; preco: number; de: number; ate: number }> {
  const out: Array<{ quantidade: number; preco: number; de: number; ate: number }> = [];
  let inicio = pp.lojasIncluidas + 1;
  for (const f of pp.lojaExtra) {
    if (inicio > lojas) break;
    const fim = Math.min(lojas, f.ate ?? Infinity);
    if (fim >= inicio) { out.push({ quantidade: fim - inicio + 1, preco: f.preco, de: inicio, ate: fim }); inicio = fim + 1; }
  }
  return out;
}

export function calcularMensalidade(c: Contratacao, tabela: TabelaPrecos): Mensalidade | null {
  if (!ehPlano(c.plano)) return null;
  const pp = tabela.planos[c.plano];
  const itens: ItemMensalidade[] = [];
  const add = (descricao: string, quantidade: number, unitario: number) => {
    if (quantidade > 0) itens.push({ descricao, quantidade, unitario: r2(unitario), total: r2(quantidade * unitario) });
  };
  const nome = CATALOGO_PLANOS[c.plano].nome;
  add(`Plano ${nome} (inclui ${pp.lojasIncluidas === 1 ? '1 loja' : `${pp.lojasIncluidas} lojas`} e 1 ramo)`, 1, pp.preco);
  const lojas = Math.max(0, Math.floor(c.lojas || 0));
  const faixas = custoLojasExtras(lojas, pp);
  for (const f of faixas) add(faixas.length > 1 || pp.lojaExtra.length > 1 ? `Lojas extras (${f.de}ª a ${f.ate}ª)` : 'Lojas extras', f.quantidade, f.preco);
  add('Complemento de outro ramo', new Set((c.ramosExtras ?? []).filter(Boolean)).size, tabela.ramoExtra);
  add('Usuários extras', Math.max(0, Math.floor(c.usuariosExtras ?? 0)), tabela.usuarioExtra);
  // Adicionais só no Essencial: Completo e Rede já incluem.
  if (c.plano === 'ESSENCIAL') {
    for (const a of new Set(c.adicionais ?? [])) if ((ADICIONAIS as readonly string[]).includes(a)) add(NOME_ADICIONAL[a as Adicional], 1, tabela.adicionais[a as Adicional]);
  }
  const subtotal = r2(itens.reduce((s, i) => s + i.total, 0));
  const pct = Math.min(100, Math.max(0, Number(c.descontoPercentual ?? 0) || 0));
  const desconto = r2(subtotal * pct / 100);
  const total = r2(subtotal - desconto);
  const ciclo = c.ciclo === 'ANUAL' ? 'ANUAL' : 'MENSAL';
  return {
    plano: c.plano, itens, subtotal, desconto, total, ciclo,
    valorCobranca: ciclo === 'ANUAL' ? r2(total * tabela.anualMesesPagos) : total,
    lojasIncluidas: pp.lojasIncluidas,
    lojasExtras: Math.max(0, lojas - pp.lojasIncluidas),
    maxLojas: pp.maxLojas,
    limiteUsuarios: pp.usuarios == null ? null : pp.usuarios + Math.max(0, Math.floor(c.usuariosExtras ?? 0)),
  };
}

/** Quanto a mensalidade sobe se a empresa abrir mais uma loja (0 = está incluída). */
/**
 * 15/12 — prévia do botão "Adicionar loja" (tela Assinatura): mostra o valor da próxima loja
 * antes de o cliente ir ao cadastro. Mesmo cálculo da confirmação feita ao salvar a filial.
 */
export function previaNovaLoja(c: Contratacao & { isenta?: boolean | null }, tabela: TabelaPrecos): {
  permitido: boolean; maxLojas: number | null; lojasIncluidas: number; valor: number; totalAtual: number; novoTotal: number;
} | null {
  if (!ehPlano(c.plano)) return null;
  const pp = tabela.planos[c.plano];
  const permitido = pp.maxLojas == null || c.lojas < pp.maxLojas;
  const ac = acrescimoNovaLoja(c, tabela);
  if (!ac) return null;
  const valor = c.isenta ? 0 : ac.valor;
  return { permitido, maxLojas: pp.maxLojas, lojasIncluidas: pp.lojasIncluidas, valor, totalAtual: ac.totalAtual, novoTotal: c.isenta ? ac.totalAtual : ac.novoTotal };
}

export function acrescimoNovaLoja(c: Contratacao, tabela: TabelaPrecos): { valor: number; novoTotal: number; totalAtual: number } | null {
  const atual = calcularMensalidade(c, tabela);
  const depois = calcularMensalidade({ ...c, lojas: c.lojas + 1 }, tabela);
  if (!atual || !depois) return null;
  return { valor: r2(depois.total - atual.total), novoTotal: depois.total, totalAtual: atual.total };
}
