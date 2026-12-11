/**
 * Fase 6 (Roupas) — grade (tamanho × cor) nos marketplaces.
 *
 * No NEXUS cada variação é um Produto (gradePaiId = modelo). Nos canais, um anúncio tem
 * várias variações. A tabela GradeAnuncio liga as duas pontas:
 *   - estoque por variação (ML: PUT /items/{id} com variations; Nuvemshop: PUT variante);
 *   - pedido de "Camiseta P Azul" baixa a variação certa (ML variation_id; Shopify/Nuvemshop variant_id).
 *
 * Publicar cria o anúncio com a grade inteira (ML, Nuvemshop, Shopify). Shopee: só prévia e
 * vínculo — a publicação de lá exige subir as fotos pelo serviço de mídia da Shopee
 * (limitação documentada no README da fase 6).
 */
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { enviarNuvemshop, enviarShopify, getNuvemshop, getShopify, ErroLoja } from '../integracoes/central/lojas-online.js';
import { chamarML } from '../integracoes/mercadolivre-api.client.js';
import { cadastroConectadoML } from '../integracoes/mercadolivre-sync.service.js';
import { modelosDoItemShopee } from '../integracoes/shopee/shopee.service.js';

export type CanalGrade = 'MERCADO_LIVRE' | 'SHOPEE' | 'NUVEMSHOP' | 'SHOPIFY';
export const CANAIS_GRADE: CanalGrade[] = ['MERCADO_LIVRE', 'SHOPEE', 'NUVEMSHOP', 'SHOPIFY'];

export interface VariacaoInterna {
  produtoId: string; nome: string; sku: string | null; codigoBarras: string | null;
  tamanho: string | null; cor: string | null; preco: number; estoque: number; ativo: boolean;
}
export interface ModeloGrade {
  modeloId: string; nome: string; descricao: string | null; marca: string | null; imagem: string | null; preco: number;
  variacoes: VariacaoInterna[];
}

const norm = (s: string | null | undefined) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase();
const corUnica = (c: string | null | undefined) => !c || norm(c) === 'UNICA';
const urlPublica = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null);

/** Lê o modelo e suas variações, com o estoque da filial (ou de todas). */
export async function carregarModelo(empresaId: string, produtoId: string, filialId?: string | null): Promise<ModeloGrade> {
  const p = await prisma.produto.findFirst({ where: { id: produtoId, empresaId }, select: { id: true, gradePaiId: true } });
  if (!p) throw NaoEncontrado('Produto não encontrado.');
  const modeloId = p.gradePaiId ?? p.id;
  const modelo = await prisma.produto.findFirst({ where: { id: modeloId, empresaId }, select: { id: true, nome: true, descricao: true, marca: true, imagem: true, precoVenda: true } });
  if (!modelo) throw NaoEncontrado('Modelo não encontrado.');
  const vs = await prisma.produto.findMany({
    where: { empresaId, gradePaiId: modeloId },
    select: { id: true, nome: true, sku: true, codigoBarras: true, gradeTamanho: true, gradeCor: true, precoVenda: true, status: true },
    orderBy: [{ gradeCor: 'asc' }, { createdAt: 'asc' }],
  });
  if (!vs.length) throw new ErroDeNegocio('Este produto ainda não tem grade. Crie os tamanhos e cores primeiro.', 422);
  const est = await prisma.estoque.groupBy({ by: ['produtoId'], where: { empresaId, produtoId: { in: vs.map((v) => v.id) }, ...(filialId ? { filialId } : {}) }, _sum: { quantidade: true } });
  const mapa = new Map(est.map((e) => [e.produtoId, Math.max(0, Math.floor(Number(e._sum.quantidade ?? 0)))]));
  return {
    modeloId, nome: modelo.nome, descricao: modelo.descricao, marca: modelo.marca, imagem: modelo.imagem, preco: Number(modelo.precoVenda),
    variacoes: vs.map((v) => ({ produtoId: v.id, nome: v.nome, sku: v.sku, codigoBarras: v.codigoBarras, tamanho: v.gradeTamanho, cor: v.gradeCor, preco: Number(v.precoVenda), estoque: mapa.get(v.id) ?? 0, ativo: v.status === 'ATIVO' })),
  };
}

