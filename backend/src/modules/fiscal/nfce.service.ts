/**
 * Fase 4 · plano 3 — NFC-e da venda do PDV pela Focus NFe.
 *
 * Regras de segurança:
 *  - Um documento por venda (`@@unique([empresaId, vendaId, modelo])`) e uma referência fixa
 *    (`ref`) enviada ao provedor: reenviar a mesma `ref` nunca gera duas notas.
 *  - Timeout ou erro de rede vira DESCONHECIDO. A próxima ação CONSULTA pela referência antes de
 *    qualquer reenvio: o sistema nunca reenvia às cegas.
 *  - Só uma requisição por vez para o mesmo documento (status ENVIANDO reivindicado no banco).
 *  - A nota não mexe em estoque nem no Financeiro. A venda vale mesmo com a nota rejeitada.
 *  - Dado fiscal faltando (NCM, CFOP, CSOSN/CST, PIS, COFINS) não é inventado: a nota fica
 *    PENDENTE_DADOS dizendo o que falta, para o gestor e o contador completarem.
 *
 * Focus NFe (focusnfe.com.br/doc/#nfc-e): POST /v2/nfce?ref=REF (síncrono: responde autorizado
 * ou erro_autorizacao), GET /v2/nfce/REF, DELETE /v2/nfce/REF {justificativa}. Os dados do
 * emitente (IE, endereço, certificado A1, CSC) vêm do cadastro da empresa NO PAINEL da Focus,
 * pelo CNPJ: o NEXUS não guarda certificado nem CSC.
 */
import { prisma } from '../../lib/prisma.js';
import { Prisma } from '@prisma/client';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import { logDe } from '../../lib/logger.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { basicAuth, FOCUS_BASE } from '../integracoes/central/adaptadores.js';
import { ehHomologacao } from '../../lib/ambiente.js';
import { impostosDoItem, totaisIbsCbs } from './tributos.js';
import { falhaIgnorada } from '../../lib/logger.js';

const log = logDe('fiscal-nfce');

export const mensagemFiscalSemProvedor =
  'Emissão fiscal indisponível: conecte a Focus NFe em Central de Integrações (comece em homologação).';

export type StatusDocumento = 'PENDENTE' | 'ENVIANDO' | 'DESCONHECIDO' | 'AUTORIZADO' | 'REJEITADO' | 'PENDENTE_DADOS' | 'CANCELADO';

/** O que o provedor respondeu, já traduzido. `desconhecido` = não sabemos se a nota existe. */
export interface RespostaFiscal {
  situacao: 'autorizado' | 'rejeitado' | 'processando' | 'cancelado' | 'nao_encontrado' | 'desconhecido';
  mensagem?: string | null;
  numero?: string | null;
  serie?: string | null;
  chave?: string | null;
  protocolo?: string | null;
  urlXml?: string | null;
  urlDanfe?: string | null;
  qrcodeUrl?: string | null;
  urlConsulta?: string | null;
  /** Plano 1.1 — emitida em contingência offline e se já foi transmitida à SEFAZ. */
  contingenciaOffline?: boolean;
  contingenciaEfetivada?: boolean | null;
}

/** Resposta de inutilização ou carta de correção (eventos fiscais avulsos). */
export interface RespostaEvento {
  situacao: 'autorizado' | 'rejeitado' | 'desconhecido';
  mensagem?: string | null;
  protocolo?: string | null;
  sequencia?: number | null;
  urlXml?: string | null;
  urlPdf?: string | null;
}

export type ModeloFiscal = 'NFCE' | 'NFE';

export interface ProvedorFiscal {
  ambiente: 'HOMOLOGACAO' | 'PRODUCAO';
  emitirAutomatico: boolean;
  /** `modelo`: NFCE (cupom, padrão) ou NFE (nota para empresa). */
  emitir(ref: string, nota: Record<string, unknown>, modelo?: ModeloFiscal): Promise<RespostaFiscal>;
  consultar(ref: string, modelo?: ModeloFiscal): Promise<RespostaFiscal>;
  cancelar(ref: string, justificativa: string, modelo?: ModeloFiscal): Promise<RespostaFiscal>;
  /** Plano 1.3 — avisa a SEFAZ que uma faixa de números não será usada. */
  inutilizar?(modelo: ModeloFiscal, dados: { cnpj: string; serie: string; numeroInicial: number; numeroFinal: number; justificativa: string }): Promise<RespostaEvento>;
  /** Plano 1.4 — carta de correção de NF-e autorizada. */
  cartaCorrecao?(ref: string, correcao: string): Promise<RespostaEvento>;
  /** Plano 1.8 — baixa um arquivo da nota (XML) guardado no provedor. null se não conseguiu. */
  baixarArquivo?(url: string): Promise<Buffer | null>;
}

let provedorDeTeste: ((empresaId: string) => ProvedorFiscal | null) | null = null;
/** Só para testes automáticos: nenhuma nota de verdade é emitida. */
export function definirProvedorFiscalDeTeste(fn: ((empresaId: string) => ProvedorFiscal | null) | null): void {
  if (fn && process.env.NODE_ENV === 'production') throw new Error('provedor fiscal de teste não pode ser usado em produção');
  provedorDeTeste = fn;
}

const TIMEOUT = 30_000;
const UA = 'NexusOS/1.0';

