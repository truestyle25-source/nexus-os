/**
 * Plano de melhoria, Fase 1 (fiscal):
 *  1.2 "Notas que precisam de atenção": tudo que está rejeitado, pendente, sem resposta ou em
 *      contingência, com o motivo em português e "tentar de novo" de uma vez.
 *  1.3 Inutilização de numeração (com as lacunas sugeridas a partir das notas do sistema).
 *  1.4 Carta de correção (CC-e) de NF-e autorizada.
 *  1.8 "Enviar o mês ao contador": um .zip com os XMLs do mês e um resumo.
 *
 * Nada aqui mexe em estoque, financeiro ou na venda. Toda conversa com a SEFAZ passa pelo
 * provedor (Focus NFe) e fica registrada.
 */
import JSZip from 'jszip';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import {
  consultarDocumento, emitirNfceDaVenda, emitirNfeDaVenda, mensagemFiscalSemProvedor, provedorFiscalDaEmpresa,
  type ModeloFiscal,
} from './nfce.service.js';
import { reemitirDocumentoAvulso } from './notas-avulsas.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

/* ------------------------- 1.2 Motivo em português ------------------------- */

/** Rejeições mais comuns da SEFAZ e o que fazer. A mensagem original continua aparecendo. */
const DICAS: Array<[RegExp, string]> = [
  [/faltam dados fiscais/i, 'Complete os dados fiscais do produto (NCM, CFOP, CSOSN/CST, PIS e COFINS) e tente de novo.'],
  [/\b(778|NCM)\b/i, 'O NCM do produto está errado ou não existe. Corrija o NCM no cadastro do produto (aba Fiscal) e tente de novo.'],
  [/\b(204|539)\b|duplicidade/i, 'A SEFAZ já tem uma nota com este número. Consulte a nota: ela pode já estar autorizada.'],
  [/\b(225|215)\b|schema/i, 'Algum dado da nota está em formato inválido. Confira o cadastro do produto e do cliente.'],
  [/\b(462|463|464)\b|CSC|QR.?Code/i, 'O código de segurança (CSC) da NFC-e está errado ou vencido. Confira o CSC no painel da Focus NFe.'],
  [/\b(280|281|282|283|284|285|286|290)\b|certificado/i, 'Problema no certificado digital A1 (vencido ou inválido). Renove e envie o certificado no painel da Focus NFe.'],
  [/\b(209|210|211|212|233|234)\b|inscri[cç][aã]o estadual|\bIE\b/i, 'Inscrição estadual inválida (da empresa ou do cliente). Confira com o contador.'],
  [/\b(301|302|303)\b|denegad/i, 'Uso denegado: há irregularidade fiscal da empresa ou do cliente na SEFAZ. Fale com o contador.'],
  [/\b(108|109)\b|paralisad|indispon/i, 'A SEFAZ está fora do ar. Tente de novo mais tarde (o sistema tenta sozinho em "Tentar de novo").'],
  [/\b(694|695)\b|CFOP/i, 'O CFOP não serve para esta operação. Confira a regra fiscal do produto com o contador.'],
  [/\b(386|387|388|389|390)\b|CST|CSOSN/i, 'O CST/CSOSN do produto não combina com o regime tributário da empresa. Confira com o contador.'],
  [/\b(629|630)\b|valor do produto/i, 'Valor do item diferente de quantidade × preço. Cancele e refaça a venda ou fale com o suporte.'],
  [/\b(704|705)\b|data.*(atrasad|futur)|hor[aá]rio/i, 'Data e hora da nota fora do permitido. Confira o relógio do computador do caixa.'],
  [/token recusado/i, 'A conexão com a Focus NFe caiu. Reconecte em Central de Integrações.'],
];

export function explicarMotivo(mensagem: string | null | undefined): string | null {
  if (!mensagem) return null;
  for (const [re, dica] of DICAS) if (re.test(mensagem)) return dica;
  return null;
}