/** Quais eixos vão para o canal: cor "Única" em toda a grade não vira atributo. */
function eixos(m: ModeloGrade) {
  const ativos = m.variacoes.filter((v) => v.ativo);
  return { ativos, usaCor: ativos.some((v) => !corUnica(v.cor)), tamanhos: [...new Set(ativos.map((v) => v.tamanho ?? '?'))], cores: [...new Set(ativos.map((v) => v.cor ?? 'Única'))] };
}

/** Avisos que impedem ou atrapalham a publicação, iguais para todos os canais. */
export function avisosDaGrade(m: ModeloGrade, canal: CanalGrade): string[] {
  const { ativos } = eixos(m);
  const a: string[] = [];
  if (!ativos.length) a.push('Nenhuma variação ativa.');
  const semSku = ativos.filter((v) => !v.sku).length;
  if (semSku) a.push(`${semSku} variação(ões) sem SKU: o pedido do canal não acha o tamanho/cor certo.`);
  const skus = ativos.map((v) => v.sku).filter(Boolean);
  if (new Set(skus).size !== skus.length) a.push('Há SKUs repetidos na grade.');
  if (ativos.some((v) => !(v.preco > 0))) a.push('Há variação com preço zero.');
  if (!urlPublica(m.imagem)) a.push('O modelo não tem foto em endereço público (https): os canais exigem foto.');
  if (canal === 'MERCADO_LIVRE' && ativos.length > 100) a.push('O Mercado Livre aceita até 100 variações por anúncio.');
  if (canal === 'SHOPEE' && ativos.length > 50) a.push('A Shopee aceita até 50 modelos por item.');
  if (canal === 'SHOPIFY' && ativos.length > 2048) a.push('O Shopify aceita até 2048 variantes.');
  return a;
}

// ---------------------------------------------------------------------------
// Corpos de cada canal (funções puras; testadas sem rede)
// ---------------------------------------------------------------------------

export function payloadMercadoLivre(m: ModeloGrade, o: { categoriaId: string; tipoAnuncio?: string }) {
  const { ativos, usaCor } = eixos(m);
  const foto = urlPublica(m.imagem);
  return {
    title: m.nome.slice(0, 60), category_id: o.categoriaId, price: Math.max(...ativos.map((v) => v.preco)), currency_id: 'BRL',
    buying_mode: 'buy_it_now', listing_type_id: o.tipoAnuncio ?? 'gold_special', condition: 'new',
    ...(foto ? { pictures: [{ source: foto }] } : {}),
    attributes: m.marca ? [{ id: 'BRAND', value_name: m.marca }] : [],
    variations: ativos.map((v) => ({
      attribute_combinations: [{ id: 'SIZE', value_name: v.tamanho ?? '?' }, ...(usaCor ? [{ id: 'COLOR', value_name: v.cor ?? '' }] : [])],
      price: v.preco, available_quantity: v.estoque,
      ...(v.sku ? { seller_custom_field: v.sku, attributes: [{ id: 'SELLER_SKU', value_name: v.sku }] } : {}),
    })),
  };
}

export function payloadShopee(m: ModeloGrade) {
  const { ativos, usaCor, tamanhos, cores } = eixos(m);
  const tier = [{ name: 'Tamanho', option_list: tamanhos.map((option) => ({ option })) }, ...(usaCor ? [{ name: 'Cor', option_list: cores.map((option) => ({ option })) }] : [])];
  return {
    item: { item_name: m.nome.slice(0, 120), description: m.descricao ?? m.nome, original_price: Math.min(...ativos.map((v) => v.preco)), brand: m.marca ? { original_brand_name: m.marca } : undefined },
    tier_variation: tier,
    model: ativos.map((v) => ({
      tier_index: [tamanhos.indexOf(v.tamanho ?? '?'), ...(usaCor ? [cores.indexOf(v.cor ?? 'Única')] : [])],
      original_price: v.preco, model_sku: v.sku ?? undefined, seller_stock: [{ stock: v.estoque }],
    })),
  };
}

