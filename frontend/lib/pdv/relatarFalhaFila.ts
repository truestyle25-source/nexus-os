import { getApiBaseUrl, getToken } from '../api';
import type { OperacaoPendente } from './tipos';

/**
 * Fase 9: venda presa na fila do caixa passa a ser conhecida pelo servidor.
 *
 * Antes, a falha ficava só no IndexedDB do navegador do caixa: o dono só sabia
 * se alguém olhasse a tela daquele caixa. Agora o caixa avisa o servidor quando:
 *  - a venda foi recusada de vez (DIVERGENCIA, precisa de revisão);
 *  - a venda continua falhando depois de 5 envios, e de novo a cada 20 (PERSISTENTE).
 *
 * Só vai o mínimo para achar a venda: id local, chave de idempotência, tentativas,
 * idade e a mensagem do erro. Nunca itens, valores, cliente ou token no corpo.
 * Nunca lança exceção e não usa o cliente `api` (um 401 aqui não pode mandar o
 * caixa para a tela de login no meio do atendimento).
 */
export function deveRelatar(operacao: Pick<OperacaoPendente, 'tentativas'>, definitivo: boolean): 'DIVERGENCIA' | 'PERSISTENTE' | null {
  if (definitivo) return 'DIVERGENCIA';
  if (operacao.tentativas === 5 || (operacao.tentativas > 5 && operacao.tentativas % 20 === 0)) return 'PERSISTENTE';
  return null;
}

export function relatarFalhaDaFila(operacao: OperacaoPendente, erro: string, definitivo: boolean, agora = Date.now()): void {
  try {
    const situacao = deveRelatar(operacao, definitivo);
    if (!situacao || typeof window === 'undefined') return;
    const token = getToken();
    const companyId = localStorage.getItem('nexus_companyId');
    void fetch(`${getApiBaseUrl()}/telemetria/pdv-fila`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nexus-app': '1',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(companyId ? { 'x-company-id': companyId } : {}),
      },
      credentials: 'include',
      keepalive: true,
      body: JSON.stringify({
        operacaoId: operacao.id,
        idempotencyKey: operacao.idempotencyKey,
        tipo: operacao.tipo,
        situacao,
        tentativas: operacao.tentativas,
        idadeS: Math.max(0, Math.round((agora - operacao.criadoEm) / 1000)),
        erro: String(erro ?? '').slice(0, 300),
      }),
    }).catch(() => undefined);
  } catch {
    // Relatar nunca pode atrapalhar a venda.
  }
}
