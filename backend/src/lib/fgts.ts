/**
 * FGTS — cálculo do depósito mensal, do 13º e da rescisão (FONTE ÚNICA).
 *
 * O FGTS NÃO é desconto do empregado: é um depósito que a EMPRESA faz na conta
 * vinculada dele. Por isso não mexe no líquido do holerite; aparece como
 * informação ("FGTS do mês") e como o valor a recolher na guia do FGTS Digital.
 *
 * REGRAS (Lei 8.036/90 e CLT)
 * ---------------------------
 *   • Alíquota: 8% da remuneração (art. 15). Aprendiz: 2% (art. 15 §7º).
 *     Estagiário e PJ não têm FGTS (não são empregados).
 *   • Incide sobre: salário, horas extras, adicionais, comissões, gratificações,
 *     DSR, 13º salário (cada parcela, no mês em que é paga), férias GOZADAS + 1/3,
 *     aviso prévio trabalhado ou indenizado (Súmula 305 do TST) e saldo de salário.
 *   • NÃO incide sobre: vale-alimentação/refeição (art. 457 §2º), vale-transporte,
 *     diárias, ajuda de custo, prêmios, PLR, salário-família, reembolsos, abono
 *     pecuniário e férias INDENIZADAS + 1/3 (OJ 195 da SDI-1 do TST).
 *   • Faltas e atrasos descontados reduzem a base (a remuneração devida é menor).
 *   • Recolhimento: guia do FGTS Digital até o dia 20 do mês seguinte.
 *   • Multa rescisória (art. 18 §1º e §2º; CLT art. 484-A): 40% na dispensa sem
 *     justa causa, 20% no acordo entre as partes; zero no pedido de demissão e na
 *     justa causa. A base é o total depositado durante o contrato (o "saldo para
 *     fins rescisórios" do extrato da Caixa) mais o FGTS da própria rescisão.
 *
 * DE ONDE VEM O SALDO PARA A MULTA
 * --------------------------------
 * O valor exato está no extrato da conta vinculada (com correção da Caixa). Quando
 * o RH informa esse valor, a multa é APURADA. Quando não informa, o NEXUS estima
 * pelo histórico: FGTS das folhas que ele processou e, para os meses anteriores ao
 * uso do sistema, o salário do cadastro. A estimativa é marcada como estimativa em
 * todo lugar (tela, termo), e some assim que o extrato é informado.
 */

const arred = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;

export type CategoriaFgts = 'EMPREGADO' | 'APRENDIZ' | 'SEM_FGTS';

export interface EnquadramentoFgts {
  categoria: CategoriaFgts;
  /** 0.08, 0.02 ou 0. */
  aliquota: number;
  rotulo: string;
}

const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Alíquota a partir do tipo de contrato do cadastro.
 *
 * Contrato vazio conta como CLT: é o padrão do cadastro e o caso de quase todo
 * funcionário. Estágio e PJ ficam sem FGTS; "Aprendiz" (jovem aprendiz) paga 2%.
 */
export function enquadrarFgts(tipoContrato: string | null | undefined): EnquadramentoFgts {
  const t = semAcento(String(tipoContrato ?? '')).toLowerCase().trim();
  if (t.includes('aprendiz')) return { categoria: 'APRENDIZ', aliquota: 0.02, rotulo: 'Aprendiz (2%)' };
  if (t.includes('estag') || t === 'pj' || t.includes('pessoa juridica') || t.includes('autonom')) {
    return { categoria: 'SEM_FGTS', aliquota: 0, rotulo: 'Sem FGTS (estágio/PJ)' };
  }
  return { categoria: 'EMPREGADO', aliquota: 0.08, rotulo: 'CLT (8%)' };
}

export type TipoVinculo = 'CLT' | 'APRENDIZ' | 'ESTAGIO' | 'PJ';

/**
 * Tipo de vínculo a partir do contrato do cadastro. Estagiário (Lei 11.788/08) e
 * PJ não são empregados: sem INSS de empregado, sem desconto de vale-transporte,
 * sem FGTS e sem 13º. Vazio conta como CLT, o padrão do cadastro.
 */
export function tipoDeVinculo(tipoContrato: string | null | undefined): TipoVinculo {
  const t = semAcento(String(tipoContrato ?? '')).toLowerCase().trim();
  if (t.includes('aprendiz')) return 'APRENDIZ';
  if (t.includes('estag')) return 'ESTAGIO';
  if (t === 'pj' || t.includes('pessoa juridica') || t.includes('autonom')) return 'PJ';
  return 'CLT';
}

/** true para CLT e aprendiz (empregados); false para estágio e PJ. */
export function ehEmpregado(tipoContrato: string | null | undefined): boolean {
  const v = tipoDeVinculo(tipoContrato);
  return v === 'CLT' || v === 'APRENDIZ';
}

/**
 * Palavras que, no código ou na descrição de um PROVENTO, indicam verba que NÃO
 * integra a remuneração para o FGTS. Comparadas sem acento e em maiúsculas.
 */