export function payloadNuvemshop(m: ModeloGrade) {
  const { ativos, usaCor } = eixos(m);
  const foto = urlPublica(m.imagem);
  return {
    name: { pt: m.nome }, description: { pt: m.descricao ?? '' }, brand: m.marca ?? undefined,
    attributes: [{ pt: 'Tamanho' }, ...(usaCor ? [{ pt: 'Cor' }] : [])],
    ...(foto ? { images: [{ src: foto }] } : {}),
    variants: ativos.map((v) => ({
      price: v.preco.toFixed(2), stock_management: true, stock: v.estoque, sku: v.sku ?? undefined, barcode: v.codigoBarras ?? undefined,
      values: [{ pt: v.tamanho ?? '?' }, ...(usaCor ? [{ pt: v.cor ?? '' }] : [])],
    })),
  };
}

export function payloadShopify(m: ModeloGrade) {
  const { ativos, usaCor, tamanhos, cores } = eixos(m);
  const foto = urlPublica(m.imagem);
  return {
    product: {
      title: m.nome, body_html: m.descricao ?? '', vendor: m.marca ?? undefined, status: 'draft',
      options: [{ name: 'Tamanho', values: tamanhos }, ...(usaCor ? [{ name: 'Cor', values: cores }] : [])],
      ...(foto ? { images: [{ src: foto }] } : {}),
      variants: ativos.map((v) => ({ option1: v.tamanho ?? '?', ...(usaCor ? { option2: v.cor ?? '' } : {}), price: v.preco.toFixed(2), sku: v.sku ?? undefined, barcode: v.codigoBarras ?? undefined, inventory_management: 'shopify' })),
    },
  };
}

export async function previa(empresaId: string, produtoId: string, canal: CanalGrade, filialId?: string | null, categoriaMl?: string) {
  const m = await carregarModelo(empresaId, produtoId, filialId);
  const corpo = canal === 'MERCADO_LIVRE' ? payloadMercadoLivre(m, { categoriaId: categoriaMl || '(escolha a categoria do ML)' })
    : canal === 'SHOPEE' ? payloadShopee(m) : canal === 'NUVEMSHOP' ? payloadNuvemshop(m) : payloadShopify(m);
  const vinculos = await prisma.gradeAnuncio.count({ where: { empresaId, canal, produtoId: { in: m.variacoes.map((v) => v.produtoId) } } });
  return { canal, modeloId: m.modeloId, nome: m.nome, variacoes: m.variacoes.filter((v) => v.ativo).length, jaLigadas: vinculos, avisos: avisosDaGrade(m, canal), corpo };
}

// ---------------------------------------------------------------------------
// Casamento de variações externas ↔ internas
// ---------------------------------------------------------------------------

export interface VariacaoExterna { id: string; sku: string | null; tamanho: string | null; cor: string | null }

