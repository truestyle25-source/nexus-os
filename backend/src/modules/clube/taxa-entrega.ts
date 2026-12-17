/**
 * Taxa de entrega da loja do NEXUS CLUB.
 *
 *  - BAIRRO: tabela de bairros (ou taxa padrão para os outros), como antes.
 *  - DISTANCIA: distância PELA RUA (carro) da filial de entrega até o endereço do cliente:
 *      taxa = valor fixo + R$ por km × km, com o km arredondado para cima em 0,1 km;
 *      acima do raio máximo a loja não entrega.
 *    Se o serviço de mapas estiver fora do ar (rede, limite), usa a tabela de bairros quando o
 *    bairro estiver nela (ou a taxa padrão); se não estiver, o pedido é recusado com aviso.
 *    Endereço não achado no mapa NUNCA cai na tabela: o cliente corrige o endereço.
 *
 * O serviço de mapas é o Google Maps (Central de Integrações › Google Maps). Os testes trocam o
 * provedor por um simulado. As consultas ficam em memória por 24 h (mesmo endereço = sem custo).
 */
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { distanciaPelaRuaGoogle, ErroMapas, geocodificarGoogle, type Ponto, type PontoEncontrado } from './mapas-google.js';
import { normalizarBairro, taxaDoBairro } from './loja-clube.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

export type ModoTaxa = 'BAIRRO' | 'DISTANCIA';

export interface ProvedorMapas {
  geocodificar(endereco: string): Promise<PontoEncontrado>;
  /** Distância pela rua, em metros. */
  distancia(origem: Ponto, destino: Ponto): Promise<number>;
}

let provedorDeTeste: ((empresaId: string) => ProvedorMapas | null) | null = null;
/** Só para testes automáticos. */
export function definirProvedorMapasDeTeste(fn: ((empresaId: string) => ProvedorMapas | null) | null): void {
  if (fn && process.env.NODE_ENV === 'production') throw new Error('provedor de mapas de teste não pode ser usado em produção');
  provedorDeTeste = fn;
  cache.clear();
}

export const MSG_SEM_MAPAS = 'Para cobrar por distância, conecte o Google Maps na Central de Integrações.';

export async function provedorMapas(empresaId: string): Promise<ProvedorMapas | null> {
  if (provedorDeTeste) return provedorDeTeste(empresaId);
  const cred = await credenciaisInternas(empresaId, 'google-maps').catch(falhaIgnorada('clube/taxa-entrega', null));
  const chave = cred?.segredos.apiKey;
  if (!cred || !chave || cred.status === 'DESCONECTADO') return null;
  return {
    geocodificar: (e) => geocodificarGoogle(chave, e),
    distancia: (o, d) => distanciaPelaRuaGoogle(chave, o, d),
  };
}

// ───────────── cache (por empresa, 24 h, até 5.000 consultas) ─────────────
const DIA_MS = 24 * 3600_000;
const cache = new Map<string, { valor: unknown; ate: number }>();
async function emCache<T>(chave: string, fn: () => Promise<T>): Promise<T> {
  const agora = Date.now();
  const achou = cache.get(chave);
  if (achou && achou.ate > agora) return achou.valor as T;
  const valor = await fn();
  if (cache.size >= 5000) cache.delete(cache.keys().next().value as string);
  cache.set(chave, { valor, ate: agora + DIA_MS });
  return valor;
}

// ───────────── regra ─────────────
const arred2 = (v: number) => Math.round(v * 100) / 100;
/** Metros → km arredondado para CIMA em 0,1 km (3.401 m = 3,5 km). */
export const kmDaRota = (metros: number) => (metros > 0 ? Math.ceil(metros / 100 - 1e-9) / 10 : 0);
export const taxaPorDistancia = (km: number, fixa: number, porKm: number) => arred2(fixa + porKm * km);

export interface EnderecoCliente { logradouro: string; numero: string; bairro: string; cidade?: string | null }

/** Texto que vai para o mapa. Sem cidade, usa a cidade/UF da filial que entrega. */
export function enderecoParaMapa(e: EnderecoCliente, filial: { cidade: string | null; estado: string | null }): string {
  const cidade = (e.cidade ?? '').trim() || (filial.cidade ?? '').trim();
  const uf = (filial.estado ?? '').trim();
  return [`${e.logradouro.trim()}, ${e.numero.trim()}`, e.bairro.trim(), [cidade, uf].filter(Boolean).join(' - '), 'Brasil'].filter(Boolean).join(', ');
}

export interface ConfigTaxa {
  modo: ModoTaxa;
  fixa: number; porKm: number; raioMax: number | null;
  origem: Ponto | null;
  bairros: Array<{ bairro: string; taxa: number }>; taxaPadrao: number | null;
}