function traduzirFocus(status: number, json: any, base: string): RespostaFiscal {
  const abs = (c?: string | null) => (c ? (/^https?:\/\//.test(c) ? c : `${base}${c}`) : null);
  const s = String(json?.status ?? '');
  const comum = {
    numero: json?.numero != null ? String(json.numero) : null, serie: json?.serie != null ? String(json.serie) : null,
    chave: json?.chave_nfe ? String(json.chave_nfe).replace(/^NFe/, '') : null, protocolo: json?.protocolo ? String(json.protocolo) : null,
    urlXml: abs(json?.caminho_xml_nota_fiscal), urlDanfe: abs(json?.caminho_danfe), qrcodeUrl: json?.qrcode_url ?? null, urlConsulta: json?.url_consulta_nf ?? null,
    ...(json?.contingencia_offline === true ? { contingenciaOffline: true, contingenciaEfetivada: json?.contingencia_offline_efetivada === true } : {}),
  };
  if (s === 'autorizado') return { situacao: 'autorizado', ...comum, mensagem: json?.mensagem_sefaz ?? null };
  if (s === 'cancelado') return { situacao: 'cancelado', ...comum, mensagem: json?.mensagem_sefaz ?? null };
  if (s === 'erro_autorizacao' || s === 'denegado') return { situacao: 'rejeitado', mensagem: json?.mensagem_sefaz ?? json?.mensagem ?? s };
  if (s === 'processando_autorizacao') return { situacao: 'processando' };
  if (status === 404) return { situacao: 'nao_encontrado' };
  if (status === 401 || status === 403) return { situacao: 'rejeitado', mensagem: 'Token recusado pela Focus NFe. Reconecte em Central de Integrações.' };
  if (status === 422 || status === 400) {
    const erros = Array.isArray(json?.erros) ? json.erros.map((e: any) => e?.mensagem).filter(Boolean).join('; ') : '';
    return { situacao: 'rejeitado', mensagem: erros || json?.mensagem || `Focus NFe recusou os dados (HTTP ${status}).` };
  }
  return { situacao: 'desconhecido', mensagem: `Focus NFe respondeu HTTP ${status}.` };
}

const caminhoModelo = (m: ModeloFiscal) => (m === 'NFE' ? 'nfe' : 'nfce');

function provedorFocus(token: string, ambiente: 'HOMOLOGACAO' | 'PRODUCAO', emitirAutomatico: boolean): ProvedorFiscal {
  const base = FOCUS_BASE[ambiente];
  const h = { Authorization: basicAuth(token, ''), 'User-Agent': UA, Accept: 'application/json' };
  const chamar = async (caminho: string, init: { method?: string; body?: unknown } = {}): Promise<RespostaFiscal> => {
    try {
      const r = await fetch(`${base}${caminho}`, {
        method: init.method ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
        headers: { ...h, ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      });
      return traduzirFocus(r.status, await r.json().catch(() => ({})), base);
    } catch {
      return { situacao: 'desconhecido', mensagem: 'Sem resposta da Focus NFe (timeout ou rede).' };
    }
  };
  return {
    ambiente, emitirAutomatico,
    emitir: (ref, nota, modelo = 'NFCE') => chamar(`/v2/${caminhoModelo(modelo)}?ref=${encodeURIComponent(ref)}`, { method: 'POST', body: nota }),
    consultar: (ref, modelo = 'NFCE') => chamar(`/v2/${caminhoModelo(modelo)}/${encodeURIComponent(ref)}`),
    cancelar: (ref, justificativa, modelo = 'NFCE') => chamar(`/v2/${caminhoModelo(modelo)}/${encodeURIComponent(ref)}`, { method: 'DELETE', body: { justificativa } }),
    inutilizar: async (modelo, d) => {
      const corpo = { cnpj: d.cnpj, serie: d.serie, numero_inicial: d.numeroInicial, numero_final: d.numeroFinal, justificativa: d.justificativa };
      return chamarEvento(`/v2/${caminhoModelo(modelo)}/inutilizacao`, corpo, (j) => ({ protocolo: j?.protocolo_sefaz ? String(j.protocolo_sefaz) : null, urlXml: abs(j?.caminho_xml) }));
    },
    cartaCorrecao: (ref, correcao) => chamarEvento(`/v2/nfe/${encodeURIComponent(ref)}/carta_correcao`, { correcao }, (j) => ({
      sequencia: j?.numero_carta_correcao != null ? Number(j.numero_carta_correcao) : null,
      urlXml: abs(j?.caminho_xml_carta_correcao), urlPdf: abs(j?.caminho_pdf_carta_correcao),
    })),
    baixarArquivo: async (url) => {
      // O token só vai para o próprio endereço da Focus.
      if (!url.startsWith(`${base}/`)) return null;
      try {
        const r = await fetch(url, { headers: h, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
        if (!r.ok) return null;
        return Buffer.from(await r.arrayBuffer());
      } catch { return null; }
    },
  };
  function abs(c?: string | null) { return c ? (/^https?:\/\//.test(c) ? c : `${base}${c}`) : null; }
  async function chamarEvento(caminho: string, corpo: unknown, extrair: (j: any) => Partial<RespostaEvento>): Promise<RespostaEvento> {
    try {
      const r = await fetch(`${base}${caminho}`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
        headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
      });
      const j: any = await r.json().catch(() => ({}));
      if (j?.status === 'autorizado') return { situacao: 'autorizado', mensagem: j?.mensagem_sefaz ?? null, ...extrair(j) };
      if (j?.status === 'erro_autorizacao') return { situacao: 'rejeitado', mensagem: j?.mensagem_sefaz ?? j?.mensagem ?? 'Recusado pela SEFAZ.' };
      if (r.status === 401 || r.status === 403) return { situacao: 'rejeitado', mensagem: 'Token recusado pela Focus NFe. Reconecte em Central de Integrações.' };
      if (r.status >= 400 && r.status < 500) {
        const erros = Array.isArray(j?.erros) ? j.erros.map((e: any) => e?.mensagem).filter(Boolean).join('; ') : '';
        return { situacao: 'rejeitado', mensagem: erros || j?.mensagem || `Focus NFe recusou os dados (HTTP ${r.status}).` };
      }
      return { situacao: 'desconhecido', mensagem: `Focus NFe respondeu HTTP ${r.status}.` };
    } catch {
      return { situacao: 'desconhecido', mensagem: 'Sem resposta da Focus NFe (timeout ou rede).' };
    }
  }
}

export async function provedorFiscalDaEmpresa(empresaId: string): Promise<ProvedorFiscal | null> {
  if (provedorDeTeste) return provedorDeTeste(empresaId);
  const cred = await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/nfce.service', null));
  if (!cred || cred.status !== 'CONECTADO' || !cred.segredos.token) return null;
  // Homologação do NEXUS nunca emite nota com validade fiscal (lib/ambiente.ts).
  const ambiente = cred.config.ambiente === 'PRODUCAO' && !ehHomologacao() ? 'PRODUCAO' : 'HOMOLOGACAO';
  return provedorFocus(cred.segredos.token, ambiente, cred.config.emitirAutomatico === 'SIM');
}

const arred2 = (v: number) => Math.round(v * 100) / 100;

// N3 — taxa de entrega dos pedidos do NEXUS CLUB (produto de serviço criado pelo sistema).
const SKU_TAXA_ENTREGA = 'NXC-TAXA-ENTREGA';
// D3 (SIM-C) — taxa de serviço das mesas (gorjeta; produto de serviço criado pelo sistema).
const SKU_TAXA_SERVICO = 'NXC-TAXA-SERVICO';
/**
 * Regras fiscais da entrega e da gorjeta (orientação do Samuel, 04/12/2026, base PR):
 *  - taxa de entrega: SEMPRE no frete da nota (vFrete), somando no total e na base do ICMS quando a
 *    entrega é por conta da loja; a nota identifica o destinatário e o endereço de entrega;
 *  - gorjeta (taxa de serviço das mesas, até 10%): item separado da nota, com o mesmo CFOP da
 *    refeição e CST 40 (Consulta SEFA-PR 35/2026), fora da base tributável.
 * Os códigos ficam na Central › Focus NFe (configurações avançadas) para o contador validar por empresa.
 */
export const PADRAO_FISCAL_TAXAS = { modalidadeFrete: '3', gorjetaCstIcms: '40', gorjetaCsosn: '400', gorjetaCstPisCofins: '49', gorjetaNcm: '00' } as const;
async function configFiscalTaxas(empresaId: string) {
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/nfce.service', null)))?.config ?? {};
  const cod = (v: unknown, padrao: string, re: RegExp) => (typeof v === 'string' && re.test(v.trim()) ? v.trim() : padrao);
  return {
    modalidadeFrete: Number(cod(cfg.modalidadeFreteEntrega, PADRAO_FISCAL_TAXAS.modalidadeFrete, /^[0-4]$/)),
    gorjetaCstIcms: cod(cfg.gorjetaCstIcms, PADRAO_FISCAL_TAXAS.gorjetaCstIcms, /^\d{2}$/),
    gorjetaCsosn: cod(cfg.gorjetaCsosn, PADRAO_FISCAL_TAXAS.gorjetaCsosn, /^\d{3}$/),
    gorjetaCstPisCofins: cod(cfg.gorjetaCstPisCofins, PADRAO_FISCAL_TAXAS.gorjetaCstPisCofins, /^\d{2}$/),
  };
}
/** Reforma tributária (IBS/CBS) ligada na Central › Focus NFe › avançadas (padrão: desligada). */
export async function configIbsCbs(empresaId: string) {
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/nfce.service', null)))?.config ?? {};
  const t = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v.trim()) ? v.trim() : null);
  return { ligado: cfg.reformaIbsCbs === 'SIM', cstPadrao: t(cfg.ibsCbsCstPadrao, /^\d{3}$/), classTribPadrao: t(cfg.ibsCbsClassTribPadrao, /^\d{6}$/) };
}
const FORMA_SEFAZ: Record<string, string> = { DINHEIRO: '01', CARTAO_CREDITO: '03', CARTAO_DEBITO: '04', PIX: '17', BOLETO: '15', TRANSFERENCIA: '18', OUTRO: '99' };

/** Monta a NFC-e no formato da Focus. Devolve a lista do que falta quando o cadastro está incompleto. */
export async function montarNfce(empresaId: string, vendaId: string): Promise<{ nota: Record<string, unknown> } | { faltando: string[] }> {
  const venda = await prisma.venda.findFirst({
    where: { id: vendaId, empresaId },
    include: { itens: true, pagamentos: { orderBy: { ordem: 'asc' } }, cliente: { select: { nome: true, documento: true } } },
  });
  if (!venda) throw NaoEncontrado('Venda não encontrada.');
  const [empresa, filial] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true, regimeTributario: true } }),
    prisma.filial.findFirst({ where: { id: venda.filialId, empresaId }, select: { cnpj: true, cidade: true, estado: true } }),
  ]);
  const faltando: string[] = [];
  const cnpj = String(filial?.cnpj || empresa?.cnpj || '').replace(/\D/g, '');
  if (cnpj.length !== 14) faltando.push('CNPJ da filial ou da empresa');
  const simples = !empresa?.regimeTributario || empresa.regimeTributario.startsWith('SIMPLES');
  if (!empresa?.regimeTributario) faltando.push('regime tributário da empresa');

  const produtos = await prisma.produto.findMany({
    where: { empresaId, id: { in: venda.itens.map((i) => i.produtoId) } },
    select: { id: true, nome: true, sku: true, ncm: true, unidade: true, codigoBarras: true, fiscal: true },
  });
  const porId = new Map(produtos.map((p) => [p.id, p]));

  // Entrega (pedido do NEXUS CLUB com entrega): a taxa vai no frete e a nota identifica quem recebe e onde.
  const ehTaxa = venda.itens.map((i) => porId.get(i.produtoId)?.sku === SKU_TAXA_ENTREGA);
  // Gorjeta das mesas: item separado, com o CFOP da refeição e o CST configurado (padrão 40).
  const ehServico = venda.itens.map((i) => porId.get(i.produtoId)?.sku === SKU_TAXA_SERVICO);
  const pedidoEntrega = await prisma.pedidoClube.findFirst({ where: { empresaId, vendaId: venda.id, modalidade: 'ENTREGA' }, select: { endereco: true } });
  const entrega = !!pedidoEntrega || ehTaxa.some(Boolean);
  const cfgTaxas = (entrega || ehServico.some(Boolean)) ? await configFiscalTaxas(empresaId) : null;
  type EnderecoEntrega = { logradouro?: string; numero?: string; complemento?: string; bairro?: string; cidade?: string };
  const end = (pedidoEntrega?.endereco ?? null) as EnderecoEntrega | null;
  const docCliente = String(venda.cliente?.documento ?? '').replace(/\D/g, '');
  const ufFilial = String(filial?.estado ?? '').trim().toUpperCase();
  const municipioEntrega = String(end?.cidade || filial?.cidade || '').trim();
  if (entrega) {
    if (docCliente.length !== 11 && docCliente.length !== 14) faltando.push('CPF do cliente (venda com entrega: a nota precisa identificar quem recebe)');
    if (!venda.cliente?.nome?.trim()) faltando.push('nome do cliente da entrega');
    if (!end?.logradouro?.trim() || !end?.numero?.trim() || !end?.bairro?.trim()) faltando.push('endereço de entrega do pedido (rua, número e bairro)');
    if (!municipioEntrega) faltando.push('cidade da entrega (ou da filial)');
    if (ufFilial.length !== 2) faltando.push('UF (estado) da filial');
  }
  // Taxa de entrega não vira item: entra no frete dos itens.
  const taxaForaDosItens = (n: number) => ehTaxa[n];

  // Desconto da venda rateado entre os itens (a soma fecha com o total da venda).
  const brutos = venda.itens.map((i) => arred2(Number(i.quantidade) * Number(i.preco)));
  const somaBruta = brutos.reduce((s, v) => s + v, 0);
  const descontoItens = venda.itens.map((i) => Number(i.desconto ?? 0));
  const descontoGeral = arred2(somaBruta - descontoItens.reduce((s, v) => s + v, 0) - Number(venda.total));
  const rateio = brutos.map((b) => (somaBruta > 0 ? arred2((descontoGeral * b) / somaBruta) : 0));
  const sobra = arred2(descontoGeral - rateio.reduce((s, v) => s + v, 0));
  if (rateio.length) rateio[rateio.length - 1] = arred2(rateio[rateio.length - 1] + sobra);

  const linhas = venda.itens.map((i, n) => {
    if (taxaForaDosItens(n) || ehServico[n]) return null;
    const p = porId.get(i.produtoId);
    const f = p?.fiscal;
    const nome = p?.nome ?? i.produtoId;
    const ncm = String(p?.ncm ?? '').replace(/\D/g, '');
    if (ncm.length !== 8) faltando.push(`NCM de "${nome}"`);
    if (!f?.cfopSaida) faltando.push(`CFOP de saída de "${nome}"`);
    if (simples ? !f?.csosn : !f?.cstIcms) faltando.push(`${simples ? 'CSOSN' : 'CST do ICMS'} de "${nome}"`);
    if (!f?.cstPis) faltando.push(`CST do PIS de "${nome}"`);
    if (!f?.cstCofins) faltando.push(`CST do COFINS de "${nome}"`);
    const qtd = Number(i.quantidade);
    const desconto = arred2(descontoItens[n] + rateio[n]);
    const gtin = /^\d{8,14}$/.test(String(p?.codigoBarras ?? '')) ? String(p!.codigoBarras) : 'SEM GTIN';
    return {
      numero_item: n + 1, codigo_produto: i.produtoId.slice(-20), descricao: nome.slice(0, 120), codigo_ncm: ncm,
      cfop: f?.cfopSaida ?? '', unidade_comercial: (p?.unidade ?? 'UN').slice(0, 6), quantidade_comercial: qtd, valor_unitario_comercial: Number(i.preco),
      unidade_tributavel: (p?.unidade ?? 'UN').slice(0, 6), quantidade_tributavel: qtd, valor_unitario_tributavel: Number(i.preco),
      valor_bruto: brutos[n], ...(desconto > 0 ? { valor_desconto: desconto } : {}),
      codigo_barras_comercial: gtin, codigo_barras_tributavel: gtin,
      icms_origem: f?.origemMercadoria ?? 0, icms_situacao_tributaria: (simples ? f?.csosn : f?.cstIcms) ?? '',
      pis_situacao_tributaria: f?.cstPis ?? '', cofins_situacao_tributaria: f?.cstCofins ?? '',
      ...(f?.cest ? { cest: f.cest } : {}),
    };
  });
  const mercadorias = linhas.filter((l): l is NonNullable<typeof l> => l !== null);
  if (mercadorias.length === 0) faltando.push('itens da venda');

  // Gorjeta: uma linha por taxa de serviço, com o CFOP do item de maior valor (a refeição).
  const cfopRefeicao = [...mercadorias].sort((x, y) => y.valor_bruto - x.valor_bruto)[0]?.cfop ?? '';
  const valorMercadorias = mercadorias.reduce((s, l) => s + l.valor_bruto - Number((l as any).valor_desconto ?? 0), 0);
  const gorjetas = venda.itens.flatMap((i, n) => {
    if (!ehServico[n] || !cfgTaxas) return [];
    const liquido = arred2(brutos[n] - descontoItens[n] - rateio[n]);
    if (liquido > arred2(valorMercadorias * 0.1) + 0.01) faltando.push('taxa de serviço acima de 10% da conta (a gorjeta só fica fora da base do ICMS até 10%)');
    const desconto = arred2(descontoItens[n] + rateio[n]);
    return [{
      numero_item: 0, codigo_produto: 'GORJETA', descricao: 'Taxa de serviço (gorjeta)', codigo_ncm: PADRAO_FISCAL_TAXAS.gorjetaNcm,
      cfop: cfopRefeicao, unidade_comercial: 'UN', quantidade_comercial: 1, valor_unitario_comercial: brutos[n],
      unidade_tributavel: 'UN', quantidade_tributavel: 1, valor_unitario_tributavel: brutos[n],
      valor_bruto: brutos[n], ...(desconto > 0 ? { valor_desconto: desconto } : {}),
      codigo_barras_comercial: 'SEM GTIN', codigo_barras_tributavel: 'SEM GTIN',
      icms_origem: 0, icms_situacao_tributaria: simples ? cfgTaxas.gorjetaCsosn : cfgTaxas.gorjetaCstIcms,
      pis_situacao_tributaria: cfgTaxas.gorjetaCstPisCofins, cofins_situacao_tributaria: cfgTaxas.gorjetaCstPisCofins,
    }];
  });
  const items = [...mercadorias, ...gorjetas].map((l, k) => ({ ...l, numero_item: k + 1 }));
  if (faltando.length) return { faltando: [...new Set(faltando)] };

  // Valor líquido da taxa de entrega (depois do desconto rateado): vai no frete das mercadorias.
  const valorTaxa = arred2(venda.itens.reduce((s, _i, n) => (ehTaxa[n] ? s + brutos[n] - descontoItens[n] - rateio[n] : s), 0));
  if (valorTaxa > 0) {
    // Frete rateado entre os itens pelo valor líquido de cada um; a sobra do arredondamento vai no último.
    const liquidos = items.map((it: any) => (it.codigo_produto === 'GORJETA' ? 0 : arred2(it.valor_bruto - (it.valor_desconto ?? 0))));
    const somaLiq = liquidos.reduce((s, v) => s + v, 0);
    const fretes = liquidos.map((v) => (somaLiq > 0 ? arred2((valorTaxa * v) / somaLiq) : 0));
    fretes[fretes.length - 1] = arred2(fretes[fretes.length - 1] + valorTaxa - fretes.reduce((s, v) => s + v, 0));
    items.forEach((it: any, k) => { if (fretes[k] > 0) it.valor_frete = fretes[k]; });
  }

  // Fase 2: impostos de cada item pelo cadastro fiscal (ICMS/PIS/COFINS destacados e, se ligado, IBS/CBS).
  const ibsCbs = await configIbsCbs(empresaId);
  const porCodigo = new Map(produtos.map((p) => [p.id.slice(-20), p]));
  for (const it of items as any[]) {
    if (it.codigo_produto === 'GORJETA') continue;
    const p = porCodigo.get(it.codigo_produto);
    const imp = impostosDoItem({ nome: it.descricao, simples, fiscal: p?.fiscal as any, valorLiquido: arred2(it.valor_bruto - Number(it.valor_desconto ?? 0)), frete: Number(it.valor_frete ?? 0), ibsCbs });
    faltando.push(...imp.faltando);
    Object.assign(it, imp.campos);
  }
  if (faltando.length) return { faltando: [...new Set(faltando)] };
  const totaisReforma = totaisIbsCbs(items as any[]);

  // Tudo o que o cliente pagou está na nota (mercadorias + frete + gorjeta): pagamentos iguais aos da venda.
  const pagamentosVenda = venda.pagamentos.length ? venda.pagamentos : [{ forma: venda.formaPagamento, valor: venda.total, troco: null }];
  const pagamentos = pagamentosVenda.filter((p: any) => Number(p.valor) > 0 || Number(p.troco ?? 0) > 0);
  const troco = venda.pagamentos.reduce((s, p) => s + Number(p.troco ?? 0), 0);
  const doc = docCliente;
  return {
    nota: {
      cnpj_emitente: cnpj, data_emissao: new Date().toISOString(), natureza_operacao: 'VENDA AO CONSUMIDOR',
      // 4 = NFC-e em operação com entrega a domicílio.
      presenca_comprador: entrega ? 4 : 1, modalidade_frete: valorTaxa > 0 && cfgTaxas ? cfgTaxas.modalidadeFrete : 9, local_destino: 1, consumidor_final: 1,
      ...(doc.length === 11 ? { cpf_destinatario: doc } : doc.length === 14 ? { cnpj_destinatario: doc } : {}),
      ...(entrega && end ? {
        nome_destinatario: String(venda.cliente?.nome ?? '').slice(0, 60),
        logradouro_destinatario: String(end.logradouro).slice(0, 60), numero_destinatario: String(end.numero).slice(0, 60),
        ...(end.complemento ? { complemento_destinatario: String(end.complemento).slice(0, 60) } : {}),
        bairro_destinatario: String(end.bairro).slice(0, 60), municipio_destinatario: municipioEntrega.slice(0, 60), uf_destinatario: ufFilial,
        pais_destinatario: 'Brasil', indicador_inscricao_estadual_destinatario: 9,
      } : {}),
      items,
      formas_pagamento: pagamentos.map((p: any) => ({
        forma_pagamento: FORMA_SEFAZ[String(p.forma)] ?? '99', valor_pagamento: arred2(Number(p.valor) + Number(p.troco ?? 0)),
        // Cartão pela maquininha Point: tipo de integração "2" (cartão não integrado ao emissor da nota).
        ...(String(p.forma).startsWith('CARTAO') ? { tipo_integracao: 2 } : {}),
      })),
      ...(troco > 0 ? { valor_troco: arred2(troco) } : {}),
      ...(totaisReforma ?? {}),
    },
  };
}

