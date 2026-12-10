/**
 * Assistente de importação de produtos (10/12/2026).
 *
 * Para quem vem de outro sistema: lê a planilha (Excel .xlsx ou CSV/TXT), a
 * tela deixa o usuário dizer qual coluna é qual, e cada linha é tratada
 * sozinha — uma linha com problema NÃO trava as outras; ela volta com o
 * motivo e o número da linha da planilha.
 *
 * Fluxo: ler (arquivo → colunas + linhas) → processar em lotes de até 1000
 * linhas, primeiro simulando (nada é gravado) e depois de verdade.
 * Produto que já existe (mesmo SKU ou mesmo código de barras) é atualizado
 * quando o usuário pede; senão fica como "já cadastrado". O estoque só entra
 * em produto NOVO (num produto existente a contagem é pelo Inventário).
 */
import ExcelJS from 'exceljs';
import { Prisma, type Produto } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { aplicarMovimento, criarEstoqueParaProduto } from '../estoque/estoque.service.js';
import { registrarHistoricoPrecos, sincronizarCodigoPrincipal } from './produto-campos.js';

export const LIMITE_ARQUIVO_BYTES = 15 * 1024 * 1024;
export const LIMITE_LINHAS_ARQUIVO = 50_000;
export const LIMITE_LINHAS_LOTE = 1000;

/** Campos do NEXUS que a planilha pode preencher, com os nomes de coluna mais comuns em outros sistemas. */
export const CAMPOS_IMPORTACAO = {
  nome: ['nome', 'descricao', 'descricaodoproduto', 'produto', 'nomedoproduto', 'descricaoproduto', 'item', 'name', 'description'],
  sku: ['sku', 'codigo', 'codigointerno', 'cod', 'codproduto', 'codigodoproduto', 'referencia', 'ref', 'codinterno', 'id'],
  codigoBarras: ['codigobarras', 'codigodebarras', 'ean', 'gtin', 'ean13', 'codbarras', 'barras', 'barcode', 'codigoean'],
  categoria: ['categoria', 'grupo', 'departamento', 'secao', 'familia', 'category'],
  marca: ['marca', 'fabricante', 'brand'],
  custo: ['custo', 'precocusto', 'precodecusto', 'valorcusto', 'custounitario', 'cost', 'precocompra'],
  precoVenda: ['precovenda', 'precodevenda', 'preco', 'valorvenda', 'venda', 'valor', 'price', 'precounitario', 'pvenda'],
  estoque: ['estoque', 'quantidade', 'qtd', 'qtde', 'saldo', 'estoqueatual', 'quantidadeinicial', 'stock'],
  unidade: ['unidade', 'un', 'und', 'unid', 'unit', 'unidademedida'],
  ncm: ['ncm', 'classificacaofiscal'],
  estoqueMinimo: ['estoqueminimo', 'estoquemin', 'minimo', 'qtdminima'],
  estoqueMaximo: ['estoquemaximo', 'estoquemax', 'maximo'],
  descricao: ['descricaocompleta', 'observacao', 'obs', 'detalhes', 'descricaolonga'],
  local: ['local', 'localizacao', 'endereco', 'prateleira'],
} as const;
export type CampoImportacao = keyof typeof CAMPOS_IMPORTACAO;
export const LISTA_CAMPOS = Object.keys(CAMPOS_IMPORTACAO) as CampoImportacao[];

export const normalizarTexto = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ------------------------------------------------------------------ leitura

