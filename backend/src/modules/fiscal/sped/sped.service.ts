/**
 * Fase 2 — SPED e apuração mensal a partir do banco.
 *
 * Fontes (nada recalculado com o cadastro de hoje): a cópia exata das notas que o NEXUS emitiu
 * (FiscalDocumento.dadosNota) e as notas de entrada importadas pelo XML (CompraNotaFiscal.dadosFiscais).
 * Notas sem a cópia (emitidas antes desta versão) entram na lista de erros, para o contador conferir.
 */
import { createHash } from 'node:crypto';
import { prisma } from '../../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../../lib/erros.js';
import { credenciaisInternas } from '../../integracoes/central/central.service.js';
import { resumoDoItemEnviado } from '../tributos.js';
import { cstSped, gerarEfdIcmsIpi, type Contador, type DocumentoFiscal, type ItemCadastro, type ItemDoc, type Participante } from './efd-icms-ipi.js';
import { gerarEfdContribuicoes } from './efd-contribuicoes.js';
import { falhaIgnorada } from '../../../lib/logger.js';

const so = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Mês AAAA-MM → [início, fim) em UTC, considerando o dia de Brasília (UTC-3). */
export function periodoDoMes(mes: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new ErroDeNegocio('Mês inválido (use AAAA-MM).', 400);
  const [a, m] = mes.split('-').map(Number);
  const inicio = new Date(Date.UTC(a, m - 1, 1, 3));
  const fimExclusivo = new Date(Date.UTC(a, m, 1, 3));
  const fim = new Date(fimExclusivo.getTime() - 1);
  return { inicio, fim, fimExclusivo };
}

/** CFOP de entrada a partir do CFOP do fornecedor (5→1, 6→2, 7→3; revenda 102, ST 403). */
export function cfopEntrada(cfopFornecedor: string | null | undefined): string {
  const c = so(cfopFornecedor);
  if (c.length !== 4) return '';
  const pref = { '5': '1', '6': '2', '7': '3' }[c[0]] ?? c[0];
  const fim = c.slice(1);
  const mapa: Record<string, string> = { '101': '102', '102': '102', '401': '403', '403': '403', '405': '403', '152': '152', '910': '910', '949': '949' };
  return `${pref}${mapa[fim] ?? fim}`;
}

const cacheIbge = new Map<string, string | null>();
/** Código IBGE pelo CEP (ViaCEP, no servidor). Sem rede ou CEP inválido: null. */
async function ibgeDoCep(cep: string | null | undefined): Promise<string | null> {
  const c = so(cep);
  if (c.length !== 8) return null;
  if (cacheIbge.has(c)) return cacheIbge.get(c)!;
  if (process.env.SPED_SEM_CONSULTA_CEP === '1') return null;
  try {
    const r = await fetch(`https://viacep.com.br/ws/${c}/json/`, { signal: AbortSignal.timeout(5000) });
    const j: any = await r.json();
    const ibge = /^\d{7}$/.test(String(j?.ibge ?? '')) ? String(j.ibge) : null;
    cacheIbge.set(c, ibge);
    return ibge;
  } catch { return null; }
}

async function contadorDa(empresa: { contadorDados: unknown }): Promise<Contador> {
  const c = (empresa.contadorDados ?? {}) as Record<string, any>;
  return {
    nome: String(c.nome ?? ''), cpf: so(c.cpf), crc: String(c.crc ?? ''), cnpj: so(c.cnpj) || null, cep: so(c.cep) || null, endereco: c.endereco ?? null,
    numero: c.numero ?? null, bairro: c.bairro ?? null, telefone: c.telefone ?? null, email: c.email ?? null, codigoMunicipio: so(c.codigoMunicipio) || (await ibgeDoCep(c.cep)),
  };
}

interface Colhido { documentos: DocumentoFiscal[]; participantes: Participante[]; itens: ItemCadastro[]; erros: string[] }

