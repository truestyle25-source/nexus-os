/**
 * Etapa C (mercados) — etiqueta da balança (padaria, açougue, frios).
 *
 * A balança imprime um EAN-13 que começa com o prefixo (normalmente "2"), seguido do
 * código do produto e do valor (preço total em centavos ou peso em gramas), e termina
 * com o dígito verificador:
 *   2 CCCC VVVVVVV D  (código com 4 dígitos)
 *   2 CCCCC VVVVVV D  (5 dígitos)
 *   2 CCCCCC VVVVV D  (6 dígitos)
 * O formato vem do cadastro da empresa (GET /empresa/balanca) e fica guardado no aparelho
 * para o caixa funcionar sem internet.
 */
export interface ConfigBalanca { prefixos: string[]; digitosCodigo: 4 | 5 | 6; valor: 'PRECO' | 'PESO' }
export const BALANCA_PADRAO: ConfigBalanca = { prefixos: ['2'], digitosCodigo: 4, valor: 'PRECO' };

export interface LeituraBalanca { codigo: string; codigoSemZeros: string; tipo: 'PRECO' | 'PESO'; valor: number }

/** Dígito verificador EAN-13 confere? */
export function ean13Valido(codigo: string): boolean {
  if (!/^\d{13}$/.test(codigo)) return false;
  const soma = codigo.slice(0, 12).split('').reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (soma % 10)) % 10 === Number(codigo[12]);
}

export function lerEtiquetaBalanca(codigo: string, cfg: ConfigBalanca = BALANCA_PADRAO): LeituraBalanca | null {
  const c = codigo.trim();
  if (!ean13Valido(c)) return null;
  const prefixo = cfg.prefixos.find((p) => c.startsWith(p));
  if (!prefixo) return null;
  // O prefixo é só o 1º dígito no EAN (2x); prefixos de 2 dígitos (20–29) também começam ali.
  const inicio = 1;
  const cod = c.slice(inicio, inicio + cfg.digitosCodigo);
  const bruto = Number(c.slice(inicio + cfg.digitosCodigo, 12));
  if (!Number.isFinite(bruto) || bruto <= 0) return null;
  return {
    codigo: cod,
    codigoSemZeros: cod.replace(/^0+/, '') || '0',
    tipo: cfg.valor,
    valor: cfg.valor === 'PRECO' ? bruto / 100 : bruto / 1000,
  };
}

/** Quantidade em kg do item da etiqueta (peso direto, ou preço total ÷ preço do kg). */
export function quantidadeDaEtiqueta(l: LeituraBalanca, precoKg: number): number | null {
  if (l.tipo === 'PESO') return Math.round(l.valor * 1000) / 1000;
  if (!(precoKg > 0)) return null;
  return Math.round((l.valor / precoKg) * 1000) / 1000;
}

const CHAVE = 'nexus_balanca_config';
export function lerConfigLocal(): ConfigBalanca {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE) || 'null');
    if (v && Array.isArray(v.prefixos) && [4, 5, 6].includes(v.digitosCodigo)) return v;
  } catch { /* sem armazenamento: usa o padrão */ }
  return BALANCA_PADRAO;
}
export function guardarConfigLocal(cfg: ConfigBalanca) {
  try { localStorage.setItem(CHAVE, JSON.stringify(cfg)); } catch { /* ignora */ }
}
