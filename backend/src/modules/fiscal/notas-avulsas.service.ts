/**
 * Fase 2 (11/12/2026) — notas fiscais que não são de venda:
 *
 *  1. NF-e de DEVOLUÇÃO (entrada): o cliente devolveu peças de uma venda que teve NFC-e ou
 *     NF-e autorizada. A loja emite uma NF-e de entrada (tipo 0, finalidade 4) que referencia a
 *     chave da nota original, com o CFOP de devolução correspondente (5102 → 1202, 5405 → 1411…).
 *  2. NF-e de TRANSFERÊNCIA entre filiais: a mercadoria sai de uma loja para outra com CNPJ
 *     diferente (CFOP 5152 no mesmo estado, 6152 em outro), pelo custo.
 *
 * Os códigos de tributação dessas notas (CSOSN/CST/PIS/COFINS) têm um padrão conservador e
 * podem ser trocados pelo contador em Central › Focus NFe › configurações avançadas. Nada é
 * presumido além disso: falta de dado vira "Faltam dados fiscais", como nas notas de venda.
 *
 * O envio usa o mesmo caminho seguro das notas de venda (enviarDocumento): uma requisição por
 * vez, consulta antes de reenviar, cópia exata do que foi enviado (base do SPED).
 */
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import { logDe } from '../../lib/logger.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { enviarDocumento, mensagemFiscalSemProvedor, provedorFiscalDaEmpresa } from './nfce.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const log = logDe('notas-avulsas');
const arred2 = (v: number) => Math.round(v * 100) / 100;
const arred4 = (v: number) => Math.round(v * 10000) / 10000;
const digitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/** Padrões das notas avulsas. O contador troca em Central › Focus NFe › avançadas. */
export const PADRAO_FISCAL_AVULSAS = {
  devolucaoCsosn: '900', devolucaoCstPisCofins: '98',
  transferenciaCsosn: '400', transferenciaCstIcms: '41', transferenciaCstPisCofins: '49',
} as const;

async function configAvulsas(empresaId: string) {
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/notas-avulsas.service', null)))?.config ?? {};
  const cod = (v: unknown, padrao: string, re: RegExp) => (typeof v === 'string' && re.test(v.trim()) ? v.trim() : padrao);
  return {
    devolucaoCsosn: cod(cfg.devolucaoCsosn, PADRAO_FISCAL_AVULSAS.devolucaoCsosn, /^\d{3}$/),
    devolucaoCstPisCofins: cod(cfg.devolucaoCstPisCofins, PADRAO_FISCAL_AVULSAS.devolucaoCstPisCofins, /^\d{2}$/),
    transferenciaCsosn: cod(cfg.transferenciaCsosn, PADRAO_FISCAL_AVULSAS.transferenciaCsosn, /^\d{3}$/),
    transferenciaCstIcms: cod(cfg.transferenciaCstIcms, PADRAO_FISCAL_AVULSAS.transferenciaCstIcms, /^\d{2}$/),
    transferenciaCstPisCofins: cod(cfg.transferenciaCstPisCofins, PADRAO_FISCAL_AVULSAS.transferenciaCstPisCofins, /^\d{2}$/),
  };
}

/**
 * CFOP de devolução a partir do CFOP da venda (Ajuste SINIEF / tabela CFOP):
 * revenda 5102 → 1202; produção 5101 → 1201; com ST 5403/5405 → 1411; outro estado 6xxx → 2xxx.
 * Desconhecido: null (a nota fica "faltando dados" para o contador decidir).
 */
export function cfopDevolucao(cfopVenda: string): string | null {
  const c = digitos(cfopVenda);
  if (c.length !== 4) return null;
  const fora = c[0] === '6';
  const mapa: Record<string, string> = { '101': '201', '102': '202', '103': '203', '104': '204', '401': '410', '403': '411', '405': '411', '933': '949' };
  const fim = mapa[c.slice(1)];
  if (!fim || !['5', '6'].includes(c[0])) return null;
  return `${fora ? '2' : '1'}${fim}`;
}