/** Texto do arquivo: UTF-8 quando é UTF-8 válido; senão Windows-1252 (o "CSV" que o Excel em português salva). */
export function decodificarTexto(buf: Buffer): string {
  let b = buf;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

export function lerCsv(texto: string): string[][] {
  const primeira = texto.split(/\r?\n/, 1)[0] ?? '';
  const conta = (c: string) => primeira.split(c).length - 1;
  const opcoes: Array<[string, number]> = [[';', conta(';')], ['\t', conta('\t')], [',', conta(',')], ['|', conta('|')]];
  const sep = opcoes.sort((a, b) => b[1] - a[1])[0][1] > 0 ? opcoes[0][0] : ';';
  const linhas: string[][] = [];
  let linha: string[] = [];
  let valor = '';
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') { valor += '"'; i++; continue; }
      if (c === '"') { aspas = false; continue; }
      valor += c;
      continue;
    }
    if (c === '"' && valor.trim() === '') { aspas = true; valor = ''; continue; }
    if (c === sep) { linha.push(valor); valor = ''; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      linha.push(valor); valor = '';
      if (linha.some((x) => x.trim())) linhas.push(linha);
      linha = [];
      continue;
    }
    valor += c;
  }
  if (valor || linha.length) { linha.push(valor); if (linha.some((x) => x.trim())) linhas.push(linha); }
  return linhas.map((l) => l.map((x) => x.trim()));
}

function textoDaCelula(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return textoDaCelula((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text ?? '');
    if ('error' in v) return '';
  }
  return String(v);
}

export async function lerXlsx(buf: Buffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    throw new ErroDeNegocio('Não foi possível abrir a planilha. Salve no Excel como "Pasta de Trabalho do Excel (.xlsx)" ou "CSV" e tente de novo.', 400);
  }
  // A primeira aba que tem dados.
  const aba = wb.worksheets.find((w) => w.actualRowCount > 0);
  if (!aba) return [];
  const linhas: string[][] = [];
  aba.eachRow({ includeEmpty: false }, (row) => {
    const valores: string[] = [];
    const total = Math.max(row.cellCount, row.actualCellCount);
    for (let c = 1; c <= total; c++) valores.push(textoDaCelula(row.getCell(c).value).trim());
    if (valores.some((x) => x)) linhas.push(valores);
  });
  return linhas;
}

/** Linha do cabeçalho: a primeira, entre as 10 primeiras, que tem mais colunas reconhecidas (há sistemas com título antes). */
function acharCabecalho(linhas: string[][]): number {
  const conhecidos = new Set(LISTA_CAMPOS.flatMap((c) => CAMPOS_IMPORTACAO[c] as readonly string[]));
  let melhor = 0;
  let pontos = -1;
  for (let i = 0; i < Math.min(10, linhas.length); i++) {
    const p = linhas[i].filter((x) => conhecidos.has(normalizarTexto(x))).length;
    if (p > pontos) { melhor = i; pontos = p; }
  }
  return pontos > 0 ? melhor : 0;
}

export function sugerirMapeamento(colunas: string[]): Partial<Record<CampoImportacao, number>> {
  const r: Partial<Record<CampoImportacao, number>> = {};
  const usadas = new Set<number>();
  const norm = colunas.map(normalizarTexto);
  // Passo 1: nome exato; passo 2: começa com o apelido (ex.: "Preço de venda (R$)").
  for (const passo of [1, 2]) {
    for (const campo of LISTA_CAMPOS) {
      if (r[campo] !== undefined) continue;
      for (const apelido of CAMPOS_IMPORTACAO[campo]) {
        const i = norm.findIndex((n, idx) => !usadas.has(idx) && (passo === 1 ? n === apelido : apelido.length >= 4 && n.startsWith(apelido)));
        if (i >= 0) { r[campo] = i; usadas.add(i); break; }
      }
    }
  }
  return r;
}

