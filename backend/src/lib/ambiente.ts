/**
 * Ambiente de HOMOLOGAÇÃO (plano nota 10, etapa 1.2): uma cópia do NEXUS com banco
 * próprio, onde cada versão é testada antes de ir para produção.
 *
 * Liga com `NEXUS_AMBIENTE=homologacao`. Nesse ambiente o servidor se protege sozinho:
 *  - nenhuma integração da Central aceita ser salva em PRODUÇÃO (nota fiscal com
 *    validade, cobrança de verdade, cartão de verdade);
 *  - a nota fiscal sai SEMPRE no ambiente de homologação da Focus, mesmo que o
 *    cadastro tenha vindo copiado de produção;
 *  - a cobrança da plataforma (Asaas) fica SEMPRE no sandbox.
 * Assim um teste em homologação nunca emite nota válida nem cobra cliente de verdade.
 */
export function ehHomologacao(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NEXUS_AMBIENTE ?? '').trim().toLowerCase() === 'homologacao';
}

/** Valores de "ambiente" das integrações que significam produção (cada provedor escreve de um jeito). */
const VALORES_PRODUCAO = /^(producao|produção|production|prod)$/i;

export function pedeAmbienteDeProducao(config: Record<string, unknown>): boolean {
  return Object.entries(config).some(([chave, valor]) => /ambiente|environment/i.test(chave) && typeof valor === 'string' && VALORES_PRODUCAO.test(valor.trim()));
}
