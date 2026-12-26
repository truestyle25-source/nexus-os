/**
 * Plano por ramo, etapa B (SaaS) — planos, módulos por plano e bloqueio gradual.
 *
 * Tudo aqui é função pura (sem banco), para ser testado sem servidor.
 *
 * PREÇOS: valores iniciais sugeridos; o dono da plataforma troca pelo ambiente
 * (PLANO_ESSENCIAL_PRECO, PLANO_COMPLETO_PRECO, PLANO_REDE_PRECO) sem mexer no código.
 */

export const RAMOS = ['MERCADO', 'ROUPAS', 'ALIMENTACAO', 'OUTRO'] as const;
export type Ramo = (typeof RAMOS)[number];
export const NOME_RAMO: Record<Ramo, string> = {
  MERCADO: 'Mercado, mercearia ou padaria',
  ROUPAS: 'Loja de roupas ou calçados',
  ALIMENTACAO: 'Restaurante, lanchonete ou delivery',
  OUTRO: 'Outro tipo de loja (varejo)',
};

export const PLANOS = ['ESSENCIAL', 'COMPLETO', 'REDE'] as const;
export type Plano = (typeof PLANOS)[number];

/**
 * Módulos = os endereços do menu (sem a barra). Dashboard, Assinatura, Plataforma e
 * Configurações ficam sempre visíveis e não entram nesta lista.
 */
const MODULOS_ESSENCIAL = [
  'pdv', 'vendas', 'produtos', 'estoque', 'gondola', 'validade', 'varejo', 'moda', 'compras', 'fornecedores', 'clientes',
  'financeiro', 'fluxo', 'dre', 'fiscal', 'relatorios', 'importacao', 'alertas',
] as const;
const MODULOS_COMPLETO = [
  ...MODULOS_ESSENCIAL, 'mesas', 'cozinha', 'ia', 'metas', 'indicadores', 'central-integracoes', 'rh', 'ponto', 'radar-organizacional', 'clube',
] as const;

export interface DefinicaoPlano {
  id: Plano;
  nome: string;
  resumo: string;
  precoPadrao: number;
  limiteFiliais: number | null;
  limiteUsuarios: number | null;
  modulos: readonly string[];
  destaques: string[];
}

export const CATALOGO_PLANOS: Record<Plano, DefinicaoPlano> = {
  ESSENCIAL: {
    id: 'ESSENCIAL', nome: 'Essencial', resumo: 'Uma loja: caixa, estoque, compras e financeiro. Notas fiscais em desenvolvimento.',
    precoPadrao: 149.9, limiteFiliais: 3, limiteUsuarios: 5, modulos: MODULOS_ESSENCIAL,
    destaques: ['PDV que vende sem internet', 'NFC-e e NF-e: em desenvolvimento', 'Estoque e compras (com XML do fornecedor)', 'Financeiro e DRE'],
  },
  COMPLETO: {
    id: 'COMPLETO', nome: 'Completo', resumo: 'Tudo do Essencial + Clube de fidelidade, IA, metas, RH e integrações.',
    precoPadrao: 249.9, limiteFiliais: 5, limiteUsuarios: 15, modulos: MODULOS_COMPLETO,
    destaques: ['NEXUS CLUB com loja e entrega', 'IA NEXUS', 'Metas, RH e ponto', 'Nuvemshop, Shopify e WooCommerce'],
  },
  REDE: {
    id: 'REDE', nome: 'Rede', resumo: 'Tudo do Completo para redes com várias lojas.',
    precoPadrao: 449.9, limiteFiliais: null, limiteUsuarios: null, modulos: MODULOS_COMPLETO,
    destaques: ['Loja a mais com desconto por faixa', 'Usuários sem limite', 'Transferência entre filiais', 'Relatórios consolidados', 'Atendimento prioritário'],
  },
};