export async function lerArquivo(nomeArquivo: string, base64: string) {
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) throw new ErroDeNegocio('O arquivo está vazio.', 400);
  if (buf.length > LIMITE_ARQUIVO_BYTES) throw new ErroDeNegocio('Arquivo maior que 15 MB. Divida a planilha em partes.', 400);
  const ext = (nomeArquivo.split('.').pop() ?? '').toLowerCase();
  const ehZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (ext === 'xls' && !ehZip) throw new ErroDeNegocio('Arquivo .xls (Excel antigo) não é aceito. Abra no Excel e use "Salvar como" → "Pasta de Trabalho do Excel (.xlsx)" ou "CSV".', 400);
  if (['xml', 'pdf'].includes(ext)) throw new ErroDeNegocio('Envie a lista de produtos em Excel (.xlsx) ou CSV. XML de nota fiscal entra por Compras › Importar XML.', 400);
  const todas = ehZip ? await lerXlsx(buf) : lerCsv(decodificarTexto(buf));
  if (!todas.length) throw new ErroDeNegocio('Nenhuma linha encontrada no arquivo.', 400);
  const ic = acharCabecalho(todas);
  const larg = Math.max(...todas.slice(ic, ic + 200).map((l) => l.length));
  const colunas = Array.from({ length: larg }, (_, i) => (todas[ic][i] ?? '').trim() || `Coluna ${i + 1}`);
  const linhas = todas.slice(ic + 1).map((l, i) => ({ linha: ic + 2 + i, valores: colunas.map((_, c) => l[c] ?? '') }));
  if (!linhas.length) throw new ErroDeNegocio('O arquivo só tem o cabeçalho, sem produtos.', 400);
  if (linhas.length > LIMITE_LINHAS_ARQUIVO) throw new ErroDeNegocio(`O arquivo tem ${linhas.length} linhas; o máximo é ${LIMITE_LINHAS_ARQUIVO}. Divida em partes.`, 400);
  return { colunas, linhas, sugestao: sugerirMapeamento(colunas), formato: ehZip ? 'xlsx' : 'csv' };
}

// ------------------------------------------------------------- conversão

/** "R$ 1.234,56", "1234,56", "1234.56", "1,234.56" → número. Vazio → undefined; inválido → NaN. */
export function numeroBr(bruto: string | undefined): number | undefined {
  if (bruto === undefined) return undefined;
  let v = bruto.replace(/R\$|\s|%/g, '');
  if (!v) return undefined;
  const negativo = /^-|^\(.*\)$/.test(v);
  v = v.replace(/[()-]/g, '');
  const ultVirg = v.lastIndexOf(',');
  const ultPonto = v.lastIndexOf('.');
  if (ultVirg >= 0 && ultPonto >= 0) {
    v = ultVirg > ultPonto ? v.replace(/\./g, '').replace(',', '.') : v.replace(/,/g, '');
  } else if (ultVirg >= 0) {
    v = (v.match(/,/g)!.length > 1) ? v.replace(/,/g, '') : v.replace(',', '.');
  } else if ((v.match(/\./g) ?? []).length > 1) {
    v = v.replace(/\./g, '');
  }
  if (!/^\d*\.?\d+$/.test(v) && !/^\d+\.?$/.test(v)) return NaN;
  const n = Number(v);
  return negativo ? -n : n;
}

export function gtinValido(codigo: string): boolean {
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(codigo)) return false;
  const dig = codigo.slice(0, -1);
  const soma = [...dig].reverse().reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === Number(codigo.at(-1));
}

// ----------------------------------------------------------- processamento

export interface LinhaEntrada { linha: number; campos: Partial<Record<CampoImportacao, string>> }
export interface OpcoesImportacao { atualizarExistentes: boolean; criarCategorias: boolean; filialId?: string | null }
export type Acao = 'CRIAR' | 'ATUALIZAR' | 'JA_EXISTE' | 'ERRO';
export interface ResultadoLinha { linha: number; nome: string; acao: Acao; mensagem?: string; avisos: string[] }

interface Contexto {
  empresaId: string; usuarioId: string; ip?: string;
  podeEditarCusto: boolean; podeEditarProduto: boolean;
}

interface Preparada {
  linha: number; nome: string; sku?: string; codigoBarras?: string; categoria?: string; marca?: string;
  custo?: number; precoVenda?: number; estoque?: number; unidade?: string; ncm?: string;
  estoqueMinimo?: number; estoqueMaximo?: number; descricao?: string; local?: string; avisos: string[];
}