const UFS = new Set(['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']);
const IND_IE: Record<string, number> = { CONTRIBUINTE: 1, ISENTO: 2, NAO_CONTRIBUINTE: 9 };

/**
 * Próxima fase · item 7 — NF-e (modelo 55) para empresa. Reaproveita os itens, impostos e pagamentos
 * da NFC-e (mesmas regras e mesmos dados do cadastro) e acrescenta o destinatário completo.
 * Venda para outro estado: CFOP 5xxx vira 6xxx. Para não contribuinte de outro estado (DIFAL),
 * a nota não é montada: o sistema ainda não calcula a partilha do ICMS.
 */
export async function montarNfe(empresaId: string, vendaId: string): Promise<{ nota: Record<string, unknown> } | { faltando: string[] }> {
  const venda = await prisma.venda.findFirst({
    where: { id: vendaId, empresaId },
    select: { origem: true, filialId: true, cliente: { select: { nome: true, documento: true, telefone: true, email: true, inscricaoEstadual: true, indicadorIe: true, cep: true, logradouro: true, numeroEndereco: true, complemento: true, bairro: true, municipio: true, uf: true } } },
  });
  if (!venda) throw NaoEncontrado('Venda não encontrada.');
  const [empresa, filial] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { estado: true } }),
    prisma.filial.findFirst({ where: { id: venda.filialId, empresaId }, select: { estado: true } }),
  ]);
  const faltando: string[] = [];
  const c = venda.cliente;
  const cnpj = String(c?.documento ?? '').replace(/\D/g, '');
  if (!c) faltando.push('cliente da venda (NF-e só para venda com cliente identificado)');
  else if (cnpj.length !== 14) faltando.push('CNPJ do cliente (NF-e é para empresa)');
  const ufEmitente = String(filial?.estado || empresa?.estado || '').trim().toUpperCase();
  if (!UFS.has(ufEmitente)) faltando.push('UF (estado) da filial ou da empresa');
  const uf = String(c?.uf ?? '').toUpperCase();
  if (c) {
    if (!UFS.has(uf)) faltando.push('UF do cliente');
    if (!c.municipio?.trim()) faltando.push('município do cliente');
    if (!c.logradouro?.trim()) faltando.push('rua do cliente');
    if (!c.numeroEndereco?.trim()) faltando.push('número do endereço do cliente');
    if (!c.bairro?.trim()) faltando.push('bairro do cliente');
    if (!/^\d{8}$/.test(String(c.cep ?? ''))) faltando.push('CEP do cliente');
    if (!c.indicadorIe) faltando.push('situação do cliente no ICMS (contribuinte, isento ou não contribuinte)');
    if (c.indicadorIe === 'CONTRIBUINTE' && !c.inscricaoEstadual?.trim()) faltando.push('inscrição estadual do cliente');
  }
  const interestadual = UFS.has(uf) && UFS.has(ufEmitente) && uf !== ufEmitente;
  if (interestadual && c?.indicadorIe && c.indicadorIe !== 'CONTRIBUINTE') {
    faltando.push('venda para não contribuinte de outro estado (DIFAL) ainda não é suportada: emita pela contabilidade');
  }
  const base = await montarNfce(empresaId, vendaId);
  if ('faltando' in base) faltando.push(...base.faltando);
  if (faltando.length || 'faltando' in base) return { faltando: [...new Set(faltando)] };

  const nfce = base.nota as Record<string, any>;
  const { cpf_destinatario: _cpf, cnpj_destinatario: _cnpj, complemento_destinatario: _comp, consumidor_final: _cf, natureza_operacao: _no, presenca_comprador: _pc, local_destino: _ld, ...resto } = nfce;
  const contribuinte = c!.indicadorIe === 'CONTRIBUINTE';
  return {
    nota: {
      ...resto,
      natureza_operacao: 'VENDA DE MERCADORIA',
      tipo_documento: 1, finalidade_emissao: 1,
      presenca_comprador: venda.origem === 'PDV' ? 1 : 9,
      local_destino: interestadual ? 2 : 1,
      consumidor_final: contribuinte ? 0 : 1,
      nome_destinatario: c!.nome.slice(0, 60), cnpj_destinatario: cnpj,
      indicador_inscricao_estadual_destinatario: IND_IE[c!.indicadorIe!],
      ...(contribuinte ? { inscricao_estadual_destinatario: String(c!.inscricaoEstadual).replace(/[^0-9A-Za-z]/g, '') } : {}),
      logradouro_destinatario: c!.logradouro!.slice(0, 60), numero_destinatario: c!.numeroEndereco!.slice(0, 60),
      ...(c!.complemento ? { complemento_destinatario: c!.complemento.slice(0, 60) } : {}),
      bairro_destinatario: c!.bairro!.slice(0, 60), municipio_destinatario: c!.municipio!.slice(0, 60), uf_destinatario: uf,
      cep_destinatario: c!.cep, pais_destinatario: 'Brasil',
      ...(c!.telefone ? { telefone_destinatario: String(c!.telefone).replace(/\D/g, '').slice(0, 14) } : {}),
      ...(c!.email ? { email_destinatario: c!.email } : {}),
      items: (resto.items as Array<Record<string, any>>).map((i) => ({ ...i, cfop: interestadual && /^5\d{3}$/.test(String(i.cfop)) ? `6${String(i.cfop).slice(1)}` : i.cfop })),
    },
  };
}

