/**
 * Plano de melhoria 1.6 — "Entrada pela nota do fornecedor (XML)".
 *
 * O comprador sobe o XML da NF-e que o fornecedor mandou e o NEXUS:
 *  1. lê a nota (fornecedor, itens, totais, duplicatas);
 *  2. sugere o produto de cada linha — primeiro pelo código que ESTE fornecedor usa
 *     (aprendido nas importações anteriores), depois pelo código de barras;
 *  3. na confirmação: cadastra o fornecedor se for novo, guarda o vínculo código do
 *     fornecedor → produto (a próxima nota já vem ligada), cria a compra, registra a NF
 *     e dá entrada no estoque pelo MESMO recebimento das compras (custo, kits, contas a pagar).
 *     As contas a pagar seguem as duplicatas da nota (datas e valores).
 *
 * Uma nota (chave de acesso) entra uma única vez por empresa.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { buscar, filho, filhos, lerXml, texto, type NoXml } from '../../lib/xml-simples.js';
import { converterParaUnidadeBaseCompra } from '../estoque/conversao.service.js';
import { STATUS_QUE_RECEBEM_PEDIDO, proximoCodigo } from '../fornecedores/fornecedor-ficha.service.js';
import { calcularTotais, confirmarRecebimento, numeroExibido, proximoNumeroCompra } from './compra.service.js';
import { registrarLote } from '../mercado/mercado.service.js';
import { conciliarComPedido, notaLigadaAoPedido, resumoDasDiferencas } from './nota-pedido.service.js';
import { ehDiaValido } from '../../lib/data-calendario.js';

type Tx = Prisma.TransactionClient;
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const numero = (v: string | null) => (v == null ? 0 : Number(v));
const digitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const dataXml = (v: string | null) => (v && ehDiaValido(v) ? new Date(`${v}T12:00:00.000Z`) : null);

export interface ItemNota {
  nItem: number; codigo: string; ean: string | null; descricao: string; ncm: string | null; cfop: string | null;
  unidade: string; quantidade: number; valorUnit: number; valorProdutos: number; desconto: number;
  /** Etapa C: lotes informados pelo fornecedor (grupo <rastro> da NF-e). */
  rastros: Array<{ numero: string | null; quantidade: number; fabricacao: Date | null; validade: Date }>;
  /** Fase 2: impostos do item como vieram na nota (base do SPED). */
  impostos?: { origem: string | null; cst: string | null; csosn: string | null; baseIcms: number; aliquotaIcms: number; icms: number; ipi: number; st: number; cstPis: string | null; pis: number; cstCofins: string | null; cofins: number; frete: number; outras: number };
}
export interface NotaEntrada {
  chave: string; numero: string; serie: string | null; dataEmissao: Date | null; autorizada: boolean;
  emitente: { documento: string; tipoPessoa: 'JURIDICA' | 'FISICA'; nome: string; fantasia: string | null; ie: string | null;
    endereco: { logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null; cep: string | null; codigoIbge: string | null };
    telefone: string | null };
  destinatarioDocumento: string | null;
  itens: ItemNota[];
  totais: { produtos: number; desconto: number; frete: number; outros: number; total: number };
  duplicatas: Array<{ numero: string | null; vencimento: Date; valor: number }>;
}