function preparar(l: LinhaEntrada): Preparada | { erro: string; nome: string } {
  const c = l.campos;
  const t = (k: CampoImportacao) => (c[k] ?? '').toString().trim() || undefined;
  const nome = (t('nome') ?? '').replace(/\s+/g, ' ');
  const avisos: string[] = [];
  if (nome.length < 2) return { erro: 'Sem nome do produto.', nome };
  const out: Preparada = { linha: l.linha, nome: nome.slice(0, 200), avisos };
  const sku = t('sku');
  if (sku) out.sku = sku.slice(0, 60);
  const codigo = t('codigoBarras')?.replace(/\D/g, '');
  if (codigo) {
    if (gtinValido(codigo)) out.codigoBarras = codigo;
    else if (!out.sku) { out.sku = codigo.slice(0, 60); avisos.push(`Código ${codigo} não é um código de barras (EAN) válido: guardado como código interno (SKU).`); }
    else avisos.push(`Código ${codigo} não é um código de barras (EAN) válido: produto importado sem código de barras.`);
  }
  for (const k of ['custo', 'precoVenda', 'estoque', 'estoqueMinimo', 'estoqueMaximo'] as const) {
    const n = numeroBr(t(k));
    if (n === undefined) continue;
    if (!Number.isFinite(n) || n < 0) {
      const rot = { custo: 'Custo', precoVenda: 'Preço de venda', estoque: 'Estoque', estoqueMinimo: 'Estoque mínimo', estoqueMaximo: 'Estoque máximo' }[k];
      return { erro: `${rot} inválido: "${t(k)}".`, nome };
    }
    out[k] = Math.round(n * 1_000_000) / 1_000_000;
  }
  if (out.precoVenda !== undefined) out.precoVenda = Math.round(out.precoVenda * 100) / 100;
  if (out.estoque !== undefined && !Number.isInteger(out.estoque)) {
    out.estoque = Math.round(out.estoque * 1000) / 1000;
  }
  const cat = t('categoria'); if (cat) out.categoria = cat.slice(0, 80);
  const marca = t('marca'); if (marca) out.marca = marca.slice(0, 80);
  const un = t('unidade'); if (un) out.unidade = un.toUpperCase().slice(0, 6);
  const ncm = t('ncm')?.replace(/\D/g, '');
  if (ncm) { if (ncm.length === 8) out.ncm = ncm; else avisos.push(`NCM "${t('ncm')}" ignorado (precisa ter 8 dígitos).`); }
  const desc = t('descricao'); if (desc) out.descricao = desc.slice(0, 2000);
  const local = t('local'); if (local) out.local = local.slice(0, 60);
  return out;
}

const chaveCat = (s: string) => normalizarTexto(s);

/**
 * Processa um lote. `simular` = só confere (nada é gravado). Cada linha é
 * gravada na sua própria transação: um erro numa linha não desfaz as outras.
 */