async function registrar(empresaId: string, documentoId: string, tipo: string, resultado: string, mensagem: string | null | undefined, usuarioId: string | null) {
  await prisma.fiscalEvento.create({ data: { empresaId, documentoId, tipo, resultado: resultado.slice(0, 40), mensagem: mensagem ? String(mensagem).slice(0, 1000) : null, usuarioId } }).catch(falhaIgnorada('fiscal/nfce.service'));
}

function dadosAutorizados(r: RespostaFiscal) {
  return { numero: r.numero ?? null, serie: r.serie ?? null, chave: r.chave ?? null, protocolo: r.protocolo ?? null, urlXml: r.urlXml ?? null, urlDanfe: r.urlDanfe ?? null, qrcodeUrl: r.qrcodeUrl ?? null, urlConsulta: r.urlConsulta ?? null };
}

/** Grava o que o provedor respondeu, a partir do status ENVIANDO. */
async function aplicarResposta(doc: { id: string; empresaId: string }, r: RespostaFiscal, tipo: string, usuarioId: string | null): Promise<StatusDocumento> {
  let status: StatusDocumento;
  if (r.situacao === 'autorizado') status = 'AUTORIZADO';
  else if (r.situacao === 'cancelado') status = 'CANCELADO';
  else if (r.situacao === 'rejeitado') status = 'REJEITADO';
  else if (r.situacao === 'nao_encontrado') status = 'PENDENTE';
  else status = 'DESCONHECIDO'; // processando ou sem resposta: consultar depois
  // Consultar de novo uma nota já autorizada não muda a data da autorização (ela define o mês fiscal).
  const jaAutorizada = status === 'AUTORIZADO'
    ? (await prisma.fiscalDocumento.findUnique({ where: { id: doc.id }, select: { autorizadaEm: true } }))?.autorizadaEm ?? null
    : null;
  await prisma.fiscalDocumento.updateMany({
    where: { id: doc.id, status: 'ENVIANDO' },
    data: {
      status, mensagem: r.mensagem ? String(r.mensagem).slice(0, 1000) : null,
      ...(status === 'AUTORIZADO' ? { ...dadosAutorizados(r), autorizadaEm: jaAutorizada ?? new Date() } : {}),
      ...(r.contingenciaOffline ? { contingenciaOffline: true, contingenciaEfetivada: r.contingenciaEfetivada ?? false } : {}),
      ...(status === 'CANCELADO' ? { ...dadosAutorizados(r), canceladaEm: new Date() } : {}),
    },
  });
  await registrar(doc.empresaId, doc.id, tipo, r.situacao, r.mensagem, usuarioId);
  return status;
}

