/**
 * Configurações nível ERP — catálogo único dos parâmetros da empresa.
 *
 * Cada parâmetro diz: em que aba aparece, o tipo, o padrão (que é exatamente o
 * comportamento que o sistema tinha antes de existir o parâmetro), os limites,
 * se pode ter valor próprio por filial e ONDE o servidor aplica a regra.
 * Só entra aqui o que o servidor realmente aplica: a tela nunca mostra uma
 * chave que não muda nada.
 *
 * Arquivo puro (sem Prisma), para ser testado com node:test.
 */

export const GRUPOS_PARAMETRO = ['SEGURANCA', 'PDV', 'ESTOQUE', 'FINANCEIRO', 'RH', 'IA'] as const;
export type GrupoParametro = (typeof GRUPOS_PARAMETRO)[number];

type Base = {
  chave: string;
  grupo: GrupoParametro;
  rotulo: string;
  ajuda: string;
  /** Onde o servidor aplica (aparece na tela, para ninguém achar que é enfeite). */
  ondeVale: string;
  /** true = cada filial pode ter valor próprio; false = só da empresa. */
  porFilial: boolean;
};
export type DefNumero = Base & { tipo: 'numero'; padrao: number; min: number; max: number; unidade?: string; inteiro?: boolean };
export type DefBooleano = Base & { tipo: 'booleano'; padrao: boolean };
/** Faixa de horário "HH:MM-HH:MM"; vazio = sem restrição. */
export type DefHorario = Base & { tipo: 'horario'; padrao: string };
export type DefParametro = DefNumero | DefBooleano | DefHorario;
export type ValorParametro = number | boolean | string;