export async function processarLote(ctx: Contexto, linhasBrutas: LinhaEntrada[], opcoes: OpcoesImportacao, simular: boolean) {
  const { empresaId } = ctx;
  const resultados: ResultadoLinha[] = [];

  const filiais = await prisma.filial.findMany({ where: { empresaId, status: 'ATIVO' }, select: { id: true, nome: true } });
  const filialEstoque = opcoes.filialId ? filiais.find((f) => f.id === opcoes.filialId) : filiais.length === 1 ? filiais[0] : undefined;
  if (opcoes.filialId && !filialEstoque) throw new ErroDeNegocio('Filial inválida para o estoque inicial.', 400);

  const preparadas: Array<Preparada> = [];
  for (const l of linhasBrutas) {
    const p = preparar(l);
    if ('erro' in p) { resultados.push({ linha: l.linha, nome: p.nome, acao: 'ERRO', mensagem: p.erro, avisos: [] }); continue; }
    preparadas.push(p);
  }

  // Busca de uma vez o que já existe (SKU, código de barras principal e adicionais, categorias).
  const skus = [...new Set(preparadas.map((p) => p.sku).filter(Boolean))] as string[];
  const codigos = [...new Set(preparadas.map((p) => p.codigoBarras).filter(Boolean))] as string[];
  const [porSku, porCodigo, porCodigoAdic, categorias] = await Promise.all([
    skus.length ? prisma.produto.findMany({ where: { empresaId, sku: { in: skus } } }) : Promise.resolve([]),
    codigos.length ? prisma.produto.findMany({ where: { empresaId, codigoBarras: { in: codigos } } }) : Promise.resolve([]),
    codigos.length ? prisma.produtoCodigoBarras.findMany({ where: { empresaId, codigo: { in: codigos } }, select: { codigo: true, produtoId: true } }) : Promise.resolve([]),
    prisma.categoria.findMany({ where: { empresaId }, select: { id: true, nome: true, nivel: true }, orderBy: { nivel: 'desc' } }),
  ]);
  const mapaSku = new Map(porSku.map((p) => [p.sku!, p]));
  const mapaCodigo = new Map(porCodigo.map((p) => [p.codigoBarras!, p]));
  const adicionaisIds = porCodigoAdic.filter((a) => !mapaCodigo.has(a.codigo)).map((a) => a.produtoId);
  if (adicionaisIds.length) {
    const extras = await prisma.produto.findMany({ where: { empresaId, id: { in: adicionaisIds } } });
    const porId = new Map(extras.map((p) => [p.id, p]));
    for (const a of porCodigoAdic) if (!mapaCodigo.has(a.codigo) && porId.get(a.produtoId)) mapaCodigo.set(a.codigo, porId.get(a.produtoId)!);
  }
  // Nome da categoria → id (a mais específica ganha quando o nome se repete).
  const mapaCat = new Map<string, string>();
  for (const c of categorias) if (!mapaCat.has(chaveCat(c.nome))) mapaCat.set(chaveCat(c.nome), c.id);
  const categoriasNovas = new Set<string>();

  for (const p of preparadas) {
    const existente = (p.sku && mapaSku.get(p.sku)) || (p.codigoBarras && mapaCodigo.get(p.codigoBarras)) || null;
    // Categoria
    let categoriaId: string | undefined;
    if (p.categoria) {
      categoriaId = mapaCat.get(chaveCat(p.categoria));
      if (!categoriaId) {
        if (!opcoes.criarCategorias) {
          resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: `Categoria "${p.categoria}" não existe. Ligue "Criar categorias que faltam" ou cadastre antes.`, avisos: p.avisos });
          continue;
        }
        if (simular) categoriasNovas.add(p.categoria);
      }
    }

    if (existente) {
      if (!opcoes.atualizarExistentes) {
        resultados.push({ linha: p.linha, nome: p.nome, acao: 'JA_EXISTE', mensagem: `Já cadastrado (${p.sku && mapaSku.get(p.sku) ? `SKU ${p.sku}` : `código ${p.codigoBarras}`}): não alterado.`, avisos: p.avisos });
        continue;
      }
      if (!ctx.podeEditarProduto) { resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: 'Sem permissão para editar produtos (produtos.editar).', avisos: p.avisos }); continue; }
      if (p.precoVenda !== undefined && p.precoVenda <= 0) { resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: 'Preço de venda precisa ser maior que zero.', avisos: p.avisos }); continue; }
      const avisos = [...p.avisos];
      if (p.estoque !== undefined && p.estoque !== 0) avisos.push('Produto já existia: o estoque não foi mudado (use o Inventário para acertar a contagem).');
      if (p.custo !== undefined && !ctx.podeEditarCusto) avisos.push('Custo não atualizado: sem permissão para editar custos.');
      if (simular) { resultados.push({ linha: p.linha, nome: p.nome, acao: 'ATUALIZAR', avisos }); continue; }
      try {
        categoriaId = categoriaId ?? (p.categoria ? await garantirCategoria(empresaId, p.categoria, mapaCat) : undefined);
        await atualizarProduto(ctx, existente, p, categoriaId);
        resultados.push({ linha: p.linha, nome: p.nome, acao: 'ATUALIZAR', avisos });
      } catch (e) {
        resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: mensagemErro(e), avisos });
      }
      continue;
    }

    // Produto novo
    if (p.precoVenda === undefined || p.precoVenda <= 0) {
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: 'Sem preço de venda (precisa ser maior que zero).', avisos: p.avisos });
      continue;
    }
    const avisos = [...p.avisos];
    if (p.custo !== undefined && !ctx.podeEditarCusto) { avisos.push('Custo não gravado: sem permissão para editar custos.'); }
    if (p.custo === undefined) avisos.push('Sem custo na planilha: ficou R$ 0,00 (a margem aparece depois que o custo for lançado).');
    if (p.estoqueMinimo !== undefined && p.estoqueMaximo !== undefined && p.estoqueMaximo < p.estoqueMinimo) {
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: 'Estoque máximo menor que o mínimo.', avisos }); continue;
    }
    if (p.estoque && p.estoque > 0 && !filialEstoque) {
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: 'Escolha a filial do estoque inicial (a empresa tem mais de uma).', avisos }); continue;
    }
    if (simular) {
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'CRIAR', avisos });
      // O mesmo SKU/código mais abaixo no arquivo já conta como "existente".
      const marcador = { id: `simulado-${p.linha}` } as never;
      if (p.sku) mapaSku.set(p.sku, marcador);
      if (p.codigoBarras) mapaCodigo.set(p.codigoBarras, marcador);
      continue;
    }
    try {
      categoriaId = categoriaId ?? (p.categoria ? await garantirCategoria(empresaId, p.categoria, mapaCat) : undefined);
      const criado = await criarProduto(ctx, p, categoriaId, filialEstoque?.id);
      if (p.sku) mapaSku.set(p.sku, criado);
      if (p.codigoBarras) mapaCodigo.set(p.codigoBarras, criado);
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'CRIAR', avisos });
    } catch (e) {
      resultados.push({ linha: p.linha, nome: p.nome, acao: 'ERRO', mensagem: mensagemErro(e), avisos });
    }
  }

  resultados.sort((a, b) => a.linha - b.linha);
  const conta = (a: Acao) => resultados.filter((r) => r.acao === a).length;
  return {
    simulacao: simular,
    totais: { criar: conta('CRIAR'), atualizar: conta('ATUALIZAR'), jaExiste: conta('JA_EXISTE'), erro: conta('ERRO'), avisos: resultados.filter((r) => r.avisos.length).length },
    categoriasNovas: [...categoriasNovas],
    resultados,
  };
}