/**
 * Emite (ou continua emitindo) a NFC-e da venda. Seguro para chamar mais de uma vez:
 * nota já autorizada volta como está; resultado desconhecido é consultado antes de reenviar.
 */
export async function emitirNfceDaVenda(empresaId: string, vendaId: string, usuarioId: string | null = null) {
  return emitirDocumentoDaVenda(empresaId, vendaId, 'NFCE', usuarioId);
}

/** Próxima fase · item 7 — NF-e (modelo 55) da venda para empresa (cliente com CNPJ). Mesmas garantias da NFC-e. */
export async function emitirNfeDaVenda(empresaId: string, vendaId: string, usuarioId: string | null = null) {
  return emitirDocumentoDaVenda(empresaId, vendaId, 'NFE', usuarioId);
}

async function emitirDocumentoDaVenda(empresaId: string, vendaId: string, modelo: ModeloFiscal, usuarioId: string | null) {
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId }, select: { id: true, filialId: true, status: true } });
  if (!venda) throw NaoEncontrado('Venda não encontrada.');
  if (venda.status === 'CANCELADA') throw new ErroDeNegocio('Venda cancelada não recebe nota fiscal.', 409);

  const referencia = modelo === 'NFE' ? `nx-nfe-${vendaId}` : `nx-${vendaId}`;
  let doc = await prisma.fiscalDocumento.findUnique({ where: { empresaId_vendaId_modelo: { empresaId, vendaId, modelo } } });
  if (!doc || !['AUTORIZADO', 'CANCELADO', 'ENVIANDO'].includes(doc.status)) {
    // Uma venda tem UMA nota válida: NFC-e ou NF-e. A outra precisa estar cancelada (ou nunca ter saído).
    const outro = await prisma.fiscalDocumento.findFirst({ where: { empresaId, vendaId, modelo: modelo === 'NFE' ? 'NFCE' : 'NFE', status: { in: ['AUTORIZADO', 'ENVIANDO', 'DESCONHECIDO'] } }, select: { status: true } });
    if (outro) {
      throw new ErroDeNegocio(modelo === 'NFE'
        ? 'Esta venda já tem NFC-e (cupom fiscal). Para emitir NF-e, cancele a NFC-e antes, na tela Fiscal.'
        : 'Esta venda já tem NF-e. Não é possível emitir também a NFC-e.', 409);
    }
  }
  if (!doc) {
    doc = await prisma.fiscalDocumento.upsert({
      where: { empresaId_vendaId_modelo: { empresaId, vendaId, modelo } },
      update: {},
      create: { empresaId, vendaId, filialId: venda.filialId, modelo, ambiente: provedor.ambiente, referencia },
    });
  }
  if (doc.status === 'AUTORIZADO' || doc.status === 'CANCELADO' || doc.status === 'ENVIANDO') return doc;
  return enviarDocumento(doc, provedor, modelo, () => (modelo === 'NFE' ? montarNfe(empresaId, vendaId) : montarNfce(empresaId, vendaId)), usuarioId);
}