/** Grupo <imposto> de um item: ICMS (qualquer ICMSxx/ICMSSNxxx), IPI, PIS e COFINS. */
function impostosDoDet(det: NoXml, prod: NoXml | undefined) {
  const imp = filho(det, 'imposto');
  const grupoIcms = filho(imp, "ICMS")?.filhos?.[0];
  const pis = filho(imp, "PIS")?.filhos?.[0];
  const cofins = filho(imp, "COFINS")?.filhos?.[0];
  return {
    origem: texto(grupoIcms, 'orig'), cst: texto(grupoIcms, 'CST'), csosn: texto(grupoIcms, 'CSOSN'),
    baseIcms: numero(texto(grupoIcms, 'vBC')), aliquotaIcms: numero(texto(grupoIcms, 'pICMS')), icms: numero(texto(grupoIcms, 'vICMS')),
    ipi: numero(texto(filho(imp, 'IPI'), 'IPITrib/vIPI')),
    // ST cobrada nesta nota (com o FCP dela); a retida antes (vICMSSTRet) já está no preço.
    st: arred2(numero(texto(grupoIcms, 'vICMSST')) + numero(texto(grupoIcms, 'vFCPST'))),
    cstPis: texto(pis, 'CST'), pis: numero(texto(pis, 'vPIS')), cstCofins: texto(cofins, 'CST'), cofins: numero(texto(cofins, 'vCOFINS')),
    frete: numero(texto(prod, 'vFrete')), outras: numero(texto(prod, 'vOutro')),
  };
}

/** Lê o XML de uma NF-e (modelo 55), com ou sem o envelope nfeProc. */
export function lerNotaEntrada(xml: string): NotaEntrada {
  let doc: NoXml;
  try { doc = lerXml(xml); } catch (e) { throw new ErroDeNegocio(`Não consegui ler o arquivo: ${(e as Error).message} Envie o XML da NF-e (arquivo .xml).`, 400); }
  const inf = buscar(doc, 'infNFe');
  if (!inf) throw new ErroDeNegocio('Este arquivo não é o XML de uma NF-e (não achei a nota dentro dele).', 400);
  const modelo = texto(inf, 'ide/mod');
  if (modelo && modelo !== '55') throw new ErroDeNegocio(`Este XML é de uma nota modelo ${modelo}. A entrada de mercadoria usa a NF-e (modelo 55).`, 400);
  const chave = digitos(inf.atributos.Id) || digitos(texto(buscar(doc, 'protNFe') ?? doc, 'infProt/chNFe'));
  if (chave.length !== 44) throw new ErroDeNegocio('A nota não tem uma chave de acesso válida (44 dígitos).', 400);
  const emit = filho(inf, 'emit');
  const end = filho(emit, 'enderEmit');
  const cnpj = digitos(texto(emit, 'CNPJ')); const cpf = digitos(texto(emit, 'CPF'));
  const dhEmi = texto(inf, 'ide/dhEmi') ?? texto(inf, 'ide/dEmi');
  const cStat = texto(buscar(doc, 'protNFe') ?? { nome: '', atributos: {}, filhos: [], texto: '' }, 'infProt/cStat');
  const itens: ItemNota[] = filhos(inf, 'det').map((det, i) => {
    const prod = filho(det, 'prod');
    const ean = texto(prod, 'cEANTrib') && texto(prod, 'cEAN') === 'SEM GTIN' ? texto(prod, 'cEANTrib') : texto(prod, 'cEAN');
    return {
      nItem: Number(det.atributos.nItem ?? i + 1),
      codigo: texto(prod, 'cProd') ?? String(i + 1),
      ean: ean && /^\d{8,14}$/.test(ean) ? ean : null,
      descricao: texto(prod, 'xProd') ?? `Item ${i + 1}`,
      ncm: texto(prod, 'NCM'), cfop: texto(prod, 'CFOP'),
      unidade: (texto(prod, 'uCom') ?? 'UN').toUpperCase().slice(0, 10),
      quantidade: numero(texto(prod, 'qCom')), valorUnit: numero(texto(prod, 'vUnCom')),
      valorProdutos: numero(texto(prod, 'vProd')), desconto: numero(texto(prod, 'vDesc')),
      rastros: filhos(prod, 'rastro')
        .map((r) => ({ numero: texto(r, 'nLote'), quantidade: numero(texto(r, 'qLote')), fabricacao: dataXml(texto(r, 'dFab')), validade: dataXml(texto(r, 'dVal')) }))
        .filter((r): r is { numero: string | null; quantidade: number; fabricacao: Date | null; validade: Date } => r.validade !== null && r.quantidade > 0),
      impostos: impostosDoDet(det, prod),
    };
  });
  if (!itens.length) throw new ErroDeNegocio('A nota não tem itens.', 400);
  const tot = filho(inf, 'total/ICMSTot');
  const produtos = numero(texto(tot, 'vProd')) || arred2(itens.reduce((s, i) => s + i.valorProdutos, 0));
  const desconto = numero(texto(tot, 'vDesc'));
  const frete = numero(texto(tot, 'vFrete'));
  const total = numero(texto(tot, 'vNF')) || arred2(produtos - desconto + frete);
  // IPI, ST, seguro e outras despesas: tudo que a nota soma além de produtos e frete.
  const outros = Math.max(0, arred2(total - (produtos - desconto + frete)));
  const duplicatas = filhos(filho(inf, 'cobr'), 'dup')
    .map((d) => ({ numero: texto(d, 'nDup'), vencimento: texto(d, 'dVenc'), valor: numero(texto(d, 'vDup')) }))
    .filter((d) => d.vencimento && ehDiaValido(d.vencimento) && d.valor > 0)
    .map((d) => ({ numero: d.numero, vencimento: new Date(`${d.vencimento}T12:00:00.000Z`), valor: d.valor }));
  return {
    chave, numero: texto(inf, 'ide/nNF') ?? '?', serie: texto(inf, 'ide/serie'),
    dataEmissao: dhEmi && !Number.isNaN(Date.parse(dhEmi)) ? new Date(dhEmi) : null,
    autorizada: cStat === '100' || cStat === '150',
    emitente: {
      documento: cnpj || cpf, tipoPessoa: cnpj ? 'JURIDICA' : 'FISICA', nome: texto(emit, 'xNome') ?? 'Fornecedor sem nome', fantasia: texto(emit, 'xFant'), ie: texto(emit, 'IE'),
      endereco: { logradouro: texto(end, 'xLgr'), numero: texto(end, 'nro'), complemento: texto(end, 'xCpl'), bairro: texto(end, 'xBairro'), cidade: texto(end, 'xMun'), uf: texto(end, 'UF'), cep: digitos(texto(end, 'CEP')) || null, codigoIbge: texto(end, 'cMun') },
      telefone: texto(end, 'fone'),
    },
    destinatarioDocumento: digitos(texto(inf, 'dest/CNPJ') ?? texto(inf, 'dest/CPF')) || null,
    itens, totais: { produtos, desconto, frete, outros, total }, duplicatas,
  };
}