type ItemNota = Record<string, any>;

/** Monta a NF-e de devolução (entrada) de uma devolução de itens. */
export async function montarNfeDevolucao(empresaId: string, devolucaoId: string): Promise<{ nota: Record<string, unknown> } | { faltando: string[] }> {
  const dev = await prisma.devolucaoVenda.findFirst({ where: { id: devolucaoId, empresaId } });
  if (!dev) throw NaoEncontrado('Devolução não encontrada.');
  const original = await prisma.fiscalDocumento.findFirst({
    where: { empresaId, vendaId: dev.vendaId, status: 'AUTORIZADO', origem: 'VENDA' },
    select: { chave: true, modelo: true, dadosNota: true },
  });
  const venda = await prisma.venda.findFirst({
    where: { id: dev.vendaId, empresaId },
    select: { filialId: true, cliente: { select: { nome: true, documento: true, cep: true, logradouro: true, numeroEndereco: true, bairro: true, municipio: true, uf: true } } },
  });
  if (!venda) throw NaoEncontrado('Venda da devolução não encontrada.');
  const [empresa, filial] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true, regimeTributario: true, razaoSocial: true, nome: true, inscricaoEstadual: true, endereco: true, cidade: true, estado: true, cep: true } }),
    prisma.filial.findFirst({ where: { id: venda.filialId, empresaId }, select: { cnpj: true, inscricaoEstadual: true, endereco: true, cidade: true, estado: true, cep: true, nome: true } }),
  ]);
  const faltando: string[] = [];
  if (!original?.chave) faltando.push('nota fiscal autorizada da venda original (sem ela não há o que devolver na SEFAZ)');
  const cnpj = digitos(filial?.cnpj || empresa?.cnpj);
  if (cnpj.length !== 14) faltando.push('CNPJ da filial ou da empresa');
  if (!empresa?.regimeTributario) faltando.push('regime tributário da empresa');
  const simples = !empresa?.regimeTributario || empresa.regimeTributario.startsWith('SIMPLES');
  const cfg = await configAvulsas(empresaId);

  // Itens da nota original (cópia gravada no envio); notas antigas sem cópia usam o cadastro do produto.
  const itensOriginais = new Map<string, ItemNota>();
  for (const i of ((original?.dadosNota as any)?.items ?? []) as ItemNota[]) if (i?.codigo_produto) itensOriginais.set(String(i.codigo_produto), i);
  const devolvidos = (dev.itens ?? []) as Array<{ produtoId: string; nome?: string; quantidade: number; valor: number }>;
  const produtos = await prisma.produto.findMany({
    where: { empresaId, id: { in: devolvidos.map((i) => i.produtoId) } },
    select: { id: true, nome: true, ncm: true, unidade: true, codigoBarras: true, fiscal: true },
  });
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const items = devolvidos.map((d, n) => {
    const p = porId.get(d.produtoId);
    const orig = itensOriginais.get(d.produtoId.slice(-20));
    const nome = p?.nome ?? d.nome ?? d.produtoId;
    const ncm = digitos(orig?.codigo_ncm ?? p?.ncm);
    const cfopVenda = String(orig?.cfop ?? p?.fiscal?.cfopSaida ?? '');
    const cfop = cfopDevolucao(cfopVenda);
    if (ncm.length !== 8) faltando.push(`NCM de "${nome}"`);
    if (!cfop) faltando.push(`CFOP de devolução para "${nome}" (CFOP da venda: ${cfopVenda || 'vazio'})`);
    const qtd = Number(d.quantidade);
    const valor = arred2(Number(d.valor));
    const unit = qtd > 0 ? arred4(valor / qtd) : 0;
    const gtin = /^\d{8,14}$/.test(String(p?.codigoBarras ?? '')) ? String(p!.codigoBarras) : 'SEM GTIN';
    const cst = simples ? cfg.devolucaoCsosn : String(orig?.icms_situacao_tributaria ?? p?.fiscal?.cstIcms ?? '');
    if (!simples && !cst) faltando.push(`CST do ICMS de "${nome}"`);
    return {
      numero_item: n + 1, codigo_produto: d.produtoId.slice(-20), descricao: nome.slice(0, 120), codigo_ncm: ncm, cfop: cfop ?? '',
      unidade_comercial: (p?.unidade ?? 'UN').slice(0, 6), quantidade_comercial: qtd, valor_unitario_comercial: unit,
      unidade_tributavel: (p?.unidade ?? 'UN').slice(0, 6), quantidade_tributavel: qtd, valor_unitario_tributavel: unit,
      valor_bruto: valor, codigo_barras_comercial: gtin, codigo_barras_tributavel: gtin,
      icms_origem: Number(orig?.icms_origem ?? p?.fiscal?.origemMercadoria ?? 0), icms_situacao_tributaria: cst,
      pis_situacao_tributaria: cfg.devolucaoCstPisCofins, cofins_situacao_tributaria: cfg.devolucaoCstPisCofins,
    };
  });
  if (!items.length) faltando.push('itens da devolução');

  // Quem devolveu: o cliente identificado na venda; sem identificação, a própria loja (prática aceita
  // para devolução de consumidor não identificado; a nota referencia a NFC-e original).
  const c = venda.cliente;
  const docCliente = digitos(c?.documento);
  const clienteCompleto = !!c && (docCliente.length === 11 || docCliente.length === 14) && !!c.logradouro && !!c.numeroEndereco && !!c.bairro && !!c.municipio && !!c.uf && /^\d{8}$/.test(String(c.cep ?? ''));
  const uf = String(filial?.estado || empresa?.estado || '').toUpperCase();
  const municipio = String(filial?.cidade || empresa?.cidade || '');
  const enderecoLoja = String(filial?.endereco || empresa?.endereco || '');
  if (!clienteCompleto) {
    if (uf.length !== 2) faltando.push('UF (estado) da filial');
    if (!municipio) faltando.push('cidade da filial');
    if (!enderecoLoja) faltando.push('endereço da filial');
  }
  if (faltando.length) return { faltando: [...new Set(faltando)] };

  const destinatario = clienteCompleto
    ? {
        nome_destinatario: String(c!.nome).slice(0, 60), ...(docCliente.length === 11 ? { cpf_destinatario: docCliente } : { cnpj_destinatario: docCliente }),
        logradouro_destinatario: c!.logradouro!.slice(0, 60), numero_destinatario: c!.numeroEndereco!.slice(0, 60), bairro_destinatario: c!.bairro!.slice(0, 60),
        municipio_destinatario: c!.municipio!.slice(0, 60), uf_destinatario: String(c!.uf).toUpperCase(), cep_destinatario: c!.cep, indicador_inscricao_estadual_destinatario: 9,
      }
    : {
        nome_destinatario: String(empresa?.razaoSocial || empresa?.nome || filial?.nome || '').slice(0, 60), cnpj_destinatario: cnpj,
        logradouro_destinatario: enderecoLoja.slice(0, 60), numero_destinatario: 'SN', bairro_destinatario: 'CENTRO',
        municipio_destinatario: municipio.slice(0, 60), uf_destinatario: uf, ...(digitos(filial?.cep || empresa?.cep).length === 8 ? { cep_destinatario: digitos(filial?.cep || empresa?.cep) } : {}),
        ...(filial?.inscricaoEstadual || empresa?.inscricaoEstadual
          ? { indicador_inscricao_estadual_destinatario: 1, inscricao_estadual_destinatario: digitos(filial?.inscricaoEstadual || empresa?.inscricaoEstadual) }
          : { indicador_inscricao_estadual_destinatario: 9 }),
      };
  const ufDest = String((destinatario as any).uf_destinatario);
  return {
    nota: {
      cnpj_emitente: cnpj, data_emissao: new Date().toISOString(), natureza_operacao: 'DEVOLUCAO DE MERCADORIA',
      tipo_documento: 0, finalidade_emissao: 4, presenca_comprador: 1, consumidor_final: 1,
      local_destino: ufDest && uf && ufDest !== uf ? 2 : 1, modalidade_frete: 9,
      notas_referenciadas: [{ chave_nfe: original!.chave }],
      informacoes_adicionais_contribuinte: `Devolução de mercadoria referente à ${original!.modelo === 'NFE' ? 'NF-e' : 'NFC-e'} chave ${original!.chave}. Motivo: ${dev.motivo}`.slice(0, 2000),
      ...destinatario,
      items,
    },
  };
}