export const PARAMETROS: DefParametro[] = [
  // ------------------------------ Segurança ------------------------------
  {
    chave: 'seguranca.senhaTamanhoMinimo', grupo: 'SEGURANCA', tipo: 'numero', padrao: 8, min: 8, max: 32, inteiro: true, unidade: 'caracteres',
    rotulo: 'Tamanho mínimo da senha', ajuda: 'Vale ao criar usuário, trocar e redefinir a senha.',
    ondeVale: 'Servidor: criar usuário, trocar senha e redefinir senha.', porFilial: false,
  },
  {
    chave: 'seguranca.senhaValidadeDias', grupo: 'SEGURANCA', tipo: 'numero', padrao: 0, min: 0, max: 365, inteiro: true, unidade: 'dias',
    rotulo: 'Trocar a senha a cada', ajuda: '0 = a senha não vence. Vencida, a pessoa entra mas só consegue trocar a senha.',
    ondeVale: 'Servidor: toda requisição confere a data da última troca.', porFilial: false,
  },
  {
    chave: 'seguranca.sessaoHoras', grupo: 'SEGURANCA', tipo: 'numero', padrao: 8, min: 1, max: 24, inteiro: true, unidade: 'horas',
    rotulo: 'Tempo da sessão', ajuda: 'Depois disso a pessoa precisa entrar de novo.',
    ondeVale: 'Servidor: validade do login emitido.', porFilial: false,
  },
  {
    chave: 'seguranca.horarioAcessoEquipe', grupo: 'SEGURANCA', tipo: 'horario', padrao: '',
    rotulo: 'Horário de acesso da equipe', ajuda: 'Operadores e supervisores só entram neste horário (ex.: 06:00-23:00). Vazio = qualquer hora. Gestores não têm restrição.',
    ondeVale: 'Servidor: login e toda requisição de operador/supervisor.', porFilial: false,
  },

  // --------------------------------- PDV ---------------------------------
  {
    chave: 'pdv.descontoMaxOperadorPct', grupo: 'PDV', tipo: 'numero', padrao: 10, min: 0, max: 100, unidade: '%',
    rotulo: 'Desconto máximo do operador', ajuda: 'Acima disso o PDV pede a autorização de um supervisor.',
    ondeVale: 'Servidor: registro da venda (alçada de desconto).', porFilial: true,
  },
  {
    chave: 'pdv.descontoMaxSupervisorPct', grupo: 'PDV', tipo: 'numero', padrao: 30, min: 0, max: 100, unidade: '%',
    rotulo: 'Desconto máximo do supervisor', ajuda: 'Acima disso só o gerente autoriza.',
    ondeVale: 'Servidor: registro da venda (alçada de desconto).', porFilial: true,
  },
  {
    chave: 'pdv.motivoCancelamentoMinimo', grupo: 'PDV', tipo: 'numero', padrao: 10, min: 3, max: 200, inteiro: true, unidade: 'caracteres',
    rotulo: 'Motivo do cancelamento com pelo menos', ajuda: 'Tamanho mínimo do motivo ao cancelar uma venda.',
    ondeVale: 'Servidor: cancelamento de venda.', porFilial: true,
  },
  {
    chave: 'pdv.fechamentoCego', grupo: 'PDV', tipo: 'booleano', padrao: false,
    rotulo: 'Fechamento cego do caixa', ajuda: 'O operador conta a gaveta sem ver o valor esperado; o supervisor vê a diferença depois.',
    ondeVale: 'Servidor: resumo do caixa aberto (esconde o esperado de quem não é supervisor).', porFilial: true,
  },

  // ------------------------------- Estoque -------------------------------
  {
    chave: 'estoque.motivoAjusteObrigatorio', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Motivo obrigatório em ajuste e saída manual', ajuda: 'A movimentação manual sem motivo é recusada.',
    ondeVale: 'Servidor: entrada, saída e ajuste manual de estoque.', porFilial: true,
  },
  {
    chave: 'estoque.divergenciaMaximaInventarioPct', grupo: 'ESTOQUE', tipo: 'numero', padrao: 0, min: 0, max: 100, unidade: '%',
    rotulo: 'Divergência máxima do inventário', ajuda: '0 = sem limite. Acima disso, só quem administra o estoque conclui a contagem.',
    ondeVale: 'Servidor: concluir folha de inventário.', porFilial: true,
  },
  {
    chave: 'estoque.reposicaoInteligente', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Reposição inteligente', ajuda: 'Avisa em Compras o que acaba antes de o fornecedor entregar e usa uma conta só em Compras, Moda e NEXUS AI: desconta devoluções e o que já foi pedido, e conta os ingredientes no lugar do lanche.',
    ondeVale: 'Compras (aviso e sugestão), Moda (reposição) e NEXUS AI.', porFilial: false,
  },
  {
    chave: 'estoque.notaLigadaAoPedido', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Nota ligada ao pedido e preço novo', ajuda: 'Na entrada por XML, mostra o pedido já enviado ao fornecedor, compara com a nota e dá baixa nele. Quando o custo sobe, sugere o preço que mantém a margem. Nenhum preço muda sem você aceitar.',
    ondeVale: 'Compras › Entrada por XML.', porFilial: false,
  },
  {
    chave: 'estoque.entradaPorFoto', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Entrada de nota por foto', ajuda: 'A IA lê a foto da nota (DANFE) e preenche a entrada para você conferir. O que ficou em dúvida trava até alguém confirmar. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.',
    ondeVale: 'Compras › Entrada por foto.', porFilial: false,
  },
  {
    chave: 'estoque.custoComFrete', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Frete da compra no custo', ajuda: 'Soma o frete da nota, ou o digitado na compra, ao custo dos produtos. Vale para as próximas entradas. Confirme com o contador da sua empresa.',
    ondeVale: 'Servidor: recebimento de compras.', porFilial: false,
  },
  {
    chave: 'estoque.freteDivididoPorQuantidade', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'Dividir o frete pela quantidade', ajuda: 'Desligado, o frete é dividido pelo valor de cada produto. Ligado, cada unidade do estoque leva a mesma parte. Só muda algo com o frete no custo.',
    ondeVale: 'Servidor: recebimento de compras.', porFilial: false,
  },
  {
    chave: 'estoque.custoComIpi', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'IPI da nota no custo', ajuda: 'Soma o IPI de cada produto, lido do XML da nota, ao custo dele. Vale para as próximas entradas. Confirme com o contador da sua empresa.',
    ondeVale: 'Servidor: recebimento de compras com o XML da nota.', porFilial: false,
  },
  {
    chave: 'estoque.custoComSt', grupo: 'ESTOQUE', tipo: 'booleano', padrao: false,
    rotulo: 'ST da nota no custo', ajuda: 'Soma o ICMS por substituição tributária de cada produto, lido do XML da nota, ao custo dele. Vale para as próximas entradas. Confirme com o contador da sua empresa.',
    ondeVale: 'Servidor: recebimento de compras com o XML da nota.', porFilial: false,
  },
  {
    chave: 'mercado.rebaixaValidadeDias', grupo: 'ESTOQUE', tipo: 'numero', padrao: 0, min: 0, max: 60, inteiro: true, unidade: 'dias',
    rotulo: 'Rebaixa automática: lotes vencendo em até', ajuda: '0 = desligado. O lote perto de vencer ganha uma oferta na filial dele até a validade.',
    ondeVale: 'Servidor: rotina de rebaixa por validade (cria a promoção do lote).', porFilial: false,
  },
  {
    chave: 'mercado.rebaixaValidadePercentual', grupo: 'ESTOQUE', tipo: 'numero', padrao: 0, min: 0, max: 90, unidade: '%',
    rotulo: 'Rebaixa automática: desconto', ajuda: '0 = desligado. Percentual aplicado ao preço do lote perto de vencer.',
    ondeVale: 'Servidor: rotina de rebaixa por validade (cria a promoção do lote).', porFilial: false,
  },

  // ------------------------------ Financeiro -----------------------------
  {
    chave: 'financeiro.centroCustoObrigatorio', grupo: 'FINANCEIRO', tipo: 'booleano', padrao: false,
    rotulo: 'Centro de custo obrigatório em despesas', ajuda: 'Despesa sem centro de custo é recusada.',
    ondeVale: 'Servidor: novo lançamento financeiro.', porFilial: false,
  },
  {
    chave: 'financeiro.limiteDespesaSemAprovacao', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 0, min: 0, max: 10_000_000, unidade: 'R$',
    rotulo: 'Despesa acima deste valor precisa de quem administra o financeiro', ajuda: '0 = sem limite.',
    ondeVale: 'Servidor: novo lançamento financeiro.', porFilial: false,
  },
  {
    chave: 'financeiro.vencimentoPadraoDias', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 0, min: 0, max: 120, inteiro: true, unidade: 'dias',
    rotulo: 'Vencimento padrão', ajuda: 'Conta em aberto lançada sem vencimento vence esta quantidade de dias depois. 0 = fica sem vencimento, como hoje.',
    ondeVale: 'Servidor: novo lançamento financeiro.', porFilial: false,
  },
  {
    chave: 'crediario.jurosMensalPct', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 0, min: 0, max: 15, unidade: '% ao mês',
    rotulo: 'Crediário: juros do parcelamento', ajuda: '0 = parcelas sem juros. Com juros, as parcelas seguem a tabela Price.',
    ondeVale: 'Servidor: venda no crediário (valor das parcelas).', porFilial: false,
  },
  {
    chave: 'crediario.maxParcelas', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 6, min: 1, max: 24, inteiro: true, unidade: 'parcelas',
    rotulo: 'Crediário: número máximo de parcelas', ajuda: 'A venda com mais parcelas é recusada.',
    ondeVale: 'Servidor: venda no crediário.', porFilial: false,
  },
  {
    chave: 'crediario.primeiroVencimentoDias', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 30, min: 1, max: 90, inteiro: true, unidade: 'dias',
    rotulo: 'Crediário: primeira parcela vence em', ajuda: 'As seguintes vencem de mês em mês.',
    ondeVale: 'Servidor: venda no crediário.', porFilial: false,
  },
  {
    chave: 'crediario.multaAtrasoPct', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 2, min: 0, max: 2, unidade: '%',
    rotulo: 'Crediário: multa por atraso', ajuda: 'O Código de Defesa do Consumidor limita a multa a 2%.',
    ondeVale: 'Servidor: recebimento de parcela vencida.', porFilial: false,
  },
  {
    chave: 'crediario.jurosMoraMensalPct', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 1, min: 0, max: 1, unidade: '% ao mês',
    rotulo: 'Crediário: juros de mora', ajuda: 'Cobrados por dia de atraso (pro rata).',
    ondeVale: 'Servidor: recebimento de parcela vencida.', porFilial: false,
  },
  {
    chave: 'crediario.diasAtrasoBloqueio', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 15, min: 1, max: 180, inteiro: true, unidade: 'dias',
    rotulo: 'Crediário: bloquear novas compras com parcela atrasada há mais de', ajuda: 'O cliente volta a comprar quando paga o atraso.',
    ondeVale: 'Servidor: venda no crediário.', porFilial: false,
  },
  {
    chave: 'crediario.limitePctRenda', grupo: 'FINANCEIRO', tipo: 'numero', padrao: 30, min: 0, max: 100, unidade: '% da renda',
    rotulo: 'Crediário: limite sugerido na análise', ajuda: 'Percentual da renda informada pelo cliente. A análise usa só dados financeiros (renda, compras e pagamentos).',
    ondeVale: 'Servidor: análise de crédito (sugestão; quem aprova é o gestor).', porFilial: false,
  },
  {
    chave: 'condicional.prazoMaximoDias', grupo: 'ESTOQUE', tipo: 'numero', padrao: 7, min: 1, max: 30, inteiro: true, unidade: 'dias',
    rotulo: 'Venda condicional: prazo máximo para devolver', ajuda: 'O cliente leva as peças para provar e devolve ou compra até o prazo.',
    ondeVale: 'Servidor: abrir condicional.', porFilial: true,
  },

  // ---------------------------------- RH ---------------------------------
  {
    chave: 'rh.suspensaoMaximaDias', grupo: 'RH', tipo: 'numero', padrao: 30, min: 1, max: 30, inteiro: true, unidade: 'dias',
    rotulo: 'Suspensão máxima', ajuda: 'A CLT (art. 474) não deixa passar de 30 dias.',
    ondeVale: 'Servidor: registrar suspensão.', porFilial: false,
  },
  {
    chave: 'rh.faltaAutomatica', grupo: 'RH', tipo: 'booleano', padrao: false,
    rotulo: 'Marcar falta automática', ajuda: 'Desligado: o RH lança as faltas. Ligado: todo dia o NEXUS marca falta de quem tinha de trabalhar (escala, jornada; nunca férias, folga, suspensão ou afastamento) e não tem batida nenhuma, olhando no máximo 7 dias para trás. Só vale para quem bate ponto no NEXUS ou no relógio integrado.',
    ondeVale: 'Servidor: fechamento diário do expediente (3h).', porFilial: false,
  },
  {
    chave: 'rh.advertenciaMotivoMinimo', grupo: 'RH', tipo: 'numero', padrao: 0, min: 0, max: 500, inteiro: true, unidade: 'caracteres',
    rotulo: 'Motivo da advertência com pelo menos', ajuda: '0 = sem mínimo.',
    ondeVale: 'Servidor: registrar advertência.', porFilial: false,
  },

  // ---------------------------------- IA ---------------------------------
  {
    chave: 'ia.limitePerguntasMes', grupo: 'IA', tipo: 'numero', padrao: 0, min: 0, max: 100_000, inteiro: true, unidade: 'por mês',
    rotulo: 'Limite de perguntas à IA no mês', ajuda: '0 = usa o limite do seu plano. Nunca passa do limite do plano.',
    ondeVale: 'Servidor: cada pergunta à NEXUS AI.', porFilial: false,
  },
  {
    chave: 'ia.resumoCurtoWhatsapp', grupo: 'IA', tipo: 'booleano', padrao: false,
    rotulo: 'Resumo curto do dia no WhatsApp', ajuda: 'O resumo diário por WhatsApp fica curto: vendas, até 5 produtos acabando e contas que vencem hoje e amanhã. Precisa do modelo aprovado na Meta. Se não chegar, você recebe um e-mail.',
    ondeVale: 'Relatórios › Painel do dono › Receber o resumo.', porFilial: false,
  },
  {
    chave: 'ia.cardapioPorFoto', grupo: 'IA', tipo: 'booleano', padrao: false,
    rotulo: 'Cardápio por foto', ajuda: 'Para quem trabalha com alimentação: a IA lê a foto ou o PDF do cardápio e monta a lista de itens com preço, para você conferir antes de cadastrar. Nada é gravado sem conferência. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.',
    ondeVale: 'Produtos, e o botão + da conversa da IA.', porFilial: false,
  },
  {
    chave: 'ia.receitaPorFoto', grupo: 'IA', tipo: 'booleano', padrao: false,
    rotulo: 'Receita por foto', ajuda: 'A IA lê a foto ou o PDF da receita e preenche a ficha técnica do produto, para você ligar cada ingrediente ao estoque e dizer quanto a receita rende. Nada é gravado sem conferência. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.',
    ondeVale: 'Mesas › Cardápio e custo, aba Ficha técnica do produto, e o botão + da conversa da IA.', porFilial: false,
  },
];

