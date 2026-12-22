/**
 * Fase 9 (observabilidade): uma linha de log por requisição, métricas de desempenho
 * em memória, monitor das chamadas a serviços externos e alertas por limiar.
 *
 * O que NÃO entra aqui de propósito (dados sensíveis):
 *  - corpo da requisição ou da resposta, query string, cabeçalhos;
 *  - nos serviços externos, só o HOST (nunca o caminho, que pode levar token ou id de cliente);
 *  - de quem fez a requisição, só os ids internos (empresaId, usuarioId), nunca nome, e-mail ou CPF.
 *
 * Tudo fica em memória do processo: as métricas recomeçam quando o servidor reinicia
 * (o resumo de 5 em 5 minutos vai para o log, então o histórico fica no Render).
 */
import dc from 'node:diagnostics_channel';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { logDe } from './logger.js';
import { contextoAtual } from './tenant-context.js';

const log = logDe('observabilidade');

/** Limites das faixas de tempo (ms). A última faixa é "acima de 10 s". */
export const FAIXAS_MS = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const;
/** Requisição acima disso vai para o log como `lenta` (aviso). */
export const LENTA_MS = Number(process.env.OBS_LENTA_MS) || 2000;
/** Intervalo do resumo de métricas e da checagem de alertas. */
export const JANELA_MS = Number(process.env.OBS_JANELA_MS) || 5 * 60 * 1000;

export interface Estatistica {
  total: number;
  erros5xx: number;
  erros4xx: number;
  somaMs: number;
  maxMs: number;
  faixas: number[];
}

function novaEstatistica(): Estatistica {
  return { total: 0, erros5xx: 0, erros4xx: 0, somaMs: 0, maxMs: 0, faixas: new Array(FAIXAS_MS.length + 1).fill(0) };
}

function anotar(e: Estatistica, ms: number, status: number) {
  e.total += 1;
  e.somaMs += ms;
  if (ms > e.maxMs) e.maxMs = ms;
  if (status >= 500) e.erros5xx += 1;
  else if (status >= 400) e.erros4xx += 1;
  let i = FAIXAS_MS.findIndex((f) => ms <= f);
  if (i === -1) i = FAIXAS_MS.length;
  e.faixas[i] += 1;
}

/** Percentil aproximado pelo limite superior da faixa (ex.: p95 ≤ 250 ms). Acima de 10 s devolve o máximo visto. */
export function percentil(e: Estatistica, p: number): number | null {
  if (e.total === 0) return null;
  const alvo = Math.ceil(e.total * p);
  let acumulado = 0;
  for (let i = 0; i < e.faixas.length; i++) {
    acumulado += e.faixas[i];
    if (acumulado >= alvo) return i < FAIXAS_MS.length ? FAIXAS_MS[i] : Math.round(e.maxMs);
  }
  return Math.round(e.maxMs);
}

function resumir(e: Estatistica) {
  return {
    total: e.total,
    erros5xx: e.erros5xx,
    erros4xx: e.erros4xx,
    mediaMs: e.total ? Math.round(e.somaMs / e.total) : null,
    p50Ms: percentil(e, 0.5),
    p95Ms: percentil(e, 0.95),
    p99Ms: percentil(e, 0.99),
    maxMs: Math.round(e.maxMs),
  };
}

export interface EstatisticaExterna extends Estatistica { falhasRede: number; tempoEsgotado: number; ultimaFalha?: { quando: string; motivo: string } }

function novaExterna(): EstatisticaExterna {
  return { ...novaEstatistica(), falhasRede: 0, tempoEsgotado: 0 };
}

interface Janela {
  inicio: number;
  geral: Estatistica;
  rotas: Map<string, Estatistica>;
  externos: Map<string, EstatisticaExterna>;
  sobrecarga: number;
}

function novaJanela(agora = Date.now()): Janela {
  return { inicio: agora, geral: novaEstatistica(), rotas: new Map(), externos: new Map(), sobrecarga: 0 };
}

const estado = {
  desde: Date.now(),
  total: novaJanela(),
  atual: novaJanela(),
  anterior: null as Janela | null,
  banco: null as null | { quando: string; ok: boolean; latenciaMs: number | null; conexoes: number | null },
};

/** Só para testes. */
export function _zerarMetricas() {
  estado.desde = Date.now();
  estado.total = novaJanela();
  estado.atual = novaJanela();
  estado.anterior = null;
  estado.banco = null;
}

