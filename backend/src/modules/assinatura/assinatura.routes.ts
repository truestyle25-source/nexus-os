import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { acessoDaEmpresa, bloqueioLigado, esquecerAcesso } from './acesso.service.js';
import { cancelarAssinatura, cobrancaConfigurada, contratarPlano, receberAvisoAsaas, tokenWebhookConfere } from './cobranca-plataforma.service.js';
import { catalogoPublico, ehRamo, modulosDoPlano, PLANOS, RAMOS, NOME_RAMO } from './planos.js';
import { passosDoGuia } from './guia.js';
import { avisosAtivos } from './avisos.service.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { registrarAceite, VERSAO_REEMBOLSO_ANUAL } from '../termos/termos.routes.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { mensalidadeDaEmpresa, ramoTravado, tabelaDePrecos, contarLojasCobradas } from './licenca.service.js';
import { previaNovaLoja } from './precos.js';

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
    const { cobrancaClienteId: _c, cobrancaAssinaturaId: _s, bloqueioMotivo: _bm, ...publico } = assinatura;
    const empresa = await prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { ramo: true } });
    const [mensalidade, tabela, lojas, depositos] = await Promise.all([
      mensalidadeDaEmpresa(req.user.empresaId),
      tabelaDePrecos(),
      contarLojasCobradas(req.user.empresaId),
      prisma.filial.count({ where: { empresaId: req.user.empresaId, status: 'ATIVO', deposito: true } }),
    ]);
    return {
      ...publico, status,
      checkoutUrl: assinatura.checkoutUrl || process.env.INFINITEPAY_CHECKOUT_URL || null,
      temCobrancaRecorrente: Boolean(assinatura.cobrancaAssinaturaId) && assinatura.status !== 'CANCELADA',
      cobrancaAutomatica: cobrancaConfigurada(),
      bloqueioLigado: bloqueioLigado(),
      acesso, pagamentos,
      planos: catalogoPublico().map((p) => ({ ...p, preco: tabela.planos[p.id].preco, lojasIncluidas: tabela.planos[p.id].lojasIncluidas, maxLojas: tabela.planos[p.id].maxLojas, limiteUsuarios: tabela.planos[p.id].usuarios, lojaExtra: tabela.planos[p.id].lojaExtra })),
      precosExtras: { ramoExtra: tabela.ramoExtra, usuarioExtra: tabela.usuarioExtra, adicionais: tabela.adicionais, anualMesesPagos: tabela.anualMesesPagos },
      ramo: empresa?.ramo ?? null,
      ramoTravado: ramoTravado(assinatura),
      lojas, depositos,
      // 04/12 — o que a empresa paga, item por item (null = ainda sem plano escolhido).
      mensalidade,
      // 15/12 — botão "Adicionar loja": quanto a próxima loja soma à mensalidade (ou se passa do limite).
      proximaLoja: previaNovaLoja({ ...assinatura, lojas }, tabela),
      modulos: modulosDoPlano(assinatura.plano, empresa?.ramo, { ramosExtras: assinatura.ramosExtras, adicionais: assinatura.adicionais }),
    };
  });

  /** Resumo leve para o menu (faixa de aviso e módulos do plano). */
  app.get('/assinatura/acesso', autenticado, async (req: any) => {
    const [a, e] = await Promise.all([
      prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId }, select: { plano: true, ramosExtras: true, adicionais: true } }),
      prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { ramo: true } }),
    ]);
    const acesso = await acessoDaEmpresa(req.user.empresaId);
    return { acesso, bloqueioLigado: bloqueioLigado() || Boolean(acesso.manual), ramo: e?.ramo ?? null, modulos: modulosDoPlano(a?.plano, e?.ramo, { ramosExtras: a?.ramosExtras, adicionais: a?.adicionais }) };
  });

  // Mantido para quem ainda usa o link fixo da InfinitePay (não libera acesso por clique).
  app.post('/assinatura/checkout', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'visualizar')] }, async (req: any, reply) => {
    const assinatura = await prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId } });
    if (!assinatura) return reply.status(404).send({ error: 'Assinatura não encontrada.' });
    const checkoutUrl = assinatura.checkoutUrl || process.env.INFINITEPAY_CHECKOUT_URL;
    if (!checkoutUrl) return reply.status(503).send({ error: 'Checkout InfinitePay não configurado.' });
    return { checkoutUrl, valorMensal: Number(assinatura.valorMensal), aviso: 'O acesso não é liberado por clique. A ativação depende de confirmação oficial do pagamento.' };
  });

  // aceiteAnual: Política de Reembolso do plano anual, item 8 — o cliente vê e aceita prazo de
  // 12 meses, valor total, desconto, forma de pagamento e que não há reembolso por desistência.
  const esquemaContratar = z.object({ plano: z.enum(PLANOS), forma: z.enum(['PIX', 'BOLETO', 'CREDIT_CARD', 'UNDEFINED']).default('UNDEFINED'), ciclo: z.enum(['MENSAL', 'ANUAL']).default('MENSAL'), aceiteAnual: z.boolean().optional() });
  app.post('/assinatura/contratar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    const d = esquemaContratar.parse(req.body);
    if (d.ciclo === 'ANUAL' && d.aceiteAnual !== true) {
      throw new ErroDeNegocio('Para contratar o plano anual, leia e aceite as condições do plano anual (prazo de 12 meses, sem reembolso por desistência).', 400);
    }
    // Condições mostradas na tela, gravadas junto com o aceite.
    const previa = d.ciclo === 'ANUAL' ? await mensalidadeDaEmpresa(req.user.empresaId, { plano: d.plano, ciclo: 'ANUAL' }) : null;
    const r = await contratarPlano(req.user.empresaId, req.user.id, d.plano, d.forma, d.ciclo);
    const condicoesAnual = previa ? {
      prazoMeses: 12, valorTotalAno: previa.valorCobranca, valorMensalEquivalente: previa.total,
      desconto: Math.round((previa.total * 12 - previa.valorCobranca) * 100) / 100, forma: d.forma,
      politica: VERSAO_REEMBOLSO_ANUAL, semReembolsoPorDesistencia: true,
    } : undefined;
    if (condicoesAnual) {
      const u = await prisma.usuario.findUnique({ where: { id: req.user.id }, select: { nome: true, email: true } });
      await registrarAceite(prisma, {
        empresaId: req.user.empresaId, usuarioId: req.user.id, usuarioNome: u?.nome ?? '', usuarioEmail: u?.email ?? '',
        canal: 'PLANO_ANUAL', versaoTermos: VERSAO_REEMBOLSO_ANUAL, ip: ipDoCliente(req), userAgent: String(req.headers['user-agent'] ?? ''),
      });
    }
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Assinatura', valorNovo: { plano: d.plano, forma: d.forma, ciclo: d.ciclo, valor: r.valor, ...(condicoesAnual ? { aceiteCondicoesAnual: condicoesAnual } : {}) }, origem: 'MANUAL', ip: req.ip, contexto: 'Contratar/trocar plano' });
    return r;
  });

  // Não renova: para as próximas cobranças; o acesso completo segue até o fim do período já pago.
  app.post('/assinatura/cancelar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req: any) => {
    const { acessoAte } = await cancelarAssinatura(req.user.empresaId);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Assinatura', valorNovo: { acessoAte }, origem: 'MANUAL', ip: req.ip, contexto: 'Cancelamento pelo cliente' });
    return { ok: true, acessoAte };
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
    const atual = await prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { guiaPassosConcluidos: true, ramo: true } });
    // 04/12 — o ramo faz parte do que foi contratado: depois de contratar, só o NEXUS troca.
    if (d.ramo && atual?.ramo && d.ramo !== atual.ramo) {
      const a = await prisma.assinatura.findUnique({ where: { empresaId: req.user.empresaId }, select: { status: true, cobrancaAssinaturaId: true } });
      if (ramoTravado(a)) throw new ErroDeNegocio('O ramo faz parte do plano contratado. Para trocar ou somar outro ramo, abra um chamado em Ajuda.', 403, { codigo: 'RAMO_TRAVADO' });
    }
    await prisma.empresa.update({
      where: { id: req.user.empresaId },
      data: {
        ...(d.ramo && ehRamo(d.ramo) ? { ramo: d.ramo } : {}),
        ...(d.concluir ? { guiaPassosConcluidos: Array.from(new Set([...(atual?.guiaPassosConcluidos ?? []), d.concluir])) } : {}),
        ...(d.encerrar !== undefined ? { guiaEncerradoEm: d.encerrar ? new Date() : null } : {}),
      },
    });
    if (d.ramo) esquecerAcesso(req.user.empresaId);
    return passosDoGuia(req.user.empresaId);
  });

  // 04/12 — avisos do NEXUS para esta empresa (faixa no topo). Montado pelo servidor.
  app.get('/assinatura/avisos', autenticado, async (req: any) => avisosAtivos(req.user.empresaId));

  // Prévia do valor de um plano para esta empresa (lojas de hoje + extras), antes de contratar.
  app.get('/assinatura/previa', autenticado, async (req: any) => {
    const q = z.object({ plano: z.enum(PLANOS), ciclo: z.enum(['MENSAL', 'ANUAL']).default('MENSAL') }).parse(req.query);
    return mensalidadeDaEmpresa(req.user.empresaId, { plano: q.plano, ciclo: q.ciclo });
  });
}