export const PARAMETRO_POR_CHAVE: ReadonlyMap<string, DefParametro> = new Map(PARAMETROS.map((p) => [p.chave, p]));

export function padroes(): Record<string, ValorParametro> {
  return Object.fromEntries(PARAMETROS.map((p) => [p.chave, p.padrao]));
}

const HORARIO = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

/** Valida e normaliza um valor. Devolve { ok:false, erro } com texto para a pessoa. */
export function validarValor(def: DefParametro, bruto: unknown): { ok: true; valor: ValorParametro } | { ok: false; erro: string } {
  if (def.tipo === 'booleano') {
    if (typeof bruto !== 'boolean') return { ok: false, erro: `${def.rotulo}: escolha sim ou não.` };
    return { ok: true, valor: bruto };
  }
  if (def.tipo === 'horario') {
    const s = typeof bruto === 'string' ? bruto.replace(/\s/g, '') : '';
    if (s === '') return { ok: true, valor: '' };
    if (!HORARIO.test(s)) return { ok: false, erro: `${def.rotulo}: use o formato 06:00-23:00.` };
    const [a, b] = s.split('-');
    if (a === b) return { ok: false, erro: `${def.rotulo}: início e fim iguais.` };
    return { ok: true, valor: s };
  }
  const n = typeof bruto === 'number' ? bruto : typeof bruto === 'string' && bruto.trim() !== '' ? Number(bruto.replace(',', '.')) : NaN;
  if (!Number.isFinite(n)) return { ok: false, erro: `${def.rotulo}: digite um número.` };
  if (def.inteiro && !Number.isInteger(n)) return { ok: false, erro: `${def.rotulo}: use um número inteiro.` };
  if (n < def.min || n > def.max) return { ok: false, erro: `${def.rotulo}: use um valor de ${def.min} a ${def.max}.` };
  return { ok: true, valor: n };
}

