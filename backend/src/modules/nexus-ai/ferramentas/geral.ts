/**
 * Ferramentas gerais (Fase 01). Somente leitura, sempre filtradas pela empresa do contexto.
 */
import { z } from 'zod';
import { prisma } from '../../../lib/prisma.js';
import { valorDevolvido } from '../../../lib/devolucoes.js';
import type { Ferramenta } from '../tipos.js';

/** Período padrão: últimos N dias até agora. */
export function periodo(dias: number) {
  const ate = new Date();
  const de = new Date(ate.getTime() - dias * 86400_000);
  return { de, ate, descricao: `${de.toISOString().slice(0, 10)} a ${ate.toISOString().slice(0, 10)}` };
}

const arred = (n: number, casas = 2) => Math.round(n * 10 ** casas) / 10 ** casas;
export { arred };

export const visaoGeralEmpresa: Ferramenta<{ dias: number }> = {
  nome: 'visao_geral_empresa',
  descricao: 'Resumo da empresa: filiais ativas, produtos ativos, clientes e vendas finalizadas (quantidade e faturamento) no período.',
  parametros: { type: 'object', properties: { dias: { type: 'integer', description: 'Período em dias até hoje (1 a 365). Padrão 30.' } } },
  validar: z.object({ dias: z.coerce.number().int().min(1).max(365).default(30) }),
  permissao: { modulo: 'dashboard', acao: 'visualizar' },
  escopoFilial: 'filial',
  async executar(ctx, { dias }) {
    const p = periodo(dias);
    const [filiais, produtos, clientes, vendas, devolvido] = await Promise.all([
      prisma.filial.count({ where: { empresaId: ctx.empresaId, status: 'ATIVO' } }),
      prisma.produto.count({ where: { empresaId: ctx.empresaId, status: 'ATIVO' } }),
      prisma.cliente.count({ where: { empresaId: ctx.empresaId } }),
      prisma.venda.aggregate({ where: { empresaId: ctx.empresaId, status: 'FINALIZADA', createdAt: { gte: p.de, lte: p.ate }, ...(ctx.filialLimite ? { filialId: ctx.filialLimite } : {}) }, _count: { _all: true }, _sum: { total: true } }),
      valorDevolvido(ctx.empresaId, { gte: p.de, lte: p.ate }, ctx.filialLimite ? { filialId: ctx.filialLimite } : {}),
    ]);
    const vendido = Number(vendas._sum.total ?? 0);
    return { periodo: p.descricao, ...(ctx.filialLimite ? { escopo: 'só a filial do usuário (vendas); produtos e clientes são o cadastro da empresa' } : {}), filiaisAtivas: filiais, produtosAtivos: produtos, clientes, vendasFinalizadas: vendas._count._all, faturamento: arred(vendido - devolvido), devolucoes: arred(devolvido), ticketMedio: vendas._count._all ? arred(vendido / vendas._count._all) : 0 };
  },
};

export const listarFiliais: Ferramenta<Record<string, never>> = {
  nome: 'listar_filiais',
  descricao: 'Lista as filiais da empresa (id, nome e situação). Use para converter o nome de uma filial no id exigido pelas outras ferramentas.',
  parametros: { type: 'object', properties: {} },
  validar: z.object({}).passthrough() as any,
  permissao: { modulo: 'dashboard', acao: 'visualizar' },
  escopoFilial: 'filial',
  async executar(ctx) {
    const filiais = await prisma.filial.findMany({ where: { empresaId: ctx.empresaId, ...(ctx.filialLimite ? { id: ctx.filialLimite } : {}) }, select: { id: true, nome: true, status: true }, orderBy: { nome: 'asc' } });
    return { total: filiais.length, filiais };
  },
};
