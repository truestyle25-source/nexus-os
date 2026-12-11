/**
 * Fase 2 — impostos por item (ICMS/PIS/COFINS/IBS/CBS) e arquivos do SPED (estrutura conferida
 * campo a campo contra o leiaute; contagens do bloco 9).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impostosDoItem, totaisIbsCbs, vigenciaIbsCbs } from '../src/modules/fiscal/tributos.js';
import { gerarEfdIcmsIpi, LEIAUTE_EFD_ICMS_IPI, cstSped, type DadosEfdIcmsIpi } from '../src/modules/fiscal/sped/efd-icms-ipi.js';
import { gerarEfdContribuicoes, LEIAUTE_EFD_CONTRIBUICOES } from '../src/modules/fiscal/sped/efd-contribuicoes.js';
import { conferirArquivo, data, valor } from '../src/modules/fiscal/sped/formato.js';
import { cfopEntrada, periodoDoMes } from '../src/modules/fiscal/sped/sped.service.js';

test('ICMS regime normal: CST 00 calcula, 20 reduz a base, sem alíquota vai para "faltam dados"', () => {
  const a = impostosDoItem({ nome: 'Arroz', simples: false, fiscal: { cstIcms: '00', aliquotaIcms: 18, cstPis: '01', aliquotaPis: 0.65, cstCofins: '01', aliquotaCofins: 3 }, valorLiquido: 100, frete: 10 });
  assert.deepEqual(a.faltando, []);
  assert.equal(a.campos.icms_base_calculo, 110);
  assert.equal(a.campos.icms_valor, 19.8);
  assert.equal(a.campos.pis_valor, 0.65);
  assert.equal(a.campos.cofins_valor, 3);
  const b = impostosDoItem({ nome: 'Carne', simples: false, fiscal: { cstIcms: '20', aliquotaIcms: 12, reducaoBaseIcms: 50 }, valorLiquido: 200 });
  assert.equal(b.campos.icms_base_calculo, 100);
  assert.equal(b.campos.icms_valor, 12);
  assert.equal(b.resumo.reducaoBase, 100);
  const c = impostosDoItem({ nome: 'Leite', simples: false, fiscal: { cstIcms: '00' }, valorLiquido: 10 });
  assert.match(c.faltando[0], /alíquota do ICMS de "Leite"/);
  const st = impostosDoItem({ nome: 'Refri', simples: false, fiscal: { cstIcms: '10', aliquotaIcms: 18 }, valorLiquido: 10 });
  assert.match(st.faltando[0], /substituição tributária/);
});

test('Simples: 102/400/500 sem destaque (nada muda na nota de hoje); 101 informa o crédito', () => {
  for (const csosn of ['102', '400', '500', '300']) {
    const r = impostosDoItem({ nome: 'X', simples: true, fiscal: { csosn, cstPis: '49', cstCofins: '49' }, valorLiquido: 50 });
    assert.deepEqual(r.campos, {}, csosn);
    assert.deepEqual(r.faltando, [], csosn);
  }
  const r = impostosDoItem({ nome: 'X', simples: true, fiscal: { csosn: '101', aliquotaIcms: 2.5 }, valorLiquido: 100 });
  assert.equal(r.campos.icms_valor_credito_simples, 2.5);
});

test('IBS/CBS: desligado não muda nada; ligado usa a vigência 2026 (CBS 0,9 / IBS 0,1) ou a alíquota do produto', () => {
  const off = impostosDoItem({ nome: 'X', simples: true, fiscal: { csosn: '102' }, valorLiquido: 100, ibsCbs: { ligado: false } });
  assert.equal(off.campos.cbs_valor, undefined);
  const em2026 = new Date('2026-06-10T12:00:00Z');
  assert.equal(vigenciaIbsCbs(em2026)?.cbs, 0.9);
  const on = impostosDoItem({ nome: 'X', simples: true, fiscal: { csosn: '102' }, valorLiquido: 100, data: em2026, ibsCbs: { ligado: true, cstPadrao: '000', classTribPadrao: '000001' } });
  assert.deepEqual(on.faltando, []);
  assert.equal(on.campos.cbs_valor, 0.9);
  assert.equal(on.campos.ibs_uf_valor, 0.1);
  assert.equal(on.campos.ibs_mun_valor, 0);
  assert.equal(on.campos.ibs_cbs_situacao_tributaria, '000');
  const prod = impostosDoItem({ nome: 'X', simples: false, fiscal: { cstIcms: '41', cstIbsCbs: '200', classificacaoTributaria: '200001', aliquotaCbs: 8.8, aliquotaIbs: 17.7 }, valorLiquido: 100, data: new Date('2029-03-01'), ibsCbs: { ligado: true } });
  assert.equal(prod.campos.cbs_valor, 8.8);
  assert.equal(prod.campos.ibs_uf_valor, 17.7);
  const semCst = impostosDoItem({ nome: 'Y', simples: true, fiscal: { csosn: '102' }, valorLiquido: 10, data: em2026, ibsCbs: { ligado: true } });
  assert.ok(semCst.faltando.some((f) => /CST do IBS\/CBS/.test(f)));
  const semRef = impostosDoItem({ nome: 'Z', simples: true, fiscal: { csosn: '102' }, valorLiquido: 10, data: new Date('2027-05-01'), ibsCbs: { ligado: true, cstPadrao: '000', classTribPadrao: '000001' } });
  assert.ok(semRef.faltando.some((f) => /alíquota da CBS/.test(f)), 'sem alíquota de referência de 2027, não inventa');
  assert.deepEqual(totaisIbsCbs([on.campos, on.campos]), { ibs_cbs_base_calculo: 200, cbs_valor_total: 1.8, ibs_uf_valor_total: 0.2, ibs_mun_valor_total: 0, ibs_valor_total: 0.2 });
});

test('formato do SPED: data em Brasília, número com vírgula, CST de 3 dígitos, CFOP de entrada', () => {
  assert.equal(data(new Date('2026-12-01T02:00:00Z')), '30112026');
  assert.equal(valor(1234.5), '1234,50');
  assert.equal(cstSped(0, '00'), '000');
  assert.equal(cstSped(2, '60'), '260');
  assert.equal(cstSped(0, '102'), '102');
  assert.equal(cfopEntrada('5102'), '1102');
  assert.equal(cfopEntrada('6405'), '2403');
  const p = periodoDoMes('2026-12');
  assert.equal(p.inicio.toISOString(), '2026-12-01T03:00:00.000Z');
  assert.equal(p.fimExclusivo.toISOString(), '2027-01-01T03:00:00.000Z');
});

function dados(): DadosEfdIcmsIpi {
  const item = (o: Partial<any> = {}) => ({ codigo: 'P1', quantidade: 2, unidade: 'UN', valor: 100, desconto: 0, cstIcms: '000', cfop: '5102', baseIcms: 100, aliquotaIcms: 18, icms: 18, cstPis: '01', basePis: 100, aliquotaPis: 0.65, pis: 0.65, cstCofins: '01', baseCofins: 100, aliquotaCofins: 3, cofins: 3, ...o });
  return {
    inicio: new Date('2026-11-01T03:00:00Z'), fim: new Date('2026-12-01T02:59:59Z'), finalidade: 'ORIGINAL',
    estabelecimento: { nome: 'Mercado Teste LTDA', cnpj: '11222333000181', uf: 'PR', ie: '9012345678', codigoMunicipio: '4113700', perfil: 'A', simples: false, cep: '86010000', endereco: 'Rua A' },
    contador: { nome: 'Contadora Teste', cpf: '12345678909', crc: 'PR-012345', codigoMunicipio: '4113700' },
    participantes: [{ codigo: 'P44555666000102', nome: 'Fornecedor SA', cnpj: '44555666000102', codigoMunicipio: '3550308', ie: '123' }],
    itens: [{ codigo: 'P1', descricao: 'Arroz 5kg', unidade: 'UN', tipo: '00', ncm: '10063021' }],
    documentos: [
      { operacao: 'SAIDA', emissao: 'PROPRIA', modelo: '65', situacao: 'REGULAR', serie: '1', numero: '10', chave: '4'.repeat(44), dataEmissao: new Date('2026-11-05T15:00:00Z'), valorTotal: 100, desconto: 0, mercadorias: 100, frete: 0, outras: 0, pagamento: 'A_VISTA', itens: [item()], comItens: false },
      { operacao: 'SAIDA', emissao: 'PROPRIA', modelo: '65', situacao: 'CANCELADO', serie: '1', numero: '11', chave: '5'.repeat(44), dataEmissao: new Date('2026-11-06T15:00:00Z'), valorTotal: 0, desconto: 0, mercadorias: 0, frete: 0, outras: 0, pagamento: 'A_VISTA', itens: [], comItens: false },
      { operacao: 'ENTRADA', emissao: 'TERCEIROS', modelo: '55', situacao: 'REGULAR', serie: '1', numero: '900', chave: '3'.repeat(44), participante: 'P44555666000102', dataEmissao: new Date('2026-11-02T15:00:00Z'), valorTotal: 50, desconto: 0, mercadorias: 50, frete: 0, outras: 0, pagamento: 'A_PRAZO', itens: [item({ valor: 50, cfop: '1102', baseIcms: 50, aliquotaIcms: 12, icms: 6, cstPis: '70', pis: 0, basePis: 0, aliquotaPis: 0, cstCofins: '70', cofins: 0, baseCofins: 0, aliquotaCofins: 0 })], comItens: true },
    ],
    saldoCredorAnterior: 2, codigoReceitaIcms: '1015', vencimentoIcms: new Date('2026-12-10T15:00:00Z'),
  };
}

test('EFD ICMS/IPI: estrutura válida, cancelada só com a chave, apuração débito − crédito − saldo anterior', () => {
  const r = gerarEfdIcmsIpi(dados());
  assert.deepEqual(r.erros, []);
  assert.deepEqual(conferirArquivo(r.texto, LEIAUTE_EFD_ICMS_IPI), []);
  const linhas = r.texto.split('\r\n').filter(Boolean);
  assert.match(linhas[0], /^\|0000\|020\|0\|01112026\|30112026\|Mercado Teste LTDA\|11222333000181\|\|PR\|9012345678\|4113700\|\|\|A\|1\|$/);
  assert.ok(linhas.includes('|C100|1|0||65|02|1|11|' + '5'.repeat(44) + '|' + '|'.repeat(19) + '|'), 'cancelada');
  assert.equal(r.apuracao.debitos, 18);
  assert.equal(r.apuracao.creditos, 6);
  assert.equal(r.apuracao.recolher, 10);
  assert.ok(linhas.some((l) => l.startsWith('|E116|000|10,00|10122026|1015|')));
  assert.ok(linhas.some((l) => l.startsWith('|0150|P44555666000102|')));
  assert.ok(linhas.some((l) => l.startsWith('|0200|P1|Arroz 5kg|')));
  assert.equal(linhas.filter((l) => l.startsWith('|C170|')).length, 1, 'só a entrada leva itens');
  assert.ok(r.texto.endsWith('\r\n'));
});

test('EFD ICMS/IPI: sem contador e sem código de receita aponta o que falta', () => {
  const d = dados();
  d.contador = { nome: '', cpf: '', crc: '' };
  d.codigoReceitaIcms = null;
  const r = gerarEfdIcmsIpi(d);
  assert.ok(r.erros.some((e) => /contador/.test(e)));
  assert.ok(r.erros.some((e) => /código de receita/i.test(e)));
});

test('EFD-Contribuições (cumulativo): C175 da NFC-e e M210/M610 com a receita tributada', () => {
  const d = dados();
  const r = gerarEfdContribuicoes({
    inicio: d.inicio, fim: d.fim, nome: 'Mercado Teste LTDA', cnpj: '11222333000181', uf: 'PR', codigoMunicipio: '4113700', regime: 'CUMULATIVO', contador: d.contador,
    estabelecimentos: [{ codigo: 'E1', nome: 'Matriz', cnpj: '11222333000181', uf: 'PR', codigoMunicipio: '4113700', documentos: d.documentos }],
    participantes: d.participantes, itens: d.itens,
  });
  assert.deepEqual(r.erros, []);
  assert.deepEqual(conferirArquivo(r.texto, LEIAUTE_EFD_CONTRIBUICOES), []);
  const linhas = r.texto.split('\r\n').filter(Boolean);
  assert.ok(linhas.some((l) => l.startsWith('|C175|5102|100,00|0,00|01|100,00|0,6500|')));
  assert.ok(linhas.some((l) => l.startsWith('|M210|51|100,00|100,00|')));
  assert.ok(linhas.some((l) => l.startsWith('|M610|51|100,00|100,00|')));
  assert.equal(r.apuracao.pis, 0.65);
  assert.equal(r.apuracao.cofins, 3);
  assert.equal(linhas.filter((l) => l.startsWith('|C100|')).length, 2, 'entrada fica fora no cumulativo');
});

test('entrada pelo XML: lê os impostos de cada item (ICMS00, ICMSSN102, IPI, PIS, COFINS) para o SPED', async () => {
  const { lerNotaEntrada } = await import('../src/modules/compras/xml-entrada.service.js');
  const { xmlNotaFornecedor } = await import('./fixtures/nfe-entrada.js');
  const chave = '35261111222333000181550010000045211000045210';
  const base = xmlNotaFornecedor({ chave, cnpjEmit: '11222333000181', cnpjDest: '99888777000166', ean: '7891234567895' });
  const xml = base
    .replace('</prod></det>\n  <det nItem="2">', '</prod><imposto><ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>240.00</vBC><pICMS>12.00</pICMS><vICMS>28.80</vICMS></ICMS00></ICMS><IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>240.00</vBC><pIPI>2.00</pIPI><vIPI>4.80</vIPI></IPITrib></IPI><PIS><PISAliq><CST>01</CST><vBC>240.00</vBC><pPIS>1.65</pPIS><vPIS>3.96</vPIS></PISAliq></PIS><COFINS><COFINSAliq><CST>01</CST><vBC>240.00</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>18.24</vCOFINS></COFINSAliq></COFINS></imposto></det>\n  <det nItem="2">')
    .replace('<cEANTrib>SEM GTIN</cEANTrib></prod></det>', '<cEANTrib>SEM GTIN</cEANTrib></prod><imposto><ICMS><ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102></ICMS></imposto></det>');
  const nota = lerNotaEntrada(xml);
  assert.deepEqual(
    { cst: nota.itens[0].impostos?.cst, base: nota.itens[0].impostos?.baseIcms, icms: nota.itens[0].impostos?.icms, ipi: nota.itens[0].impostos?.ipi, pis: nota.itens[0].impostos?.pis, cofins: nota.itens[0].impostos?.cofins },
    { cst: '00', base: 240, icms: 28.8, ipi: 4.8, pis: 3.96, cofins: 18.24 },
  );
  assert.equal(nota.itens[1].impostos?.csosn, '102');
  assert.equal(nota.itens[1].impostos?.icms, 0);
});