/** Minutos desde 00:00 de "HH:MM". */
const minutos = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A hora local (HH:MM) está dentro da faixa? Faixa vazia = sempre. Aceita virar a meia-noite (22:00-06:00). */
export function dentroDoHorario(faixa: string, horaLocal: string): boolean {
  if (!faixa) return true;
  const [ini, fim] = faixa.split('-').map(minutos);
  const h = minutos(horaLocal);
  return ini < fim ? h >= ini && h < fim : h >= ini || h < fim;
}

/** Hora local "HH:MM" num fuso IANA. */
export function horaNoFuso(fuso: string, agora = new Date()): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(agora);
  } catch {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(agora);
  }
}

/**
 * Resolve o valor efetivo: filial > empresa > padrão do catálogo.
 * `linhas` vem do banco ({ filialId, chave, valor }); valor inválido é ignorado
 * (cai no nível de cima), para um dado antigo nunca derrubar uma venda.
 */
export function resolverValores(
  linhas: Array<{ filialId: string; chave: string; valor: unknown }>,
  filialId?: string | null,
): Record<string, { valor: ValorParametro; origem: 'padrao' | 'empresa' | 'filial' }> {
  const out: Record<string, { valor: ValorParametro; origem: 'padrao' | 'empresa' | 'filial' }> = {};
  for (const def of PARAMETROS) {
    out[def.chave] = { valor: def.padrao, origem: 'padrao' };
    const daEmpresa = linhas.find((l) => l.chave === def.chave && l.filialId === '');
    if (daEmpresa) {
      const v = validarValor(def, daEmpresa.valor);
      if (v.ok) out[def.chave] = { valor: v.valor, origem: 'empresa' };
    }
    if (filialId && def.porFilial) {
      const daFilial = linhas.find((l) => l.chave === def.chave && l.filialId === filialId);
      if (daFilial) {
        const v = validarValor(def, daFilial.valor);
        if (v.ok) out[def.chave] = { valor: v.valor, origem: 'filial' };
      }
    }
  }
  return out;
}