/** Módulo = 1º pedaço da rota (`/pdv/caixa/fechar` → `pdv`). Rota sem registro vira `(sem rota)`. */
export function moduloDaRota(rota: string | undefined): string {
  if (!rota) return '(sem rota)';
  const parte = rota.split('/').filter(Boolean)[0] ?? '';
  return parte.startsWith(':') || !parte ? '(raiz)' : parte;
}

/** Registra uma requisição terminada nas janelas (exportado para os testes). */
export function anotarRequisicao(metodo: string, rota: string, status: number, ms: number) {
  const chave = `${metodo} ${rota}`;
  for (const j of [estado.total, estado.atual]) {
    anotar(j.geral, ms, status);
    let r = j.rotas.get(chave);
    if (!r) {
      // Teto de rotas distintas (rotas inexistentes caem em "(sem rota)", então isso é só proteção).
      if (j.rotas.size >= 1500) continue;
      r = novaEstatistica();
      j.rotas.set(chave, r);
    }
    anotar(r, ms, status);
  }
}

/** Fila de conexões/transação esgotada (P2024/P2028): contada para o monitor do banco. */
export function anotarSobrecarga() {
  estado.total.sobrecarga += 1;
  estado.atual.sobrecarga += 1;
}

/**
 * Classificação de uma falha 5xx para o diagnóstico: QUAL dependência falhou
 * e se é SEGURO REPETIR a mesma requisição.
 *
 *  - dependencia: `banco` (Prisma/Postgres), `servico-externo` (fetch para fora), `codigo` (o resto).
 *  - persistida: o que se sabe da gravação. Leitura → `nao-se-aplica`. Erro do banco dentro do
 *    tratador = a transação foi desfeita → `nao`. Nos outros casos → `verificar`.
 *  - seguroRepetir: leitura sempre; gravação com chave de idempotência (venda) também, porque o
 *    servidor devolve o resultado da 1ª vez em vez de gravar de novo. Nos outros casos `verificar`.
 */
export function diagnosticarFalha(erro: unknown, metodo: string, temChaveIdempotencia: boolean) {
  const leitura = metodo === 'GET' || metodo === 'HEAD' || metodo === 'OPTIONS';
  const e = erro as { name?: string; message?: string; code?: string; cause?: { code?: string } } | null;
  let dependencia: 'banco' | 'servico-externo' | 'codigo' = 'codigo';
  let codigo: string | undefined;
  if (
    erro instanceof Prisma.PrismaClientKnownRequestError ||
    erro instanceof Prisma.PrismaClientInitializationError ||
    erro instanceof Prisma.PrismaClientUnknownRequestError ||
    erro instanceof Prisma.PrismaClientRustPanicError
  ) {
    dependencia = 'banco';
    codigo = (erro as { code?: string; errorCode?: string }).code ?? (erro as { errorCode?: string }).errorCode;
  } else if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || (e?.name === 'TypeError' && e?.message === 'fetch failed')) {
    dependencia = 'servico-externo';
    codigo = e?.cause?.code ?? e?.name;
  }
  const persistida = leitura ? 'nao-se-aplica' : dependencia === 'banco' ? 'nao' : 'verificar';
  const seguroRepetir = leitura || temChaveIdempotencia ? 'sim' : 'verificar';
  return { dependencia, codigo, persistida, seguroRepetir } as const;
}

function contextoDaRequisicao(req: FastifyRequest) {
  // O login já põe empresaId/usuarioId no logger da requisição: não repetir na linha.
  const ja = (req.log as { bindings?: () => Record<string, unknown> }).bindings?.() ?? {};
  if (ja.empresaId) return {};
  const u = (req as { usuarioValidado?: { id: string; empresaId: string } | null }).usuarioValidado;
  return { empresaId: u?.empresaId, usuarioId: u?.id };
}

/** Rota registrada (`/vendas/:id`), nunca a URL real (que pode ter id de cliente ou token). */
export function rotaDe(req: FastifyRequest): string {
  return req.routeOptions?.url ?? '(sem rota)';
}

/**
 * Liga a linha única por requisição. O Fastify foi configurado com
 * `disableRequestLogging` (as duas linhas "incoming request"/"request completed",
 * que não diziam a rota, a empresa nem o módulo), e esta linha as substitui.
 */
