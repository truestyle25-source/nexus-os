/**
 * Shopify, Nuvemshop e Melhor Envio — conexão pela credencial que o PRÓPRIO lojista gera no
 * painel da plataforma (sem aplicativo do NEXUS OS aprovado em portal de parceiros).
 *
 *  - Shopify: app criado pelo lojista no Dev Dashboard (Client ID + Client Secret → token de 24 h
 *    pelo "client credentials grant", POST https://<loja>.myshopify.com/admin/oauth/access_token)
 *    ou, em lojas antigas, o token "shpat_" de um app personalizado legado. Leitura de prova:
 *    GET /admin/api/<versão>/shop.json. Cabeçalho X-Shopify-Access-Token.
 *    https://shopify.dev/docs/apps/build/dev-dashboard/get-api-access-tokens
 *  - Nuvemshop: "Aplicativos sob medida" no painel da loja geram um token de acesso; a API é
 *    https://api.nuvemshop.com.br/v1/<id da loja>/..., cabeçalho `Authentication: bearer <token>`
 *    e User-Agent obrigatório. Leitura de prova: GET /store.
 *    https://atendimento.nuvemshop.com.br/pt_BR/aplicativos/como-criar-aplicativos-sob-medida-e-gerar-tokens-para-minha-loja-nuvemshop
 *  - Melhor Envio: token gerado em Integrações › Permissões de acesso, Bearer, User-Agent com
 *    contato. Leitura de prova: GET /api/v2/me. Cotação: POST /api/v2/me/shipment/calculate.
 *
 * Segurança: destinos FIXOS (Shopify só aceita <loja>.myshopify.com; Nuvemshop e Melhor Envio
 * têm host fixo) → sem SSRF; timeout de 15 s; sem seguir redirecionamento; nenhum corpo ou
 * token vai para log ou histórico.
 */
import { createHash } from 'node:crypto';
import type { ResultadoTeste } from './adaptadores.js';

const TIMEOUT_MS = 15_000;
const USER_AGENT = 'NexusOS/1.0 (+https://www.nexusos.app.br)';
export const SHOPIFY_VERSAO_API = '2026-10';

export class ErroLoja extends Error {
  constructor(message: string, public codigo: ResultadoTeste['codigo'], public httpStatus?: number) { super(message); }
}

async function chamar(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) {
  let r: Response;
  try {
    r = await fetch(url, { method: init.method ?? 'GET', headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers ?? {}) }, body: init.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new ErroLoja('A plataforma não respondeu em 15 segundos.', 'TIMEOUT');
    throw new ErroLoja('Não foi possível comunicar com a plataforma.', 'FALHA_COMUNICACAO');
  }
  const texto = await r.text().catch(() => '');
  let json: any = null; try { json = texto ? JSON.parse(texto) : null; } catch { json = null; }
  return { status: r.status, json, headers: r.headers };
}

function erroPorStatus(status: number, plataforma: string): ErroLoja {
  if (status === 401) return new ErroLoja(`${plataforma} recusou a credencial (inválida ou revogada).`, 'CREDENCIAL_INVALIDA', status);
  if (status === 402) return new ErroLoja(`${plataforma}: loja sem plano ativo ou com pagamento pendente.`, 'PERMISSAO_INSUFICIENTE', status);
  if (status === 403) return new ErroLoja(`${plataforma}: a credencial não tem permissão para esta consulta. Marque as permissões de leitura indicadas na ajuda.`, 'PERMISSAO_INSUFICIENTE', status);
  if (status === 404) return new ErroLoja(`${plataforma}: loja não encontrada. Confira o endereço ou o ID da loja.`, 'CONFIGURACAO_INCOMPLETA', status);
  if (status === 429) return new ErroLoja(`${plataforma}: limite de requisições atingido. Tente em instantes.`, 'LIMITE_API', status);
  if (status >= 500) return new ErroLoja(`${plataforma} está indisponível no momento.`, 'SERVICO_INDISPONIVEL', status);
  if (status >= 300 && status < 400) return new ErroLoja(`${plataforma} redirecionou a requisição. Confira o endereço da loja.`, 'FALHA_COMUNICACAO', status);
  return new ErroLoja(`Resposta inesperada de ${plataforma} (HTTP ${status}).`, 'FALHA_COMUNICACAO', status);
}

