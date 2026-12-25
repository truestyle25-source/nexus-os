// Aviso "vai acabar antes da entrega" da tela de Compras (plano da IA, Fase 1).
//
// Quem calcula é o servidor (GET /compras/avisos-reposicao). Aqui ficam só os textos e o "Já vi": o
// produto marcado some deste navegador por 7 dias, para o aviso não se repetir a cada visita, e volta
// antes disso se ACABAR. É preferência de tela, não dado da loja: perder a marca só mostra o aviso de novo.

export type AvisoReposicao = {
  produtoId: string; nome: string; unidade: string; filialId: string; filial: string;
  dias: number; prazoEntregaDias: number; prazoInformado: boolean; saldo: number; aCaminho: number; sugerido: number; poucosDados: boolean; fornecedor: string | null;
};

export const CHAVE_VISTOS = 'nexus_reposicao_vistos';
const DIAS_OCULTO = 7;
type Vistos = Record<string, { em: number; acabou: boolean }>;

const chave = (a: AvisoReposicao) => `${a.produtoId}|${a.filialId}`;
const acabou = (a: AvisoReposicao) => a.saldo <= 0;

/** Lê as marcas guardadas; conteúdo estragado vale como "nada visto". */
export function lerVistos(texto: string | null): Vistos {
  try {
    const v = JSON.parse(texto ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export function avisosNovos(itens: AvisoReposicao[], vistos: Vistos, agora = Date.now()): AvisoReposicao[] {
  return itens.filter((a) => {
    const v = vistos[chave(a)];
    return !v || !(agora - v.em < DIAS_OCULTO * 86_400_000) || (acabou(a) && !v.acabou);
  });
}

/** Marca os avisos como vistos e joga fora as marcas vencidas. */
export function marcarVistos(itens: AvisoReposicao[], vistos: Vistos, agora = Date.now()): Vistos {
  const validos = Object.fromEntries(Object.entries(vistos).filter(([, v]) => agora - v?.em < DIAS_OCULTO * 86_400_000));
  return { ...validos, ...Object.fromEntries(itens.map((a) => [chave(a), { em: agora, acabou: acabou(a) }])) };
}

const dias = (n: number) => (n === 1 ? '1 dia' : `${n} dias`);

export function textoAcaba(a: AvisoReposicao): string {
  if (acabou(a)) return 'Acabou';
  return a.dias === 0 ? 'Acaba hoje' : `Acaba em ${dias(a.dias)}`;
}
/** Sem prazo cadastrado o servidor usa 7 dias: a tela diz que é um prazo estimado. */
export const textoEntrega = (a: AvisoReposicao) => (a.prazoInformado ? `Entrega em ${dias(a.prazoEntregaDias)}` : `Entrega estimada em ${dias(a.prazoEntregaDias)}`);
export const textoTitulo = (n: number) => (n === 1 ? '1 produto vai acabar antes da entrega' : `${n} produtos vão acabar antes da entrega`);