const STATUS_ATENCAO = ['REJEITADO', 'PENDENTE_DADOS', 'DESCONHECIDO', 'PENDENTE'] as const;
const NOME_STATUS: Record<string, string> = {
  REJEITADO: 'Rejeitada pela SEFAZ', PENDENTE_DADOS: 'Faltam dados fiscais', DESCONHECIDO: 'Sem resposta (consultar)',
  PENDENTE: 'Não enviada', CONTINGENCIA: 'Em contingência, aguardando transmissão', SEM_NOTA: 'Venda sem nota',
};

/** Lista o que precisa de atenção. `limiteFilial`: usuário restrito a uma filial vê só a dele. */
export async function listarPendencias(empresaId: string, limiteFilial: string | null) {
  const filtroFilial = limiteFilial ? { filialId: limiteFilial } : {};
  const todos = await prisma.fiscalDocumento.findMany({
    where: {
      empresaId, ...filtroFilial,
      OR: [{ status: { in: [...STATUS_ATENCAO] } }, { status: 'AUTORIZADO', contingenciaOffline: true, contingenciaEfetivada: { not: true } }],
    },
    select: { id: true, vendaId: true, filialId: true, modelo: true, status: true, numero: true, serie: true, mensagem: true, tentativas: true, contingenciaOffline: true, createdAt: true, updatedAt: true },
    orderBy: { createdAt: 'asc' }, take: 500,
  });
  // D10 (SIM-C) — nota que nunca saiu (rejeitada, pendente ou sem dados) de venda já cancelada não
  // precisa de atenção: não há o que emitir. Continuam na lista as de situação desconhecida e as
  // de contingência (essas podem ter sido autorizadas e precisam ser consultadas/canceladas).
  const idsVenda = [...new Set(todos.map((d) => d.vendaId).filter((v): v is string => Boolean(v)))];
  const canceladas = new Set(idsVenda.length ? (await prisma.venda.findMany({ where: { empresaId, id: { in: idsVenda }, status: 'CANCELADA' }, select: { id: true } })).map((v) => v.id) : []);
  const docs = todos.filter((d) => !(d.vendaId && canceladas.has(d.vendaId) && (d.status === 'REJEITADO' || d.status === 'PENDENTE_DADOS' || d.status === 'PENDENTE')));

  // Vendas finalizadas dos últimos 7 dias sem nenhuma nota, quando a empresa emite automaticamente.
  const provedor = await provedorFiscalDaEmpresa(empresaId).catch(falhaIgnorada('fiscal/fiscal-atencao.service', null));
  let semNota: Array<{ id: string; filialId: string | null; total: unknown; createdAt: Date }> = [];
  if (provedor?.emitirAutomatico) {
    const desde = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const vendas = await prisma.venda.findMany({
      where: { empresaId, ...filtroFilial, status: 'FINALIZADA', createdAt: { gte: desde, lte: new Date(Date.now() - 10 * 60 * 1000) } },
      select: { id: true, filialId: true, total: true, createdAt: true, cliente: { select: { documento: true, indicadorIe: true } } }, orderBy: { createdAt: 'asc' }, take: 1000,
    });
    // Empresa contribuinte recebe NF-e (emitida à mão), não cupom: não entra como "sem nota".
    const ehContribuinte = (v: (typeof vendas)[number]) => v.cliente?.indicadorIe === 'CONTRIBUINTE' && String(v.cliente.documento ?? '').replace(/\D/g, '').length === 14;
    const comNota = new Set((await prisma.fiscalDocumento.findMany({ where: { empresaId, vendaId: { in: vendas.map((v) => v.id) } }, select: { vendaId: true } })).map((d) => d.vendaId));
    semNota = vendas.filter((v) => !comNota.has(v.id) && !ehContribuinte(v)).slice(0, 200);
  }

  const itens = [
    ...docs.map((d) => {
      const tipo = d.status === 'AUTORIZADO' ? 'CONTINGENCIA' : d.status;
      return {
        tipo, titulo: NOME_STATUS[tipo] ?? tipo, documentoId: d.id, vendaId: d.vendaId, filialId: d.filialId, modelo: d.modelo,
        numero: d.numero, serie: d.serie, mensagem: d.mensagem, dica: explicarMotivo(d.mensagem), tentativas: d.tentativas,
        desde: d.createdAt, atualizadoEm: d.updatedAt,
      };
    }),
    ...semNota.map((v) => ({
      tipo: 'SEM_NOTA', titulo: NOME_STATUS.SEM_NOTA, documentoId: null, vendaId: v.id, filialId: v.filialId, modelo: 'NFCE',
      numero: null, serie: null, mensagem: 'A emissão automática está ligada, mas esta venda não tem nota.', dica: 'Use "Tentar de novo" para emitir a NFC-e.',
      tentativas: 0, desde: v.createdAt, atualizadoEm: v.createdAt,
    })),
  ];
  const contagem: Record<string, number> = {};
  for (const i of itens) contagem[i.tipo] = (contagem[i.tipo] ?? 0) + 1;
  return { total: itens.length, contagem, itens };
}