function comoResultado(e: unknown): ResultadoTeste {
  if (e instanceof ErroLoja) return { ok: false, codigo: e.codigo, mensagem: e.message };
  return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: 'Não foi possível comunicar com a plataforma.' };
}

// ---------------------------------------------------------------------------
// Shopify
// ---------------------------------------------------------------------------

/** Aceita "minhaloja", "minhaloja.myshopify.com" ou a URL do admin; devolve "minhaloja.myshopify.com". */
export function normalizarLojaShopify(entrada: string | undefined): string | null {
  let v = String(entrada ?? '').trim().toLowerCase();
  if (!v) return null;
  const admin = v.match(/admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]{0,60})/);
  if (admin) return `${admin[1]}.myshopify.com`;
  v = v.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (/^[a-z0-9][a-z0-9-]{0,60}$/.test(v)) return `${v}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(v) ? v : null;
}

const cacheTokenShopify = new Map<string, { token: string; expira: number }>();

/** Token de acesso da loja: o legado (shpat_) direto, ou um de 24 h pelo client credentials grant (em cache). */
export async function tokenShopify(config: Record<string, string>, segredos: Record<string, string>): Promise<{ loja: string; token: string }> {
  const loja = normalizarLojaShopify(config.loja);
  if (!loja) throw new ErroLoja('Endereço da loja inválido. Use o formato minhaloja.myshopify.com.', 'CONFIGURACAO_INCOMPLETA');
  const legado = (segredos.accessToken ?? '').trim();
  if (legado) return { loja, token: legado };
  const clientId = (config.clientId ?? '').trim();
  const secret = (segredos.clientSecret ?? '').trim();
  if (!clientId || !secret) throw new ErroLoja('Informe o Client ID e o Client Secret do app (ou o token de acesso de um app antigo).', 'CONFIGURACAO_INCOMPLETA');
  const chaveCache = createHash('sha256').update(`${loja}\n${clientId}\n${secret}`).digest('hex');
  const emCache = cacheTokenShopify.get(chaveCache);
  if (emCache && emCache.expira > Date.now()) return { loja, token: emCache.token };
  const r = await chamar(`https://${loja}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }).toString(),
  });
  if (r.status === 200 && typeof r.json?.access_token === 'string') {
    const segundos = Number(r.json.expires_in) > 0 ? Number(r.json.expires_in) : 86_399;
    cacheTokenShopify.set(chaveCache, { token: r.json.access_token, expira: Date.now() + (segundos - 300) * 1000 });
    return { loja, token: r.json.access_token };
  }
  const erro = String(r.json?.error ?? '');
  if (erro === 'shop_not_permitted') throw new ErroLoja('O app e a loja precisam estar na mesma organização do Shopify (crie o app no Dev Dashboard da própria loja).', 'PERMISSAO_INSUFICIENTE');
  if (r.status === 400 || r.status === 401 || erro === 'invalid_client') throw new ErroLoja('Shopify recusou o Client ID ou o Client Secret. Confira também se o app está instalado na loja.', 'CREDENCIAL_INVALIDA');
  throw erroPorStatus(r.status, 'Shopify');
}

export async function getShopify(config: Record<string, string>, segredos: Record<string, string>, caminho: string) {
  const { loja, token } = await tokenShopify(config, segredos);
  const r = await chamar(`https://${loja}/admin/api/${SHOPIFY_VERSAO_API}${caminho}`, { headers: { 'X-Shopify-Access-Token': token } });
  if (r.status !== 200) throw erroPorStatus(r.status, 'Shopify');
  return r;
}