export function registrarLogDeRequisicao(app: FastifyInstance) {
  app.addHook('onResponse', async (req, reply) => {
    const ms = reply.elapsedTime;
    const status = reply.statusCode;
    const rota = rotaDe(req);
    anotarRequisicao(req.method, rota, status, ms);
    const linha = {
      evento: 'requisicao',
      metodo: req.method,
      rota,
      modulo: moduloDaRota(rota),
      status,
      duracaoMs: Math.round(ms),
      ...contextoDaRequisicao(req),
      ...(ms > LENTA_MS ? { lenta: true } : {}),
    };
    if (status >= 500) req.log.warn(linha, 'requisição terminou com falha do servidor');
    else if (ms > LENTA_MS) req.log.warn(linha, 'requisição lenta');
    else req.log.info(linha, 'requisição concluída');
  });
}

// ---------------------------------------------------------------------------
// Serviços externos (fetch → undici): sem tocar nas 44 chamadas espalhadas.
// ---------------------------------------------------------------------------

const inicioExterno = new WeakMap<object, { t: number; host: string; metodo: string; empresaId?: string }>();
let externosLigado = false;

function hostDe(origem: unknown): string {
  try {
    return new URL(String(origem)).host;
  } catch {
    return '(desconhecido)';
  }
}

function anotarExterno(host: string, ms: number, status: number, falha?: { tipo: 'rede' | 'tempo'; motivo: string }) {
  for (const j of [estado.total, estado.atual]) {
    let x = j.externos.get(host);
    if (!x) {
      if (j.externos.size >= 200) continue;
      x = novaExterna();
      j.externos.set(host, x);
    }
    anotar(x, ms, falha ? 599 : status);
    if (falha?.tipo === 'rede') x.falhasRede += 1;
    if (falha?.tipo === 'tempo') x.tempoEsgotado += 1;
    if (falha || status >= 500) x.ultimaFalha = { quando: new Date().toISOString(), motivo: falha?.motivo ?? `HTTP ${status}` };
  }
}

/**
 * Assina os canais de diagnóstico do fetch do Node (undici). Toda chamada para fora
 * conta nas métricas por host; falha de rede, tempo esgotado e 5xx do provedor vão
 * para o log como aviso, com a empresa (quando houver) e a duração.
 * Chamadas para o próprio processo (localhost) ficam de fora.
 */
export function ligarMonitorDeServicosExternos() {
  if (externosLigado) return;
  externosLigado = true;
  dc.subscribe('undici:request:create', (m: unknown) => {
    const { request } = m as { request: { origin?: unknown; method?: string } };
    const host = hostDe(request.origin);
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) return;
    inicioExterno.set(request, { t: performance.now(), host, metodo: request.method ?? 'GET', empresaId: contextoAtual()?.empresaId });
  });
  dc.subscribe('undici:request:headers', (m: unknown) => {
    const { request, response } = m as { request: object; response: { statusCode: number } };
    const i = inicioExterno.get(request);
    if (!i) return;
    inicioExterno.delete(request);
    const ms = performance.now() - i.t;
    anotarExterno(i.host, ms, response.statusCode);
    if (response.statusCode >= 500 || response.statusCode === 429) {
      log.warn({ evento: 'servico_externo_falhou', host: i.host, metodo: i.metodo, status: response.statusCode, duracaoMs: Math.round(ms), empresaId: i.empresaId }, 'serviço externo respondeu com falha');
    }
  });
  dc.subscribe('undici:request:error', (m: unknown) => {
    const { request, error } = m as { request: object; error: { name?: string; code?: string; message?: string } };
    const i = inicioExterno.get(request);
    if (!i) return;
    inicioExterno.delete(request);
    const ms = performance.now() - i.t;
    const tempo = error?.name === 'AbortError' || error?.name === 'TimeoutError' || error?.code === 'UND_ERR_HEADERS_TIMEOUT';
    const motivo = tempo ? 'tempo esgotado' : (error?.code ?? error?.name ?? 'erro de rede');
    anotarExterno(i.host, ms, 0, { tipo: tempo ? 'tempo' : 'rede', motivo });
    log.warn({ evento: 'servico_externo_falhou', host: i.host, metodo: i.metodo, motivo, duracaoMs: Math.round(ms), empresaId: i.empresaId }, 'falha ao chamar serviço externo');
  });
  // Recusa de conexão/DNS acontece antes de existir a requisição: só o host.
  dc.subscribe('undici:client:connectError', (m: unknown) => {
    const { connectParams, error } = m as { connectParams?: { host?: string; hostname?: string; port?: string | number }; error?: { code?: string; name?: string } };
    const host = connectParams?.host ?? connectParams?.hostname ?? '(desconhecido)';
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(String(host))) return;
    const motivo = error?.code ?? error?.name ?? 'falha de conexão';
    anotarExterno(String(host), 0, 0, { tipo: 'rede', motivo });
    log.warn({ evento: 'servico_externo_falhou', host, motivo, empresaId: contextoAtual()?.empresaId }, 'não conectou ao serviço externo');
  });
}