type DocParaEnvio = { id: string; empresaId: string; status: string; referencia: string };

/**
 * Envio seguro de qualquer documento fiscal (venda, devolução, transferência).
 * Reivindica o documento (uma requisição por vez), consulta antes de reenviar quando o
 * resultado anterior é desconhecido, grava a cópia exata do que foi enviado (base do SPED)
 * e o resultado. Nunca reenvia às cegas.
 */
export async function enviarDocumento(
  doc: DocParaEnvio, provedor: ProvedorFiscal, modelo: ModeloFiscal,
  montar: () => Promise<{ nota: Record<string, unknown> } | { faltando: string[] }>, usuarioId: string | null,
) {
  if (doc.status === 'AUTORIZADO' || doc.status === 'CANCELADO' || doc.status === 'ENVIANDO') return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
  const empresaId = doc.empresaId;
  // Reivindica o envio: só uma requisição por vez para este documento.
  const anterior = doc.status as StatusDocumento;
  const reivindicou = await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: anterior }, data: { status: 'ENVIANDO', tentativas: { increment: 1 } } });
  if (!reivindicou.count) return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });

  try {
    // Resultado desconhecido antes: pergunta primeiro. Só reenvia se a Focus não conhece a nota
    // (nao_encontrado) ou se ela foi rejeitada (a Focus aceita reenviar a mesma referência).
    if (anterior === 'DESCONHECIDO') {
      const c = await provedor.consultar(doc.referencia, modelo);
      if (c.situacao !== 'nao_encontrado' && c.situacao !== 'rejeitado') {
        await aplicarResposta(doc, c, 'CONSULTAR', usuarioId);
        return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
      }
    }
    const montada = await montar();
    if ('faltando' in montada) {
      const msg = `Faltam dados fiscais: ${montada.faltando.slice(0, 12).join(', ')}${montada.faltando.length > 12 ? '…' : ''}.`;
      await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: 'ENVIANDO' }, data: { status: 'PENDENTE_DADOS', mensagem: msg } });
      await registrar(empresaId, doc.id, 'EMITIR', 'pendente_dados', msg, usuarioId);
      return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
    }
    // Cópia exata do que vai ao provedor: o SPED e a apuração leem daqui, não de cálculo refeito.
    await prisma.fiscalDocumento.update({
      where: { id: doc.id },
      data: { dadosNota: montada.nota as Prisma.InputJsonValue, valorTotal: totalDaNota(montada.nota) },
    });
    const r = await provedor.emitir(doc.referencia, montada.nota, modelo);
    await aplicarResposta(doc, r, 'EMITIR', usuarioId);
  } catch (err) {
    // Erro do nosso lado no meio do envio: não sabemos se a Focus recebeu. Consultar depois.
    await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: 'ENVIANDO' }, data: { status: 'DESCONHECIDO', mensagem: 'Falha durante o envio; a nota será consultada antes de qualquer reenvio.' } });
    log.warn({ err: err instanceof Error ? err.message : 'erro', documentoId: doc.id, modelo }, 'falha ao emitir nota fiscal');
  }
  return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
}

