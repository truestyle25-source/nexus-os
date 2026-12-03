import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { acessoDaEmpresa, bloqueioLigado, esquecerAcesso } from './acesso.service.js';
import { cancelarAssinatura, cobrancaConfigurada, contratarPlano, receberAvisoAsaas, tokenWebhookConfere } from './cobranca-plataforma.service.js';
import { catalogoPublico, ehRamo, modulosDoPlano, PLANOS, RAMOS, NOME_RAMO } from './planos.js';
import { passosDoGuia } from './guia.js';

export async function assinaturaRoutes(app: FastifyInstance) {
  const autenticado = { preHandler: [(app as any).authenticate] };

  app.get('/assinatura', autenticado, async (req: any, reply) => {
    const assinatura = await prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId } });
    if (!assinatura) return reply.status(404).send({ error: 'Assinatura não encontrada.' });
    const now = new Date();
    const status = assinatura.status === 'TRIAL' && now > assinatura.trialFim ? 'EXPIRADA' : assinatura.status;
    if (status !== assinatura.status) {
      await prisma.assinatura.update({ where: { id: assinatura.id }, data: { status: status as any } });
      esquecerAcesso(req.user.empresaId);
    }
    const pagamentos = await prisma.pagamento.findMany({
      where: { assinaturaId: assinatura.id }, orderBy: [{ vencimento: 'desc' }, { createdAt: 'desc' }], take: 12,
      select: { id: true, valor: true, status: true, vencimento: true, pagoEm: true, linkPagamento: true },
    });
    const acesso = await acessoDaEmpresa(req.user.empresaId);
    const { cobrancaClienteId: _c, cobrancaAssinaturaId: _s, ...publico } = assinatura;
    return {
      ...publico, status,
      checkoutUrl: assinatura.checkoutUrl || process.env.INFINITEPAY_CHECKOUT_URL || null,
      temCobrancaRecorrente: Boolean(assinatura.cobrancaAssinaturaId),
      cobrancaAutomatica: cobrancaConfigurada(),
      bloqueioLigado: bloqueioLigado(),
      acesso, pagamentos,
      planos: catalogoPublico(),
      modulos: modulosDoPlano(assinatura.plano, (await prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { ramo: true } }))?.ramo),
    };
  });

  /** Resumo leve para o menu (faixa de aviso e módulos do plano). */
  app.get('/assinatura/acesso', autenticado, async (req: any) => {
    const [a, e] = await Promise.all([
      prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId }, select: { plano: true } }),
      prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { ramo: true } }),
    ]);
    const acesso = await acessoDaEmpresa(req.user.empresaId);
    return { acesso, bloqueioLigado: bloqueioLigado(), ramo: e?.ramo ?? null, modulos: modulosDoPlano(a?.plano, e?.ramo) };
  });

  // Mantido para quem ainda usa o link fixo da InfinitePay (não libera acesso por clique).
  app.post('/assinatura/checkout', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'visualizar')] }, async (req: any, reply) => {
    const assinatura = await prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId } });
    if (!assinatura) return reply.status(404).send({ error: 'Assinatura não encontrada.' });
    const checkoutUrl = assinatura.checkoutUrl || process.env.INFINITEPAY_CHECKOUT_URL;
    if (!checkoutUrl) return reply.status(503).send({ error: 'Checkout InfinitePay não configurado.' });
    return { checkoutUrl, valorMensal: Number(assinatura.valorMensal), aviso: 'O acesso não é liberado por clique. A ativação depende de confirmação oficial do pagamento.' };
  });

  const esquemaContratar = z.object({ plano: z.enum(PLANOS), forma: z.enum(['PIX', 'BOLETO', 'CREDIT_CARD', 'UNDEFINED']).default('UNDEFINED') });
  app.post('/assinatura/contratar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    const d = esquemaContratar.parse(req.body);
    const r = await contratarPlano(req.user.empresaId, req.user.id, d.plano, d.forma);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Assinatura', valorNovo: { plano: d.plano, forma: d.forma, valor: r.valor }, origem: 'MANUAL', ip: req.ip, contexto: 'Contratar/trocar plano' });
    return r;
  });

  app.post('/assinatura/cancelar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    await cancelarAssinatura(req.user.empresaId);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Assinatura', origem: 'MANUAL', ip: req.ip, contexto: 'Cancelamento pelo cliente' });
    return { ok: true };
  });

  // Aviso do Asaas da plataforma. Público, protegido pelo token; o pagamento é conferido na API.
  app.post('/webhooks/assinatura/asaas', { bodyLimit: 64 * 1024 }, async (req: any, reply) => {
    if (!tokenWebhookConfere(req.headers['asaas-access-token'])) return reply.status(401).send({ error: 'Token inválido.' });
    const r = await receberAvisoAsaas(req.body);
    req.log.info({ evento: 'assinatura_webhook', aplicado: r.aplicado }, 'aviso de cobrança da assinatura');
    return { recebido: true };
  });

  // ---- Primeiro acesso guiado (S3) ----
  app.get('/empresa/guia', autenticado, async (req: any) => ({ ...(await passosDoGuia(req.user.empresaId)), ramos: RAMOS.map((id) => ({ id, nome: NOME_RAMO[id] })) }));

  const esquemaGuia = z.object({ ramo: z.enum(RAMOS).optional(), concluir: z.string().max(40).optional(), encerrar: z.boolean().optional() });
  app.patch('/empresa/guia', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    const d = esquemaGuia.parse(req.body);
    const atual = await prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { guiaPassosConcluidos: true } });
    await prisma.empresa.update({
      where: { id: req.user.empresaId },
      data: {
        ...(d.ramo && ehRamo(d.ramo) ? { ramo: d.ramo } : {}),
        ...(d.concluir ? { guiaPassosConcluidos: Array.from(new Set([...(atual?.guiaPassosConcluidos ?? []), d.concluir])) } : {}),
        ...(d.encerrar !== undefined ? { guiaEncerradoEm: d.encerrar ? new Date() : null } : {}),
      },
    });
    return passosDoGuia(req.user.empresaId);
  });
}
