/**
 * Google Maps Platform — só as duas leituras que a taxa de entrega por distância precisa:
 *  - Geocoding API: endereço → ponto no mapa (https://developers.google.com/maps/documentation/geocoding);
 *  - Routes API (computeRoutes, carro, sem trânsito): distância PELA RUA entre dois pontos
 *    (https://developers.google.com/maps/documentation/routes/compute_route_directions).
 *
 * Segurança: destinos fixos (sem URL vinda do usuário), timeout de 10 s, sem seguir redirecionamento.
 * A chave vai na URL do Geocoding (exigência do Google): por isso nenhuma URL, cabeçalho ou corpo de
 * resposta é registrado ou devolvido em mensagem de erro.
 */

const TIMEOUT_MS = 10_000;
const URL_GEOCODE = 'https://maps.googleapis.com/maps/api/geocode/json';
const URL_ROTAS = 'https://routes.googleapis.com/directions/v2:computeRoutes';

export interface Ponto { lat: number; lng: number }
export interface PontoEncontrado extends Ponto { enderecoFormatado: string }

/** Falha do serviço de mapas. `indisponivel` = rede/limite/servidor (dá para cair na tabela de bairros). */
export class ErroMapas extends Error {
  constructor(message: string, readonly tipo: 'CHAVE' | 'NAO_ENCONTRADO' | 'SEM_ROTA' | 'INDISPONIVEL') { super(message); this.name = 'ErroMapas'; }
}

/**
 * Traduz o motivo que o Google dá ao recusar a chave (error_message), sem repetir a chave.
 * O caso mais comum em conta nova é faturamento: o Google exige cartão cadastrado no projeto,
 * mesmo dentro da cota grátis.
 */
export function motivoRecusaGoogle(mensagem: string, api: 'Geocoding API' | 'Routes API'): string {
  const m = mensagem.toLowerCase();
  if (m.includes('billing')) return 'O Google exige o faturamento ativo no projeto do Google Cloud (cadastrar um cartão em Faturamento). A cota grátis continua valendo; sem o cartão, o Google recusa a chave.';
  if (m.includes('not authorized') || m.includes('not enabled') || m.includes('has not been used') || m.includes('disabled')) return `A "${api}" não está ativada para esta chave. No Google Cloud, ative a ${api} no projeto e, se a chave tiver restrição de API, inclua a ${api} nela.`;
  if (m.includes('referer') || m.includes('ip address') || m.includes('restrict')) return 'A chave tem restrição de site ou de IP que bloqueia o servidor do NEXUS. Em Credenciais, deixe "Restrições de aplicativo" em Nenhuma e restrinja só por API (Geocoding API e Routes API).';
  if (m.includes('invalid') || m.includes('expired')) return 'O Google diz que a chave é inválida ou expirou. Copie a chave de novo em Google Cloud › Credenciais.';
  return `O Google recusou a chave do Maps (confira a chave e se a "${api}" está ativada no projeto).`;
}

async function chamar(url: string, init: RequestInit): Promise<{ status: number; json: any }> {
  try {
    const r = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } catch {
    throw new ErroMapas('O Google Maps não respondeu. Tente de novo em instantes.', 'INDISPONIVEL');
  }
}

/** Tipos de resultado precisos o bastante para cobrar por distância (casa, prédio, estabelecimento ou a rua). */
const TIPOS_PRECISOS = new Set(['street_address', 'premise', 'subpremise', 'route', 'establishment', 'point_of_interest', 'intersection']);

export async function geocodificarGoogle(apiKey: string, endereco: string): Promise<PontoEncontrado> {
  const q = new URLSearchParams({ address: endereco, key: apiKey, region: 'br', language: 'pt-BR', components: 'country:BR' });
  const r = await chamar(`${URL_GEOCODE}?${q}`, { method: 'GET', headers: { Accept: 'application/json' } });
  const st = String(r.json?.status ?? '');
  if (st === 'REQUEST_DENIED') throw new ErroMapas(motivoRecusaGoogle(String(r.json?.error_message ?? ''), 'Geocoding API'), 'CHAVE');
  if (st === 'OVER_QUERY_LIMIT' || st === 'OVER_DAILY_LIMIT' || r.status === 429) throw new ErroMapas('Limite de consultas do Google Maps atingido.', 'INDISPONIVEL');
  if (r.status >= 500 || st === 'UNKNOWN_ERROR') throw new ErroMapas('O Google Maps está indisponível no momento.', 'INDISPONIVEL');
  if (st === 'ZERO_RESULTS' || st === 'INVALID_REQUEST') throw new ErroMapas('Não achamos esse endereço no mapa. Confira rua, número, bairro e cidade.', 'NAO_ENCONTRADO');
  if (st !== 'OK') throw new ErroMapas(`Resposta inesperada do Google Maps (${st || `HTTP ${r.status}`}).`, 'INDISPONIVEL');
  const res = (r.json.results ?? [])[0];
  const loc = res?.geometry?.location;
  const preciso = res && res.geometry?.location_type !== 'APPROXIMATE' && (res.types ?? []).some((t: string) => TIPOS_PRECISOS.has(t));
  if (!preciso || typeof loc?.lat !== 'number' || typeof loc?.lng !== 'number') {
    throw new ErroMapas('O mapa só achou o bairro ou a cidade, não a rua. Confira o nome da rua e o número.', 'NAO_ENCONTRADO');
  }
  return { lat: loc.lat, lng: loc.lng, enderecoFormatado: String(res.formatted_address ?? endereco).slice(0, 200) };
}

/** Distância pela rua, de carro, em metros. */
export async function distanciaPelaRuaGoogle(apiKey: string, origem: Ponto, destino: Ponto): Promise<number> {
  const r = await chamar(URL_ROTAS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': 'routes.distanceMeters' },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: origem.lat, longitude: origem.lng } } },
      destination: { location: { latLng: { latitude: destino.lat, longitude: destino.lng } } },
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', languageCode: 'pt-BR', units: 'METRIC',
    }),
  });
  if (r.status === 401 || r.status === 403) throw new ErroMapas(motivoRecusaGoogle(String(r.json?.error?.message ?? ''), 'Routes API'), 'CHAVE');
  if (r.status === 429) throw new ErroMapas('Limite de consultas do Google Maps atingido.', 'INDISPONIVEL');
  if (r.status >= 500) throw new ErroMapas('O Google Maps está indisponível no momento.', 'INDISPONIVEL');
  if (r.status !== 200) throw new ErroMapas(`Resposta inesperada do Google Maps (HTTP ${r.status}).`, 'INDISPONIVEL');
  const metros = r.json?.routes?.[0]?.distanceMeters;
  // Mesmo ponto: o Google devolve a rota sem distanceMeters.
  if (Array.isArray(r.json?.routes) && r.json.routes.length && metros == null) return 0;
  if (typeof metros !== 'number') throw new ErroMapas('Não há caminho de carro até esse endereço.', 'SEM_ROTA');
  return metros;
}
