import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import {
  arquivoCargaBalanca, curvaAbcESugestao, descartarLote, etiquetasAlteradas, normalizarConfigBalanca, painelValidade, registrarLote,
} from './mercado.service.js';
import { zDia } from '../../lib/data-calendario.js';
import { temPermissao } from '../../lib/permissoes.js';
import { filialDaListaDeCompras } from '../compras/escopo-compras.js';

const data = zDia('Data no formato AAAA-MM-DD.');

export async function mercadoRoutes(app: FastifyInstance) {
  const ver = { preHandler: [(app as any).authenticate, await permissaoMiddleware('estoque', 'visualizar')] };
  const mexer = { preHandler: [(app as any).authenticate, await permissaoMiddleware('estoque', 'criar')] };

  // ---- Validade e lote ----
  app.get('/estoque/validade', ver, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), dias: z.coerce.number().int().min(-3650).max(3650).optional() }).parse(req.query);
    return painelValidade(req.user.empresaId, { filialId: q.filialId, dias: q.dias });
  });

  app.post('/estoque/lotes', mexer, async (req: any, reply) => {
    const d = z.object({
      filialId: z.string().min(1), produtoId: z.string().min(1), numero: z.string().max(40).optional().nullable(),
      fabricacao: data.optional().nullable(), validade: data, quantidade: z.number().positive().max(1_000_000),
    }).parse(req.body);
    const lote = await registrarLote({
      empresaId: req.user.empresaId, usuarioId: req.user.id, filialId: d.filialId, produtoId: d.produtoId, numero: d.numero,
      fabricacao: d.fabricacao ? new Date(`${d.fabricacao}T12:00:00Z`) : null, validade: new Date(`${d.validade}T12:00:00Z`), quantidade: d.quantidade,
    });
    return reply.status(201).send(lote);
  });

  app.post('/estoque/lotes/:id/descartar', mexer, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const { motivo } = z.object({ motivo: z.string().trim().min(3).max(200) }).parse(req.body);
    const r = await descartarLote({ empresaId: req.user.empresaId, usuarioId: req.user.id, loteId: id, motivo });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'EstoqueLote', entidadeId: id, valorNovo: { descartado: r.descartado, motivo }, origem: 'MANUAL', ip: req.ip, contexto: 'Descarte de lote' });
    return r;
  });

  // ---- Etiquetas de gôndola ----
  app.get('/produtos/etiquetas-alteradas', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'visualizar')] }, async (req: any) => {
    const q = z.object({ desde: data.optional(), filialId: z.string().optional() }).parse(req.query);
    const desde = q.desde ? new Date(`${q.desde}T00:00:00-03:00`) : new Date(new Date().setHours(0, 0, 0, 0));
    return { desde, itens: await etiquetasAlteradas(req.user.empresaId, desde, q.filialId) };
  });

  // ---- Curva ABC e sugestão de compra ----
  app.get('/compras/sugestao', { preHandler: [(app as any).authenticate, await permissaoMiddleware('compras', 'visualizar')] }, async (req: any) => {
    const q = z.object({ dias: z.coerce.number().int().min(7).max(365).default(30), cobertura: z.coerce.number().int().min(1).max(120).default(15), filialId: z.string().optional() }).parse(req.query);
    const [filialId, podeVerCustos] = await Promise.all([filialDaListaDeCompras(req, q.filialId), temPermissao(req.user.id, 'custos', 'visualizar')]);
    return curvaAbcESugestao(req.user.empresaId, { dias: q.dias, coberturaDias: q.cobertura, filialId, podeVerCustos });
  });

  // ---- Balança ----
  app.get('/empresa/balanca', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const e = await prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { balancaConfig: true } });
    return normalizarConfigBalanca(e?.balancaConfig);
  });
  app.put('/empresa/balanca', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    const d = z.object({ prefixos: z.array(z.string().regex(/^\d{1,2}$/)).min(1).max(5), digitosCodigo: z.union([z.literal(4), z.literal(5), z.literal(6)]), valor: z.enum(['PRECO', 'PESO']) }).parse(req.body);
    await prisma.empresa.update({ where: { id: req.user.empresaId }, data: { balancaConfig: d } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Empresa', entidadeId: req.user.empresaId, valorNovo: { balanca: d }, origem: 'MANUAL', ip: req.ip, contexto: 'Formato da etiqueta da balança' });
    return normalizarConfigBalanca(d);
  });
  app.get('/produtos/carga-balanca', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'visualizar')] }, async (req: any, reply) => {
    const q = z.object({ filialId: z.string().optional(), formato: z.enum(['csv', 'json']).default('csv') }).parse(req.query);
    const r = await arquivoCargaBalanca(req.user.empresaId, q.filialId);
    if (q.formato === 'json') return { total: r.total, semCodigo: r.semCodigo };
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="carga-balanca.csv"').send('﻿' + r.csv);
  });
}