/** SKU/código de barras igual primeiro; depois tamanho + cor iguais dentro da grade do modelo. */
export function casarVariacoes(externas: VariacaoExterna[], internas: VariacaoInterna[]) {
  const porSku = new Map<string, VariacaoInterna>();
  for (const v of internas) {
    if (v.sku) porSku.set(norm(v.sku), v);
    if (v.codigoBarras) porSku.set(norm(v.codigoBarras), v);
  }
  const usados = new Set<string>();
  const pares: Array<{ externa: VariacaoExterna; produtoId: string; como: 'SKU' | 'TAMANHO_COR' }> = [];
  const semPar: VariacaoExterna[] = [];
  for (const e of externas) {
    let alvo = e.sku ? porSku.get(norm(e.sku)) : undefined;
    let como: 'SKU' | 'TAMANHO_COR' = 'SKU';
    if (!alvo && e.tamanho) {
      const cands = internas.filter((v) => norm(v.tamanho) === norm(e.tamanho) && (corUnica(e.cor) ? corUnica(v.cor) || internas.every((x) => norm(x.cor) === norm(v.cor)) : norm(v.cor) === norm(e.cor)));
      if (cands.length === 1) { alvo = cands[0]; como = 'TAMANHO_COR'; }
    }
    if (alvo && !usados.has(alvo.produtoId)) { usados.add(alvo.produtoId); pares.push({ externa: e, produtoId: alvo.produtoId, como }); } else semPar.push(e);
  }
  return { pares, semPar };
}

const NOMES_TAMANHO = ['SIZE', 'TAMANHO', 'TALLA', 'TALLE'];
const NOMES_COR = ['COLOR', 'COR', 'MAIN_COLOR'];
function separarOpcoes(opcoes: Array<{ nome: string; valor: string }>) {
  const t = opcoes.find((o) => NOMES_TAMANHO.includes(norm(o.nome)));
  const c = opcoes.find((o) => NOMES_COR.includes(norm(o.nome)));
  return { tamanho: t?.valor ?? opcoes[0]?.valor ?? null, cor: c?.valor ?? (opcoes.length > 1 ? opcoes[1].valor : null) };
}

async function credLoja(empresaId: string, id: 'shopify' | 'nuvemshop') {
  const c = await credenciaisInternas(empresaId, id);
  if (!c || c.status !== 'CONECTADO') throw new ErroDeNegocio(`${id === 'shopify' ? 'Shopify' : 'Nuvemshop'} não está conectado na Central de Integrações.`, 409);
  return c;
}

async function comoErroDeNegocio<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof ErroLoja) throw new ErroDeNegocio(e.message, 502);
    throw e;
  }
}

/** Variações do anúncio no canal, no formato comum. */
export async function variacoesDoCanal(empresaId: string, canal: CanalGrade, anuncioId: string, conexaoShopee?: string): Promise<VariacaoExterna[]> {
  if (canal === 'MERCADO_LIVRE') {
    const cad = await cadastroConectadoML(empresaId);
    const r = await chamarML(empresaId, cad.id, 'GET', `/items/${encodeURIComponent(anuncioId)}`, { query: '?include_attributes=all' });
    if (!r.ok || !r.dados) throw new ErroDeNegocio(`Mercado Livre não devolveu o anúncio (HTTP ${r.status}).`, 502);
    return ((r.dados as any).variations ?? []).map((v: any) => {
      const op = separarOpcoes((v.attribute_combinations ?? []).map((a: any) => ({ nome: String(a.id ?? a.name ?? ''), valor: String(a.value_name ?? '') })));
      const skuAttr = (v.attributes ?? []).find((a: any) => a.id === 'SELLER_SKU')?.value_name;
      return { id: String(v.id), sku: v.seller_custom_field ?? skuAttr ?? null, ...op };
    });
  }
  if (canal === 'SHOPEE') {
    if (!conexaoShopee) throw new ErroDeNegocio('Informe a loja Shopee (conexão).', 422);
    const ms = await modelosDoItemShopee(empresaId, conexaoShopee, anuncioId);
    return ms.map((m) => ({ id: m.id, sku: m.sku, ...separarOpcoes(m.opcoes) }));
  }
  return comoErroDeNegocio(async () => {
    if (canal === 'NUVEMSHOP') {
      const c = await credLoja(empresaId, 'nuvemshop');
      const r = await getNuvemshop(c.config, c.segredos, `/products/${encodeURIComponent(anuncioId)}`);
      const nomes: string[] = (r.json?.attributes ?? []).map((a: any) => String(a?.pt ?? Object.values(a ?? {})[0] ?? ''));
      return (r.json?.variants ?? []).map((v: any) => ({ id: String(v.id), sku: v.sku ?? null, ...separarOpcoes((v.values ?? []).map((x: any, i: number) => ({ nome: nomes[i] ?? '', valor: String(x?.pt ?? Object.values(x ?? {})[0] ?? '') }))) }));
    }
    const c = await credLoja(empresaId, 'shopify');
    const r = await getShopify(c.config, c.segredos, `/products/${encodeURIComponent(anuncioId)}.json`);
    const nomes: string[] = (r.json?.product?.options ?? []).map((o: any) => String(o?.name ?? ''));
    return (r.json?.product?.variants ?? []).map((v: any) => ({ id: String(v.id), sku: v.sku || null, ...separarOpcoes([v.option1, v.option2, v.option3].map((x, i) => ({ nome: nomes[i] ?? '', valor: x == null ? '' : String(x) })).filter((x) => x.valor)) }));
  });
}

