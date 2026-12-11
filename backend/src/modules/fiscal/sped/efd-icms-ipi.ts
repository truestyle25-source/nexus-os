/**
 * Fase 2 — EFD ICMS/IPI (SPED Fiscal), leiaute 020 (vigente em 2026, Guia Prático 3.2.x).
 *
 * Gera o arquivo do mês de UM estabelecimento (CNPJ/IE) a partir das notas que o NEXUS emitiu
 * (cópia exata guardada no envio) e das notas de entrada importadas pelo XML do fornecedor.
 * Blocos: 0 (abertura e cadastros), B/D/G/K (sem movimento), C (C100/C170/C190), E (apuração
 * E100/E110/E116), H (inventário, quando pedido), 1 (1010) e 9 (encerramento).
 *
 * O arquivo é conferido (campos por registro, contagens) antes de sair; mesmo assim, deve passar
 * pelo validador oficial (PVA da Receita) antes da transmissão — o contador assina e transmite.
 */
import { ArquivoSped, conferirArquivo, data, qtd, so, valor } from './formato.js';

/** Número de campos (incluindo o REG) de cada registro usado, pelo leiaute 020. */
export const LEIAUTE_EFD_ICMS_IPI: Record<string, number> = {
  '0000': 15, '0001': 2, '0005': 10, '0100': 14, '0150': 13, '0190': 3, '0200': 13, '0990': 2,
  B001: 2, B990: 2,
  C001: 2, C100: 29, C170: 38, C190: 12, C990: 2,
  D001: 2, D990: 2,
  E001: 2, E100: 3, E110: 15, E116: 10, E990: 2,
  G001: 2, G990: 2,
  H001: 2, H005: 4, H010: 11, H990: 2,
  K001: 2, K990: 2,
  '1001': 2, '1010': 14, '1990': 2,
  '9001': 2, '9900': 3, '9990': 2, '9999': 2,
};
export const VERSAO_LEIAUTE_EFD_ICMS_IPI = '020';

export interface Estabelecimento {
  nome: string; fantasia?: string | null; cnpj: string; uf: string; ie: string; codigoMunicipio: string; im?: string | null;
  cep?: string | null; endereco?: string | null; numero?: string | null; bairro?: string | null; telefone?: string | null; email?: string | null;
  perfil: 'A' | 'B' | 'C'; simples: boolean;
}
export interface Contador {
  nome: string; cpf: string; crc: string; cnpj?: string | null; cep?: string | null; endereco?: string | null; numero?: string | null;
  bairro?: string | null; telefone?: string | null; email?: string | null; codigoMunicipio?: string | null;
}
export interface Participante { codigo: string; nome: string; cnpj?: string | null; cpf?: string | null; ie?: string | null; codigoMunicipio: string; endereco?: string | null; numero?: string | null; bairro?: string | null }
export interface ItemCadastro { codigo: string; descricao: string; codigoBarras?: string | null; unidade: string; tipo: string; ncm?: string | null; aliquotaIcms?: number | null; cest?: string | null }
export interface ItemDoc {
  codigo: string; quantidade: number; unidade: string; valor: number; desconto: number; frete?: number; outras?: number;
  cstIcms: string; cfop: string; baseIcms: number; aliquotaIcms: number; icms: number; reducao?: number;
  cstPis: string; basePis: number; aliquotaPis: number; pis: number; cstCofins: string; baseCofins: number; aliquotaCofins: number; cofins: number;
  ipi?: number; cstIpi?: string | null;
}
export interface DocumentoFiscal {
  operacao: 'ENTRADA' | 'SAIDA'; emissao: 'PROPRIA' | 'TERCEIROS'; modelo: '55' | '65'; situacao: 'REGULAR' | 'CANCELADO';
  serie: string; numero: string; chave: string; dataEmissao: Date; dataEntradaSaida?: Date | null; participante?: string | null;
  valorTotal: number; desconto: number; mercadorias: number; frete: number; outras: number; pagamento: 'A_VISTA' | 'A_PRAZO' | 'OUTROS';
  itens: ItemDoc[];
  /** Notas de entrada de terceiros e as próprias de entrada (devolução) levam C170. */
  comItens: boolean;
}
export interface Inventario { data: Date; itens: Array<{ codigo: string; unidade: string; quantidade: number; valorUnitario: number }> }

