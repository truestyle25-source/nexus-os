/**
 * Fase 9: monitor periódico (banco + métricas + alertas por limiar) e captura de
 * falhas soltas do processo (promessa rejeitada sem tratamento, exceção não capturada).
 */
import { prisma } from './prisma.js';
import { comoSistema } from './tenant-context.js';
import { logDe } from './logger.js';
import { alertarErro } from './alerta-erro.js';
import { anotarSondaDoBanco, fecharJanela, JANELA_MS } from './observabilidade.js';

const log = logDe('monitor');
let temporizador: NodeJS.Timeout | null = null;

/** Sonda o banco: latência de um SELECT 1 e quantas conexões o papel do servidor tem abertas. */
export async function sondarBanco(): Promise<{ ok: boolean; latenciaMs: number | null; conexoes: number | null }> {
  const inicio = Date.now();
  try {
    const linhas = await Promise.race([
      comoSistema('monitor:banco', () => prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE usename = current_user AND datname = current_database()`),
      new Promise<never>((_, rejeitar) => setTimeout(() => rejeitar(new Error('timeout do banco (3 s)')), 3000)),
    ]);
    const r = { ok: true, latenciaMs: Date.now() - inicio, conexoes: Number(linhas[0]?.n ?? 0) };
    anotarSondaDoBanco(r.ok, r.latenciaMs, r.conexoes);
    return r;
  } catch (err) {
    anotarSondaDoBanco(false, null, null);
    log.error({ evento: 'banco_indisponivel', erro: (err as Error)?.message?.slice(0, 200) }, 'monitor: banco não respondeu');
    return { ok: false, latenciaMs: null, conexoes: null };
  }
}

/** Uma volta do monitor: sonda o banco, fecha a janela de 5 min, registra o resumo e avisa o que passou do limite. */
export async function voltaDoMonitor() {
  const banco = await sondarBanco();
  const { resumo, alertas } = fecharJanela();
  log.info({ evento: 'metricas', banco, ...resumo }, 'resumo de 5 minutos');
  for (const a of alertas) {
    log.warn({ evento: 'limiar_ultrapassado', chave: a.chave, texto: a.texto }, 'monitor: limite ultrapassado');
    alertarErro({ origem: 'monitor', onde: a.chave, chaveAntiSpam: a.chave, erro: { nome: 'Limite ultrapassado', mensagem: a.texto } });
  }
}

export function iniciarMonitor() {
  if (temporizador || process.env.OBS_MONITOR === 'false') return;
  temporizador = setInterval(() => void voltaDoMonitor().catch((err) => log.warn({ erro: String(err?.message ?? err) }, 'falha na volta do monitor')), JANELA_MS);
  temporizador.unref();
}

export function pararMonitor() {
  if (temporizador) clearInterval(temporizador);
  temporizador = null;
}

/**
 * Antes desta fase não havia tratador: uma promessa rejeitada sem `.catch` derrubava
 * o processo (padrão do Node 15+) sem linha estruturada nem aviso ao dono, e todos
 * os caixas perdiam o servidor até o Render reiniciar.
 *
 *  - Promessa rejeitada sem tratamento: registra, avisa e o servidor CONTINUA (a
 *    requisição que a criou já respondeu ou vai responder pelo tratador normal).
 *  - Exceção não capturada: registra, avisa e encerra com código 1 (o estado do
 *    processo pode estar quebrado; o Render sobe outro).
 */
export function capturarFalhasDoProcesso(encerrar: (codigo: number) => void = (c) => process.exit(c)) {
  process.on('unhandledRejection', (motivo) => {
    const erro = motivo instanceof Error ? motivo : new Error(String(motivo));
    log.error({ evento: 'promessa_sem_tratamento', err: erro }, 'promessa rejeitada sem tratamento (o servidor continua)');
    alertarErro({ origem: 'processo', onde: 'promessa sem tratamento', erro });
  });
  process.on('uncaughtException', (erro) => {
    log.fatal({ evento: 'excecao_nao_capturada', err: erro }, 'exceção não capturada: o servidor vai reiniciar');
    alertarErro({ origem: 'processo', onde: 'exceção não capturada', erro });
    // Dá tempo do log e do aviso saírem antes de encerrar.
    setTimeout(() => encerrar(1), 1500);
  });
}
