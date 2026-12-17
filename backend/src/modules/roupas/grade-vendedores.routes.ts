/**
 * Fase 6 (Roupas): grade nos canais, grade no dia a dia e vendedores (metas, ranking, regras de comissão).
 * Tudo atrás do módulo "moda" do plano (planos.ts) e das permissões já existentes.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, filtroDeFilial, GESTAO_ESTOQUE, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';
import { CANAIS_GRADE, desvincular, enviarEstoqueNuvemshop, listarVinculos, previa, publicar, vincularAutomatico, vincularManual } from './grade-canais.service.js';
import { curvaDeTamanhos, intervaloDoMes, listarRegras, precoEmLote, rankingDoMes, reposicaoDaGrade, salvarMetas, salvarRegras, transferirGrade } from './vendedores.service.js';
import { zDataReal } from '../../lib/data-calendario.js';

const canal = z.enum(CANAIS_GRADE as [string, ...string[]]);
const mes = z.string().regex(/^\d{4}-\d{2}$/);

export async function gradeVendedoresRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('produtos', 'visualizar')] };
  const editar = { preHandler: [auth, await permissaoMiddleware('produtos', 'editar')] };
  const integrar = { preHandler: [auth, await permissaoMiddleware('integracoes', 'editar')] };
  const verVendas = { preHandler: [auth, await permissaoMiddleware('vendas', 'visualizar')] };
  const gerirEquipe = { preHandler: [auth, await permissaoMiddleware('rh', 'editar')] };
  const estoque = { preHandler: [auth, await permissaoMiddleware('estoque', 'criar')] };

  // ---------------- Grade nos canais ----------------
  app.get('/moda/grade-canais/previa', ver, async (req: any) => {
    const q = z.object({ produtoId: z.string().min(1), canal, filialId: z.string().optional(), categoriaMl: z.string().max(30).optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE);
    return previa(req.user.empresaId, q.produtoId, q.canal as any, filtroDeFilial(limite, q.filialId) ?? null, q.categoriaMl);
  });

  app.post('/moda/grade-canais/publicar', integrar, async (req: any, reply) => {
    const d = z.object({ produtoId: z.string().min(1), canal, filialId: z.string().min(1), categoriaMl: z.string().max(30).optional(), confirmar: z.boolean().default(false) }).parse(req.body);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), d.filialId);
    return reply.status(201).send(await publicar({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d, canal: d.canal as any }));
  });

  app.post('/moda/grade-canais/vincular', integrar, async (req: any) => {
    const d = z.object({ produtoId: z.string().min(1), canal, anuncioId: z.string().min(1).max(60), conexaoShopee: z.string().optional() }).parse(req.body);
    return vincularAutomatico({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d, canal: d.canal as any });
  });

  app.put('/moda/grade-canais/vinculo', integrar, async (req: any) => {
    const d = z.object({ canal, anuncioId: z.string().min(1).max(60), variacaoExternaId: z.string().min(1).max(60), produtoId: z.string().min(1) }).parse(req.body);
    return vincularManual({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d, canal: d.canal as any });
  });

  app.delete('/moda/grade-canais/vinculo/:id', integrar, async (req: any) =>
    desvincular(req.user.empresaId, req.user.id, z.object({ id: z.string().min(1) }).parse(req.params).id));

  app.get('/moda/grade-canais/vinculos', ver, async (req: any) => {
    const q = z.object({ produtoId: z.string().optional(), canal: canal.optional() }).parse(req.query);
    return listarVinculos(req.user.empresaId, { produtoId: q.produtoId, canal: q.canal as any });
  });

  app.post('/moda/grade-canais/estoque/nuvemshop', integrar, async (req: any) => {
    const d = z.object({ filialId: z.string().min(1) }).parse(req.body);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), d.filialId);
    return enviarEstoqueNuvemshop(req.user.empresaId, req.user.id, d.filialId);
  });

  // ---------------- Grade no dia a dia ----------------
  app.put('/moda/grade/:id/preco', editar, async (req: any) => {
    const d = z.object({ preco: z.number().positive().max(1_000_000), tamanhos: z.array(z.string().max(20)).max(20).optional(), cores: z.array(z.string().max(20)).max(30).optional() }).parse(req.body);
    return precoEmLote({ empresaId: req.user.empresaId, usuarioId: req.user.id, produtoId: z.object({ id: z.string().min(1) }).parse(req.params).id, ...d });
  });

  app.get('/moda/grade/reposicao', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().min(1), dias: z.coerce.number().int().min(7).max(180).default(30), cobertura: z.coerce.number().int().min(7).max(120).default(30), produtoId: z.string().optional(), colecao: z.string().max(40).optional() }).parse(req.query);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), q.filialId);
    return reposicaoDaGrade({ empresaId: req.user.empresaId, ...q });
  });

  app.get('/moda/grade/curva-tamanhos', verVendas, async (req: any) => {
    const q = z.object({ de: zDataReal(), ate: zDataReal(), filialId: z.string().optional(), categoriaId: z.string().optional() }).parse(req.query);
    const filialId = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS), q.filialId) ?? null;
    return curvaDeTamanhos({ empresaId: req.user.empresaId, de: q.de, ate: q.ate, filialId, categoriaId: q.categoriaId ?? null });
  });

  app.post('/moda/grade/transferencia', estoque, async (req: any, reply) => {
    const d = z.object({ filialOrigemId: z.string().min(1), filialDestinoId: z.string().min(1), itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().int().positive().max(100_000) })).min(1).max(300), motivo: z.string().max(200).optional() }).parse(req.body);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), d.filialOrigemId);
    return reply.status(201).send(await transferirGrade({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d }));
  });

  // ---------------- Vendedores ----------------
  app.get('/vendedores/ranking', verVendas, async (req: any) => {
    const q = z.object({ mes: mes.optional(), padrao: z.coerce.number().min(0).max(50).default(0), filialId: z.string().optional() }).parse(req.query);
    const filialId = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS), q.filialId) ?? null;
    return rankingDoMes(req.user.empresaId, q.mes ?? new Date().toISOString().slice(0, 7), q.padrao, filialId);
  });

  app.put('/vendedores/metas', gerirEquipe, async (req: any) => {
    const d = z.object({ mes, filialId: z.string().optional().nullable(), metas: z.array(z.object({ vendedorId: z.string().min(1), metaValor: z.number().min(0).max(100_000_000) })).min(1).max(500) }).parse(req.body);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS);
    if (limite) exigirFilialPermitida(limite, d.filialId ?? null);
    intervaloDoMes(d.mes);
    return salvarMetas(req.user.empresaId, req.user.id, d.mes, d.filialId ?? null, d.metas);
  });

  app.get('/vendedores/regras-comissao', verVendas, async (req: any) => listarRegras(req.user.empresaId));

  app.put('/vendedores/regras-comissao', gerirEquipe, async (req: any) => {
    const d = z.object({ regras: z.array(z.object({ tipo: z.enum(['FAIXA', 'CATEGORIA']), minimo: z.number().min(0).max(100_000_000).optional().nullable(), categoriaId: z.string().optional().nullable(), percentual: z.number().min(0).max(50), filialId: z.string().optional().nullable() })).max(100) }).parse(req.body);
    // Quem é limitado a uma filial não mexe nas regras da empresa toda.
    if (await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS)) throw new ErroDeNegocio('Só quem gere todas as filiais altera as regras de comissão.', 403);
    return salvarRegras(req.user.empresaId, req.user.id, d.regras);
  });
}