export interface DadosEfdIcmsIpi {
  inicio: Date; fim: Date; finalidade: 'ORIGINAL' | 'SUBSTITUTO';
  estabelecimento: Estabelecimento; contador: Contador;
  participantes: Participante[]; itens: ItemCadastro[]; documentos: DocumentoFiscal[];
  saldoCredorAnterior: number; codigoReceitaIcms?: string | null; vencimentoIcms?: Date | null;
  inventario?: Inventario | null;
}

const IND_PGTO = { A_VISTA: '0', A_PRAZO: '1', OUTROS: '2' } as const;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * CST_ICMS do SPED (3 dígitos): origem + CST da tabela B (regime normal, ex.: 0 + 00 = 000);
 * nas notas do Simples o próprio CSOSN (101, 102, 500…), como orienta o Guia Prático.
 */
export function cstSped(origem: number | string | null | undefined, cst: string): string {
  const c = so(cst);
  if (c.length === 3) return c;
  return `${so(origem).slice(0, 1) || '0'}${c.padStart(2, '0').slice(-2)}`;
}

export function gerarEfdIcmsIpi(d: DadosEfdIcmsIpi): { texto: string; erros: string[]; avisos: string[]; apuracao: { debitos: number; creditos: number; saldoApurado: number; recolher: number; saldoCredorTransportar: number } } {
  const erros: string[] = [];
  const avisos: string[] = [];
  const e = d.estabelecimento;
  if (so(e.cnpj).length !== 14) erros.push('CNPJ do estabelecimento.');
  if (!so(e.ie)) erros.push('Inscrição estadual do estabelecimento (EFD ICMS/IPI é por IE).');
  if (so(e.codigoMunicipio).length !== 7) erros.push('Código IBGE do município do estabelecimento (7 dígitos).');
  if (e.uf.length !== 2) erros.push('UF do estabelecimento.');
  if (!d.contador.nome || so(d.contador.cpf).length !== 11 || !d.contador.crc) erros.push('Dados do contador (nome, CPF e CRC) para o registro 0100.');
  if (e.simples) avisos.push('Empresa do Simples Nacional: em regra é dispensada da EFD ICMS/IPI (só entrega se o estado exigir). Confirme com o contador.');

  const a = new ArquivoSped(LEIAUTE_EFD_ICMS_IPI);
  // ---------------- Bloco 0
  a.reg('0000', VERSAO_LEIAUTE_EFD_ICMS_IPI, d.finalidade === 'ORIGINAL' ? '0' : '1', data(d.inicio), data(d.fim), e.nome.slice(0, 100), so(e.cnpj), '', e.uf, so(e.ie), so(e.codigoMunicipio), e.im ?? '', '', e.perfil, '1');
  a.reg('0001', '0');
  a.reg('0005', (e.fantasia ?? e.nome).slice(0, 60), so(e.cep), (e.endereco ?? '').slice(0, 60), (e.numero ?? 'SN').slice(0, 10), '', (e.bairro ?? '').slice(0, 60), so(e.telefone).slice(-11), '', e.email ?? '');
  const c = d.contador;
  a.reg('0100', c.nome.slice(0, 100), so(c.cpf), c.crc, so(c.cnpj), so(c.cep), (c.endereco ?? '').slice(0, 60), (c.numero ?? '').slice(0, 10), '', (c.bairro ?? '').slice(0, 60), so(c.telefone).slice(-11), '', c.email ?? '', so(c.codigoMunicipio));

  const documentos = [...d.documentos].sort((x, y) => x.dataEmissao.getTime() - y.dataEmissao.getTime() || x.numero.localeCompare(y.numero));
  const partsUsados = new Set(documentos.map((doc) => doc.participante).filter((p): p is string => !!p && documentos.some((x) => x.participante === p && x.situacao === 'REGULAR')));
  for (const p of d.participantes.filter((x) => partsUsados.has(x.codigo))) {
    if (so(p.codigoMunicipio).length !== 7) erros.push(`Código IBGE do município do participante ${p.nome}.`);
    const cnpj = so(p.cnpj); const cpf = so(p.cpf);
    a.reg('0150', p.codigo, p.nome.slice(0, 100), '1058', cnpj.length === 14 ? cnpj : '', cnpj.length === 14 ? '' : cpf, so(p.ie), so(p.codigoMunicipio), '', (p.endereco ?? '').slice(0, 60), (p.numero ?? '').slice(0, 10), '', (p.bairro ?? '').slice(0, 60));
  }
  for (const pu of partsUsados) if (!d.participantes.some((p) => p.codigo === pu)) erros.push(`Participante ${pu} sem cadastro.`);

  const itensUsados = new Set<string>();
  for (const doc of documentos) if (doc.comItens && doc.situacao === 'REGULAR') for (const i of doc.itens) itensUsados.add(i.codigo);
  for (const i of d.inventario?.itens ?? []) itensUsados.add(i.codigo);
  const cadastro = d.itens.filter((i) => itensUsados.has(i.codigo));
  const unidades = new Map<string, string>();
  for (const i of cadastro) unidades.set(i.unidade, i.unidade);
  for (const doc of documentos) if (doc.comItens) for (const i of doc.itens) unidades.set(i.unidade, i.unidade);
  for (const u of [...unidades.keys()].sort()) a.reg('0190', u.slice(0, 6), u === 'UN' ? 'UNIDADE' : u === 'KG' ? 'QUILOGRAMA' : u === 'L' || u === 'LT' ? 'LITRO' : u === 'CX' ? 'CAIXA' : u);
  for (const i of cadastro) {
    a.reg('0200', i.codigo, i.descricao.slice(0, 120), /^\d{8,14}$/.test(so(i.codigoBarras)) ? so(i.codigoBarras) : '', '', i.unidade.slice(0, 6), i.tipo, so(i.ncm), '', so(i.ncm).slice(0, 2), '', i.aliquotaIcms != null ? valor(i.aliquotaIcms) : '', so(i.cest));
  }
  for (const cod of itensUsados) if (!cadastro.some((i) => i.codigo === cod)) erros.push(`Item ${cod} sem cadastro (0200).`);
  a.encerrarBloco('0');

  // ---------------- Bloco B (ISS do DF) — sem movimento
  a.reg('B001', '1'); a.encerrarBloco('B');

  // ---------------- Bloco C
  let debitos = 0; let creditos = 0;
  a.reg('C001', documentos.length ? '0' : '1');
  for (const doc of documentos) {
    const indOper = doc.operacao === 'ENTRADA' ? '0' : '1';
    const indEmit = doc.emissao === 'PROPRIA' ? '0' : '1';
    if (doc.situacao === 'CANCELADO') {
      // Cancelada: só REG, IND_OPER, IND_EMIT, COD_MOD, COD_SIT, SER, NUM_DOC e CHV_NFE.
      a.reg('C100', indOper, indEmit, '', doc.modelo, '02', doc.serie, doc.numero, doc.chave, ...Array(20).fill(''));
      continue;
    }
    if (so(doc.chave).length !== 44) erros.push(`Nota ${doc.numero}: chave de acesso inválida.`);
    const tot = doc.itens.reduce((s, i) => ({ bc: s.bc + i.baseIcms, icms: s.icms + i.icms, pis: s.pis + i.pis, cofins: s.cofins + i.cofins, ipi: s.ipi + (i.ipi ?? 0) }), { bc: 0, icms: 0, pis: 0, cofins: 0, ipi: 0 });
    const nfce = doc.modelo === '65';
    a.reg('C100', indOper, indEmit, nfce ? '' : doc.participante ?? '', doc.modelo, '00', doc.serie, doc.numero, doc.chave, data(doc.dataEmissao), nfce ? '' : data(doc.dataEntradaSaida ?? doc.dataEmissao),
      valor(doc.valorTotal), IND_PGTO[doc.pagamento], valor(doc.desconto), nfce ? '' : valor(0), valor(doc.mercadorias), nfce ? '' : doc.frete > 0 ? '0' : '9', nfce ? '' : valor(doc.frete), nfce ? '' : valor(0),
      nfce ? '' : valor(doc.outras), valor(tot.bc), valor(tot.icms), nfce ? '' : valor(0), nfce ? '' : valor(0), nfce ? '' : valor(tot.ipi), nfce ? '' : valor(tot.pis), nfce ? '' : valor(tot.cofins), nfce ? '' : valor(0), nfce ? '' : valor(0));
    if (doc.comItens) {
      doc.itens.forEach((i, n) => {
        a.reg('C170', n + 1, i.codigo, '', qtd(i.quantidade), i.unidade.slice(0, 6), valor(i.valor), valor(i.desconto), '0', i.cstIcms, i.cfop, '', valor(i.baseIcms), valor(i.aliquotaIcms), valor(i.icms),
          valor(0), valor(0), valor(0), '', i.cstIpi ?? '', '', '', '', valor(i.ipi ?? 0), i.cstPis, valor(i.basePis), valor(i.aliquotaPis, 4), '', '', valor(i.pis), i.cstCofins, valor(i.baseCofins), valor(i.aliquotaCofins, 4), '', '', valor(i.cofins), '', valor(0));
      });
    }
    // C190: consolidação por CST + CFOP + alíquota.
    const grupos = new Map<string, { cst: string; cfop: string; aliq: number; opr: number; bc: number; icms: number; red: number; ipi: number }>();
    for (const i of doc.itens) {
      const k = `${i.cstIcms}|${i.cfop}|${i.aliquotaIcms}`;
      const g = grupos.get(k) ?? { cst: i.cstIcms, cfop: i.cfop, aliq: i.aliquotaIcms, opr: 0, bc: 0, icms: 0, red: 0, ipi: 0 };
      g.opr += i.valor - i.desconto + (i.frete ?? 0) + (i.outras ?? 0) + (i.ipi ?? 0); g.bc += i.baseIcms; g.icms += i.icms; g.red += i.reducao ?? 0; g.ipi += i.ipi ?? 0;
      grupos.set(k, g);
    }
    for (const g of grupos.values()) {
      a.reg('C190', g.cst, g.cfop, valor(g.aliq), valor(g.opr), valor(g.bc), valor(g.icms), valor(0), valor(0), valor(g.red), valor(g.ipi), '');
      if (doc.operacao === 'SAIDA') debitos += g.icms;
      else creditos += g.icms;
    }
  }
  a.encerrarBloco('C');

  // ---------------- Bloco D (transporte/comunicação) — sem movimento
  a.reg('D001', '1'); a.encerrarBloco('D');

  // ---------------- Bloco E — apuração do ICMS próprio
  debitos = r2(debitos); creditos = r2(creditos);
  const saldoApurado = r2(Math.max(0, debitos - creditos - d.saldoCredorAnterior));
  const saldoCredorTransportar = r2(Math.max(0, creditos + d.saldoCredorAnterior - debitos));
  a.reg('E001', '0');
  a.reg('E100', data(d.inicio), data(d.fim));
  a.reg('E110', valor(debitos), valor(0), valor(0), valor(0), valor(creditos), valor(0), valor(0), valor(0), valor(d.saldoCredorAnterior), valor(saldoApurado), valor(0), valor(saldoApurado), valor(saldoCredorTransportar), valor(0));
  if (saldoApurado > 0) {
    if (!d.codigoReceitaIcms) erros.push('Código de receita do ICMS (Central › Focus NFe › avançadas) para o registro E116.');
    const mesRef = `${String(d.inicio.getUTCMonth() + 1).padStart(2, '0')}${d.inicio.getUTCFullYear()}`;
    a.reg('E116', '000', valor(saldoApurado), data(d.vencimentoIcms ?? null), d.codigoReceitaIcms ?? '', '', '', '', '', mesRef);
  }
  a.encerrarBloco('E');

  // ---------------- Bloco G (CIAP) — sem movimento
  a.reg('G001', '1'); a.encerrarBloco('G');

  // ---------------- Bloco H — inventário
  if (d.inventario && d.inventario.itens.length) {
    a.reg('H001', '0');
    const itens = d.inventario.itens.filter((i) => i.quantidade > 0);
    const total = r2(itens.reduce((s, i) => s + r2(i.quantidade * i.valorUnitario), 0));
    a.reg('H005', data(d.inventario.data), valor(total), '01');
    for (const i of itens) a.reg('H010', i.codigo, i.unidade.slice(0, 6), qtd(i.quantidade), valor(i.valorUnitario, 6), valor(r2(i.quantidade * i.valorUnitario)), '0', '', '', '', '');
  } else a.reg('H001', '1');
  a.encerrarBloco('H');

  // ---------------- Bloco K (produção) — comércio: sem movimento
  a.reg('K001', '1'); a.encerrarBloco('K');

  // ---------------- Bloco 1
  a.reg('1001', '0');
  a.reg('1010', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N', 'N');
  a.encerrarBloco('1');

  const texto = a.fechar();
  erros.push(...a.erros, ...conferirArquivo(texto, LEIAUTE_EFD_ICMS_IPI));
  return { texto, erros: [...new Set(erros)], avisos, apuracao: { debitos, creditos, saldoApurado, recolher: saldoApurado, saldoCredorTransportar } };
}