/** Junta as notas do mês de um conjunto de filiais. */
async function colher(empresaId: string, filialIds: string[] | null, inicio: Date, fimExclusivo: Date, simplesDaEmpresa: boolean): Promise<Colhido> {
  const erros: string[] = [];
  const participantes = new Map<string, Participante>();
  const produtos = new Set<string>();
  const documentos: DocumentoFiscal[] = [];

  // Notas emitidas pelo NEXUS (saídas e devoluções de entrada).
  const emitidas = await prisma.fiscalDocumento.findMany({
    where: { empresaId, ...(filialIds ? { filialId: { in: filialIds } } : {}), status: { in: ['AUTORIZADO', 'CANCELADO'] }, autorizadaEm: { gte: inicio, lt: fimExclusivo } },
    orderBy: { autorizadaEm: 'asc' },
  });
  for (const d of emitidas) {
    const modelo = d.modelo === 'NFE' ? '55' : '65';
    const operacao = d.origem === 'DEVOLUCAO' ? 'ENTRADA' : 'SAIDA';
    if (!d.chave || !d.numero) { erros.push(`Nota ${d.referencia}: autorizada sem número/chave gravados.`); continue; }
    if (d.status === 'CANCELADO') {
      documentos.push({ operacao, emissao: 'PROPRIA', modelo, situacao: 'CANCELADO', serie: d.serie ?? '1', numero: d.numero, chave: d.chave, dataEmissao: d.autorizadaEm!, valorTotal: 0, desconto: 0, mercadorias: 0, frete: 0, outras: 0, pagamento: 'A_VISTA', itens: [], comItens: false });
      continue;
    }
    const nota = d.dadosNota as Record<string, any> | null;
    if (!nota?.items) { erros.push(`${modelo === '55' ? 'NF-e' : 'NFC-e'} ${d.numero}: emitida antes da cópia fiscal (Fase 2); confira esta nota manualmente com o contador.`); continue; }
    const itens: ItemDoc[] = (nota.items as any[]).map((i) => {
      const r = resumoDoItemEnviado(i);
      if (operacao === 'ENTRADA' || modelo === '55') produtos.add(r.codigo);
      return {
        codigo: r.codigo, quantidade: r.quantidade, unidade: r.unidade, valor: r.bruto, desconto: r.desconto, frete: r.frete, outras: r.outras,
        cstIcms: cstSped(r.origem, r.cstIcms), cfop: r.cfop, baseIcms: r.baseIcms, aliquotaIcms: r.aliquotaIcms, icms: r.icms, reducao: r.reducao,
        cstPis: r.cstPis.padStart(2, '0'), basePis: r.basePis, aliquotaPis: r.aliquotaPis, pis: r.pis, cstCofins: r.cstCofins.padStart(2, '0'), baseCofins: r.baseCofins, aliquotaCofins: r.aliquotaCofins, cofins: r.cofins,
      };
    });
    let participante: string | null = null;
    const docDest = so(nota.cnpj_destinatario ?? nota.cpf_destinatario);
    if (modelo === '55' && docDest) {
      participante = `P${docDest}`;
      if (!participantes.has(participante)) {
        participantes.set(participante, {
          codigo: participante, nome: String(nota.nome_destinatario ?? docDest), cnpj: docDest.length === 14 ? docDest : null, cpf: docDest.length === 11 ? docDest : null,
          ie: nota.inscricao_estadual_destinatario ?? null, codigoMunicipio: so(nota.codigo_municipio_destinatario) || (await ibgeDoCep(nota.cep_destinatario)) || '',
          endereco: nota.logradouro_destinatario ?? null, numero: nota.numero_destinatario ?? null, bairro: nota.bairro_destinatario ?? null,
        });
      }
    }
    const mercadorias = r2(itens.reduce((s, i) => s + i.valor, 0));
    const desconto = r2(itens.reduce((s, i) => s + i.desconto, 0));
    const frete = r2(itens.reduce((s, i) => s + (i.frete ?? 0), 0));
    const outras = r2(itens.reduce((s, i) => s + (i.outras ?? 0), 0));
    documentos.push({
      operacao, emissao: 'PROPRIA', modelo, situacao: 'REGULAR', serie: d.serie ?? '1', numero: d.numero, chave: d.chave, dataEmissao: d.autorizadaEm!, dataEntradaSaida: d.autorizadaEm,
      participante, valorTotal: Number(d.valorTotal ?? r2(mercadorias - desconto + frete + outras)), desconto, mercadorias, frete, outras, pagamento: 'A_VISTA', itens, comItens: operacao === 'ENTRADA' || modelo === '55',
    });
  }

  // Entradas de fornecedores (XML importado).
  const entradas = await prisma.compraNotaFiscal.findMany({
    where: { empresaId, dataEntrada: { gte: inicio, lt: fimExclusivo }, chaveAcesso: { not: null }, ...(filialIds ? { compra: { filialId: { in: filialIds } } } : {}) },
    include: { compra: { select: { parcelas: true } } },
  });
  for (const n of entradas) {
    const df = n.dadosFiscais as Record<string, any> | null;
    if (!df?.itens) { erros.push(`NF-e de entrada ${n.numero}: sem os impostos do XML (importada antes da Fase 2 ou lançada à mão); reimporte o XML ou lance no PVA.`); continue; }
    // Fase 5 da IA: a foto não traz CST, base e alíquotas; escriturar como se trouxesse sairia errado.
    if (df.origem === 'FOTO') { erros.push(`NF-e de entrada ${n.numero}: lançada pela foto, sem os impostos completos. Peça o XML ao fornecedor e lance esta nota no PVA.`); continue; }
    const e = df.emitente ?? {};
    const doc = so(e.documento);
    const codigo = `P${doc}`;
    if (!participantes.has(codigo)) participantes.set(codigo, { codigo, nome: String(e.nome ?? doc), cnpj: doc.length === 14 ? doc : null, cpf: doc.length === 11 ? doc : null, ie: e.ie ?? null, codigoMunicipio: so(e.codigoIbge), endereco: e.logradouro ?? null, numero: e.numero ?? null, bairro: e.bairro ?? null });
    const itens: ItemDoc[] = (df.itens as any[]).map((i) => {
      const codigoItem = String(i.produtoId).slice(-20);
      produtos.add(codigoItem);
      const cst = i.csosn ? `${String(i.origem ?? '0').slice(0, 1)}90` : cstSped(i.origem ?? 0, String(i.cst ?? ''));
      const credito = simplesDaEmpresa ? 0 : Number(i.icms ?? 0);
      return {
        codigo: codigoItem, quantidade: Number(i.quantidade), unidade: String(i.unidade ?? 'UN'), valor: Number(i.valor), desconto: Number(i.desconto ?? 0), frete: Number(i.frete ?? 0), outras: Number(i.outras ?? 0),
        cstIcms: cst, cfop: cfopEntrada(i.cfop), baseIcms: credito ? Number(i.baseIcms ?? 0) : 0, aliquotaIcms: credito ? Number(i.aliquotaIcms ?? 0) : 0, icms: credito,
        ipi: Number(i.ipi ?? 0), cstPis: '70', basePis: 0, aliquotaPis: 0, pis: 0, cstCofins: '70', baseCofins: 0, aliquotaCofins: 0, cofins: 0,
      };
    });
    const t = df.totais ?? {};
    documentos.push({
      operacao: 'ENTRADA', emissao: 'TERCEIROS', modelo: '55', situacao: 'REGULAR', serie: n.serie ?? '1', numero: n.numero, chave: n.chaveAcesso!, dataEmissao: n.dataEmissao ?? n.dataEntrada!, dataEntradaSaida: n.dataEntrada,
      participante: codigo, valorTotal: Number(n.valorTotal ?? t.total ?? 0), desconto: Number(t.desconto ?? 0), mercadorias: Number(t.produtos ?? 0), frete: Number(t.frete ?? 0), outras: Number(t.outros ?? 0),
      pagamento: (n.compra?.parcelas ?? 1) > 1 ? 'A_PRAZO' : 'A_VISTA', itens, comItens: true,
    });
  }

  // Cadastro dos itens (0200) pelos ids usados (código = fim do id, como nas notas).
  const todos = await prisma.produto.findMany({ where: { empresaId }, select: { id: true, nome: true, codigoBarras: true, unidade: true, ncm: true, fiscal: { select: { aliquotaIcms: true, cest: true } } } });
  const itensCad: ItemCadastro[] = todos.filter((p) => produtos.has(p.id.slice(-20))).map((p) => ({
    codigo: p.id.slice(-20), descricao: p.nome, codigoBarras: p.codigoBarras, unidade: (p.unidade ?? 'UN').toUpperCase(), tipo: '00', ncm: p.ncm,
    aliquotaIcms: p.fiscal?.aliquotaIcms != null ? Number(p.fiscal.aliquotaIcms) : null, cest: p.fiscal?.cest ?? null,
  }));
  return { documentos, participantes: [...participantes.values()], itens: itensCad, erros };
}

