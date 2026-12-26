/** Fase 2 · 2.4 — rotas do Financeiro: histórico do título, recorrências, cartão × extrato e divergências. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { conciliacaoCartao, gerarRecorrencias, historicoDoLancamento, relatorioDivergencias, validarRecorrencia } from './financeiro-avancado.service.js';
import { exigirFilialPermitida, filialDoUsuario, filtroDeFilial, GESTAO_FINANCEIRO } from '../../lib/escopo-filial.js';
import { zDia } from '../../lib/data-calendario.js';

const Comp = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use AAAA-MM.');
const Periodo = z.object({ de: zDia(), ate: zDia(), contaId: z.string().optional(), filialId: z.string().optional() });
const datas = (q: { de: string; ate: string }) => ({ de: new Date(`${q.de}T00:00:00-03:00`), ate: new Date(`${q.ate}T23:59:59.999-03:00`) });

export async function financeiroAvancadoRoutes(app: FastifyInstance): Promise<void> {
  const ver = [app.authenticate, await permissaoMiddleware('financeiro', 'visualizar')];
  const criar = [app.authenticate, await permissaoMiddleware('financeiro', 'criar')];
  const editar = [app.authenticate, await permissaoMiddleware('financeiro', 'editar')];

  /** Filial a que a pessoa está presa (null = todas), a mesma regra do lançamento manual. */
  const limite = (req: any) => filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_FINANCEIRO);

  app.get('/financeiro/:id/historico', { preHandler: ver }, async (req: any) =>
    historicoDoLancamento(req.user.empresaId, z.object({ id: z.string() }).parse(req.params).id, await limite(req)));

  const Rec = z.object({
    tipo: z.enum(['RECEITA', 'DESPESA']), categoria: z.string().trim().min(2).max(60), centroCusto: z.string().trim().max(60).optional().nullable(),
    descricao: z.string().trim().min(3).max(120), valor: z.number().positive().max(10_000_000), diaVencimento: z.number().int().min(1).max(28),
    periodicidade: z.enum(['MENSAL', 'TRIMESTRAL', 'ANUAL']).default('MENSAL'), inicio: Comp, fim: Comp.optional().nullable(), filialId: z.string().optional().nullable(),
  });
  app.get('/financeiro/recorrencias', { preHandler: ver }, async (req: any) => {
    const filialId = await limite(req);
    const lista = await prisma.financeiroRecorrencia.findMany({ where: { empresaId: req.user.empresaId, ...(filialId ? { filialId } : {}) }, orderBy: [{ ativa: 'desc' }, { descricao: 'asc' }] });
    return lista.map((r) => ({ ...r, valor: Number(r.valor) }));
  });
  app.post('/financeiro/recorrencias', { preHandler: criar }, async (req: any, reply: any) => {
    const d = Rec.parse(req.body ?? {});
    validarRecorrencia(d);
    const presa = await limite(req);
    exigirFilialPermitida(presa, d.filialId);
    if (presa) d.filialId = presa;
    if (d.filialId && !(await prisma.filial.findFirst({ where: { id: d.filialId, empresaId: req.user.empresaId }, select: { id: true } }))) throw NaoEncontrado('Filial não encontrada.');
    const r = await prisma.financeiroRecorrencia.create({ data: { ...d, empresaId: req.user.empresaId, criadoPorId: req.user.id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'FinanceiroRecorrencia', entidadeId: r.id, valorNovo: d, origem: 'MANUAL', ip: req.ip });
    const gerado = await gerarRecorrencias(req.user.empresaId);
    return reply.status(201).send({ ...r, valor: Number(r.valor), lancamentosGerados: gerado.criados });
  });
  app.put('/financeiro/recorrencias/:id', { preHandler: editar }, async (req: any) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const d = Rec.partial().extend({ ativa: z.boolean().optional() }).parse(req.body ?? {});
    const presa = await limite(req);
    const antes = await prisma.financeiroRecorrencia.findFirst({ where: { id, empresaId: req.user.empresaId, ...(presa ? { filialId: presa } : {}) } });
    if (!antes) throw NaoEncontrado('Recorrência não encontrada.');
    exigirFilialPermitida(presa, d.filialId);
    if (presa) delete d.filialId;
    if (d.filialId && !(await prisma.filial.findFirst({ where: { id: d.filialId, empresaId: req.user.empresaId }, select: { id: true } }))) throw NaoEncontrado('Filial não encontrada.');
    validarRecorrencia({ inicio: d.inicio ?? antes.inicio, fim: d.fim === undefined ? antes.fim : d.fim });
    // Muda só os próximos lançamentos: os já gerados ficam como estão.
    const r = await prisma.financeiroRecorrencia.update({ where: { id }, data: d });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'FinanceiroRecorrencia', entidadeId: id, valorAnterior: { ...antes, valor: Number(antes.valor) }, valorNovo: d, origem: 'MANUAL', ip: req.ip });
    return { ...r, valor: Number(r.valor) };
  });

  app.get('/financeiro/conciliacao-cartao', { preHandler: ver }, async (req: any) => conciliacaoCartao(req.user.empresaId, { ...datas(Periodo.parse(req.query)), contaId: req.query.contaId ?? null, filialId: filtroDeFilial(await limite(req), req.query.filialId) ?? null }));
  app.get('/financeiro/divergencias', { preHandler: ver }, async (req: any) => relatorioDivergencias(req.user.empresaId, { ...datas(Periodo.parse(req.query)), filialId: await limite(req) }));
}