/**
 * "Tentar de novo" em lote. Sem resposta / contingência: consulta antes (nunca reenvia às cegas).
 * Rejeitada, não enviada, sem nota ou faltando dados: emite de novo com a mesma referência.
 */
export async function reprocessarPendencias(empresaId: string, limiteFilial: string | null, usuarioId: string, somente?: string[]) {
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  const { itens } = await listarPendencias(empresaId, limiteFilial);
  const alvo = itens.filter((i) => !somente?.length || somente.includes(i.documentoId ?? i.vendaId)).slice(0, 50);
  const resultado = { tentadas: 0, resolvidas: 0, continuam: 0 };
  for (const i of alvo) {
    resultado.tentadas += 1;
    try {
      let status: string;
      if (i.documentoId && (i.tipo === 'DESCONHECIDO' || i.tipo === 'CONTINGENCIA')) {
        const d = await consultarDocumento(empresaId, i.documentoId, usuarioId);
        status = d.status === 'AUTORIZADO' && d.contingenciaOffline && !d.contingenciaEfetivada ? 'CONTINGENCIA' : d.status;
      } else if (i.vendaId) {
        const d = i.modelo === 'NFE' ? await emitirNfeDaVenda(empresaId, i.vendaId, usuarioId) : await emitirNfceDaVenda(empresaId, i.vendaId, usuarioId);
        status = d.status;
      } else if (i.documentoId) {
        // Fase 2: nota de devolução ou de transferência (não vem de venda).
        const d = await reemitirDocumentoAvulso(empresaId, i.documentoId, usuarioId);
        status = d.status;
      } else continue;
      if (status === 'AUTORIZADO' || status === 'CANCELADO') resultado.resolvidas += 1; else resultado.continuam += 1;
    } catch {
      resultado.continuam += 1;
    }
  }
  return resultado;
}

/* ------------------------- 1.3 Inutilização ------------------------- */

const MODELOS: ModeloFiscal[] = ['NFCE', 'NFE'];