async function inventarioNaData(empresaId: string, filialId: string, data: Date) {
  const estoques = await prisma.estoque.findMany({ where: { empresaId, filialId }, select: { produtoId: true, quantidade: true, valorTotal: true, produto: { select: { unidade: true, custo: true } } } });
  const itens: Array<{ codigo: string; unidade: string; quantidade: number; valorUnitario: number }> = [];
  for (const e of estoques) {
    const ultimo = await prisma.estoqueMovimentacao.findFirst({ where: { empresaId, filialId, produtoId: e.produtoId, createdAt: { lte: data }, saldoPosterior: { not: null } }, orderBy: { createdAt: 'desc' }, select: { saldoPosterior: true, custoUnitario: true } });
    const depois = await prisma.estoqueMovimentacao.count({ where: { empresaId, filialId, produtoId: e.produtoId, createdAt: { gt: data } } });
    const quantidade = ultimo ? Number(ultimo.saldoPosterior) : depois === 0 ? Number(e.quantidade) : 0;
    const unit = Number(ultimo?.custoUnitario ?? (Number(e.quantidade) > 0 ? Number(e.valorTotal) / Number(e.quantidade) : Number(e.produto.custo ?? 0)));
    if (quantidade > 0) itens.push({ codigo: e.produtoId.slice(-20), unidade: (e.produto.unidade ?? 'UN').toUpperCase(), quantidade, valorUnitario: r2(unit * 1e4) / 1e4 });
  }
  return { data, itens };
}

