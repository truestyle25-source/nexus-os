import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { temPermissao } from '../../lib/permissoes.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import {
  LIMITE_LINHAS_LOTE, LISTA_CAMPOS, exportarPlanilha, lerArquivo, processarLote, type CampoImportacao,
} from './importacao-planilha.service.js';

/** Assistente de importação de produtos: ler planilha → conferir (simular) → importar. */
export async function importacaoPlanilhaRoutes(app: FastifyInstance) {
  const criar = [app.authenticate, await permissaoMiddleware('produtos', 'criar')];
  const ver = [app.authenticate, await permissaoMiddleware('produtos', 'visualizar')];

  // Exportação em Excel (.xlsx) dos produtos que a tela mostra (filtros aplicados).
  app.post('/produtos/exportar-planilha', { preHandler: ver, bodyLimit: 8 * 1024 * 1024 }, async (req: FastifyRequest) => {
    const { ids } = z.object({ ids: z.array(z.string().min(1).max(60)).max(100_000) }).parse(req.body);
    const podeVerCusto = await temPermissao(req.user.id, 'custos', 'visualizar');
    const buf = await exportarPlanilha(req.user.empresaId, ids, podeVerCusto);
    return { nome: `produtos-nexus-${new Date().toISOString().slice(0, 10)}.xlsx`, base64: buf.toString('base64'), quantidade: ids.length };
  });

  // Base64 de até 15 MB ≈ 20 MB de JSON: o limite geral do servidor já é 20 MB.
  app.post('/produtos/importacao/ler', { preHandler: criar, bodyLimit: 21 * 1024 * 1024 }, async (req: FastifyRequest) => {
    const corpo = z.object({ nomeArquivo: z.string().min(1).max(255), base64: z.string().min(1) }).parse(req.body);
    return lerArquivo(corpo.nomeArquivo, corpo.base64);
  });

  const campoTexto = z.string().max(4000).optional();
  const esquema = z.object({
    simular: z.boolean(),
    opcoes: z.object({
      atualizarExistentes: z.boolean().default(false),
      criarCategorias: z.boolean().default(true),
      filialId: z.string().nullable().optional(),
    }),
    linhas: z.array(z.object({
      linha: z.number().int().min(1),
      campos: z.object(Object.fromEntries(LISTA_CAMPOS.map((c) => [c, campoTexto])) as Record<CampoImportacao, typeof campoTexto>),
    })).min(1).max(LIMITE_LINHAS_LOTE),
  });

  app.post('/produtos/importacao/processar', { preHandler: criar, bodyLimit: 8 * 1024 * 1024 }, async (req: FastifyRequest) => {
    const corpo = esquema.parse(req.body);
    const [podeEditarCusto, podeEditarProduto] = await Promise.all([
      temPermissao(req.user.id, 'custos', 'editar'),
      temPermissao(req.user.id, 'produtos', 'editar'),
    ]);
    const r = await processarLote(
      { empresaId: req.user.empresaId, usuarioId: req.user.id, ip: req.ip, podeEditarCusto, podeEditarProduto },
      corpo.linhas, corpo.opcoes, corpo.simular,
    );
    if (!corpo.simular) {
      await registrarAuditoria({
        usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'IMPORTAR', entidade: 'Produto', entidadeId: 'planilha',
        valorNovo: { linhas: corpo.linhas.length, ...r.totais, opcoes: corpo.opcoes }, origem: 'IMPORTADO', ip: req.ip,
        contexto: 'Assistente de importação de produtos (planilha)',
      });
    }
    return r;
  });
}