/** Números que faltam na sequência (entre o menor e o maior já usados), por modelo e série. */
export async function lacunasNumeracao(empresaId: string) {
  const docs = await prisma.fiscalDocumento.findMany({
    where: { empresaId, numero: { not: null }, serie: { not: null } },
    select: { modelo: true, serie: true, numero: true },
  });
  const inut = await prisma.fiscalInutilizacao.findMany({ where: { empresaId, status: 'AUTORIZADO' }, select: { modelo: true, serie: true, numeroInicial: true, numeroFinal: true } });
  const grupos = new Map<string, Set<number>>();
  for (const d of docs) {
    const n = Number(d.numero); if (!Number.isInteger(n) || n <= 0) continue;
    const k = `${d.modelo}|${d.serie}`; if (!grupos.has(k)) grupos.set(k, new Set()); grupos.get(k)!.add(n);
  }
  const lacunas: Array<{ modelo: string; serie: string; numeroInicial: number; numeroFinal: number }> = [];
  for (const [k, usados] of grupos) {
    const [modelo, serie] = k.split('|');
    const cobertos = new Set(usados);
    for (const i of inut) if (i.modelo === modelo && i.serie === serie) for (let n = i.numeroInicial; n <= i.numeroFinal && n - i.numeroInicial < 10000; n++) cobertos.add(n);
    const ordenados = [...usados].sort((a, b) => a - b);
    const min = ordenados[0]; const max = ordenados[ordenados.length - 1];
    let ini: number | null = null;
    for (let n = min; n <= max + 1 && n - min < 100000; n++) {
      const falta = n <= max && !cobertos.has(n);
      if (falta && ini === null) ini = n;
      if (!falta && ini !== null) { lacunas.push({ modelo, serie, numeroInicial: ini, numeroFinal: n - 1 }); ini = null; }
    }
  }
  return lacunas.slice(0, 200);
}

export async function inutilizarNumeracao(
  empresaId: string, usuarioId: string,
  d: { modelo: ModeloFiscal; serie: string; numeroInicial: number; numeroFinal: number; justificativa: string; filialId?: string | null },
) {
  const justificativa = d.justificativa.trim();
  if (justificativa.length < 15 || justificativa.length > 255) throw new ErroDeNegocio('A justificativa precisa ter de 15 a 255 caracteres.', 422);
  if (!MODELOS.includes(d.modelo)) throw new ErroDeNegocio('Modelo inválido.', 422);
  if (!/^\d{1,3}$/.test(d.serie)) throw new ErroDeNegocio('Série inválida.', 422);
  if (d.numeroInicial < 1 || d.numeroFinal < d.numeroInicial || d.numeroFinal - d.numeroInicial > 999) {
    throw new ErroDeNegocio('Faixa inválida (no máximo 1000 números por vez).', 422);
  }
  // Nunca inutiliza número de nota que existe no sistema.
  const usados = await prisma.fiscalDocumento.findMany({ where: { empresaId, modelo: d.modelo, serie: d.serie, numero: { not: null } }, select: { numero: true } });
  const conflito = usados.map((u) => Number(u.numero)).find((n) => n >= d.numeroInicial && n <= d.numeroFinal);
  if (conflito) throw new ErroDeNegocio(`O número ${conflito} é de uma nota que existe. Ele não pode ser inutilizado.`, 409);

  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  if (!provedor.inutilizar) throw new FuncionalidadeNaoConfigurada('O provedor fiscal conectado não faz inutilização.');
  const filial = d.filialId ? await prisma.filial.findFirst({ where: { id: d.filialId, empresaId }, select: { cnpj: true } }) : null;
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } });
  const cnpj = String(filial?.cnpj || empresa?.cnpj || '').replace(/\D/g, '');
  if (cnpj.length !== 14) throw new ErroDeNegocio('Cadastre o CNPJ da empresa (ou da filial) antes de inutilizar.', 422);

  const r = await provedor.inutilizar(d.modelo, { cnpj, serie: d.serie, numeroInicial: d.numeroInicial, numeroFinal: d.numeroFinal, justificativa });
  const status = r.situacao === 'autorizado' ? 'AUTORIZADO' : r.situacao === 'rejeitado' ? 'REJEITADO' : 'DESCONHECIDO';
  return prisma.fiscalInutilizacao.create({
    data: {
      empresaId, filialId: d.filialId ?? null, modelo: d.modelo, serie: d.serie, numeroInicial: d.numeroInicial, numeroFinal: d.numeroFinal,
      justificativa, status, protocolo: r.protocolo ?? null, mensagem: r.mensagem ? String(r.mensagem).slice(0, 1000) : null, urlXml: r.urlXml ?? null, usuarioId,
    },
  });
}

/* ------------------------- 1.4 Carta de correção ------------------------- */