/** Total da nota montada: itens − descontos + frete (o que o cliente paga). */
export function totalDaNota(nota: Record<string, unknown>): number {
  const itens = Array.isArray(nota.items) ? (nota.items as Array<Record<string, unknown>>) : [];
  return arred2(itens.reduce((s, i) => s + Number(i.valor_bruto ?? 0) - Number(i.valor_desconto ?? 0) + Number(i.valor_frete ?? 0) + Number(i.valor_outras_despesas ?? 0), 0));
}

/** Consulta a nota no provedor e atualiza (botão "Consultar" e notas em DESCONHECIDO). */
export async function consultarDocumento(empresaId: string, id: string, usuarioId: string | null = null) {
  const doc = await prisma.fiscalDocumento.findFirst({ where: { id, empresaId } });
  if (!doc) throw NaoEncontrado('Documento fiscal não encontrado.');
  if (!['DESCONHECIDO', 'AUTORIZADO', 'REJEITADO'].includes(doc.status)) return doc;
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  const r = await provedor.consultar(doc.referencia, doc.modelo as ModeloFiscal);
  if (r.situacao === 'desconhecido' || r.situacao === 'processando') return doc;
  if (r.situacao === 'nao_encontrado') {
    // A Focus não recebeu a nota: pode reenviar com segurança.
    await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: 'DESCONHECIDO' }, data: { status: 'PENDENTE' } });
  } else {
    const reivindicou = await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: doc.status }, data: { status: 'ENVIANDO' } });
    if (reivindicou.count) await aplicarResposta(doc, r, 'CONSULTAR', usuarioId);
  }
  return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
}