/** Monta a NF-e de transferência entre filiais (pelo custo). */
export async function montarNfeTransferencia(empresaId: string, transferenciaId: string): Promise<{ nota: Record<string, unknown> } | { faltando: string[] }> {
  const t = await prisma.transferenciaEstoque.findFirst({ where: { id: transferenciaId, empresaId } });
  if (!t) throw NaoEncontrado('Transferência não encontrada.');
  const [empresa, origem, destino, produto, mov] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { regimeTributario: true, razaoSocial: true, nome: true } }),
    prisma.filial.findFirst({ where: { id: t.filialOrigemId, empresaId }, select: { cnpj: true, estado: true, nome: true } }),
    prisma.filial.findFirst({ where: { id: t.filialDestinoId, empresaId }, select: { cnpj: true, inscricaoEstadual: true, endereco: true, cidade: true, estado: true, cep: true, nome: true } }),
    prisma.produto.findFirst({ where: { id: t.produtoId, empresaId }, select: { id: true, nome: true, ncm: true, unidade: true, codigoBarras: true, custo: true, fiscal: true } }),
    prisma.estoqueMovimentacao.findFirst({ where: { empresaId, documento: t.documento, quantidade: { lt: 0 } }, select: { custoUnitario: true } }),
  ]);
  const faltando: string[] = [];
  const cnpjOrigem = digitos(origem?.cnpj);
  const cnpjDestino = digitos(destino?.cnpj);
  if (cnpjOrigem.length !== 14) faltando.push('CNPJ da filial de origem');
  if (cnpjDestino.length !== 14) faltando.push('CNPJ da filial de destino');
  if (!empresa?.regimeTributario) faltando.push('regime tributário da empresa');
  const ufO = String(origem?.estado ?? '').toUpperCase();
  const ufD = String(destino?.estado ?? '').toUpperCase();
  if (ufO.length !== 2) faltando.push('UF da filial de origem');
  if (ufD.length !== 2) faltando.push('UF da filial de destino');
  if (!destino?.endereco) faltando.push('endereço da filial de destino');
  if (!destino?.cidade) faltando.push('cidade da filial de destino');
  const ncm = digitos(produto?.ncm);
  if (ncm.length !== 8) faltando.push(`NCM de "${produto?.nome ?? 'produto'}"`);
  if (faltando.length) return { faltando: [...new Set(faltando)] };
  const simples = empresa!.regimeTributario!.startsWith('SIMPLES');
  const cfg = await configAvulsas(empresaId);
  const qtd = Number(t.quantidade);
  const unit = arred4(Number(mov?.custoUnitario ?? produto!.custo ?? 0));
  const valor = arred2(unit * qtd);
  if (!(valor > 0)) return { faltando: [`custo de "${produto!.nome}" (a transferência sai pelo custo)`] };
  const gtin = /^\d{8,14}$/.test(String(produto!.codigoBarras ?? '')) ? String(produto!.codigoBarras) : 'SEM GTIN';
  const interestadual = ufO !== ufD;
  return {
    nota: {
      cnpj_emitente: cnpjOrigem, data_emissao: new Date().toISOString(), natureza_operacao: 'TRANSFERENCIA DE MERCADORIA',
      tipo_documento: 1, finalidade_emissao: 1, presenca_comprador: 9, consumidor_final: 0, local_destino: interestadual ? 2 : 1, modalidade_frete: 9,
      nome_destinatario: String(empresa!.razaoSocial || empresa!.nome || destino!.nome).slice(0, 60), cnpj_destinatario: cnpjDestino,
      ...(destino!.inscricaoEstadual ? { indicador_inscricao_estadual_destinatario: 1, inscricao_estadual_destinatario: digitos(destino!.inscricaoEstadual) } : { indicador_inscricao_estadual_destinatario: 9 }),
      logradouro_destinatario: destino!.endereco!.slice(0, 60), numero_destinatario: 'SN', bairro_destinatario: 'CENTRO',
      municipio_destinatario: destino!.cidade!.slice(0, 60), uf_destinatario: ufD, ...(digitos(destino!.cep).length === 8 ? { cep_destinatario: digitos(destino!.cep) } : {}),
      informacoes_adicionais_contribuinte: `Transferência entre estabelecimentos da mesma empresa (documento ${t.documento}). Sem incidência de ICMS (LC 204/2023).`,
      items: [{
        numero_item: 1, codigo_produto: produto!.id.slice(-20), descricao: produto!.nome.slice(0, 120), codigo_ncm: ncm,
        cfop: interestadual ? '6152' : '5152', unidade_comercial: (produto!.unidade ?? 'UN').slice(0, 6), quantidade_comercial: qtd, valor_unitario_comercial: unit,
        unidade_tributavel: (produto!.unidade ?? 'UN').slice(0, 6), quantidade_tributavel: qtd, valor_unitario_tributavel: unit, valor_bruto: valor,
        codigo_barras_comercial: gtin, codigo_barras_tributavel: gtin, icms_origem: Number(produto!.fiscal?.origemMercadoria ?? 0),
        icms_situacao_tributaria: simples ? cfg.transferenciaCsosn : cfg.transferenciaCstIcms,
        pis_situacao_tributaria: cfg.transferenciaCstPisCofins, cofins_situacao_tributaria: cfg.transferenciaCstPisCofins,
      }],
    },
  };
}

