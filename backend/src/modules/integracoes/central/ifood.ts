/**
 * Fase 7 — cliente da API de Parceiros do iFood (Merchant API).
 *
 * Autenticação "centralizada" (client credentials) com o Client ID/Secret do aplicativo que o
 * iFood libera no credenciamento; o merchantId é a loja. O endereço da API pode ser trocado por
 * IFOOD_API_URL (homologação/servidor dublê nos testes). Nada de segredo vai para log.
 *
 * Rotas usadas (documentação developer.ifood.com.br — conferir na homologação do credenciamento):
 *   POST /authentication/v1.0/oauth/token
 *   GET  /merchant/v1.0/merchants/{merchantId}
 *   GET  /events/v1.0/events:polling            (cabeçalho x-polling-merchants)
 *   POST /events/v1.0/events/acknowledgment
 *   GET  /order/v1.0/orders/{id}
 *   POST /order/v1.0/orders/{id}/confirm | startPreparation | readyToPickup | dispatch | requestCancellation
 *   GET  /order/v1.0/orders/{id}/cancellationReasons
 */
import { createHash } from 'node:crypto';
import type { ResultadoTeste } from './adaptadores.js';

const TIMEOUT_MS = 15_000;
export const baseIfood = () => (process.env.IFOOD_API_URL || 'https://merchant-api.ifood.com.br').replace(/\/+$/, '');

export class ErroIfood extends Error {
  constructor(message: string, public status: number) { super(message); }
}

const cacheToken = new Map<string, { token: string; expira: number }>();

async function http(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) {
  let r: Response;
  try {
    r = await fetch(url, { method: init.method ?? 'GET', headers: { Accept: 'application/json', ...(init.headers ?? {}) }, body: init.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e: any) {
    throw new ErroIfood(e?.name === 'TimeoutError' ? 'O iFood não respondeu em 15 segundos.' : 'Não foi possível comunicar com o iFood.', 0);
  }
  const texto = await r.text().catch(() => '');
  let json: any = null; try { json = texto ? JSON.parse(texto) : null; } catch { json = null; }
  return { status: r.status, json };
}

export async function tokenIfood(config: Record<string, string>, segredos: Record<string, string>): Promise<string> {
  const clientId = (config.clientId ?? '').trim();
  const secret = (segredos.clientSecret ?? '').trim();
  if (!clientId || !secret) throw new ErroIfood('Informe o Client ID e o Client Secret do iFood.', 400);
  const chave = createHash('sha256').update(`${baseIfood()}\n${clientId}\n${secret}`).digest('hex');
  const c = cacheToken.get(chave);
  if (c && c.expira > Date.now()) return c.token;
  const r = await http(`${baseIfood()}/authentication/v1.0/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grantType: 'client_credentials', clientId, clientSecret: secret }).toString(),
  });
  if (r.status === 200 && typeof r.json?.accessToken === 'string') {
    const seg = Number(r.json.expiresIn) > 0 ? Number(r.json.expiresIn) : 3600;
    cacheToken.set(chave, { token: r.json.accessToken, expira: Date.now() + Math.max(60, seg - 300) * 1000 });
    return r.json.accessToken;
  }
  if (r.status === 400 || r.status === 401) throw new ErroIfood('O iFood recusou o Client ID ou o Client Secret.', 401);
  throw new ErroIfood(`O iFood não liberou o acesso (HTTP ${r.status}).`, r.status || 502);
}

export async function chamarIfood(config: Record<string, string>, segredos: Record<string, string>, metodo: 'GET' | 'POST', caminho: string, corpo?: unknown, extra?: Record<string, string>) {
  const token = await tokenIfood(config, segredos);
  const r = await http(`${baseIfood()}${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${token}`, ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(extra ?? {}) }, body: corpo !== undefined ? JSON.stringify(corpo) : undefined });
  if (r.status === 401) cacheToken.clear();
  return r;
}

export async function testarIfood(config: Record<string, string>, segredos: Record<string, string>): Promise<ResultadoTeste> {
  try {
    const merchant = (config.merchantId ?? '').trim();
    if (!/^[0-9a-f-]{8,64}$/i.test(merchant)) return { ok: false, codigo: 'CONFIGURACAO_INCOMPLETA', mensagem: 'Informe o ID da loja no iFood (merchantId).' };
    const r = await chamarIfood(config, segredos, 'GET', `/merchant/v1.0/merchants/${encodeURIComponent(merchant)}`);
    if (r.status === 200 && r.json?.name) return { ok: true, codigo: 'OK', mensagem: 'Conexão validada com a loja no iFood.', conta: { nome: String(r.json.name) } };
    if (r.status === 403 || r.status === 404) return { ok: false, codigo: 'PERMISSAO_INSUFICIENTE', mensagem: 'O aplicativo não tem acesso a esta loja no iFood. Confira o merchantId e a autorização da loja no Portal do Parceiro.' };
    return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: `Resposta inesperada do iFood (HTTP ${r.status}).` };
  } catch (e) {
    if (e instanceof ErroIfood) return { ok: false, codigo: e.status === 401 ? 'CREDENCIAL_INVALIDA' : e.status === 0 ? 'FALHA_COMUNICACAO' : 'SERVICO_INDISPONIVEL', mensagem: e.message };
    return { ok: false, codigo: 'FALHA_COMUNICACAO', mensagem: 'Não foi possível comunicar com o iFood.' };
  }
}
