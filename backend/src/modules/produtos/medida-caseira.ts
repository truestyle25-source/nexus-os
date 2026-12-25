/**
 * Medidas caseiras em medida padrão: 1 xícara de chá = 240 mL, copo = 200 mL, colher de sopa = 15 mL,
 * de sobremesa = 10 mL, de chá = 5 mL, de café = 2,5 mL.
 *
 * Volume vira peso só para ingrediente da tabela (gramas por xícara de 240 mL, medida rasa). Os números são os
 * das tabelas culinárias brasileiras (Receiteria, Valor Final); óleo, manteiga, sal e mel usam a densidade.
 * O que não está na tabela continua pedindo o peso: xícara de "farinha de amêndoas" não é a de trigo.
 */
export interface Medida { quantidade: number; unidade: 'g' | 'mL' }

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** nome → [gramas por xícara, é líquido]. */
const TABELA: Array<[string, number, boolean?]> = [
  ['agua', 240, true], ['leite', 240, true], ['leite coco', 240, true], ['creme leite', 240, true], ['iogurte', 240, true], ['vinagre', 240, true], ['suco laranja', 240, true], ['suco limao', 240, true],
  ['oleo', 220, true], ['azeite', 220, true], ['mel', 336], ['leite condensado', 300],
  ['manteiga', 220], ['margarina', 220],
  ['farinha', 120], ['farinha trigo', 120], ['farinha rosca', 80], ['farinha mandioca', 150], ['farinha panko', 60], ['fuba', 120], ['flocao', 100], ['amido milho', 120], ['maisena', 120], ['polvilho', 100], ['polvilho doce', 100], ['polvilho azedo', 100], ['tapioca', 150], ['aveia', 80],
  ['acucar', 200], ['acucar cristal', 200], ['acucar demerara', 190], ['acucar mascavo', 180], ['acucar confeiteiro', 140], ['acucar impalpavel', 140],
  ['chocolate po', 90], ['achocolatado', 90], ['cacau', 100], ['cacau po', 100], ['cafe soluvel', 80], ['leite po', 120], ['coco ralado', 80],
  ['arroz', 200], ['feijao', 200], ['sal', 288], ['bicarbonato', 160], ['bicarbonato sodio', 160], ['fermento po', 192], ['fermento quimico', 192], ['fermento quimico po', 192],
];
/** Palavras que não mudam o peso da xícara. Qualquer outra ("amêndoas", "ninho", "cozido") tira o ingrediente da tabela. */
const NEUTRAS = new Set(['de', 'da', 'do', 'em', 'com', 'sem', 'para', 'a', 'o', 'e', 'refinado', 'branco', 'branca', 'comum', 'especial', 'extra', 'virgem', 'peneirada', 'peneirado', 'morno', 'morna', 'gelado', 'gelada', 'quente', 'fria', 'frio', 'filtrada', 'integral', 'desnatado', 'semidesnatado', 'liquido', 'vegetal', 'soja', 'canola', 'girassol', 'oliva', 'natural', 'sal', 'derretida', 'temperatura', 'ambiente', 'flocos', 'finos', 'fino', 'grossos', 'cru', 'crua', 'royal', 'lactose', 'abelha', 'abelhas', 'amarelo', 'mimoso']);
const chave = (palavras: string[]) => [...new Set(palavras)].sort().join(' ');
const PESOS = new Map(TABELA.map(([nome, gramas, liquido]) => [chave(nome.split(' ')), { gramas, liquido: liquido === true }]));
const VOCABULARIO = new Set(TABELA.flatMap(([nome]) => nome.split(' ')));

function naTabela(nome: string) {
  const p = semAcento(nome).split(/[^a-z0-9]+/).filter(Boolean);
  const exato = PESOS.get(chave(p.filter((x) => VOCABULARIO.has(x))));
  if (exato && p.every((x) => VOCABULARIO.has(x) || NEUTRAS.has(x))) return exato;
  // "manteiga sem sal", "fermento em pó": as palavras neutras saem todas.
  const essenciais = p.filter((x) => !NEUTRAS.has(x));
  return PESOS.get(chave(essenciais)) ?? null;
}