export async function acharFornecedor(db: Tx | typeof prisma, empresaId: string, documento: string) {
  if (!documento) return null;
  const candidatos = await db.fornecedor.findMany({ where: { empresaId, cnpj: { not: null } }, select: { id: true, nome: true, nomeFantasia: true, status: true, cnpj: true, codigo: true } });
  return candidatos.find((f) => digitos(f.cnpj) === documento) ?? null;
}

/** Fator sugerido (quantas unidades do estoque vêm em 1 unidade da nota). null = precisa informar. */
async function fatorSugerido(empresaId: string, produtoId: string, unidadeNota: string, fornecedorId: string | null) {
  try {
    const p = await prisma.produto.findFirst({ where: { id: produtoId, empresaId }, select: { unidadeBaseId: true } });
    const conv = await converterParaUnidadeBaseCompra({ empresaId, produtoId, unidadeBaseId: p?.unidadeBaseId ?? undefined, quantidadeCompra: 1, unidadeCompraSimbolo: unidadeNota, fornecedorId });
    return conv.fator.toNumber();
  } catch { return null; }
}

/** Passo 1: lê a nota e devolve o que o NEXUS entendeu, com a sugestão de produto de cada linha. */
export const analisarXml = (empresaId: string, xml: string) => analisarNota(empresaId, lerNotaEntrada(xml));