/**
 * Modelos prontos por ramo (aplicados pelo botão "Usar modelo do ramo").
 * Só mudam o que faz sentido para o ramo; o resto fica no padrão.
 */
export const MODELOS_POR_RAMO: Record<string, { nome: string; descricao: string; valores: Record<string, ValorParametro> }> = {
  MERCADO: {
    nome: 'Mercado', descricao: 'Caixa rápido, desconto curto no caixa e inventário com limite de divergência.',
    valores: { 'pdv.descontoMaxOperadorPct': 5, 'pdv.descontoMaxSupervisorPct': 20, 'estoque.motivoAjusteObrigatorio': true, 'estoque.divergenciaMaximaInventarioPct': 5, 'seguranca.sessaoHoras': 12 },
  },
  ROUPAS: {
    nome: 'Loja de roupas', descricao: 'Vendedor negocia mais, ajustes de estoque sempre com motivo.',
    valores: { 'pdv.descontoMaxOperadorPct': 10, 'pdv.descontoMaxSupervisorPct': 30, 'estoque.motivoAjusteObrigatorio': true, 'estoque.divergenciaMaximaInventarioPct': 2 },
  },
  ALIMENTACAO: {
    nome: 'Alimentação', descricao: 'Turnos longos e sem desconto livre no caixa.',
    valores: { 'pdv.descontoMaxOperadorPct': 0, 'pdv.descontoMaxSupervisorPct': 15, 'seguranca.sessaoHoras': 14, 'estoque.motivoAjusteObrigatorio': true },
  },
};

/**
 * Divergência de uma contagem, em %: soma das diferenças (para mais e para
 * menos) sobre a soma do saldo do sistema. Sistema zerado com diferença = 100%.
 */
export function divergenciaPct(itens: Array<{ sistema: number; contada: number | null }>): number {
  let base = 0;
  let dif = 0;
  for (const i of itens) {
    if (i.contada === null) continue;
    base += Math.abs(i.sistema);
    dif += Math.abs(i.contada - i.sistema);
  }
  if (dif === 0) return 0;
  if (base === 0) return 100;
  return Math.round((dif / base) * 10000) / 100;
}

/** Arquivo de exportação: versão + valores da empresa e de cada filial (por nome, para importar em outra conta). */
export const VERSAO_EXPORTACAO = 1;