export function precoDoPlano(plano: Plano, env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(String(env[`PLANO_${plano}_PRECO`] ?? '').replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : CATALOGO_PLANOS[plano].precoPadrao;
}

export function catalogoPublico(env: NodeJS.ProcessEnv = process.env) {
  return PLANOS.map((p) => ({ ...CATALOGO_PLANOS[p], preco: precoDoPlano(p, env) }));
}

export function ehPlano(v: unknown): v is Plano {
  return typeof v === 'string' && (PLANOS as readonly string[]).includes(v);
}
export function ehRamo(v: unknown): v is Ramo {
  return typeof v === 'string' && (RAMOS as readonly string[]).includes(v);
}

/**
 * Telas próprias de um ramo: só aparecem para empresas desse ramo (ou sem ramo escolhido).
 * 10/12/2026 (decisão do dono): cada ramo leva só o que é dele; outro ramo = complemento pago.
 *  - Varejo (MERCADO e OUTRO): Gôndola inteira (validade e lote, sugestão de compra, etiquetas, balança).
 *  - Alimentação: mesas, comandas e cozinha; da Gôndola, a balança (comida por quilo) e, desde
 *    23/12/2026 (decisão do dono), validade e lote e o painel de perdas.
 *  - Moda (ROUPAS): grade, troca com vale-troca e comissão por vendedor.
 * `varejo` e `validade` não são telas do menu: são partes da Gôndola. `varejo` = o que só o
 * varejo usa; `validade` = validade, lote e perdas (varejo e alimentação).
 */
export const MODULOS_DO_RAMO: Record<string, Ramo[]> = {
  gondola: ['MERCADO', 'ALIMENTACAO', 'OUTRO'],
  validade: ['MERCADO', 'ALIMENTACAO', 'OUTRO'],
  varejo: ['MERCADO', 'OUTRO'],
  mesas: ['ALIMENTACAO'],
  cozinha: ['ALIMENTACAO'],
  moda: ['ROUPAS'],
};

/** Extras contratados que mudam os módulos: ramos a mais e adicionais (no Essencial). */
export interface ExtrasPlano {
  ramosExtras?: string[] | null;
  adicionais?: string[] | null;
}
/** Telas que cada adicional libera no Essencial (Completo e Rede já incluem). */
const MODULOS_ADICIONAL: Record<string, string[]> = { ia: ['ia'], clube: ['clube'], canais: ['central-integracoes'] };

/**
 * Módulos visíveis. Empresa sem plano e sem ramo (as que já existiam) vê tudo: nenhuma
 * empresa antiga perde tela por causa desta mudança. `null` = sem restrição.
 * Mesas e cozinha entram no Essencial para quem é do ramo alimentação (é o básico dele).
 * Complemento de outro ramo (comprado à parte) libera as telas daquele ramo também.
 */
export function modulosDoPlano(plano: string | null | undefined, ramo?: string | null, extras: ExtrasPlano = {}): string[] | null {
  if (!ehPlano(plano) && !ehRamo(ramo)) return null;
  const ramos = [ramo, ...(extras.ramosExtras ?? [])].filter(ehRamo);
  const alimentacao = ramos.includes('ALIMENTACAO');
  const base = ehPlano(plano)
    ? [
        ...CATALOGO_PLANOS[plano].modulos,
        ...(alimentacao ? ['mesas', 'cozinha'] : []),
        ...(plano === 'ESSENCIAL' ? (extras.adicionais ?? []).flatMap((a) => MODULOS_ADICIONAL[a] ?? []) : []),
      ]
    : [...MODULOS_COMPLETO];
  return [...new Set(base)].filter((m) => !MODULOS_DO_RAMO[m] || ramos.length === 0 || MODULOS_DO_RAMO[m].some((r) => ramos.includes(r)));
}

/**
 * D7 (SIM-C) — o servidor aplica os módulos do plano, não só o menu. Cada rota de API de um
 * módulo que pode ficar fora do plano (ou do ramo) é ligada ao endereço do menu. Rotas que não
 * estão aqui não dependem do plano.
 *
 * Central de Integrações: Focus NFe, Mercado Pago, Asaas e e-mail ficam abertos em todos os
 * planos (o Essencial promete NFC-e e PIX). Fora do plano ficam só os canais do Completo:
 * marketplaces, WooCommerce, WhatsApp e Google Maps (entrega por km do Clube).
 */
const ROTAS_DO_MODULO: Array<[RegExp, string, string[]?]> = [
  [/^\/(comandas|cozinha|cardapio|garcom|delivery|ifood|restaurante)(\/|$)/, 'mesas'],
  [/^\/produtos\/[^/]+\/opcoes-preparo(\/|$)/, 'mesas'],
  [/^\/(ia|api\/v1\/nexus-ai)(\/|$)/, 'ia'],
  [/^\/api\/v1\/compras\/foto(\/|$)/, 'ia'], // Fase 5 da IA: leitura da nota por foto
  [/^\/metas(\/|$)/, 'metas'],
  [/^\/indicadores(\/|$)/, 'indicadores'],
  [/^\/(rh|funcionarios|cargos|departamentos)(\/|$)/, 'rh'],
  [/^\/lgpd\/funcionarios(\/|$)/, 'rh'],
  [/^\/ponto(\/|$)/, 'ponto'],
  [/^\/radar(\/|$)/, 'radar-organizacional'],
  [/^\/integracoes\/(mercadolivre|shopee|whatsapp)(\/|$)/, 'central-integracoes'],
  [/^\/integracoes\/central\/(woocommerce|shopify|nuvemshop|melhor-envio|whatsapp|google-maps)(\/|$)/, 'central-integracoes'],
  // 04/12 — telas de ramo barradas também no servidor (antes só sumiam do menu).
  // Gôndola: validade e lote, sugestão de compra, etiquetas e balança. A leitura do formato
  // da balança (GET /empresa/balanca) fica livre porque o PDV usa ao abrir.
  // 10/12: sugestão de compra e etiquetas = só varejo; balança = varejo e alimentação.
  // 23/12: validade, lote e painel de perdas = varejo e alimentação.
  [/^\/estoque\/(lotes|validade)(\/|$)/, 'validade'],
  [/^\/mercado\/(perdas|metas-perda)(\/|$)/, 'validade'],
  [/^\/compras\/sugestao(\/|$)/, 'varejo'],
  [/^\/produtos\/etiquetas-alteradas(\/|$)/, 'varejo'],
  // Fase 3 (11/12): promoções do mercado e cotação de rede = varejo.
  [/^\/mercado\/(promocoes|etiquetas-oferta|rebaixa-validade)(\/|$)/, 'varejo'],
  [/^\/compras\/cotacoes(\/|$)/, 'varejo'],
  [/^\/produtos\/carga-balanca(\/|$)/, 'gondola'],
  [/^\/empresa\/balanca(\/|$)/, 'gondola', ['PUT', 'POST', 'PATCH', 'DELETE']],
  // Moda: grade de tamanho e cor, troca com vale-troca e comissão por vendedor (10/12: só Moda).
  // Cancelar a venda no PDV continua para todos (é direito do consumidor e não gera vale).
  [/^\/produtos\/[^/]+\/grade(\/|$)/, 'moda'],
  // 17/12 (C-01, decisão do Samuel): devolução por item e vale-troca valem para TODOS os
  // ramos (mercado, padaria, restaurante, roupas, rede) — é direito do consumidor e a tela
  // Vendas já oferece "Devolver" a todos. O vale gerado precisa ser aceito no PDV de qualquer
  // ramo, por isso /vales-troca também ficou livre.
  [/^\/pdv\/vendedores(\/|$)/, 'moda'],
  [/^\/relatorios\/comissao(\/|$)/, 'moda'],
  // Fase 4 (11/12): crediário próprio e venda condicional = Moda.
  [/^\/(crediario|condicionais)(\/|$)/, 'moda'],
  [/^\/(moda|vendedores)(\/|$)/, 'moda'], // Fase 6: grade nos canais, grade no dia a dia, metas/ranking/comissão
  // NEXUS CLUB (painel da loja): Completo, Rede ou adicional no Essencial.
  [/^\/clientes\/clube(\/|$)/, 'clube'],
];

/** Módulo do menu que esta rota usa (sem a query), ou null quando a rota não depende do plano. */
export function moduloDaRota(url: string, metodo?: string): string | null {
  const caminho = url.split('?')[0];
  const m = (metodo ?? 'GET').toUpperCase();
  for (const [re, modulo, metodos] of ROTAS_DO_MODULO) if (re.test(caminho) && (!metodos || metodos.includes(m))) return modulo;
  return null;
}

/** A rota pode ser usada com esta lista de módulos? (`null` = empresa sem restrição.) */
export function rotaNoPlano(modulos: string[] | null, url: string, metodo?: string): boolean {
  if (!modulos) return true;
  const m = moduloDaRota(url, metodo);
  return !m || modulos.includes(m);
}

export const NOME_MODULO: Record<string, string> = {
  mesas: 'Mesas e cozinha', ia: 'IA NEXUS', metas: 'Metas', indicadores: 'Indicadores', rh: 'RH', ponto: 'Ponto', 'radar-organizacional': 'Radar organizacional',
  'central-integracoes': 'Marketplaces, WhatsApp e entrega por km',
  gondola: 'Balança', validade: 'Gôndola (validade, lote e perdas)', varejo: 'Gôndola (sugestão de compra, etiquetas e promoções)', moda: 'Moda (grade, vale-troca e comissão)', clube: 'NEXUS CLUB',
};

/**
 * D8 (SIM-C) — limites do plano. `null` = sem limite (plano Rede, ou empresa sem plano).
 */
export function limitesDoPlano(plano: string | null | undefined): { filiais: number | null; usuarios: number | null } {
  if (!ehPlano(plano)) return { filiais: null, usuarios: null };
  return { filiais: CATALOGO_PLANOS[plano].limiteFiliais, usuarios: CATALOGO_PLANOS[plano].limiteUsuarios };
}

// ---------------------------------------------------------------------------
// Bloqueio gradual
// ---------------------------------------------------------------------------

export type NivelAcesso = 'LIVRE' | 'AVISO' | 'SOMENTE_LEITURA' | 'BLOQUEADO';

export interface EstadoAssinatura {
  status: string;
  trialFim: Date | string;
  atrasadaDesde?: Date | string | null;
  isenta?: boolean | null;
  /** Bloqueio feito à mão pelo dono no NEXUS Admin: BLOQUEADO ou SOMENTE_LEITURA. */
  bloqueioManual?: string | null;
  bloqueioMensagem?: string | null;
  /** Cancelada: até esta data o acesso segue completo (período já pago). */
  canceladaEm?: Date | string | null;
}

const DIA = 86_400_000;
/** Decisão do dono (03/12/2026): bloqueia depois de 3 dias de atraso, avisando antes. */
export const CARENCIA_DIAS = 3;

export interface Acesso {
  nivel: NivelAcesso;
  motivo: string;
  diasAtraso: number;
  diasRestantesTeste: number | null;
  /** true = bloqueio feito à mão no Admin (vale mesmo sem ASSINATURA_BLOQUEIO=1). */
  manual?: boolean;
}

/**
 * Regra (explicada ao cliente na tela Assinatura):
 *  - teste grátis no prazo ou assinatura em dia → LIVRE (AVISO nos 3 últimos dias do teste);
 *  - pagamento atrasado até 3 dias → AVISO (tudo funciona, com faixa dizendo que está
 *    atrasado e em que dia será bloqueado);
 *  - atrasado há mais de 3 dias → BLOQUEADO (só assinatura, suporte e exportação LGPD);
 *  - cancelada: acesso completo até o fim do período já pago (canceladaEm no futuro);
 *    depois, e também com teste vencido → SOMENTE_LEITURA (consulta e exporta, não vende).
 */
export function nivelDeAcesso(a: EstadoAssinatura, agora: Date = new Date()): Acesso {
  const base = { diasAtraso: 0, diasRestantesTeste: null as number | null };
  // O bloqueio à mão vence tudo, até a isenção: foi uma decisão do dono para esta empresa.
  if (a.bloqueioManual === 'BLOQUEADO' || a.bloqueioManual === 'SOMENTE_LEITURA') {
    const padrao = a.bloqueioManual === 'BLOQUEADO'
      ? 'Acesso suspenso pelo NEXUS. Fale com o suporte para liberar.'
      : 'Acesso só para consulta, por decisão do NEXUS. Fale com o suporte para liberar.';
    return { ...base, nivel: a.bloqueioManual, motivo: a.bloqueioMensagem?.trim() || padrao, manual: true };
  }
  if (a.isenta) return { ...base, nivel: 'LIVRE', motivo: 'Empresa isenta de cobrança.' };
  const trialFim = new Date(a.trialFim);
  switch (a.status) {
    case 'ATIVA':
      return { ...base, nivel: 'LIVRE', motivo: 'Assinatura em dia.' };
    case 'TRIAL': {
      const restante = trialFim.getTime() - agora.getTime();
      if (restante < 0) return { ...base, nivel: 'SOMENTE_LEITURA', motivo: 'O teste grátis terminou. Escolha um plano para continuar vendendo.' };
      const dias = Math.ceil(restante / DIA);
      return { ...base, diasRestantesTeste: dias, nivel: dias <= 3 ? 'AVISO' : 'LIVRE', motivo: `Teste grátis: ${dias} dia(s) restante(s).` };
    }
    case 'ATRASADA': {
      const desde = a.atrasadaDesde ? new Date(a.atrasadaDesde) : agora;
      const dias = Math.max(0, Math.floor((agora.getTime() - desde.getTime()) / DIA));
      if (dias <= CARENCIA_DIAS) {
        const falta = CARENCIA_DIAS - dias + 1;
        const quando = new Date(desde.getTime() + (CARENCIA_DIAS + 1) * DIA).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
        return { ...base, diasAtraso: dias, nivel: 'AVISO', motivo: `Pagamento em atraso${dias ? ` há ${dias} dia(s)` : ''}. Pague até ${quando} para não ter o acesso bloqueado (faltam ${falta} dia(s)).` };
      }
      return { ...base, diasAtraso: dias, nivel: 'BLOQUEADO', motivo: `Pagamento em atraso há ${dias} dia(s). Acesso bloqueado até o pagamento.` };
    }
    case 'EXPIRADA':
      return { ...base, nivel: 'SOMENTE_LEITURA', motivo: 'O teste grátis terminou. Escolha um plano para continuar vendendo.' };
    case 'CANCELADA': {
      const ate = a.canceladaEm ? new Date(a.canceladaEm) : null;
      if (ate && ate.getTime() > agora.getTime()) {
        const dia = ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
        return { ...base, nivel: 'LIVRE', motivo: `Assinatura cancelada: o acesso completo segue até ${dia} (período já pago). Depois o sistema fica só para consulta.` };
      }
      return { ...base, nivel: 'SOMENTE_LEITURA', motivo: 'Assinatura cancelada. Os dados continuam disponíveis para consulta e exportação.' };
    }
    default:
      return { ...base, nivel: 'LIVRE', motivo: '' };
  }
}

/** Endereços que continuam abertos mesmo bloqueado: pagar, sair, entrar, exportar dados (LGPD). */
const SEMPRE_LIBERADOS = [/^\/assinatura(\/|$|\?)/, /^\/auth(\/|$|\?)/, /^\/plataforma(\/|$|\?)/, /^\/lgpd(\/|$|\?)/, /^\/health/, /^\/suporte(\/|$|\?)/, /^\/empresa\/guia(\/|$|\?)/];
const LEITURA = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A requisição pode seguir com este nível de acesso? */
export function requisicaoPermitida(nivel: NivelAcesso, metodo: string, url: string): boolean {
  if (nivel === 'LIVRE' || nivel === 'AVISO') return true;
  const caminho = url.split('?')[0];
  if (SEMPRE_LIBERADOS.some((r) => r.test(caminho))) return true;
  if (nivel === 'SOMENTE_LEITURA') return LEITURA.has(metodo.toUpperCase());
  return false;
}