// ---------------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------------

export function anotarSondaDoBanco(ok: boolean, latenciaMs: number | null, conexoes: number | null) {
  estado.banco = { quando: new Date().toISOString(), ok, latenciaMs, conexoes };
}

// ---------------------------------------------------------------------------
// Fotografia e alertas
// ---------------------------------------------------------------------------

function fotografarJanela(j: Janela, limiteRotas = 15) {
  const rotas = [...j.rotas.entries()].map(([rota, e]) => ({ rota, ...resumir(e) }));
  return {
    inicio: new Date(j.inicio).toISOString(),
    geral: resumir(j.geral),
    sobrecargaBanco: j.sobrecarga,
    rotasMaisUsadas: [...rotas].sort((a, b) => b.total - a.total).slice(0, limiteRotas),
    rotasMaisLentas: [...rotas].filter((r) => r.total >= 3).sort((a, b) => (b.p95Ms ?? 0) - (a.p95Ms ?? 0)).slice(0, limiteRotas),
    rotasComFalha: rotas.filter((r) => r.erros5xx > 0).sort((a, b) => b.erros5xx - a.erros5xx).slice(0, limiteRotas),
    servicosExternos: [...j.externos.entries()].map(([host, e]) => ({
      host, ...resumir(e), falhasRede: e.falhasRede, tempoEsgotado: e.tempoEsgotado, ...(e.ultimaFalha ? { ultimaFalha: e.ultimaFalha } : {}),
    })),
  };
}

/** O que a rota de monitoramento devolve (sem dado de cliente: só rotas, hosts, contagens e tempos). */
export function fotografiaDasMetricas() {
  return {
    processo: {
      desde: new Date(estado.desde).toISOString(),
      uptimeS: Math.round(process.uptime()),
      memoriaMb: Math.round(process.memoryUsage().rss / 1048576),
      instancia: process.env.RENDER_INSTANCE_ID || String(process.pid),
      versao: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null,
    },
    banco: estado.banco,
    janelaAtual: fotografarJanela(estado.atual),
    ultimaJanelaFechada: estado.anterior ? fotografarJanela(estado.anterior) : null,
    desdeQueSubiu: fotografarJanela(estado.total, 25),
  };
}

export interface AlertaDeLimiar { chave: string; texto: string }

/**
 * Regras de alerta de uma janela fechada (exportado para os testes). Limiares com
 * mínimo de volume, para 1 erro isolado de madrugada não virar alarme.
 */
export function alertasDaJanela(j: Janela): AlertaDeLimiar[] {
  const alertas: AlertaDeLimiar[] = [];
  const g = j.geral;
  if (g.erros5xx >= 10 && g.erros5xx / Math.max(g.total, 1) >= 0.05) {
    alertas.push({ chave: 'taxa-5xx', texto: `${g.erros5xx} de ${g.total} requisições falharam no servidor (5xx) em 5 minutos.` });
  }
  const p95 = percentil(g, 0.95);
  if (g.total >= 50 && p95 !== null && p95 > 2500) {
    alertas.push({ chave: 'lentidao', texto: `95% das requisições levaram até ${p95} ms nos últimos 5 minutos (${g.total} requisições).` });
  }
  if (j.sobrecarga >= 5) {
    alertas.push({ chave: 'banco-sobrecarga', texto: `${j.sobrecarga} requisições ficaram sem conexão com o banco a tempo (503) em 5 minutos.` });
  }
  for (const [host, x] of j.externos) {
    const falhas = x.erros5xx;
    if (x.total >= 5 && falhas / x.total >= 0.5) {
      alertas.push({ chave: `externo:${host}`, texto: `${host}: ${falhas} de ${x.total} chamadas falharam em 5 minutos (rede ${x.falhasRede}, tempo esgotado ${x.tempoEsgotado}).` });
    }
  }
  return alertas;
}

/** Fecha a janela atual: devolve o resumo (vai para o log) e os alertas. */
export function fecharJanela(agora = Date.now()) {
  const fechada = estado.atual;
  estado.anterior = fechada;
  estado.atual = novaJanela(agora);
  return { resumo: fotografarJanela(fechada, 5), alertas: alertasDaJanela(fechada) };
}
