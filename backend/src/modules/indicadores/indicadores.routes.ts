/** Tela Indicadores › Meu ramo. Custo e financeiro só para quem tem a permissão. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { temPermissao } from '../../lib/permissoes.js';
import { filialDoUsuario, filtroDeFilial, GESTAO_FINANCEIRO, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';
import { indicadoresDoRamo } from './indicadores-ramo.service.js';

export async function indicadoresRoutes(app: FastifyInstance) {
  app.get('/indicadores/ramo', { preHandler: [(app as any).authenticate, await permissaoMiddleware('dashboard', 'visualizar')] }, async (req: any) => {
    const q = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês em AAAA-MM.').optional(), filialId: z.string().max(60).optional() }).parse(req.query);
    const { id, empresaId } = req.user;
    const [limite, limiteFinanceiro, verCustos, verFinanceiro] = await Promise.all([
      filialDoUsuario(id, empresaId, GESTAO_RELATORIOS), filialDoUsuario(id, empresaId, GESTAO_FINANCEIRO),
      temPermissao(id, 'custos', 'visualizar'), temPermissao(id, 'financeiro', 'visualizar'),
    ]);
    const filialId = filtroDeFilial(limite, q.filialId);
    // Vê as vendas de todas as lojas, mas o Financeiro de uma só: na loja dela, o cartão aparece;
    // nas outras (e no total da empresa), não.
    const financeiroDaVista = verFinanceiro && (!limiteFinanceiro || limiteFinanceiro === filialId);
    return indicadoresDoRamo({ empresaId, mes: q.mes, filialId, verCustos, verFinanceiro: financeiroDaVista });
  });
}