/** De onde vieram os dados da nota: do arquivo do fornecedor ou da foto conferida pela pessoa (Fase 5 da IA). */
export type OrigemNota = 'XML' | 'FOTO';

export async function analisarNota(empresaId: string, nota: NotaEntrada, origem: OrigemNota = 'XML') {
  const [empresa, filiais, fornecedor, jaImportada, ligaAoPedido] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } }),
    prisma.filial.findMany({ where: { empresaId }, select: { id: true, nome: true, cnpj: true } }),
    acharFornecedor(prisma, empresaId, nota.emitente.documento),
    prisma.compraNotaFiscal.findFirst({ where: { empresaId, chaveAcesso: nota.chave }, select: { compraId: true, compra: { select: { numero: true } } } }),
    notaLigadaAoPedido(empresaId),
  ]);
  const vinculos = fornecedor
    ? await prisma.fornecedorProduto.findMany({ where: { empresaId, fornecedorId: fornecedor.id, codigoFornecedor: { in: nota.itens.map((i) => i.codigo).filter(Boolean) } }, select: { produtoId: true, codigoFornecedor: true, unidadeNota: true, fatorNota: true } })
    : [];
  const eans = nota.itens.map((i) => i.ean).filter((e): e is string => !!e);
  const porEan = eans.length ? await prisma.produto.findMany({ where: { empresaId, codigoBarras: { in: eans } }, select: { id: true, codigoBarras: true } }) : [];
  const ids = [...new Set([...vinculos.map((v) => v.produtoId), ...porEan.map((p) => p.id)])];
  const produtos = ids.length ? await prisma.produto.findMany({ where: { id: { in: ids }, empresaId }, select: { id: true, nome: true, sku: true, codigoBarras: true, unidade: true, status: true, unidadeBase: { select: { simbolo: true } } } }) : [];
  const porId = new Map(produtos.map((p) => [p.id, p]));

  const itens = await Promise.all(nota.itens.map(async (i) => {
    const v = i.codigo ? vinculos.find((x) => x.codigoFornecedor === i.codigo) : undefined;
    const e = i.ean ? porEan.find((p) => p.codigoBarras === i.ean) : undefined;
    const produtoId = v?.produtoId ?? e?.id ?? null;
    const produto = produtoId ? porId.get(produtoId) ?? null : null;
    // Fator lembrado: o que foi usado na última nota deste fornecedor, para este produto e esta unidade.
    const lembrado = v && v.produtoId === produto?.id && v.fatorNota && Number(v.fatorNota) > 0
      && (v.unidadeNota ?? '').trim().toUpperCase() === i.unidade.trim().toUpperCase() ? Number(v.fatorNota) : null;
    return {
      ...i,
      sugestao: produto ? {
        produtoId: produto.id, nome: produto.nome, sku: produto.sku, unidadeEstoque: produto.unidadeBase?.simbolo ?? produto.unidade,
        motivo: v ? 'Código já usado com este fornecedor' : 'Mesmo código de barras', ativo: produto.status === 'ATIVO',
        fator: lembrado ?? await fatorSugerido(empresaId, produto.id, i.unidade, fornecedor?.id ?? null),
        fatorLembrado: lembrado !== null,
      } : null,
    };
  }));

  const avisos: string[] = [];
  const docsDaEmpresa = new Set([digitos(empresa?.cnpj), ...filiais.map((f) => digitos(f.cnpj))].filter(Boolean));
  if (nota.destinatarioDocumento && docsDaEmpresa.size && !docsDaEmpresa.has(nota.destinatarioDocumento)) {
    avisos.push('Esta nota foi emitida para outro CNPJ (não é o da empresa nem de uma filial). Confira antes de dar entrada.');
  }
  if (origem === 'XML' && !nota.autorizada) avisos.push('O arquivo não traz o protocolo de autorização da SEFAZ. Prefira o XML autorizado que o fornecedor envia.');
  if (fornecedor && !STATUS_QUE_RECEBEM_PEDIDO.includes(fornecedor.status)) avisos.push(`O fornecedor está "${fornecedor.status}". Desbloqueie o cadastro para dar entrada.`);
  const somaDup = arred2(nota.duplicatas.reduce((s, d) => s + d.valor, 0));
  if (nota.duplicatas.length && Math.abs(somaDup - nota.totais.total) > 0.05) avisos.push(`As duplicatas somam ${somaDup.toFixed(2)} e a nota ${nota.totais.total.toFixed(2)}. As contas a pagar vão seguir a condição da compra.`);

  return {
    nota: { chave: nota.chave, numero: nota.numero, serie: nota.serie, dataEmissao: nota.dataEmissao, autorizada: nota.autorizada, totais: nota.totais, duplicatas: nota.duplicatas },
    fornecedor: fornecedor
      ? { encontrado: true, id: fornecedor.id, nome: fornecedor.nome, nomeFantasia: fornecedor.nomeFantasia, status: fornecedor.status, documento: nota.emitente.documento }
      : { encontrado: false, id: null, nome: nota.emitente.nome, nomeFantasia: nota.emitente.fantasia, status: null, documento: nota.emitente.documento },
    itens,
    jaImportada: jaImportada ? { compraId: jaImportada.compraId, numero: numeroExibido(jaImportada.compra.numero) } : null,
    avisos,
    filiais: filiais.map((f) => ({ id: f.id, nome: f.nome })),
    // Só aparece com o parâmetro ligado; desligado, a resposta é a de sempre.
    ...(ligaAoPedido ? { ligaAoPedido: true } : {}),
  };
}