function mensagemErro(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'SKU ou código de barras já usado por outro produto.';
  if (e instanceof ErroDeNegocio) return e.message;
  return 'Não foi possível gravar esta linha.';
}

async function garantirCategoria(empresaId: string, nome: string, mapa: Map<string, string>): Promise<string> {
  const k = chaveCat(nome);
  const ja = mapa.get(k);
  if (ja) return ja;
  const c = await prisma.categoria.create({ data: { empresaId, nome: nome.trim(), nivel: 0 } });
  mapa.set(k, c.id);
  return c.id;
}

async function criarProduto(ctx: Contexto, p: Preparada, categoriaId: string | undefined, filialId: string | undefined) {
  const custo = ctx.podeEditarCusto ? p.custo ?? 0 : 0;
  const preco = p.precoVenda!;
  return prisma.$transaction(async (tx) => {
    const produto = await tx.produto.create({
      data: {
        empresaId: ctx.empresaId,
        nome: p.nome,
        marca: p.marca ?? null,
        sku: p.sku ?? null,
        codigoBarras: p.codigoBarras ?? null,
        categoriaId: categoriaId ?? null,
        custo,
        precoVenda: preco,
        margem: Math.max(-999, Math.min(999, ((preco - custo) / preco) * 100)),
        unidade: p.unidade ?? 'UN',
        estoqueMinimo: p.estoqueMinimo ?? 5,
        estoqueMaximo: p.estoqueMaximo ?? Math.max(100, p.estoqueMinimo ?? 0),
        ncm: p.ncm ?? null,
        descricao: p.descricao ?? null,
        origem: 'IMPORTADO',
      },
    });
    await sincronizarCodigoPrincipal(tx, ctx.empresaId, produto.id, p.codigoBarras ?? null);
    await criarEstoqueParaProduto(tx, ctx.empresaId, produto.id);
    if (p.local) await tx.estoque.updateMany({ where: { empresaId: ctx.empresaId, produtoId: produto.id }, data: { local: p.local } });
    if (p.estoque && p.estoque > 0 && filialId) {
      await aplicarMovimento(tx, {
        empresaId: ctx.empresaId, filialId, produtoId: produto.id, usuarioId: ctx.usuarioId,
        tipo: 'ENTRADA', quantidade: p.estoque, motivo: 'Estoque inicial via importação de planilha', origem: 'IMPORTADO',
      });
    }
    await tx.auditoria.create({
      data: { usuarioId: ctx.usuarioId, empresaId: ctx.empresaId, acao: 'CRIAR', entidade: 'Produto', entidadeId: produto.id, valorNovo: produto as unknown as Prisma.InputJsonValue, origem: 'IMPORTADO', ip: ctx.ip },
    });
    return produto;
  });
}