/** Cancela uma NFC-e autorizada (operação fiscal separada, com justificativa de 15 a 255 letras). */
export async function cancelarDocumento(empresaId: string, id: string, justificativa: string, usuarioId: string | null) {
  const texto = justificativa.trim();
  if (texto.length < 15 || texto.length > 255) throw new ErroDeNegocio('A justificativa do cancelamento precisa ter de 15 a 255 caracteres.', 422);
  const doc = await prisma.fiscalDocumento.findFirst({ where: { id, empresaId } });
  if (!doc) throw NaoEncontrado('Documento fiscal não encontrado.');
  if (doc.status === 'CANCELADO') return doc;
  if (doc.status !== 'AUTORIZADO') throw new ErroDeNegocio('Só uma nota autorizada pode ser cancelada.', 409);
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  const reivindicou = await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: 'AUTORIZADO' }, data: { status: 'ENVIANDO' } });
  if (!reivindicou.count) return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
  const r = await provedor.cancelar(doc.referencia, texto, doc.modelo as ModeloFiscal);
  if (r.situacao === 'cancelado') {
    await aplicarResposta(doc, r, 'CANCELAR', usuarioId);
  } else {
    // Cancelamento recusado (ex.: fora do prazo da UF) ou sem resposta: a nota continua autorizada.
    await prisma.fiscalDocumento.updateMany({ where: { id: doc.id, status: 'ENVIANDO' }, data: { status: 'AUTORIZADO' } });
    await registrar(empresaId, doc.id, 'CANCELAR', r.situacao, r.mensagem, usuarioId);
    if (r.situacao === 'desconhecido') throw new ErroDeNegocio('Sem resposta da Focus NFe. Consulte a nota antes de tentar cancelar de novo.', 502);
    throw new ErroDeNegocio(`Cancelamento recusado: ${r.mensagem ?? 'motivo não informado'}`, 422);
  }
  return prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: doc.id } });
}

/** Depois da venda do PDV: emite sozinha só se a empresa ligou "emitir automaticamente". Nunca derruba a venda. */
export async function emitirNfceAposVenda(empresaId: string, vendaId: string, usuarioId: string | null): Promise<void> {
  try {
    const provedor = await provedorFiscalDaEmpresa(empresaId);
    if (!provedor?.emitirAutomatico) return;
    // Próxima fase · item 7 — empresa contribuinte do ICMS recebe NF-e, não cupom: a NFC-e automática
    // não sai (se saísse, teria de ser cancelada antes da NF-e).
    const cliente = await prisma.venda.findFirst({ where: { id: vendaId, empresaId }, select: { cliente: { select: { documento: true, indicadorIe: true } } } });
    if (cliente?.cliente?.indicadorIe === 'CONTRIBUINTE' && String(cliente.cliente.documento ?? '').replace(/\D/g, '').length === 14) return;
    await emitirNfceDaVenda(empresaId, vendaId, usuarioId);
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : 'erro', vendaId }, 'NFC-e automática não emitida; fica pendente na tela Fiscal');
  }
}