export interface VinculoLinha { nItem: number; produtoId: string; fator?: number | null }

interface DadosDaEntrada {
  empresaId: string; usuarioId: string; filialId: string; vinculos: VinculoLinha[];
  receber: boolean; podeAprovar: boolean; observacoes?: string | null;
  /** Pedido já enviado que esta nota atende. Sem ele, a nota cria a própria compra, como sempre. */
  compraId?: string | null;
}

export const importarXml = ({ xml, ...p }: DadosDaEntrada & { xml: string }) => importarNota({ ...p, nota: lerNotaEntrada(xml), origem: 'XML' });

/** Passo 2: confirma a entrada. Tudo numa transação: ou entra a nota inteira, ou nada. */
export async function importarNota(p: DadosDaEntrada & { nota: NotaEntrada; origem: OrigemNota }) {
  const { nota } = p;
  const porFoto = p.origem === 'FOTO';
  if (p.compraId && !(await notaLigadaAoPedido(p.empresaId))) throw new ErroDeNegocio('A ligação da nota com o pedido está desligada em Configurações › Estoque.', 409);
  if (p.compraId && !p.receber) throw new ErroDeNegocio('Ligar a nota ao pedido já dá entrada no estoque.', 422);
  const filial = await prisma.filial.findFirst({ where: { id: p.filialId, empresaId: p.empresaId }, select: { id: true } });
  if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
  if (!nota.emitente.documento) throw new ErroDeNegocio('A nota não traz o CNPJ/CPF do fornecedor.', 400);

  const linhas: Array<{ item: ItemNota; produtoId: string; fator: number; valorUnit: number }> = [];
  for (const item of nota.itens) {
    const v = p.vinculos.find((x) => x.nItem === item.nItem);
    if (!v) throw new ErroDeNegocio(`Escolha o produto do item ${item.nItem} (${item.descricao}).`, 422);
    const produto = await prisma.produto.findFirst({ where: { id: v.produtoId, empresaId: p.empresaId }, select: { id: true, nome: true } });
    if (!produto) throw NaoEncontrado(`Produto do item ${item.nItem} não pertence a esta empresa.`);
    if (!(item.quantidade > 0)) throw new ErroDeNegocio(`Quantidade inválida no item ${item.nItem}.`, 422);
    const fator = v.fator ?? (await fatorSugerido(p.empresaId, produto.id, item.unidade, null));
    if (!fator || !(fator > 0)) throw new ErroDeNegocio(`Informe quantas unidades do estoque vêm em 1 ${item.unidade} no item ${item.nItem} (${item.descricao}).`, 422);
    // Valor unitário a partir do total da linha (evita arredondamento do vUnCom).
    const valorUnit = item.valorProdutos > 0 ? item.valorProdutos / item.quantidade : item.valorUnit;
    linhas.push({ item, produtoId: produto.id, fator, valorUnit });
  }

  const itensCompra = linhas.map((l) => ({
    produtoId: l.produtoId, quantidade: l.item.quantidade, valorUnit: Number(l.valorUnit.toFixed(6)), unidadeCompra: l.item.unidade,
    fatorAplicado: l.fator, quantidadeBase: Math.round(l.item.quantidade * l.fator * 1000) / 1000, desconto: l.item.desconto,
    observacao: `NF ${nota.numero} item ${l.item.nItem}: ${[l.item.codigo, l.item.descricao].filter(Boolean).join(' — ')}`.slice(0, 300),
  }));
  const { valorProdutos, valorTotal } = calcularTotais(itensCompra, { frete: nota.totais.frete, outrasDespesas: nota.totais.outros });
  const somaDup = arred2(nota.duplicatas.reduce((s, d) => s + d.valor, 0));
  const usarDuplicatas = nota.duplicatas.length > 0 && Math.abs(somaDup - valorTotal) <= 0.05;
  const exigeAprovacao = (await prisma.empresa.findUnique({ where: { id: p.empresaId }, select: { comprasExigeAprovacao: true } }))?.comprasExigeAprovacao ?? false;
  const aprovada = !exigeAprovacao || p.podeAprovar;

  try {
    return await prisma.$transaction(async (tx) => {
      if (await tx.compraNotaFiscal.findFirst({ where: { empresaId: p.empresaId, chaveAcesso: nota.chave }, select: { id: true } })) {
        throw Conflito('Esta nota já foi lançada no NEXUS.');
      }
      // Fornecedor: usa o cadastro existente (pelo CNPJ) ou cadastra com os dados da nota.
      let fornecedor = await acharFornecedor(tx, p.empresaId, nota.emitente.documento);
      let fornecedorNovo = false;
      if (fornecedor && !STATUS_QUE_RECEBEM_PEDIDO.includes(fornecedor.status)) {
        throw new ErroDeNegocio(`O fornecedor está "${fornecedor.status}". Desbloqueie o cadastro para dar entrada.`, 422);
      }
      if (!fornecedor) {
        const e = nota.emitente;
        const criado = await tx.fornecedor.create({
          data: {
            empresaId: p.empresaId, codigo: await proximoCodigo(tx, p.empresaId), tipoPessoa: e.tipoPessoa, nome: e.nome, nomeFantasia: e.fantasia, cnpj: e.documento,
            inscricaoEstadual: e.ie && e.ie !== 'ISENTO' ? e.ie : null, ieIsento: e.ie === 'ISENTO', telefone: e.telefone,
            cep: e.endereco.cep, logradouro: e.endereco.logradouro, numero: e.endereco.numero, complemento: e.endereco.complemento, bairro: e.endereco.bairro,
            cidade: e.endereco.cidade, uf: e.endereco.uf, codigoIbge: e.endereco.codigoIbge,
            status: 'Ativo', categoria: 'Outros', criadoPorId: p.usuarioId, atualizadoPorId: p.usuarioId, origem: 'IMPORTADO',
            observacoes: `Cadastrado pela importação da NF-e ${nota.numero}.`,
          },
          select: { id: true, nome: true, nomeFantasia: true, status: true, cnpj: true, codigo: true },
        });
        fornecedor = criado; fornecedorNovo = true;
      }
      // Aprende o código do fornecedor → produto e o fator da embalagem (ex.: 1 CX = 10 UN):
      // a próxima nota deste fornecedor já vem ligada e com o fator preenchido.
      for (const l of linhas) {
        const aprendido = { codigoFornecedor: l.item.codigo as string | null, descricaoComercial: l.item.descricao.slice(0, 200) as string | null, unidadeNota: l.item.unidade.trim().slice(0, 10), fatorNota: l.fator };
        // Da foto, o código pode ter sido lido errado: só preenche o que ainda não se sabia, nunca troca o que veio do XML.
        if (porFoto) {
          const atual = await tx.fornecedorProduto.findUnique({ where: { fornecedorId_produtoId: { fornecedorId: fornecedor.id, produtoId: l.produtoId } }, select: { codigoFornecedor: true, descricaoComercial: true } });
          aprendido.codigoFornecedor = atual?.codigoFornecedor || l.item.codigo || null;
          aprendido.descricaoComercial = atual?.descricaoComercial || aprendido.descricaoComercial;
        }
        await tx.fornecedorProduto.upsert({
          where: { fornecedorId_produtoId: { fornecedorId: fornecedor.id, produtoId: l.produtoId } },
          create: { empresaId: p.empresaId, fornecedorId: fornecedor.id, produtoId: l.produtoId, ...aprendido },
          update: aprendido,
        });
      }
      const agora = new Date();
      const ligado = p.compraId
        ? await conciliarComPedido(tx, {
          empresaId: p.empresaId, compraId: p.compraId, filialId: p.filialId, fornecedorId: fornecedor.id, usuarioId: p.usuarioId,
          itens: itensCompra, totalDaNota: valorTotal, frete: nota.totais.frete, podeAprovar: p.podeAprovar,
        })
        : null;
      const compra = ligado?.compra ?? await tx.compra.create({
        data: {
          empresaId: p.empresaId, filialId: p.filialId, fornecedorId: fornecedor.id, numero: await proximoNumeroCompra(tx, p.empresaId),
          status: aprovada ? 'APROVADA' : 'AGUARDANDO_APROVACAO', ...(aprovada ? { aprovadoPorId: p.usuarioId, aprovadoEm: agora } : {}),
          responsavelId: p.usuarioId, dataCompra: nota.dataEmissao ?? agora, valorProdutos, valorTotal, frete: nota.totais.frete, outrasDespesas: nota.totais.outros,
          parcelas: usarDuplicatas ? nota.duplicatas.length : 1, condPagamento: usarDuplicatas ? null : 'À vista',
          primeiroVencimento: usarDuplicatas ? nota.duplicatas[0].vencimento : null, formaPagamento: usarDuplicatas ? 'BOLETO' : null,
          observacoes: [`Entrada pela NF-e ${nota.numero}${nota.serie ? `/${nota.serie}` : ''} (${porFoto ? 'foto da nota, conferida na tela' : 'XML do fornecedor'}).`, p.observacoes].filter(Boolean).join('\n'),
          criadoPorId: p.usuarioId, atualizadoPorId: p.usuarioId, atualizadoEm: agora, origem: 'IMPORTADO',
          itens: { create: itensCompra },
        },
      });
      const divergencia = [
        Math.abs(nota.totais.total - valorTotal) > 0.05 ? `Total da nota (${nota.totais.total.toFixed(2)}) diferente do calculado (${valorTotal.toFixed(2)}).` : null,
        ligado ? resumoDasDiferencas(ligado.diferencas) : null,
      ].filter(Boolean).join(' ') || null;
      const receberAgora = p.receber && (aprovada || !!ligado);
      const lotes = linhas.flatMap((l) => l.item.rastros.map((r) => ({ ...r, produtoId: l.produtoId, quantidade: Math.round(r.quantidade * l.fator * 1000) / 1000 })));
      const duplicatas = usarDuplicatas ? nota.duplicatas.map((d) => ({ numero: d.numero, vencimento: d.vencimento.toISOString(), valor: d.valor })) : null;
      const nf = await tx.compraNotaFiscal.create({
        data: {
          empresaId: p.empresaId, compraId: compra.id, numero: nota.numero.slice(0, 20), serie: nota.serie?.slice(0, 5) ?? null, chaveAcesso: nota.chave,
          dataEmissao: nota.dataEmissao, dataEntrada: agora, valorTotal: nota.totais.total, status: divergencia ? 'DIVERGENTE' : 'CONFERIDA', divergencias: divergencia,
          observacoes: porFoto ? 'Lançada pela foto da nota, conferida na tela. Sem os impostos completos do XML.' : 'Importada do XML.', usuarioId: p.usuarioId,
          // Fase 2: cópia fiscal da nota (emitente e impostos por item, já ligados ao produto do NEXUS) para o SPED.
          dadosFiscais: {
            ...(porFoto ? { origem: 'FOTO' } : {}),
            emitente: { documento: nota.emitente.documento, nome: nota.emitente.nome, ie: nota.emitente.ie, uf: nota.emitente.endereco.uf, codigoIbge: nota.emitente.endereco.codigoIbge, logradouro: nota.emitente.endereco.logradouro, numero: nota.emitente.endereco.numero, bairro: nota.emitente.endereco.bairro },
            totais: nota.totais,
            // Boletos da nota: o recebimento (agora ou depois da aprovação) lança as contas nestas datas e valores.
            ...(duplicatas ? { duplicatas } : {}),
            // A entrada ficou para depois: os lotes esperam aqui e entram no estoque junto com o recebimento.
            ...(!receberAgora && lotes.length ? { lotesPendentes: lotes } : {}),
            // Como o pedido era antes desta nota, para conferência.
            ...(ligado ? { pedido: { ...ligado.original, diferencas: ligado.diferencas } } : {}),
            itens: linhas.map((l) => ({ nItem: l.item.nItem, produtoId: l.produtoId, descricao: l.item.descricao, ncm: l.item.ncm, cfop: l.item.cfop, unidade: l.item.unidade, quantidade: l.item.quantidade, valor: l.item.valorProdutos, desconto: l.item.desconto, ...(l.item.impostos ?? {}) })),
          } as unknown as Prisma.InputJsonValue,
        },
      });

      let recebida = false;
      let recebimento: Awaited<ReturnType<typeof confirmarRecebimento>> | null = null;
      if (receberAgora) {
        recebimento = await confirmarRecebimento(tx, {
          empresaId: p.empresaId, usuarioId: p.usuarioId, compraId: compra.id, itens: ligado?.criados ?? 'TOTAL', idempotencyKey: `xml-nfe:${nota.chave}`,
          notaFiscalId: nf.id, observacoes: `Entrada pela NF-e ${nota.numero}.`,
          ...(ligado ? { contaDaNota: { numero: nota.numero.slice(0, 20), valorTotal, duplicatas } } : {}),
        });
        recebida = true;
        // Etapa C: lote e validade que o fornecedor informou na nota viram lotes no estoque.
        for (const l of lotes) {
          await registrarLote({
            empresaId: p.empresaId, usuarioId: p.usuarioId, filialId: p.filialId, produtoId: l.produtoId, numero: l.numero,
            fabricacao: l.fabricacao, validade: l.validade, quantidade: l.quantidade, origem: 'XML', compraId: compra.id, notaChave: nota.chave,
          }, tx);
        }
      }
      return { compraId: compra.id, numero: numeroExibido(compra.numero), fornecedorId: fornecedor.id, fornecedorNovo, notaFiscalId: nf.id, recebida, aprovada, itens: linhas.length, valorTotal,
        ...(ligado ? { pedido: { completo: recebimento?.duplicado === false && recebimento.completo, diferencas: ligado.diferencas.filter((d) => d.situacao !== 'IGUAL' || d.precoMudou).length } } : {}) };
    }, { timeout: 60_000 });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Conflito('Esta nota já foi lançada no NEXUS.');
    throw e;
  }
}