async function atualizarProduto(ctx: Contexto, anterior: Produto, p: Preparada, categoriaId: string | undefined) {
  const data: Prisma.ProdutoUncheckedUpdateInput = { updatedAt: new Date() };
  if (p.nome) data.nome = p.nome;
  if (p.marca) data.marca = p.marca;
  if (categoriaId) data.categoriaId = categoriaId;
  if (p.unidade) data.unidade = p.unidade;
  if (p.ncm) data.ncm = p.ncm;
  if (p.descricao) data.descricao = p.descricao;
  if (p.estoqueMinimo !== undefined) data.estoqueMinimo = p.estoqueMinimo;
  if (p.estoqueMaximo !== undefined) data.estoqueMaximo = p.estoqueMaximo;
  if (p.sku && !anterior.sku) data.sku = p.sku;
  const novoCusto = p.custo !== undefined && ctx.podeEditarCusto ? p.custo : undefined;
  const novoPreco = p.precoVenda;
  if (novoCusto !== undefined) data.custo = novoCusto;
  if (novoPreco !== undefined) data.precoVenda = novoPreco;
  const custo = novoCusto ?? Number(anterior.custo);
  const preco = novoPreco ?? Number(anterior.precoVenda);
  if (novoCusto !== undefined || novoPreco !== undefined) data.margem = Math.max(-999, Math.min(999, ((preco - custo) / preco) * 100));
  const mn = p.estoqueMinimo ?? Number(anterior.estoqueMinimo);
  const mx = p.estoqueMaximo ?? Number(anterior.estoqueMaximo);
  if (mx < mn) throw new ErroDeNegocio('Estoque máximo menor que o mínimo.', 400);
  // Código de barras: só preenche quando o produto ainda não tem.
  const novoCodigo = p.codigoBarras && !anterior.codigoBarras ? p.codigoBarras : undefined;
  if (novoCodigo) data.codigoBarras = novoCodigo;
  return prisma.$transaction(async (tx) => {
    const atualizado = await tx.produto.update({ where: { id: anterior.id }, data });
    await registrarHistoricoPrecos(tx, {
      empresaId: ctx.empresaId, produtoId: anterior.id, usuarioId: ctx.usuarioId,
      anterior, novo: { custo: novoCusto, precoVenda: novoPreco }, justificativa: 'Importação de planilha', origem: 'IMPORTADO',
    });
    if (novoCodigo) await sincronizarCodigoPrincipal(tx, ctx.empresaId, anterior.id, novoCodigo);
    if (p.local) await tx.estoque.updateMany({ where: { empresaId: ctx.empresaId, produtoId: anterior.id }, data: { local: p.local } });
    if (novoCusto !== undefined) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE "Estoque" SET "valorTotal" = "quantidade" * ${atualizado.custo}, "updatedAt" = CURRENT_TIMESTAMP
        WHERE "empresaId" = ${ctx.empresaId} AND "produtoId" = ${anterior.id}
      `);
    }
    await tx.auditoria.create({
      data: { usuarioId: ctx.usuarioId, empresaId: ctx.empresaId, acao: 'EDITAR', entidade: 'Produto', entidadeId: anterior.id, valorAnterior: anterior as unknown as Prisma.InputJsonValue, valorNovo: atualizado as unknown as Prisma.InputJsonValue, origem: 'IMPORTADO', ip: ctx.ip },
    });
    return atualizado;
  });
}

// ---------------------------------------------------------------- exportação

/**
 * Planilha Excel dos produtos escolhidos, com os mesmos nomes de coluna que o
 * assistente reconhece: o arquivo exportado volta pela Importação sem ajuste.
 * Sem permissão de ver custos, a coluna Custo não sai (nada de "Oculto").
 */
export async function exportarPlanilha(empresaId: string, ids: string[], podeVerCusto: boolean): Promise<Buffer> {
  // Em pedaços: o Postgres aceita no máximo ~32 mil parâmetros por consulta.
  const produtos: Array<{ id: string; nome: string; sku: string | null; codigoBarras: string | null; marca: string | null; custo: Prisma.Decimal; precoVenda: Prisma.Decimal; unidade: string; ncm: string | null; estoqueMinimo: Prisma.Decimal | number; estoqueMaximo: Prisma.Decimal | number; categoria: { nome: string } | null }> = [];
  const saldos: Array<{ produtoId: string; _sum: { quantidade: Prisma.Decimal | null } }> = [];
  for (let i = 0; i < ids.length; i += 10_000) {
    const parte = ids.slice(i, i + 10_000);
    produtos.push(...await prisma.produto.findMany({
      where: { empresaId, id: { in: parte } },
      select: { id: true, nome: true, sku: true, codigoBarras: true, marca: true, custo: true, precoVenda: true, unidade: true, ncm: true, estoqueMinimo: true, estoqueMaximo: true, categoria: { select: { nome: true } } },
    }));
    saldos.push(...await prisma.estoque.groupBy({ by: ['produtoId'], where: { empresaId, produtoId: { in: parte } }, _sum: { quantidade: true } }));
  }
  produtos.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const saldo = new Map(saldos.map((s) => [s.produtoId, Number(s._sum.quantidade ?? 0)]));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NEXUS OS';
  const aba = wb.addWorksheet('Produtos', {
    views: [{ state: 'frozen', ySplit: 1 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  const colunas: Array<{ header: string; key: string; width: number; numFmt?: string }> = [
    { header: 'Nome', key: 'nome', width: 40 },
    { header: 'SKU', key: 'sku', width: 14 },
    { header: 'Código de barras', key: 'codigoBarras', width: 16 },
    { header: 'Categoria', key: 'categoria', width: 18 },
    { header: 'Marca', key: 'marca', width: 16 },
    ...(podeVerCusto ? [{ header: 'Custo', key: 'custo', width: 12, numFmt: '#,##0.00' }] : []),
    { header: 'Preço de venda', key: 'precoVenda', width: 14, numFmt: '#,##0.00' },
    { header: 'Estoque', key: 'estoque', width: 10, numFmt: '#,##0.###' },
    { header: 'Unidade', key: 'unidade', width: 9 },
    { header: 'NCM', key: 'ncm', width: 11 },
    { header: 'Estoque mínimo', key: 'estoqueMinimo', width: 16 },
    { header: 'Estoque máximo', key: 'estoqueMaximo', width: 16 },
  ];
  aba.columns = colunas.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.numFmt ? { numFmt: c.numFmt } : undefined }));
  aba.getRow(1).font = { bold: true };
  // Código de barras, SKU e NCM como texto: o Excel não pode virar 7,89E+12 nem perder o zero da frente.
  for (const k of ['sku', 'codigoBarras', 'ncm']) aba.getColumn(k).numFmt = '@';
  for (const p of produtos) {
    aba.addRow({
      nome: p.nome, sku: p.sku ?? '', codigoBarras: p.codigoBarras ?? '', categoria: p.categoria?.nome ?? '', marca: p.marca ?? '',
      ...(podeVerCusto ? { custo: Number(p.custo) } : {}),
      precoVenda: Number(p.precoVenda), estoque: saldo.get(p.id) ?? 0, unidade: p.unidade ?? '', ncm: p.ncm ?? '',
      estoqueMinimo: Number(p.estoqueMinimo), estoqueMaximo: Number(p.estoqueMaximo),
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