async function gravarPares(empresaId: string, canal: CanalGrade, anuncioId: string, modeloId: string, pares: Array<{ externa: VariacaoExterna; produtoId: string }>, origem: 'AUTOMATICO' | 'PUBLICADO' | 'MANUAL') {
  const skus = new Map((await prisma.produto.findMany({ where: { empresaId, id: { in: pares.map((p) => p.produtoId) } }, select: { id: true, sku: true } })).map((p) => [p.id, p.sku]));
  for (const p of pares) {
    await prisma.gradeAnuncio.upsert({
      where: { empresaId_canal_anuncioId_variacaoExternaId: { empresaId, canal, anuncioId, variacaoExternaId: p.externa.id } },
      create: { empresaId, canal, anuncioId, variacaoExternaId: p.externa.id, produtoId: p.produtoId, modeloId, sku: skus.get(p.produtoId) ?? null, origem },
      update: { produtoId: p.produtoId, modeloId, sku: skus.get(p.produtoId) ?? null, origem },
    });
  }
}

/** Lê as variações do anúncio e liga cada uma à variação do NEXUS (SKU, depois tamanho+cor). */
export async function vincularAutomatico(p: { empresaId: string; usuarioId: string; canal: CanalGrade; anuncioId: string; produtoId: string; conexaoShopee?: string }) {
  const m = await carregarModelo(p.empresaId, p.produtoId);
  const externas = await variacoesDoCanal(p.empresaId, p.canal, p.anuncioId, p.conexaoShopee);
  if (!externas.length) throw new ErroDeNegocio('O anúncio não tem variações no canal.', 422);
  const { pares, semPar } = casarVariacoes(externas, m.variacoes);
  await gravarPares(p.empresaId, p.canal, p.anuncioId, m.modeloId, pares, 'AUTOMATICO');
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'GradeAnuncio', entidadeId: p.anuncioId, valorNovo: { canal: p.canal, modeloId: m.modeloId, ligadas: pares.length, semPar: semPar.length }, origem: 'MANUAL' });
  return { ligadas: pares.map((x) => ({ variacaoExternaId: x.externa.id, produtoId: x.produtoId, como: x.como })), semPar };
}

export async function vincularManual(p: { empresaId: string; usuarioId: string; canal: CanalGrade; anuncioId: string; variacaoExternaId: string; produtoId: string }) {
  const prod = await prisma.produto.findFirst({ where: { id: p.produtoId, empresaId: p.empresaId }, select: { id: true, gradePaiId: true } });
  if (!prod) throw NaoEncontrado('Variação não encontrada.');
  await gravarPares(p.empresaId, p.canal, p.anuncioId, prod.gradePaiId ?? prod.id, [{ externa: { id: p.variacaoExternaId, sku: null, tamanho: null, cor: null }, produtoId: prod.id }], 'MANUAL');
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'GradeAnuncio', entidadeId: p.anuncioId, valorNovo: { canal: p.canal, variacaoExternaId: p.variacaoExternaId, produtoId: prod.id }, origem: 'MANUAL' });
  return { ok: true };
}