const PROVENTO_NAO_INCIDE = [
  'ALIMENTACAO', 'REFEICAO', 'TRANSPORTE', 'SALARIO_FAMILIA', 'SALARIO FAMILIA',
  'AJUDA_CUSTO', 'AJUDA_DE_CUSTO', 'AJUDA DE CUSTO', 'DIARIA', 'REEMBOLSO', 'PREMIO',
  'PLR', 'PARTICIPACAO NOS LUCROS', 'PARTICIPACAO_LUCROS', 'ABONO_PECUNIARIO',
  'ABONO PECUNIARIO', 'INDENIZ', 'BOLSA',
];

/** Descontos que reduzem a remuneração devida (e, portanto, a base do FGTS). */
const DESCONTO_REDUZ_BASE = ['FALTA', 'ATRASO', 'DSR'];

/** Observação gravada nas linhas de soma de lançamentos manuais (versões antigas). */
export const OBS_SOMA_MANUAL = /^Somat.ria dos lan.amentos manuais/;

export interface LancamentoParaFgts {
  codigo: string;
  descricao: string;
  tipo: 'PROVENTO' | 'DESCONTO' | string;
  valor: number | string | { toString(): string };
  observacoes?: string | null;
}

export interface ItemBaseFgts {
  codigo: string;
  descricao: string;
  valor: number;
  /** `soma` entra na base, `subtrai` reduz a base, `fora` não mexe na base. */
  efeito: 'soma' | 'subtrai' | 'fora';
}

export interface FgtsDaFolha {
  categoria: CategoriaFgts;
  aliquota: number;
  base: number;
  valor: number;
  itens: ItemBaseFgts[];
}

function contem(texto: string, lista: string[]): boolean {
  const t = semAcento(texto).toUpperCase();
  return lista.some((p) => t.includes(p));
}

/** Diz o que um lançamento faz com a base do FGTS. */
export function efeitoNaBaseFgts(l: LancamentoParaFgts): ItemBaseFgts['efeito'] {
  // Linha antiga de "soma dos manuais": repetia valores já lançados um a um.
  if (l.observacoes && OBS_SOMA_MANUAL.test(l.observacoes)) return 'fora';
  const texto = `${l.codigo} ${l.descricao}`;
  if (l.tipo === 'PROVENTO') {
    // Aviso prévio incide mesmo indenizado (Súmula 305 do TST).
    if (contem(texto, ['AVISO'])) return 'soma';
    return contem(texto, PROVENTO_NAO_INCIDE) ? 'fora' : 'soma';
  }
  if (l.tipo === 'DESCONTO') return contem(l.codigo, DESCONTO_REDUZ_BASE) ? 'subtrai' : 'fora';
  return 'fora';
}

/** FGTS de um funcionário numa competência, a partir dos lançamentos gravados. */
export function apurarFgtsDaFolha(lancamentos: LancamentoParaFgts[], tipoContrato: string | null | undefined): FgtsDaFolha {
  const enq = enquadrarFgts(tipoContrato);
  const itens: ItemBaseFgts[] = lancamentos.map((l) => ({
    codigo: l.codigo,
    descricao: l.descricao,
    valor: arred(Number(l.valor)),
    efeito: efeitoNaBaseFgts(l),
  }));
  const soma = itens.filter((i) => i.efeito === 'soma').reduce((s, i) => s + i.valor, 0);
  const sub = itens.filter((i) => i.efeito === 'subtrai').reduce((s, i) => s + i.valor, 0);
  const base = enq.aliquota > 0 ? arred(Math.max(0, soma - sub)) : 0;
  return { categoria: enq.categoria, aliquota: enq.aliquota, base, valor: arred(base * enq.aliquota), itens };
}

/** FGTS sobre um valor de 13º (cada parcela recolhe no mês em que é paga). */
export function fgtsSobreValor(valor: number, aliquota: number): number {
  return arred(Math.max(0, Number(valor) || 0) * aliquota);
}

/** Percentual da multa rescisória do FGTS por tipo de desligamento. */
export function percentualMultaFgts(tipo: string): number {
  if (tipo === 'sem-justa-causa') return 0.4;
  if (tipo === 'acordo') return 0.2; // CLT art. 484-A, I, "b"
  return 0; // pedido de demissão e justa causa
}

export interface EntradaFgtsRescisao {
  tipo: string;
  tipoContrato: string | null | undefined;
  /** Verbas da rescisão que integram a base do FGTS do mês. */
  saldoSalario: number;
  avisoPrevio: number;
  decimoTerceiro: number;
  /** Saldo para fins rescisórios informado pelo RH (extrato da Caixa). */
  saldoExtrato?: number | null;
  /** Depósitos do contrato estimados pelo histórico, usado sem extrato. */
  depositosEstimados: number;
}