/** Transferência precisa de nota? Só entre lojas com CNPJ próprio e diferente. */
export async function transferenciaPedeNota(empresaId: string, transferenciaId: string): Promise<boolean> {
  const t = await prisma.transferenciaEstoque.findFirst({ where: { id: transferenciaId, empresaId }, select: { filialOrigemId: true, filialDestinoId: true } });
  if (!t) return false;
  const filiais = await prisma.filial.findMany({ where: { empresaId, id: { in: [t.filialOrigemId, t.filialDestinoId] } }, select: { id: true, cnpj: true, deposito: true } });
  const cnpj = (id: string) => digitos(filiais.find((f) => f.id === id)?.cnpj);
  return cnpj(t.filialOrigemId).length === 14 && cnpj(t.filialDestinoId).length === 14 && cnpj(t.filialOrigemId) !== cnpj(t.filialDestinoId);
}

type Origem = 'DEVOLUCAO' | 'TRANSFERENCIA';

async function documentoAvulso(empresaId: string, origem: Origem, origemId: string, ambiente: string) {
  const onde = origem === 'DEVOLUCAO' ? { empresaId_devolucaoId: { empresaId, devolucaoId: origemId } } : { empresaId_transferenciaId: { empresaId, transferenciaId: origemId } };
  const existente = await prisma.fiscalDocumento.findUnique({ where: onde as any });
  if (existente) return existente;
  let filialId: string | null = null;
  if (origem === 'DEVOLUCAO') {
    const dev = await prisma.devolucaoVenda.findFirst({ where: { id: origemId, empresaId }, select: { vendaId: true } });
    if (!dev) throw NaoEncontrado('Devolução não encontrada.');
    filialId = (await prisma.venda.findFirst({ where: { id: dev.vendaId, empresaId }, select: { filialId: true } }))?.filialId ?? null;
  } else {
    const t = await prisma.transferenciaEstoque.findFirst({ where: { id: origemId, empresaId }, select: { filialOrigemId: true } });
    if (!t) throw NaoEncontrado('Transferência não encontrada.');
    filialId = t.filialOrigemId;
  }
  return prisma.fiscalDocumento.upsert({
    where: onde as any,
    update: {},
    create: {
      empresaId, filialId, origem, modelo: 'NFE', ambiente,
      ...(origem === 'DEVOLUCAO' ? { devolucaoId: origemId } : { transferenciaId: origemId }),
      referencia: `nx-${origem === 'DEVOLUCAO' ? 'dev' : 'transf'}-${origemId}`,
    },
  });
}