/** EFD ICMS/IPI do mês de uma filial (estabelecimento com IE). */
export async function gerarSpedFiscal(empresaId: string, mes: string, filialId: string, usuarioId: string | null, opcoes: { inventario?: boolean } = {}) {
  const { inicio, fim, fimExclusivo } = periodoDoMes(mes);
  const [empresa, filial] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId } }),
    prisma.filial.findFirst({ where: { id: filialId, empresaId } }),
  ]);
  if (!empresa || !filial) throw NaoEncontrado('Filial não encontrada.');
  const simples = !empresa.regimeTributario || empresa.regimeTributario.startsWith('SIMPLES');
  const cnpj = so(filial.cnpj || empresa.cnpj);
  // Filiais sem CNPJ próprio são do mesmo estabelecimento da empresa.
  const filiais = await prisma.filial.findMany({ where: { empresaId }, select: { id: true, cnpj: true } });
  const doEstab = filiais.filter((f) => (so(f.cnpj) || so(empresa.cnpj)) === cnpj).map((f) => f.id);
  const col = await colher(empresaId, doEstab, inicio, fimExclusivo, simples);
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/sped/sped.service', null)))?.config ?? {};
  const anterior = await prisma.apuracaoFiscal.findFirst({ where: { empresaId, filialId, tipo: 'EFD_ICMS_IPI', mes: mesAnterior(mes) }, orderBy: { createdAt: 'desc' } });
  const saldoCredorAnterior = Number((anterior?.valores as any)?.saldoCredorTransportar ?? 0);
  const dia = Number(cfg.icmsDiaVencimento);
  const [a, m] = mes.split('-').map(Number);
  const r = gerarEfdIcmsIpi({
    inicio, fim, finalidade: 'ORIGINAL',
    estabelecimento: {
      nome: empresa.razaoSocial || empresa.nome, fantasia: filial.nome, cnpj, uf: String(filial.estado || empresa.estado || '').toUpperCase(), ie: so(filial.inscricaoEstadual || empresa.inscricaoEstadual),
      codigoMunicipio: so(filial.codigoMunicipio || empresa.codigoMunicipio) || (await ibgeDoCep(filial.cep || empresa.cep)) || '', cep: filial.cep || empresa.cep, endereco: filial.endereco || empresa.endereco,
      perfil: (['A', 'B', 'C'].includes(String(empresa.spedPerfil)) ? empresa.spedPerfil : 'A') as 'A' | 'B' | 'C', simples,
    },
    contador: await contadorDa(empresa), participantes: col.participantes, itens: col.itens, documentos: col.documentos,
    saldoCredorAnterior, codigoReceitaIcms: typeof cfg.icmsCodigoReceita === 'string' ? cfg.icmsCodigoReceita : null,
    vencimentoIcms: dia >= 1 && dia <= 31 ? new Date(Date.UTC(m === 12 ? a + 1 : a, m === 12 ? 0 : m, dia, 15)) : null,
    inventario: opcoes.inventario ? await inventarioNaData(empresaId, filialId, fim) : null,
  });
  const erros = [...col.erros, ...r.erros];
  const hash = createHash('sha256').update(r.texto).digest('hex');
  const linhas = r.texto.split('\r\n').filter(Boolean).length;
  await prisma.apuracaoFiscal.create({ data: { empresaId, filialId, mes, tipo: 'EFD_ICMS_IPI', valores: { ...r.apuracao, documentos: col.documentos.length }, erros, avisos: r.avisos, hashArquivo: hash, linhas, geradoPorId: usuarioId } });
  return { texto: r.texto, erros, avisos: r.avisos, apuracao: r.apuracao, nome: `EFD-ICMS-IPI_${cnpj}_${mes.replace('-', '')}.txt`, hash, linhas };
}