export interface TaxaCalculada { taxa: number; distanciaKm: number | null; modo: ModoTaxa; aviso?: string }

/** Localiza o endereço de saída das entregas (configuração da loja). */
export async function localizarOrigem(empresaId: string, endereco: string): Promise<PontoEncontrado> {
  const mapas = await provedorMapas(empresaId);
  if (!mapas) throw new FuncionalidadeNaoConfigurada(MSG_SEM_MAPAS);
  try {
    return await mapas.geocodificar(endereco);
  } catch (e) {
    if (e instanceof ErroMapas) throw new ErroDeNegocio(`Endereço de saída: ${e.message}`, e.tipo === 'INDISPONIVEL' ? 503 : 422);
    throw e;
  }
}

export async function calcularTaxaEntrega(empresaId: string, cfg: ConfigTaxa, endereco: EnderecoCliente, filial: { cidade: string | null; estado: string | null }): Promise<TaxaCalculada> {
  const daTabela = () => taxaDoBairro(endereco.bairro, cfg.bairros, cfg.taxaPadrao);
  if (cfg.modo !== 'DISTANCIA') {
    const t = daTabela();
    if (t == null) throw new ErroDeNegocio(`A loja não entrega no bairro ${endereco.bairro}.`, 422);
    return { taxa: arred2(t), distanciaKm: null, modo: 'BAIRRO' };
  }
  if (!cfg.origem) throw new ErroDeNegocio('A loja ainda não informou de onde saem as entregas.', 409);
  const mapas = await provedorMapas(empresaId);
  const reserva = (motivo: string): TaxaCalculada => {
    const t = daTabela();
    if (t == null) throw new ErroDeNegocio(`${motivo} Não foi possível calcular a taxa agora. Tente de novo em instantes ou escolha retirar na loja.`, 503);
    return { taxa: arred2(t), distanciaKm: null, modo: 'BAIRRO', aviso: 'Taxa pela tabela de bairros (mapa indisponível).' };
  };
  if (!mapas) return reserva('O mapa da loja está desligado.');
  const texto = enderecoParaMapa(endereco, filial);
  let metros: number;
  try {
    const destino = await emCache(`g|${empresaId}|${normalizarBairro(texto)}`, () => mapas.geocodificar(texto));
    const o = cfg.origem;
    metros = await emCache(`r|${empresaId}|${o.lat.toFixed(6)},${o.lng.toFixed(6)}|${destino.lat.toFixed(6)},${destino.lng.toFixed(6)}`, () => mapas.distancia(o, destino));
  } catch (e) {
    if (!(e instanceof ErroMapas)) throw e;
    if (e.tipo === 'NAO_ENCONTRADO' || e.tipo === 'SEM_ROTA') throw new ErroDeNegocio(e.message, 422);
    return reserva(e.tipo === 'CHAVE' ? 'O mapa da loja está com problema na configuração.' : e.message);
  }
  const km = kmDaRota(metros);
  if (cfg.raioMax != null && km > cfg.raioMax + 1e-9) {
    throw new ErroDeNegocio(`Esse endereço fica a ${km.toLocaleString('pt-BR')} km da loja pela rua. A loja entrega até ${cfg.raioMax.toLocaleString('pt-BR')} km.`, 422);
  }
  return { taxa: taxaPorDistancia(km, cfg.fixa, cfg.porKm), distanciaKm: km, modo: 'DISTANCIA' };
}

/** Monta a ConfigTaxa a partir do registro do banco. */
export function configTaxaDe(cfg: {
  taxaEntregaModo: string; taxaKmFixa: unknown; taxaKmValor: unknown; taxaKmRaioMax: unknown;
  entregaOrigemLat: number | null; entregaOrigemLng: number | null; taxaEntregaPadrao: unknown;
}, bairros: Array<{ bairro: string; taxa: number }>): ConfigTaxa {
  const n = (v: unknown) => (v == null ? null : Number(v));
  return {
    modo: cfg.taxaEntregaModo === 'DISTANCIA' ? 'DISTANCIA' : 'BAIRRO',
    fixa: n(cfg.taxaKmFixa) ?? 0, porKm: n(cfg.taxaKmValor) ?? 0, raioMax: n(cfg.taxaKmRaioMax),
    origem: cfg.entregaOrigemLat != null && cfg.entregaOrigemLng != null ? { lat: cfg.entregaOrigemLat, lng: cfg.entregaOrigemLng } : null,
    bairros, taxaPadrao: n(cfg.taxaEntregaPadrao),
  };
}