export async function desvincular(empresaId: string, usuarioId: string, id: string) {
  const v = await prisma.gradeAnuncio.findFirst({ where: { id, empresaId } });
  if (!v) throw NaoEncontrado('Vínculo não encontrado.');
  await prisma.gradeAnuncio.delete({ where: { id: v.id } });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EXCLUIR', entidade: 'GradeAnuncio', entidadeId: v.id, valorAnterior: { canal: v.canal, anuncioId: v.anuncioId, variacaoExternaId: v.variacaoExternaId, produtoId: v.produtoId }, origem: 'MANUAL' });
  return { ok: true };
}

export async function listarVinculos(empresaId: string, f: { produtoId?: string; canal?: CanalGrade }) {
  let modeloId: string | undefined;
  if (f.produtoId) {
    const p = await prisma.produto.findFirst({ where: { id: f.produtoId, empresaId }, select: { id: true, gradePaiId: true } });
    if (!p) throw NaoEncontrado('Produto não encontrado.');
    modeloId = p.gradePaiId ?? p.id;
  }
  const vs = await prisma.gradeAnuncio.findMany({ where: { empresaId, ...(modeloId ? { modeloId } : {}), ...(f.canal ? { canal: f.canal } : {}) }, orderBy: [{ canal: 'asc' }, { anuncioId: 'asc' }], take: 2000 });
  const nomes = new Map((await prisma.produto.findMany({ where: { empresaId, id: { in: vs.map((v) => v.produtoId) } }, select: { id: true, nome: true } })).map((p) => [p.id, p.nome]));
  return vs.map((v) => ({ id: v.id, canal: v.canal, anuncioId: v.anuncioId, variacaoExternaId: v.variacaoExternaId, produtoId: v.produtoId, produto: nomes.get(v.produtoId) ?? '—', sku: v.sku, origem: v.origem }));
}

// ---------------------------------------------------------------------------
// Publicação
// ---------------------------------------------------------------------------

