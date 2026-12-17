import { prisma } from './prisma.js';
import { ErroDeNegocio } from './erros.js';

/**
 * P3 — isolamento por filial (PDV, vendas, estoque e relatórios).
 *
 * Regra (a mesma que o Fluxo de Caixa já usa em `escopoFilial`):
 *  - usuário COM filial definida (Usuario.filialId) opera e enxerga só a sua filial;
 *  - usuário SEM filial definida ("Todas as filiais") opera em todas;
 *  - quem tem `<módulo>:administrar` em algum dos módulos informados opera em todas.
 *
 * Devolve o id da filial a que o usuário está limitado, ou null quando não há limite.
 */
export async function filialDoUsuario(usuarioId: string, empresaId: string, modulosGestao: string[]): Promise<string | null> {
  const [usuario, gestor] = await Promise.all([
    prisma.usuario.findFirst({ where: { id: usuarioId, empresaId }, select: { filialId: true } }),
    prisma.permissao.findFirst({ where: { usuarioId, permitido: true, acao: 'administrar', modulo: { in: modulosGestao } }, select: { id: true } }),
  ]);
  if (!usuario) throw new ErroDeNegocio('Usuário fora desta empresa.', 403);
  if (gestor || !usuario.filialId) return null;
  return usuario.filialId;
}

/** 403 quando o usuário limitado tenta operar ou consultar outra filial. */
export function exigirFilialPermitida(limite: string | null, filialId: string | null | undefined): void {
  if (limite && filialId && filialId !== limite) {
    throw new ErroDeNegocio('Você só pode operar e consultar a sua filial.', 403);
  }
}

/**
 * Filtro de consulta: usuário limitado só vê a sua filial (pedir outra é 403);
 * sem limite, vale a filial pedida (ou todas, quando nenhuma foi pedida).
 */
export function filtroDeFilial(limite: string | null, pedida?: string | null): string | undefined {
  exigirFilialPermitida(limite, pedida);
  return limite ?? (pedida || undefined);
}

/** Módulos cujo `administrar` libera todas as filiais em cada área. */
export const GESTAO_PDV_VENDAS = ['pdv', 'vendas'];
export const GESTAO_ESTOQUE = ['estoque'];
/** Relatórios: `administrar` em relatórios, vendas ou PDV libera todas as filiais. */
export const GESTAO_RELATORIOS = ['relatorios', 'vendas', 'pdv'];
/** Financeiro (P8): `administrar` em financeiro libera lançar em qualquer filial ou no geral. */
export const GESTAO_FINANCEIRO = ['financeiro'];
/** Compras (Fase 4): `administrar` em compras libera os pedidos de todas as filiais. */
export const GESTAO_COMPRAS = ['compras'];