/** Fase 6: escrita no Shopify (publicar produto com grade). Aceita 200/201. */
export async function enviarShopify(config: Record<string, string>, segredos: Record<string, string>, metodo: 'POST' | 'PUT', caminho: string, corpo: unknown) {
  const { loja, token } = await tokenShopify(config, segredos);
  const r = await chamar(`https://${loja}/admin/api/${SHOPIFY_VERSAO_API}${caminho}`, { method: metodo, headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  if (r.status !== 200 && r.status !== 201) {
    if (r.status === 422) throw new ErroLoja(`Shopify recusou os dados: ${resumoErros(r.json)}`, 'FALHA_COMUNICACAO', 422);
    throw erroPorStatus(r.status, 'Shopify');
  }
  return r;
}

function resumoErros(json: any): string {
  const e = json?.errors ?? json?.message ?? json?.description ?? json;
  const t = typeof e === 'string' ? e : JSON.stringify(e ?? {});
  return t.slice(0, 300);
}

export async function testarShopify(config: Record<string, string>, segredos: Record<string, string>): Promise<ResultadoTeste> {
  try {
    const r = await getShopify(config, segredos, '/shop.json');
    const nome = r.json?.shop?.name;
    if (!nome) return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: 'O Shopify respondeu sem os dados da loja.' };
    // A leitura de pedidos é a que a importação usa: confirma a permissão read_orders já no teste.
    await getShopify(config, segredos, '/orders.json?limit=1&status=any&fields=id');
    return { ok: true, codigo: 'OK', mensagem: 'Conexão validada com a loja Shopify (dados da loja e leitura de pedidos).', conta: { nome: String(nome) } };
  } catch (e) { return comoResultado(e); }
}

// ---------------------------------------------------------------------------
// Nuvemshop
// ---------------------------------------------------------------------------
export const NUVEMSHOP_BASE = 'https://api.nuvemshop.com.br/v1';

export async function getNuvemshop(config: Record<string, string>, segredos: Record<string, string>, caminho: string) {
  const loja = String(config.lojaId ?? '').trim();
  const token = (segredos.accessToken ?? '').trim();
  if (!/^\d{1,15}$/.test(loja) || !token) throw new ErroLoja('Informe o ID da loja (só números) e o token de acesso.', 'CONFIGURACAO_INCOMPLETA');
  const r = await chamar(`${NUVEMSHOP_BASE}/${loja}${caminho}`, { headers: { Authentication: `bearer ${token}` } });
  if (r.status !== 200) throw erroPorStatus(r.status, 'Nuvemshop');
  return r;
}

/** Fase 6: escrita na Nuvemshop (publicar produto com grade, estoque por variante). */
export async function enviarNuvemshop(config: Record<string, string>, segredos: Record<string, string>, metodo: 'POST' | 'PUT', caminho: string, corpo: unknown) {
  const loja = String(config.lojaId ?? '').trim();
  const token = (segredos.accessToken ?? '').trim();
  if (!/^\d{1,15}$/.test(loja) || !token) throw new ErroLoja('Informe o ID da loja (só números) e o token de acesso.', 'CONFIGURACAO_INCOMPLETA');
  const r = await chamar(`${NUVEMSHOP_BASE}/${loja}${caminho}`, { method: metodo, headers: { Authentication: `bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  if (r.status !== 200 && r.status !== 201) {
    if (r.status === 422) throw new ErroLoja(`Nuvemshop recusou os dados: ${resumoErros(r.json)}`, 'FALHA_COMUNICACAO', 422);
    throw erroPorStatus(r.status, 'Nuvemshop');
  }
  return r;
}

export async function testarNuvemshop(config: Record<string, string>, segredos: Record<string, string>): Promise<ResultadoTeste> {
  try {
    const r = await getNuvemshop(config, segredos, '/store');
    const n = r.json?.name;
    const nome = typeof n === 'string' ? n : (n?.pt ?? n?.es ?? Object.values(n ?? {})[0]);
    if (!nome) return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: 'A Nuvemshop respondeu sem os dados da loja.' };
    await getNuvemshop(config, segredos, '/orders?per_page=1&fields=id');
    return { ok: true, codigo: 'OK', mensagem: 'Conexão validada com a loja Nuvemshop (dados da loja e leitura de pedidos).', conta: { nome: String(nome) } };
  } catch (e) { return comoResultado(e); }
}

// ---------------------------------------------------------------------------
// Melhor Envio
// ---------------------------------------------------------------------------
export const MELHOR_ENVIO_BASE: Record<string, string> = {
  PRODUCAO: 'https://melhorenvio.com.br/api/v2',
  SANDBOX: 'https://sandbox.melhorenvio.com.br/api/v2',
};

function baseMelhorEnvio(config: Record<string, string>, segredos: Record<string, string>) {
  const base = MELHOR_ENVIO_BASE[config.ambiente ?? ''];
  const token = (segredos.token ?? '').trim();
  if (!base || !token) throw new ErroLoja('Informe o ambiente e o token do Melhor Envio.', 'CONFIGURACAO_INCOMPLETA');
  return { base, headers: { Authorization: `Bearer ${token}` } };
}

export async function testarMelhorEnvio(config: Record<string, string>, segredos: Record<string, string>): Promise<ResultadoTeste> {
  try {
    const { base, headers } = baseMelhorEnvio(config, segredos);
    const r = await chamar(`${base}/me`, { headers });
    if (r.status !== 200) throw erroPorStatus(r.status, 'Melhor Envio');
    const nome = [r.json?.firstname, r.json?.lastname].filter(Boolean).join(' ') || r.json?.email;
    if (!nome) return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: 'O Melhor Envio respondeu sem os dados da conta.' };
    return { ok: true, codigo: 'OK', mensagem: 'Token aceito pelo Melhor Envio.', conta: { nome: String(nome) } };
  } catch (e) { return comoResultado(e); }
}

export interface PedidoCotacao { cepOrigem: string; cepDestino: string; pesoKg: number; alturaCm: number; larguraCm: number; comprimentoCm: number; valorDeclarado?: number }
export interface OpcaoFrete { id: number; servico: string; transportadora: string; preco: number | null; prazoDias: number | null; erro: string | null }

export async function cotarMelhorEnvio(config: Record<string, string>, segredos: Record<string, string>, p: PedidoCotacao): Promise<OpcaoFrete[]> {
  const { base, headers } = baseMelhorEnvio(config, segredos);
  const r = await chamar(`${base}/me/shipment/calculate`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: { postal_code: p.cepOrigem }, to: { postal_code: p.cepDestino },
      package: { height: p.alturaCm, width: p.larguraCm, length: p.comprimentoCm, weight: p.pesoKg },
      options: { insurance_value: p.valorDeclarado ?? 0, receipt: false, own_hand: false },
    }),
  });
  if (r.status !== 200) {
    if (r.status === 422) throw new ErroLoja('O Melhor Envio recusou os dados do pacote (confira CEPs, peso e medidas).', 'CONFIGURACAO_INCOMPLETA', 422);
    throw erroPorStatus(r.status, 'Melhor Envio');
  }
  if (!Array.isArray(r.json)) throw new ErroLoja('Resposta inesperada do Melhor Envio.', 'FALHA_COMUNICACAO');
  return r.json.map((s: any) => ({
    id: Number(s.id),
    servico: String(s.name ?? ''),
    transportadora: String(s.company?.name ?? ''),
    preco: s.error ? null : Number(s.custom_price ?? s.price) || null,
    prazoDias: s.error ? null : Number(s.custom_delivery_time ?? s.delivery_time) || null,
    erro: s.error ? String(s.error).slice(0, 200) : null,
  })).sort((a: OpcaoFrete, b: OpcaoFrete) => (a.preco ?? Infinity) - (b.preco ?? Infinity));
}