export interface FgtsRescisao {
  aliquota: number;
  /** Base do FGTS do mês da rescisão (saldo de salário + aviso + 13º). */
  baseMes: number;
  /** FGTS a depositar sobre as verbas da rescisão. */
  fgtsMes: number;
  /** Depósitos do contrato antes da rescisão (extrato ou estimativa). */
  depositosContrato: number;
  origemSaldo: 'EXTRATO' | 'ESTIMADO';
  percentualMulta: number;
  /** Base da multa = depósitos do contrato + FGTS da rescisão. */
  baseMulta: number;
  multa: number;
  /** Total a recolher na guia rescisória (FGTS do mês + multa). */
  totalGuia: number;
}

/**
 * FGTS da rescisão. Férias indenizadas + 1/3 ficam de fora (não incidem).
 */
export function apurarFgtsRescisao(e: EntradaFgtsRescisao): FgtsRescisao {
  const { aliquota } = enquadrarFgts(e.tipoContrato);
  const baseMes = aliquota > 0 ? arred((e.saldoSalario || 0) + (e.avisoPrevio || 0) + (e.decimoTerceiro || 0)) : 0;
  const fgtsMes = arred(baseMes * aliquota);
  const temExtrato = e.saldoExtrato !== null && e.saldoExtrato !== undefined && Number.isFinite(Number(e.saldoExtrato));
  const depositosContrato = aliquota > 0
    ? arred(Math.max(0, temExtrato ? Number(e.saldoExtrato) : e.depositosEstimados || 0))
    : 0;
  const percentualMulta = aliquota > 0 ? percentualMultaFgts(e.tipo) : 0;
  const baseMulta = arred(depositosContrato + fgtsMes);
  const multa = arred(baseMulta * percentualMulta);
  return {
    aliquota,
    baseMes,
    fgtsMes,
    depositosContrato,
    origemSaldo: temExtrato ? 'EXTRATO' : 'ESTIMADO',
    percentualMulta,
    baseMulta,
    multa,
    totalGuia: arred(fgtsMes + multa),
  };
}

/**
 * Estimativa dos depósitos de FGTS de um contrato, mês a mês, até o mês ANTERIOR
 * ao desligamento (o mês do desligamento entra pelo saldo de salário da rescisão).
 *
 * Para cada mês: se o NEXUS tem a folha daquele mês, usa o FGTS dela; senão usa o
 * salário do cadastro × alíquota. Soma também o FGTS do 13º de cada ano completo
 * anterior ao do desligamento (o do ano do desligamento está na rescisão).
 * Não inclui a correção da Caixa (TR + 3% a.a. + distribuição de lucros): por isso
 * é estimativa e o extrato, quando informado, sempre prevalece.
 */
export function estimarDepositosFgts(args: {
  dataAdmissao: Date | null;
  dataDesligamento: Date;
  salario: number;
  tipoContrato: string | null | undefined;
  /** FGTS mensal já apurado pelo NEXUS, por competência AAAA-MM. */
  fgtsPorCompetencia: Map<string, number>;
  /** FGTS de 13º já apurado pelo NEXUS, por ano. */
  fgts13PorAno?: Map<number, number>;
}): { total: number; mesesNexus: number; mesesCadastro: number } {
  const { aliquota } = enquadrarFgts(args.tipoContrato);
  if (!args.dataAdmissao || aliquota === 0) return { total: 0, mesesNexus: 0, mesesCadastro: 0 };
  const adm = args.dataAdmissao;
  const des = args.dataDesligamento;
  const salario = Number(args.salario) || 0;
  let total = 0;
  let mesesNexus = 0;
  let mesesCadastro = 0;

  // Meses da admissão até o mês anterior ao desligamento. Usa os getters UTC
  // (datas `@db.Date` chegam como meia-noite UTC).
  let ano = adm.getUTCFullYear();
  let mes = adm.getUTCMonth();
  const anoFim = des.getUTCFullYear();
  const mesFim = des.getUTCMonth();
  const mesesPorAno = new Map<number, number>();
  while (ano < anoFim || (ano === anoFim && mes < mesFim)) {
    const comp = `${ano}-${String(mes + 1).padStart(2, '0')}`;
    const doNexus = args.fgtsPorCompetencia.get(comp);
    if (doNexus !== undefined) {
      total += doNexus;
      mesesNexus += 1;
    } else {
      // Mês da admissão: proporcional aos dias trabalhados (30 por mês comercial).
      let fracao = 1;
      if (ano === adm.getUTCFullYear() && mes === adm.getUTCMonth()) {
        fracao = Math.max(0, Math.min(30, 31 - adm.getUTCDate())) / 30;
      }
      total += salario * fracao * aliquota;
      mesesCadastro += 1;
    }
    mesesPorAno.set(ano, (mesesPorAno.get(ano) ?? 0) + 1);
    mes += 1;
    if (mes === 12) { mes = 0; ano += 1; }
  }
  // 13º dos anos anteriores ao do desligamento.
  for (const [a, meses] of mesesPorAno) {
    if (a >= anoFim) continue;
    const doNexus = args.fgts13PorAno?.get(a);
    total += doNexus !== undefined ? doNexus : (salario / 12) * Math.min(12, meses) * aliquota;
  }
  return { total: arred(total), mesesNexus, mesesCadastro };
}
