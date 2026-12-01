/**
 * PIX e cartão do PDV.
 *
 * Fase 4 · plano 1: o PIX deixou de ser uma chave global desligada. Agora ele é ligado POR
 * EMPRESA, quando ela conecta o Asaas ou o Mercado Pago na Central de Integrações
 * (`pix-dinamico.ts`). A conferência do pagamento continua obrigatória e acontece no provedor.
 */
import { mensagemPixSemProvedor, pixDisponivel, verificarPixParaVenda } from './pix-dinamico.js';

/** Cartão: ligado por empresa no plano 2 (maquininha Mercado Pago Point). */
export { cartaoDisponivel, mensagemCartaoSemProvedor, verificarCartaoParaVenda } from './pagamento-cartao.js';

export const mensagemPixProviderIndisponivel = mensagemPixSemProvedor;
export { pixDisponivel };

/**
 * Confere NO PROVEDOR que o PIX `txid` foi pago, com o valor informado.
 * O servidor nunca confia no "PIX pago" que vem da tela.
 */
export async function verificarPagamentoPix(input: { txid: string; valor: number; empresaId: string }): Promise<void> {
  await verificarPixParaVenda(input);
}