export async function publicar(p: { empresaId: string; usuarioId: string; produtoId: string; canal: CanalGrade; filialId: string; categoriaMl?: string; confirmar: boolean }) {
  const m = await carregarModelo(p.empresaId, p.produtoId, p.filialId);
  const avisos = avisosDaGrade(m, p.canal);
  const bloqueantes = avisos.filter((a) => /Nenhuma variação|SKUs repetidos|até \d+/.test(a));
  if (bloqueantes.length) throw new ErroDeNegocio(bloqueantes.join(' '), 422);
  if (avisos.length && !p.confirmar) throw new ErroDeNegocio(`Confira antes de publicar: ${avisos.join(' ')}`, 409, { codigo: 'CONFIRMAR_AVISOS', avisos });
  const ativos = m.variacoes.filter((v) => v.ativo);
  let anuncioId: string; let externas: VariacaoExterna[];

  if (p.canal === 'SHOPEE') {
    throw new ErroDeNegocio('A publicação na Shopee exige subir as fotos pelo serviço de mídia da Shopee. Crie o item lá com a prévia e depois use "Ligar variações".', 422);
  } else if (p.canal === 'MERCADO_LIVRE') {
    if (!p.categoriaMl) throw new ErroDeNegocio('Escolha a categoria do Mercado Livre (ex.: MLB31447).', 422);
    const cad = await cadastroConectadoML(p.empresaId);
    const r = await chamarML(p.empresaId, cad.id, 'POST', '/items', { corpo: payloadMercadoLivre(m, { categoriaId: p.categoriaMl }) });
    if (!r.ok || !r.dados) throw new ErroDeNegocio(`Mercado Livre recusou o anúncio (HTTP ${r.status}).`, 502);
    const d = r.dados as any;
    anuncioId = String(d.id);
    externas = (d.variations ?? []).map((v: any) => ({ id: String(v.id), sku: v.seller_custom_field ?? null, ...separarOpcoes((v.attribute_combinations ?? []).map((a: any) => ({ nome: String(a.id ?? ''), valor: String(a.value_name ?? '') }))) }));
  } else if (p.canal === 'NUVEMSHOP') {
    const c = await credLoja(p.empresaId, 'nuvemshop');
    const r = await comoErroDeNegocio(() => enviarNuvemshop(c.config, c.segredos, 'POST', '/products', payloadNuvemshop(m)));
    anuncioId = String(r.json?.id);
    externas = (r.json?.variants ?? []).map((v: any) => ({ id: String(v.id), sku: v.sku ?? null, tamanho: null, cor: null }));
  } else {
    const c = await credLoja(p.empresaId, 'shopify');
    const r = await comoErroDeNegocio(() => enviarShopify(c.config, c.segredos, 'POST', '/products.json', payloadShopify(m)));
    anuncioId = String(r.json?.product?.id);
    externas = (r.json?.product?.variants ?? []).map((v: any) => ({ id: String(v.id), sku: v.sku || null, tamanho: v.option1 ?? null, cor: v.option2 ?? null }));
  }
  if (!anuncioId || anuncioId === 'undefined') throw new ErroDeNegocio('O canal criou o anúncio mas não devolveu o código. Confira no canal e use "Ligar variações".', 502);
  const { pares, semPar } = casarVariacoes(externas, ativos);
  await gravarPares(p.empresaId, p.canal, anuncioId, m.modeloId, pares, 'PUBLICADO');
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'EXPORTAR', entidade: 'GradeAnuncio', entidadeId: anuncioId, valorNovo: { canal: p.canal, modeloId: m.modeloId, variacoes: ativos.length, ligadas: pares.length }, origem: 'MANUAL', contexto: avisos.length ? `Publicado com avisos: ${avisos.join(' ')}` : undefined });
  return { anuncioId, ligadas: pares.length, semPar: semPar.length, avisos, ...(p.canal === 'SHOPIFY' ? { observacao: 'O produto foi criado como rascunho no Shopify: revise e publique por lá.' } : {}) };
}

/** Nuvemshop: envia o estoque de cada variante ligada (uma chamada por variante). */
export async function enviarEstoqueNuvemshop(empresaId: string, usuarioId: string, filialId: string) {
  const c = await credLoja(empresaId, 'nuvemshop');
  const vs = await prisma.gradeAnuncio.findMany({ where: { empresaId, canal: 'NUVEMSHOP' } });
  if (!vs.length) return { enviados: 0, erros: [] as string[] };
  const est = new Map((await prisma.estoque.findMany({ where: { empresaId, filialId, produtoId: { in: vs.map((v) => v.produtoId) } }, select: { produtoId: true, quantidade: true } })).map((e) => [e.produtoId, Math.max(0, Math.floor(Number(e.quantidade)))]));
  let enviados = 0; const erros: string[] = [];
  for (const v of vs) {
    if (!est.has(v.produtoId)) continue;
    try {
      await enviarNuvemshop(c.config, c.segredos, 'PUT', `/products/${encodeURIComponent(v.anuncioId)}/variants/${encodeURIComponent(v.variacaoExternaId)}`, { stock: est.get(v.produtoId) });
      enviados++;
    } catch (e) { erros.push(`${v.sku ?? v.variacaoExternaId}: ${e instanceof Error ? e.message : 'falha'}`); }
  }
  await registrarAuditoria({ usuarioId, empresaId, acao: 'SINCRONIZAR', entidade: 'GradeAnuncio', entidadeId: filialId, valorNovo: { canal: 'NUVEMSHOP', enviados, erros: erros.length }, origem: 'INTEGRACAO' });
  return { enviados, erros };
}