/** Emite (ou continua emitindo) a NF-e de devolução. Seguro para chamar mais de uma vez. */
export async function emitirNfeDevolucao(empresaId: string, devolucaoId: string, usuarioId: string | null = null) {
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  const doc = await documentoAvulso(empresaId, 'DEVOLUCAO', devolucaoId, provedor.ambiente);
  return enviarDocumento(doc, provedor, 'NFE', () => montarNfeDevolucao(empresaId, devolucaoId), usuarioId);
}

/** Emite (ou continua emitindo) a NF-e de transferência. Seguro para chamar mais de uma vez. */
export async function emitirNfeTransferencia(empresaId: string, transferenciaId: string, usuarioId: string | null = null) {
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  if (!(await transferenciaPedeNota(empresaId, transferenciaId))) {
    throw new ErroDeNegocio('Esta transferência é entre lojas sem CNPJ próprio (ou com o mesmo CNPJ): não precisa de NF-e.', 422);
  }
  const doc = await documentoAvulso(empresaId, 'TRANSFERENCIA', transferenciaId, provedor.ambiente);
  return enviarDocumento(doc, provedor, 'NFE', () => montarNfeTransferencia(empresaId, transferenciaId), usuarioId);
}

/** "Tentar de novo" da tela Fiscal para uma nota de devolução ou de transferência. */
export async function reemitirDocumentoAvulso(empresaId: string, documentoId: string, usuarioId: string | null) {
  const doc = await prisma.fiscalDocumento.findFirst({ where: { id: documentoId, empresaId }, select: { origem: true, devolucaoId: true, transferenciaId: true } });
  if (!doc) throw NaoEncontrado('Documento fiscal não encontrado.');
  if (doc.origem === 'DEVOLUCAO' && doc.devolucaoId) return emitirNfeDevolucao(empresaId, doc.devolucaoId, usuarioId);
  if (doc.origem === 'TRANSFERENCIA' && doc.transferenciaId) return emitirNfeTransferencia(empresaId, doc.transferenciaId, usuarioId);
  throw new ErroDeNegocio('Este documento não é de devolução nem de transferência.', 422);
}