export async function emitirCartaCorrecao(empresaId: string, documentoId: string, correcaoBruta: string, usuarioId: string) {
  const correcao = correcaoBruta.trim().replace(/\s+/g, ' ');
  if (correcao.length < 15 || correcao.length > 1000) throw new ErroDeNegocio('A correção precisa ter de 15 a 1000 caracteres.', 422);
  const doc = await prisma.fiscalDocumento.findFirst({ where: { id: documentoId, empresaId } });
  if (!doc) throw NaoEncontrado('Documento fiscal não encontrado.');
  if (doc.modelo !== 'NFE') throw new ErroDeNegocio('Carta de correção só existe para NF-e. Cupom (NFC-e) com erro precisa ser cancelado.', 409);
  if (doc.status !== 'AUTORIZADO') throw new ErroDeNegocio('Só NF-e autorizada recebe carta de correção.', 409);
  const qtd = await prisma.fiscalCartaCorrecao.count({ where: { documentoId: doc.id, status: 'AUTORIZADO' } });
  if (qtd >= 20) throw new ErroDeNegocio('Esta NF-e já tem 20 cartas de correção, o limite da SEFAZ.', 409);
  const provedor = await provedorFiscalDaEmpresa(empresaId);
  if (!provedor) throw new FuncionalidadeNaoConfigurada(mensagemFiscalSemProvedor);
  if (!provedor.cartaCorrecao) throw new FuncionalidadeNaoConfigurada('O provedor fiscal conectado não emite carta de correção.');
  const r = await provedor.cartaCorrecao(doc.referencia, correcao);
  const status = r.situacao === 'autorizado' ? 'AUTORIZADO' : r.situacao === 'rejeitado' ? 'REJEITADO' : 'DESCONHECIDO';
  const carta = await prisma.fiscalCartaCorrecao.create({
    data: {
      empresaId, documentoId: doc.id, sequencia: r.sequencia ?? null, correcao, status,
      mensagem: r.mensagem ? String(r.mensagem).slice(0, 1000) : null, urlXml: r.urlXml ?? null, urlPdf: r.urlPdf ?? null, usuarioId,
    },
  });
  await prisma.fiscalEvento.create({ data: { empresaId, documentoId: doc.id, tipo: 'CARTA_CORRECAO', resultado: r.situacao, mensagem: r.mensagem ? String(r.mensagem).slice(0, 1000) : null, usuarioId } });
  return carta;
}

/* ------------------------- 1.8 Mês para o contador ------------------------- */

function intervaloDoMes(mes: string): { inicio: Date; fim: Date } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(mes);
  if (!m) throw new ErroDeNegocio('Mês inválido. Use AAAA-MM.', 422);
  // Brasília (UTC-3): o mês começa às 03:00 UTC do dia 1.
  const inicio = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1, 3));
  const fim = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1, 3));
  return { inicio, fim };
}