/** EFD-Contribuições do mês da empresa inteira. */
export async function gerarSpedContribuicoes(empresaId: string, mes: string, usuarioId: string | null) {
  const { inicio, fim, fimExclusivo } = periodoDoMes(mes);
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
  if (!empresa) throw NaoEncontrado('Empresa não encontrada.');
  const avisos: string[] = [];
  if (!empresa.regimeTributario || empresa.regimeTributario.startsWith('SIMPLES')) avisos.push('Empresa do Simples Nacional: não entrega EFD-Contribuições (o PIS/COFINS vai no DAS).');
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/sped/sped.service', null)))?.config ?? {};
  const regime = cfg.regimePisCofins === 'NAO_CUMULATIVO' ? 'NAO_CUMULATIVO' : 'CUMULATIVO';
  const filiais = await prisma.filial.findMany({ where: { empresaId }, orderBy: { createdAt: 'asc' } });
  const porCnpj = new Map<string, typeof filiais>();
  for (const f of filiais) { const c = so(f.cnpj) || so(empresa.cnpj); porCnpj.set(c, [...(porCnpj.get(c) ?? []), f]); }
  const estabelecimentos = [];
  const erros: string[] = [];
  const participantes = new Map<string, Participante>(); const itens = new Map<string, ItemCadastro>();
  let n = 0;
  for (const [cnpj, fs] of porCnpj) {
    const col = await colher(empresaId, fs.map((f) => f.id), inicio, fimExclusivo, false);
    erros.push(...col.erros);
    col.participantes.forEach((p) => participantes.set(p.codigo, p)); col.itens.forEach((i) => itens.set(i.codigo, i));
    const f = fs[0];
    estabelecimentos.push({ codigo: `E${++n}`, nome: f.nome, cnpj, uf: String(f.estado || empresa.estado || '').toUpperCase(), ie: so(f.inscricaoEstadual || empresa.inscricaoEstadual), codigoMunicipio: so(f.codigoMunicipio || empresa.codigoMunicipio) || (await ibgeDoCep(f.cep || empresa.cep)) || '', documentos: col.documentos });
  }
  const r = gerarEfdContribuicoes({
    inicio, fim, nome: empresa.razaoSocial || empresa.nome, cnpj: so(empresa.cnpj), uf: String(empresa.estado ?? '').toUpperCase(),
    codigoMunicipio: so(empresa.codigoMunicipio) || (await ibgeDoCep(empresa.cep)) || '', regime, contador: await contadorDa(empresa),
    estabelecimentos, participantes: [...participantes.values()], itens: [...itens.values()],
  });
  const todosErros = [...erros, ...r.erros];
  const hash = createHash('sha256').update(r.texto).digest('hex');
  const linhas = r.texto.split('\r\n').filter(Boolean).length;
  await prisma.apuracaoFiscal.create({ data: { empresaId, mes, tipo: 'EFD_CONTRIBUICOES', valores: r.apuracao, erros: todosErros, avisos: [...avisos, ...r.avisos], hashArquivo: hash, linhas, geradoPorId: usuarioId } });
  return { texto: r.texto, erros: todosErros, avisos: [...avisos, ...r.avisos], apuracao: r.apuracao, nome: `EFD-CONTRIBUICOES_${so(empresa.cnpj)}_${mes.replace('-', '')}.txt`, hash, linhas };
}

