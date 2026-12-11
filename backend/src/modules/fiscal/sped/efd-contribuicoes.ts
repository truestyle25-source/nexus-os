/**
 * Fase 2 — EFD-Contribuições (PIS/COFINS), leiaute 006 (Guia Prático 1.35).
 *
 * Um arquivo por empresa (matriz), com cada estabelecimento no 0140/C010. Escrituração por documento
 * (C100 + C170 na NF-e; C100 + C175 na NFC-e) e apuração M200/M210 (PIS) e M600/M610 (COFINS)
 * pelas receitas com CST 01/02. Regime cumulativo (Lucro Presumido) completo; no não cumulativo
 * (Lucro Real) os créditos (M100/M500) não são gerados aqui — aviso para o contador completar no PVA.
 */
import { ArquivoSped, conferirArquivo, data, qtd, so, valor } from './formato.js';
import type { Contador, DocumentoFiscal, ItemCadastro, Participante } from './efd-icms-ipi.js';

export const LEIAUTE_EFD_CONTRIBUICOES: Record<string, number> = {
  '0000': 14, '0001': 2, '0100': 14, '0110': 5, '0140': 9, '0150': 13, '0190': 3, '0200': 12, '0990': 2,
  A001: 2, A990: 2,
  C001: 2, C010: 3, C100: 29, C170: 37, C175: 18, C990: 2,
  D001: 2, D990: 2, F001: 2, F990: 2, I001: 2, I990: 2,
  M001: 2, M200: 13, M210: 16, M600: 13, M610: 16, M990: 2,
  P001: 2, P990: 2,
  '1001': 2, '1990': 2,
  '9001': 2, '9900': 3, '9990': 2, '9999': 2,
};
export const VERSAO_LEIAUTE_EFD_CONTRIBUICOES = '006';

export interface EstabelecimentoContrib { codigo: string; nome: string; cnpj: string; uf: string; ie?: string | null; codigoMunicipio: string; documentos: DocumentoFiscal[] }
export interface DadosEfdContribuicoes {
  inicio: Date; fim: Date; nome: string; cnpj: string; uf: string; codigoMunicipio: string;
  regime: 'CUMULATIVO' | 'NAO_CUMULATIVO'; contador: Contador;
  estabelecimentos: EstabelecimentoContrib[]; participantes: Participante[]; itens: ItemCadastro[];
}

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const TRIBUTADAS = new Set(['01', '02']);