/**
 * Depois da devolução: com emissão automática ligada e a venda com nota autorizada, emite a
 * NF-e de devolução. Nunca derruba a devolução (o que falhar aparece em Fiscal › Atenção).
 */
export async function emitirAposDevolucao(empresaId: string, devolucaoId: string, usuarioId: string | null): Promise<void> {
  try {
    const provedor = await provedorFiscalDaEmpresa(empresaId);
    if (!provedor?.emitirAutomatico) return;
    const dev = await prisma.devolucaoVenda.findFirst({ where: { id: devolucaoId, empresaId }, select: { vendaId: true } });
    if (!dev) return;
    const temNota = await prisma.fiscalDocumento.count({ where: { empresaId, vendaId: dev.vendaId, status: 'AUTORIZADO', origem: 'VENDA' } });
    if (!temNota) return;
    await emitirNfeDevolucao(empresaId, devolucaoId, usuarioId);
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : 'erro', devolucaoId }, 'NF-e de devolução não emitida; fica na tela Fiscal');
  }
}

/** Depois de enviar uma transferência entre lojas com CNPJ próprio: emite a NF-e (emissão automática ligada). */
export async function emitirAposTransferencia(empresaId: string, transferenciaId: string, usuarioId: string | null): Promise<void> {
  try {
    const provedor = await provedorFiscalDaEmpresa(empresaId);
    if (!provedor?.emitirAutomatico) return;
    if (!(await transferenciaPedeNota(empresaId, transferenciaId))) return;
    await emitirNfeTransferencia(empresaId, transferenciaId, usuarioId);
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : 'erro', transferenciaId }, 'NF-e de transferência não emitida; fica na tela Fiscal');
  }
}