/** Peso médio de 1 unidade, sem casca. */
const POR_UNIDADE: Record<string, number> = { ovo: 50, gema: 18, clara: 32 };
/** Palavras que não mudam o peso do ovo. Qualquer outra ("codorna", "páscoa") deixa o ingrediente sem peso conhecido. */
const NEUTRAS_DO_OVO = new Set(['de', 'da', 'do', 'em', 'e', 'a', 'ovo', 'galinha', 'caipira', 'branco', 'vermelho', 'inteiro', 'grande', 'medio', 'fresco', 'organico', 'cozido', 'batido', 'batida', 'neve', 'peneirada', 'temperatura', 'ambiente']);

/** Quanto a quantidade pesa, em gramas. Null quando não há como saber ("2 cebolas", "100 mL" de algo fora da tabela). */
export function pesoEmGramas(quantidade: number, unidade: string, nome: string): number | null {
  if (unidade === 'g') return quantidade;
  if (unidade === 'kg') return quantidade * 1000;
  if (unidade === 'mg') return quantidade / 1000;
  if (unidade === 'mL' || unidade === 'L') { const p = naTabela(nome); return p ? quantidade * (unidade === 'L' ? 1000 : 1) * p.gramas / 240 : null; }
  const [primeira, ...resto] = semAcento(nome).split(/[^a-z0-9]+/).filter(Boolean).map((x) => x.replace(/s$/, ''));
  const cada = resto.every((x) => NEUTRAS_DO_OVO.has(x)) ? POR_UNIDADE[primeira] : undefined;
  return cada && (unidade === 'UN' || unidade === 'DZ') ? quantidade * cada * (unidade === 'DZ' ? 12 : 1) : null;
}

/** "xícaras (chá)" → 240. Sem resposta para "colher" sozinha e para medida "cheia". */
function mililitros(unidade: string): number | null {
  // "1-2 xícaras" e "1 xícara 1/2" chegam aqui com número sobrando: a quantidade não é só a que veio antes.
  if (/[\d½¼¾⅓⅔⅛]/.test(unidade)) return null;
  const p = semAcento(unidade).split(/[^a-z]+/).filter((x) => x && !['de', 'da', 'rasa', 'rasas', 'raso', 'rasos'].includes(x)).map((x) => x.replace(/^(xicara|copo|sopa|cha|cafe|sobremesa)s$/, '$1').replace(/^colheres$/, 'colher'));
  return ({
    xicara: 240, 'xicara cha': 240, xic: 240, 'xic cha': 240, 'xicara cafe': 50, copo: 200, 'copo americano': 200,
    'colher sopa': 15, 'colher sobremesa': 10, 'colher cha': 5, 'colher cafe': 2.5, 'col sopa': 15, 'col sobremesa': 10, 'col cha': 5, 'col cafe': 2.5, cs: 15, cc: 5,
    ml: 1, mililitro: 1, mililitros: 1, l: 1000, litro: 1000, litros: 1000,
  } as Record<string, number>)[p.join(' ')] ?? null;
}
const GRAMAS: Record<string, number> = { g: 1, gr: 1, grama: 1, gramas: 1, kg: 1000, quilo: 1000, quilos: 1000 };

/**
 * A medida do papel na unidade do estoque. `aceitas` são as unidades do produto ligado (null = ainda sem produto:
 * líquido fica em mL e o resto em g). Null quando a unidade escrita já serve ou quando não há conversão segura.
 */
export function medidaPadrao(numero: number | null, unidade: string, nome: string, aceitas: string[] | null): Medida | null {
  if (!numero) return null;
  const escrita = semAcento(unidade).replace(/\.$/, '');
  const peso = naTabela(nome);
  const ml = mililitros(unidade); const g = GRAMAS[escrita];
  if (ml == null && g == null) return null;
  const metrica = g != null || /^(ml|l|mililitros?|litros?)$/.test(escrita);
  const [tem, falta] = ml != null ? (['mL', 'g'] as const) : (['g', 'mL'] as const);
  if (metrica && (!aceitas || aceitas.includes(tem))) return null;
  const destino = aceitas ? (aceitas.includes('g') && (peso || !aceitas.includes('mL')) ? 'g' : aceitas.includes('mL') ? 'mL' : null) : peso ? (peso.liquido ? 'mL' : 'g') : null;
  if (!destino || (destino === falta && !peso)) return null;
  const valor = numero * (ml ?? g!) * (destino === tem ? 1 : destino === 'g' ? peso!.gramas / 240 : 240 / peso!.gramas);
  // O estoque em kg e L vai até 1 g e 1 mL.
  const inteiro = Math.round(valor);
  return inteiro >= 1 ? { quantidade: inteiro, unidade: destino } : null;
}