export function gerarEfdContribuicoes(d: DadosEfdContribuicoes) {
  const erros: string[] = [];
  const avisos: string[] = [];
  if (so(d.cnpj).length !== 14) erros.push('CNPJ da empresa.');
  if (so(d.codigoMunicipio).length !== 7) erros.push('Código IBGE do município da empresa (7 dígitos).');
  if (!d.contador.nome || so(d.contador.cpf).length !== 11 || !d.contador.crc) erros.push('Dados do contador (nome, CPF e CRC) para o registro 0100.');
  if (d.regime === 'NAO_CUMULATIVO') avisos.push('Lucro Real (não cumulativo): os créditos de PIS/COFINS sobre compras (M100/M500) não são calculados pelo NEXUS; o contador completa no PVA.');

  // Só saídas no cumulativo; entradas também no não cumulativo (base dos créditos).
  const docsDe = (e: EstabelecimentoContrib) => e.documentos.filter((x) => x.operacao === 'SAIDA' || d.regime === 'NAO_CUMULATIVO')
    .sort((x, y) => x.dataEmissao.getTime() - y.dataEmissao.getTime() || x.numero.localeCompare(y.numero));
  const todos = d.estabelecimentos.flatMap(docsDe);

  const a = new ArquivoSped(LEIAUTE_EFD_CONTRIBUICOES);
  a.reg('0000', VERSAO_LEIAUTE_EFD_CONTRIBUICOES, '0', '', '', data(d.inicio), data(d.fim), d.nome.slice(0, 100), so(d.cnpj), d.uf, so(d.codigoMunicipio), '', '00', '2');
  a.reg('0001', '0');
  const c = d.contador;
  a.reg('0100', c.nome.slice(0, 100), so(c.cpf), c.crc, so(c.cnpj), so(c.cep), (c.endereco ?? '').slice(0, 60), (c.numero ?? '').slice(0, 10), '', (c.bairro ?? '').slice(0, 60), so(c.telefone).slice(-11), '', c.email ?? '', so(c.codigoMunicipio));
  a.reg('0110', d.regime === 'CUMULATIVO' ? '2' : '1', d.regime === 'CUMULATIVO' ? '' : '1', '1', d.regime === 'CUMULATIVO' ? '9' : '');

  const partsUsados = new Set(todos.filter((x) => x.situacao === 'REGULAR' && x.participante).map((x) => x.participante!));
  const itensUsados = new Set(todos.filter((x) => x.situacao === 'REGULAR' && x.modelo === '55').flatMap((x) => x.itens.map((i) => i.codigo)));
  for (const e of d.estabelecimentos) {
    if (so(e.cnpj).length !== 14) erros.push(`CNPJ do estabelecimento ${e.nome}.`);
    a.reg('0140', e.codigo, e.nome.slice(0, 100), so(e.cnpj), e.uf, so(e.ie), so(e.codigoMunicipio), '', '');
    const docsE = docsDe(e).filter((x) => x.situacao === 'REGULAR');
    for (const p of d.participantes.filter((x) => docsE.some((doc) => doc.participante === x.codigo))) {
      const cnpj = so(p.cnpj); const cpf = so(p.cpf);
      a.reg('0150', p.codigo, p.nome.slice(0, 100), '1058', cnpj.length === 14 ? cnpj : '', cnpj.length === 14 ? '' : cpf, so(p.ie), so(p.codigoMunicipio), '', (p.endereco ?? '').slice(0, 60), (p.numero ?? '').slice(0, 10), '', (p.bairro ?? '').slice(0, 60));
    }
    const cad = d.itens.filter((i) => docsE.some((doc) => doc.modelo === '55' && doc.itens.some((x) => x.codigo === i.codigo)));
    for (const u of [...new Set(cad.map((i) => i.unidade))].sort()) a.reg('0190', u.slice(0, 6), u);
    for (const i of cad) a.reg('0200', i.codigo, i.descricao.slice(0, 120), /^\d{8,14}$/.test(so(i.codigoBarras)) ? so(i.codigoBarras) : '', '', i.unidade.slice(0, 6), i.tipo, so(i.ncm), '', so(i.ncm).slice(0, 2), '', i.aliquotaIcms != null ? valor(i.aliquotaIcms) : '');
  }
  for (const pu of partsUsados) if (!d.participantes.some((p) => p.codigo === pu)) erros.push(`Participante ${pu} sem cadastro.`);
  for (const cod of itensUsados) if (!d.itens.some((i) => i.codigo === cod)) erros.push(`Item ${cod} sem cadastro (0200).`);
  a.encerrarBloco('0');

  a.reg('A001', '1'); a.encerrarBloco('A');

  // Apuração: receita por CST + alíquota.
  type Linha = { receita: number; base: number; aliq: number; valor: number };
  const pis = new Map<number, Linha>(); const cofins = new Map<number, Linha>();
  let receitaBruta = 0;
  const somar = (m: Map<number, Linha>, aliq: number, base: number, v: number) => {
    const l = m.get(aliq) ?? { receita: 0, base: 0, aliq, valor: 0 };
    l.base += base; l.valor += v; l.receita += base; m.set(aliq, l);
  };

  a.reg('C001', todos.length ? '0' : '1');
  for (const e of d.estabelecimentos) {
    const docs = docsDe(e);
    if (!docs.length) continue;
    a.reg('C010', so(e.cnpj), '2');
    for (const doc of docs) {
      const indOper = doc.operacao === 'ENTRADA' ? '0' : '1';
      const indEmit = doc.emissao === 'PROPRIA' ? '0' : '1';
      if (doc.situacao === 'CANCELADO') { a.reg('C100', indOper, indEmit, '', doc.modelo, '02', doc.serie, doc.numero, doc.chave, ...Array(20).fill('')); continue; }
      const t = doc.itens.reduce((s, i) => ({ bc: s.bc + i.baseIcms, icms: s.icms + i.icms, pis: s.pis + i.pis, cofins: s.cofins + i.cofins }), { bc: 0, icms: 0, pis: 0, cofins: 0 });
      const nfce = doc.modelo === '65';
      a.reg('C100', indOper, indEmit, nfce ? '' : doc.participante ?? '', doc.modelo, '00', doc.serie, doc.numero, doc.chave, data(doc.dataEmissao), nfce ? '' : data(doc.dataEntradaSaida ?? doc.dataEmissao),
        valor(doc.valorTotal), doc.pagamento === 'A_VISTA' ? '0' : doc.pagamento === 'A_PRAZO' ? '1' : '2', valor(doc.desconto), valor(0), valor(doc.mercadorias), doc.frete > 0 ? '0' : '9', valor(doc.frete), valor(0),
        valor(doc.outras), valor(t.bc), valor(t.icms), valor(0), valor(0), valor(0), valor(t.pis), valor(t.cofins), valor(0), valor(0));
      if (nfce) {
        const grupos = new Map<string, { cfop: string; opr: number; desc: number; cstPis: string; bcPis: number; aPis: number; pis: number; cstCof: string; bcCof: number; aCof: number; cof: number }>();
        for (const i of doc.itens) {
          const k = `${i.cfop}|${i.cstPis}|${i.aliquotaPis}|${i.cstCofins}|${i.aliquotaCofins}`;
          const g = grupos.get(k) ?? { cfop: i.cfop, opr: 0, desc: 0, cstPis: i.cstPis, bcPis: 0, aPis: i.aliquotaPis, pis: 0, cstCof: i.cstCofins, bcCof: 0, aCof: i.aliquotaCofins, cof: 0 };
          g.opr += i.valor - i.desconto; g.desc += i.desconto; g.bcPis += i.basePis; g.pis += i.pis; g.bcCof += i.baseCofins; g.cof += i.cofins;
          grupos.set(k, g);
        }
        for (const g of grupos.values()) a.reg('C175', g.cfop, valor(g.opr), valor(g.desc), g.cstPis, valor(g.bcPis), valor(g.aPis, 4), '', '', valor(g.pis), g.cstCof, valor(g.bcCof), valor(g.aCof, 4), '', '', valor(g.cof), '', '');
      } else {
        doc.itens.forEach((i, n) => a.reg('C170', n + 1, i.codigo, '', qtd(i.quantidade), i.unidade.slice(0, 6), valor(i.valor), valor(i.desconto), '0', i.cstIcms, i.cfop, '', valor(i.baseIcms), valor(i.aliquotaIcms), valor(i.icms),
          valor(0), valor(0), valor(0), '', '', '', '', '', valor(0), i.cstPis, valor(i.basePis), valor(i.aliquotaPis, 4), '', '', valor(i.pis), i.cstCofins, valor(i.baseCofins), valor(i.aliquotaCofins, 4), '', '', valor(i.cofins), ''));
      }
      if (doc.operacao === 'SAIDA') {
        for (const i of doc.itens) {
          receitaBruta += i.valor - i.desconto;
          if (TRIBUTADAS.has(i.cstPis)) somar(pis, i.aliquotaPis, i.basePis, i.pis);
          if (TRIBUTADAS.has(i.cstCofins)) somar(cofins, i.aliquotaCofins, i.baseCofins, i.cofins);
        }
      }
    }
  }
  a.encerrarBloco('C');
  for (const b of ['D', 'F', 'I']) { a.reg(`${b}001`, '1'); a.encerrarBloco(b); }

  const totPis = r2([...pis.values()].reduce((s, l) => s + l.valor, 0));
  const totCof = r2([...cofins.values()].reduce((s, l) => s + l.valor, 0));
  const cum = d.regime === 'CUMULATIVO';
  a.reg('M001', '0');
  const m200 = (tot: number) => cum
    ? [valor(0), valor(0), valor(0), valor(0), valor(0), valor(0), valor(0), valor(tot), valor(0), valor(0), valor(tot), valor(tot)]
    : [valor(tot), valor(0), valor(0), valor(tot), valor(0), valor(0), valor(tot), valor(0), valor(0), valor(0), valor(0), valor(tot)];
  a.reg('M200', ...m200(totPis));
  for (const l of pis.values()) a.reg('M210', cum ? '51' : '01', valor(r2(receitaBruta)), valor(r2(l.base)), valor(0), valor(0), valor(r2(l.base)), valor(l.aliq, 4), '', '', valor(r2(l.valor)), valor(0), valor(0), valor(0), valor(0), valor(r2(l.valor)));
  a.reg('M600', ...m200(totCof));
  for (const l of cofins.values()) a.reg('M610', cum ? '51' : '01', valor(r2(receitaBruta)), valor(r2(l.base)), valor(0), valor(0), valor(r2(l.base)), valor(l.aliq, 4), '', '', valor(r2(l.valor)), valor(0), valor(0), valor(0), valor(0), valor(r2(l.valor)));
  a.encerrarBloco('M');
  a.reg('P001', '1'); a.encerrarBloco('P');
  a.reg('1001', '1'); a.encerrarBloco('1');

  const texto = a.fechar();
  erros.push(...a.erros, ...conferirArquivo(texto, LEIAUTE_EFD_CONTRIBUICOES));
  return { texto, erros: [...new Set(erros)], avisos, apuracao: { receitaBruta: r2(receitaBruta), pis: totPis, cofins: totCof } };
}