function mesAnterior(mes: string) {
  const [a, m] = mes.split('-').map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * Apuração mensal simplificada (sem arquivo): ICMS débito × crédito, PIS/COFINS sobre a receita,
 * IBS/CBS destacados (informativo em 2026) e os totais por CFOP. Para a tela Fiscal e o contador.
 */
export async function apuracaoDoMes(empresaId: string, mes: string, filialId: string | null) {
  const { inicio, fimExclusivo } = periodoDoMes(mes);
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { regimeTributario: true } });
  const simples = !empresa?.regimeTributario || empresa.regimeTributario.startsWith('SIMPLES');
  const col = await colher(empresaId, filialId ? [filialId] : null, inicio, fimExclusivo, simples);
  const porCfop = new Map<string, { cfop: string; operacao: string; valor: number; baseIcms: number; icms: number; pis: number; cofins: number }>();
  let debito = 0, credito = 0, pis = 0, cofins = 0, vendas = 0, devolucoes = 0, entradas = 0;
  for (const d of col.documentos.filter((x) => x.situacao === 'REGULAR')) {
    for (const i of d.itens) {
      const liq = i.valor - i.desconto + (i.frete ?? 0) + (i.outras ?? 0);
      const k = `${d.operacao}|${i.cfop}`;
      const g = porCfop.get(k) ?? { cfop: i.cfop, operacao: d.operacao, valor: 0, baseIcms: 0, icms: 0, pis: 0, cofins: 0 };
      g.valor += liq; g.baseIcms += i.baseIcms; g.icms += i.icms; g.pis += i.pis; g.cofins += i.cofins; porCfop.set(k, g);
      if (d.operacao === 'SAIDA') { debito += i.icms; pis += i.pis; cofins += i.cofins; vendas += liq; }
      else { credito += i.icms; if (d.emissao === 'PROPRIA') devolucoes += liq; else entradas += liq; }
    }
  }
  // IBS/CBS destacados nas notas de saída (dadosNota), para o relatório de créditos da reforma.
  const docs = await prisma.fiscalDocumento.findMany({ where: { empresaId, ...(filialId ? { filialId } : {}), status: 'AUTORIZADO', autorizadaEm: { gte: inicio, lt: fimExclusivo } }, select: { origem: true, dadosNota: true } });
  let cbs = 0, ibsUf = 0, ibsMun = 0, cbsDev = 0, ibsDev = 0;
  for (const d of docs) for (const i of ((d.dadosNota as any)?.items ?? []) as any[]) {
    const r = resumoDoItemEnviado(i);
    if (d.origem === 'DEVOLUCAO') { cbsDev += r.cbs; ibsDev += r.ibsUf + r.ibsMun; } else { cbs += r.cbs; ibsUf += r.ibsUf; ibsMun += r.ibsMun; }
  }
  return {
    mes, filialId, regime: simples ? 'SIMPLES_NACIONAL' : empresa?.regimeTributario,
    vendas: r2(vendas), devolucoes: r2(devolucoes), entradas: r2(entradas),
    icms: { debitos: r2(debito), creditos: r2(credito), saldo: r2(debito - credito) },
    pisCofins: { pis: r2(pis), cofins: r2(cofins) },
    ibsCbs: { cbs: r2(cbs), ibsUf: r2(ibsUf), ibsMun: r2(ibsMun), creditoDevolucoes: { cbs: r2(cbsDev), ibs: r2(ibsDev) }, observacao: 'Em 2026 os valores são informativos (ano de teste), compensados com PIS/COFINS.' },
    porCfop: [...porCfop.values()].map((g) => ({ ...g, valor: r2(g.valor), baseIcms: r2(g.baseIcms), icms: r2(g.icms), pis: r2(g.pis), cofins: r2(g.cofins) })).sort((x, y) => x.cfop.localeCompare(y.cfop)),
    pendencias: col.erros,
  };
}