const csv = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Monta o .zip do mês: XMLs (autorizadas, canceladas, cartas e inutilizações) e um resumo CSV. */
export async function pacoteDoMes(empresaId: string, mes: string, limiteFilial: string | null) {
  const { inicio, fim } = intervaloDoMes(mes);
  const filtroFilial = limiteFilial ? { filialId: limiteFilial } : {};
  const docs = await prisma.fiscalDocumento.findMany({
    where: { empresaId, ...filtroFilial, status: { in: ['AUTORIZADO', 'CANCELADO'] }, autorizadaEm: { gte: inicio, lt: fim } },
    select: { id: true, vendaId: true, origem: true, valorTotal: true, modelo: true, status: true, numero: true, serie: true, chave: true, protocolo: true, urlXml: true, autorizadaEm: true, canceladaEm: true, ambiente: true, cartasCorrecao: { where: { status: 'AUTORIZADO' }, select: { sequencia: true, urlXml: true, correcao: true } } },
    orderBy: [{ modelo: 'asc' }, { autorizadaEm: 'asc' }],
  });
  const vendas = await prisma.venda.findMany({ where: { empresaId, id: { in: docs.map((d) => d.vendaId).filter((v): v is string => Boolean(v)) } }, select: { id: true, total: true } });
  const totalDe = new Map(vendas.map((v) => [v.id, Number(v.total)]));
  const inutilizacoes = await prisma.fiscalInutilizacao.findMany({ where: { empresaId, ...filtroFilial, status: 'AUTORIZADO', createdAt: { gte: inicio, lt: fim } } });

  const provedor = await provedorFiscalDaEmpresa(empresaId).catch(falhaIgnorada('fiscal/fiscal-atencao.service', null));
  const zip = new JSZip();
  const faltando: string[] = [];
  const baixar = async (url: string | null | undefined, caminho: string) => {
    if (!url || !provedor?.baixarArquivo) { faltando.push(caminho); return; }
    const b = await provedor.baixarArquivo(url);
    if (b) zip.file(caminho, b); else faltando.push(caminho);
  };

  const linhas = ['modelo;serie;numero;chave;situacao;valor;autorizada_em;cancelada_em;protocolo;ambiente'];
  const totais: Record<string, { qtd: number; valor: number; canceladas: number }> = {};
  for (const d of docs) {
    const pasta = d.modelo === 'NFE' ? 'NF-e' : 'NFC-e';
    const nome = d.chave || `${d.modelo}-${d.serie}-${d.numero}`;
    await baixar(d.urlXml, `${pasta}/${d.status === 'CANCELADO' ? 'canceladas/' : ''}${nome}.xml`);
    for (const c of d.cartasCorrecao) await baixar(c.urlXml, `${pasta}/cartas-de-correcao/${nome}-cce-${c.sequencia ?? 'x'}.xml`);
    const valor = d.valorTotal != null ? Number(d.valorTotal) : (d.vendaId ? totalDe.get(d.vendaId) ?? 0 : 0);
    const t = (totais[pasta] ??= { qtd: 0, valor: 0, canceladas: 0 });
    if (d.status === 'CANCELADO') t.canceladas += 1; else { t.qtd += 1; t.valor += valor; }
    linhas.push([pasta, d.serie, d.numero, d.chave, d.status === 'CANCELADO' ? 'cancelada' : 'autorizada', valor.toFixed(2).replace('.', ','),
      d.autorizadaEm?.toISOString() ?? '', d.canceladaEm?.toISOString() ?? '', d.protocolo, d.ambiente].map(csv).join(';'));
  }
  for (const i of inutilizacoes) {
    await baixar(i.urlXml, `inutilizacoes/${i.modelo}-serie${i.serie}-${i.numeroInicial}-${i.numeroFinal}.xml`);
    linhas.push([i.modelo === 'NFE' ? 'NF-e' : 'NFC-e', i.serie, `${i.numeroInicial}-${i.numeroFinal}`, '', 'inutilizada', '', i.createdAt.toISOString(), '', i.protocolo, ''].map(csv).join(';'));
  }
  zip.file('resumo.csv', '﻿' + linhas.join('\r\n'));
  const leia = [
    `Notas fiscais de ${mes.slice(5)}/${mes.slice(0, 4)} — gerado pelo NEXUS OS em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`,
    '',
    ...Object.entries(totais).map(([k, t]) => `${k}: ${t.qtd} autorizada(s), R$ ${t.valor.toFixed(2).replace('.', ',')}; ${t.canceladas} cancelada(s).`),
    `Inutilizações: ${inutilizacoes.length}.`,
    faltando.length ? `\nATENÇÃO: ${faltando.length} arquivo(s) não puderam ser baixados do provedor agora. Gere de novo mais tarde ou baixe no painel da Focus NFe:\n${faltando.join('\n')}` : '',
  ];
  zip.file('LEIA-ME.txt', leia.join('\r\n'));
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, nome: `notas-fiscais-${mes}.zip`, notas: docs.length, inutilizacoes: inutilizacoes.length, faltando: faltando.length };
}
