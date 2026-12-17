/**
 * Fase 4 · plano 6 — as regras SE/ENTÃO rodam sozinhas.
 *
 * Antes, as regras da aba Alertas só rodavam quando alguém clicava em "executar"
 * (POST /automacao/executar). Agora, a cada AUTOMACOES_INTERVALO_MIN (padrão 15 min), as
 * regras ATIVAS de cada empresa rodam com a mesma deduplicação de sempre, então o mesmo
 * fato nunca vira dois alertas. Com várias instâncias, só uma roda cada ciclo (trava no
 * banco, `reivindicarExecucaoPorIntervalo`). O estoque baixo deixado por uma venda, um
 * ajuste ou uma transferência vira alerta no ciclo seguinte, sem nada rodar dentro da venda.
 * AUTOMACOES_AGENDADAS=false desliga.
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema, comTenant } from '../../lib/tenant-context.js';
import { concluirExecucao, reivindicarExecucaoPorIntervalo } from '../../lib/tarefa-agendada.js';
import { logDe } from '../../lib/logger.js';
import { executarRegrasCadastradas } from './automacoes.service.js';
import { enviarResumosDeAlertas } from './alertas-email.js';
import { falhaIgnorada } from '../../lib/logger.js';

const log = logDe('automacoes');
const TAREFA = 'automacoes-regras';
let timer: NodeJS.Timeout | null = null;
let rodando = false;

export function intervaloDasAutomacoesMs(): number {
  const min = Number(process.env.AUTOMACOES_INTERVALO_MIN || 15);
  return Math.max(1, Number.isFinite(min) ? min : 15) * 60_000;
}

/** Roda as regras ativas de todas as empresas que têm alguma. Uma empresa com erro não para as outras. */
export async function rodarAutomacoesDeTodasAsEmpresas(): Promise<{ empresas: number; alertas: number; falhas: number }> {
  const linhas = await comoSistema('automacoes:empresas', () =>
    prisma.regraAutomacao.findMany({ where: { ativa: true }, distinct: ['empresaId'], select: { empresaId: true } }),
  );
  let alertas = 0;
  let falhas = 0;
  for (const { empresaId } of linhas) {
    try {
      const r = await comTenant(empresaId, () => executarRegrasCadastradas(empresaId));
      alertas += r.alertas.length;
    } catch (err) {
      falhas += 1;
      log.warn({ empresaId, err: err instanceof Error ? err.message : 'erro' }, 'regras de automação falharam para a empresa');
    }
  }
  return { empresas: linhas.length, alertas, falhas };
}

/** Um ciclo: só roda se esta instância ganhar a trava do intervalo. */
export async function cicloAutomacoes(agora = new Date()): Promise<{ executou: boolean; empresas?: number; alertas?: number }> {
  if (!(await reivindicarExecucaoPorIntervalo(TAREFA, intervaloDasAutomacoesMs(), 10 * 60_000, agora))) return { executou: false };
  try {
    const r = await rodarAutomacoesDeTodasAsEmpresas();
    // Fase 4 · 6 — depois das regras, o resumo por e-mail para quem pediu (no máximo um por ciclo).
    const emails = await enviarResumosDeAlertas(agora).catch((err) => {
      log.warn({ err: err instanceof Error ? err.message : 'erro' }, 'resumos de alertas por e-mail falharam');
      return { enviados: 0, falhas: 1 };
    });
    if (emails.enviados || emails.falhas) log.info({ ...emails, evento: 'alertas_email_ciclo' }, 'resumos de alertas por e-mail');
    await concluirExecucao(TAREFA, { sucesso: true });
    if (r.alertas || r.falhas) log.info({ ...r, evento: 'automacoes_ciclo' }, 'regras de automação executadas');
    return { executou: true, empresas: r.empresas, alertas: r.alertas };
  } catch (err) {
    await concluirExecucao(TAREFA, { sucesso: false, erro: err instanceof Error ? err.message : String(err) }).catch(falhaIgnorada('ia/automacoes-agendador'));
    throw err;
  }
}

export function iniciarAgendadorDeAutomacoes(): void {
  if (process.env.AUTOMACOES_AGENDADAS === 'false' || timer) return;
  const tique = async () => {
    if (rodando) return;
    rodando = true;
    try {
      await cicloAutomacoes();
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : 'erro' }, 'ciclo das automações falhou');
    } finally {
      rodando = false;
    }
  };
  // Confere a cada minuto; a trava decide se já passou o intervalo desde o último ciclo.
  timer = setInterval(() => void tique(), 60_000);
  timer.unref?.();
  setTimeout(() => void tique(), 30_000).unref?.();
}

export function pararAgendadorDeAutomacoes(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
