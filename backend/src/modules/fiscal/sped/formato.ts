/**
 * Fase 2 — formato comum dos arquivos do SPED (EFD ICMS/IPI e EFD-Contribuições):
 * linhas "|REG|campo|campo|", datas ddmmaaaa, números com vírgula, CRLF, encerramento (bloco 9)
 * com a contagem de cada registro. Cada registro é conferido contra o número de campos do leiaute.
 */
export type Campo = string | number | null | undefined;

const limpar = (v: string) => v.replace(/[|\r\n]+/g, ' ').trim();

export function data(d: Date | null | undefined): string {
  if (!d) return '';
  // Data no fuso de Brasília (UTC-3): é a data que vale para o fisco.
  const b = new Date(d.getTime() - 3 * 3600_000);
  return `${String(b.getUTCDate()).padStart(2, '0')}${String(b.getUTCMonth() + 1).padStart(2, '0')}${b.getUTCFullYear()}`;
}
export function valor(v: number | null | undefined, casas = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  return (Math.round(v * 10 ** casas) / 10 ** casas).toFixed(casas).replace('.', ',');
}
export const qtd = (v: number | null | undefined) => valor(v, 3);
export const so = (v: unknown) => String(v ?? '').replace(/\D/g, '');

export class ArquivoSped {
  private linhas: string[] = [];
  private contagem = new Map<string, number>();
  private porBloco = new Map<string, number>();
  readonly erros: string[] = [];

  constructor(private readonly leiaute: Record<string, number>) {}

  reg(registro: string, ...campos: Campo[]): void {
    const esperado = this.leiaute[registro];
    if (esperado === undefined) this.erros.push(`Registro ${registro} fora do leiaute.`);
    else if (campos.length + 1 !== esperado) this.erros.push(`Registro ${registro}: ${campos.length + 1} campos, o leiaute pede ${esperado}.`);
    const texto = campos.map((c) => (c === null || c === undefined ? '' : limpar(String(c))));
    this.linhas.push(`|${registro}|${texto.join('|')}|`);
    this.contagem.set(registro, (this.contagem.get(registro) ?? 0) + 1);
    const bloco = registro[0];
    this.porBloco.set(bloco, (this.porBloco.get(bloco) ?? 0) + 1);
  }

  /** Encerra o bloco com o registro X990 (quantidade de linhas do bloco, contando o próprio X990). */
  encerrarBloco(bloco: string): void {
    const n = (this.porBloco.get(bloco) ?? 0) + 1;
    this.reg(`${bloco}990`, n);
  }

  /** Bloco 9: 9001, 9900 para cada registro, 9990 e 9999. */
  fechar(): string {
    this.reg('9001', '0');
    const tipos = [...this.contagem.keys()];
    // 9900 informa também 9900, 9990 e 9999.
    const total9900 = tipos.length + 3;
    for (const t of tipos) this.reg('9900', t, this.contagem.get(t));
    for (const t of ['9900', '9990', '9999']) this.reg('9900', t, t === '9900' ? total9900 : 1);
    const linhas9 = (this.porBloco.get('9') ?? 0) + 2; // + 9990 e 9999
    this.reg('9990', linhas9);
    this.reg('9999', this.linhas.length + 1);
    return this.linhas.join('\r\n') + '\r\n';
  }

  get totalDeLinhas(): number { return this.linhas.length; }
  quantos(registro: string): number { return this.contagem.get(registro) ?? 0; }
}

/** Confere um arquivo pronto: números do 9900/9990/9999 batem com o conteúdo, campos por registro. */
export function conferirArquivo(texto: string, leiaute: Record<string, number>): string[] {
  const erros: string[] = [];
  const linhas = texto.split('\r\n').filter(Boolean);
  const cont = new Map<string, number>();
  for (const [i, l] of linhas.entries()) {
    if (!l.startsWith('|') || !l.endsWith('|')) { erros.push(`Linha ${i + 1} fora do formato.`); continue; }
    const campos = l.slice(1, -1).split('|');
    const reg = campos[0];
    cont.set(reg, (cont.get(reg) ?? 0) + 1);
    if (leiaute[reg] !== undefined && campos.length !== leiaute[reg]) erros.push(`Linha ${i + 1} (${reg}): ${campos.length} campos, leiaute ${leiaute[reg]}.`);
  }
  for (const l of linhas.filter((x) => x.startsWith('|9900|'))) {
    const [, , reg, n] = l.split('|');
    if ((cont.get(reg) ?? 0) !== Number(n)) erros.push(`9900 de ${reg} diz ${n}, o arquivo tem ${cont.get(reg) ?? 0}.`);
  }
  const ultima = linhas.at(-1)?.split('|') ?? [];
  if (ultima[1] !== '9999' || Number(ultima[2]) !== linhas.length) erros.push('9999 não bate com o total de linhas.');
  for (const l of linhas.filter((x) => /^\|[A-Z0-9]990\|/.test(x))) {
    const bloco = l[1];
    const n = Number(l.split('|')[2]);
    const reais = linhas.filter((x) => x[1] === bloco).length;
    if (n !== reais) erros.push(`${bloco}990 diz ${n}, o bloco tem ${reais}.`);
  }
  return erros;
}
