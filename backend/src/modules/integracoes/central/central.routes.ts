/**
 * Rotas da Central de Integrações (prefixo /integracoes/central).
 * Mercado Livre e Shopee continuam usando as rotas próprias de OAuth; aqui eles
 * aparecem no catálogo, nos estados e no histórico.
 *
 * Permissões (módulo `integracoes`): visualizar = ver catálogo/estado/histórico;
 * editar = testar, salvar e desconectar; excluir = remover a configuração.
 * empresaId sempre da sessão — nunca do corpo.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { permissaoMiddleware } from '../../../middlewares/auth.js';
import { catalogoPublico } from './provedores.js';
import { credenciaisInternas, desconectar, estadosDaEmpresa, historico, obterConfiguracao, remover, resumir, salvar, testar, registrarEvento } from './central.service.js';
import { assinaturaValida, definirDescadastro, desafioValido, enviarWhatsApp, listarDescadastros, listarMensagens, processarWebhook, verificarAssinaturaWebhook } from './whatsapp.service.js';
import { prisma } from '../../../lib/prisma.js';
import { ErroDeNegocio } from '../../../lib/erros.js';
import { caixaDeEntrada, enviarEmail, listarEnvios } from './email.service.js';
import { atualizarCobranca, conferirPagamento, credenciaisPorRegistro, gerarCobranca } from './cobrancas.service.js';
import { importarPedidosWoo } from './woocommerce-pedidos.service.js';
import { importarPedidosLoja } from './pedidos-lojas.service.js';
import { cotarMelhorEnvio, ErroLoja } from './lojas-online.js';
import { testarServidor } from './servidor.service.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { definirSistemaDaRequisicao } from '../../../lib/tenant-context.js';
import { createRateLimiter } from '../../../middlewares/rateLimiter.js';
import { falhaIgnorada } from '../../../lib/logger.js';

// Limites (janela persistida no Postgres, vale entre instâncias). Testar/salvar fazem o
// servidor conectar em hosts externos escolhidos pelo usuário: sem limite, a rota viraria
// ferramenta de varredura de portas ou de abuso de SMTP. Por empresa, não por usuário.
const porEmpresa = (req: any) => (req.user?.empresaId ? `e:${req.user.empresaId}` : null);
const limiteConexao = createRateLimiter(20, 10 * 60_000, { nome: 'integracoes-conexao', chaveExtra: porEmpresa });
const limiteEnvio = createRateLimiter(120, 60_000, { nome: 'integracoes-envio', chaveExtra: porEmpresa });
// Webhook público: limita por IP ANTES de qualquer consulta de credenciais.
const limiteWebhook = createRateLimiter(600, 60_000, { nome: 'whatsapp-webhook' });

/** Endereço público da API (para a URL do webhook). API_PUBLIC_URL tem prioridade. */
function baseUrlPublica(req: any): string {
  const env = (process.env.API_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/\S+$/.test(env)) return env;
  return `${req.protocol}://${req.hostname}`;
}

const EnvioWhats = z.object({
  para: z.string().min(8).max(30),
  tipo: z.enum(['TEXTO', 'MODELO']),
  texto: z.string().max(4096).optional(),
  modelo: z.object({ nome: z.string().max(512), idioma: z.string().max(10).default('pt_BR'), parametros: z.array(z.string().max(1024)).max(20).default([]) }).optional(),
  consentimento: z.boolean().optional(),
});
const EnvioMail = z.object({
  para: z.array(z.string().max(254)).min(1).max(50),
  cc: z.array(z.string().max(254)).max(50).optional(),
  assunto: z.string().max(300),
  html: z.string().max(500_000).optional(),
  texto: z.string().max(200_000).optional(),
  responderPara: z.string().max(254).optional(),
  anexos: z.array(z.object({ nome: z.string().max(200), base64: z.string().max(14_000_000), tipo: z.string().max(100).optional() })).max(10).optional(),
});

const Params = z.object({ provedor: z.string().regex(/^[a-z0-9-]{2,40}$/) });
const Corpo = z.record(z.string(), z.string().max(2000)).default({});

export async function centralIntegracoesRoutes(app: FastifyInstance): Promise<void> {
  const auth = (app as any).authenticate;
  const ver = await permissaoMiddleware('integracoes', 'visualizar');
  const editar = await permissaoMiddleware('integracoes', 'editar');
  const excluir = await permissaoMiddleware('integracoes', 'excluir');

  app.get('/integracoes/central/painel', { preHandler: [auth, ver] }, async (req: any) => {
    const estados = await estadosDaEmpresa(req.user.empresaId);
    return { provedores: catalogoPublico(), estados, resumo: resumir(estados) };
  });

  app.get('/integracoes/central/:provedor', { preHandler: [auth, ver] }, async (req: any) =>
    obterConfiguracao(req.user.empresaId, Params.parse(req.params).provedor, baseUrlPublica(req)));

  // --- WhatsApp Business: envio real e histórico de mensagens -------------------
  const criar = await permissaoMiddleware('integracoes', 'criar');
  app.post('/integracoes/central/whatsapp/mensagens', { preHandler: [auth, criar, limiteEnvio] }, async (req: any) =>
    enviarWhatsApp(req.user.empresaId, req.user.id, EnvioWhats.parse(req.body ?? {}) as any));
  app.get('/integracoes/central/whatsapp/mensagens', { preHandler: [auth, ver] }, async (req: any) => {
    const q = z.object({ direcao: z.enum(['ENVIADA', 'RECEBIDA']).optional(), limite: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    return { mensagens: await listarMensagens(req.user.empresaId, q) };
  });

  // --- E-mail: envio real, histórico e caixa de entrada -------------------------
  app.post('/integracoes/central/email/enviar', { preHandler: [auth, criar, limiteEnvio] }, async (req: any) =>
    enviarEmail(req.user.empresaId, req.user.id, EnvioMail.parse(req.body ?? {})));
  app.get('/integracoes/central/email/envios', { preHandler: [auth, ver] }, async (req: any) =>
    ({ envios: await listarEnvios(req.user.empresaId) }));
  // --- Financeiro: cobrança externa (Asaas / Mercado Pago) para uma conta a receber ---------
  const fin = await permissaoMiddleware('financeiro', 'criar');
  const PedidoCobranca = z.object({
    provedor: z.enum(['asaas', 'mercadopago']),
    forma: z.enum(['BOLETO', 'PIX', 'UNDEFINED']).optional(),
    pagador: z.object({ nome: z.string().trim().min(2).max(120), documento: z.string().max(20), email: z.string().email().max(254).optional() }).optional(),
  });
  app.post('/financeiro/:id/cobranca', { preHandler: [auth, fin, limiteConexao] }, async (req: any) =>
    gerarCobranca(req.user.empresaId, req.user.id, z.object({ id: z.string().min(1).max(40) }).parse(req.params).id, PedidoCobranca.parse(req.body ?? {}), baseUrlPublica(req)));
  app.post('/financeiro/:id/cobranca/atualizar', { preHandler: [auth, fin, limiteConexao] }, async (req: any) =>
    atualizarCobranca(req.user.empresaId, req.user.id, z.object({ id: z.string().min(1).max(40) }).parse(req.params).id));

  // --- Integrações do servidor (Gemini, Resend): teste real da chave --------------------
  app.post('/integracoes/servidor/:id/testar', { preHandler: [auth, editar, limiteConexao] }, async (req: any) =>
    testarServidor(req.user.empresaId, req.user.id, z.object({ id: z.enum(['gemini', 'email-transacional']) }).parse(req.params).id));

  // --- WhatsApp / LGPD: contatos que pediram para não receber mensagens ---------------
  app.get('/integracoes/central/whatsapp/descadastros', { preHandler: [auth, ver] }, async (req: any) => ({ descadastros: await listarDescadastros(req.user.empresaId) }));
  app.post('/integracoes/central/whatsapp/descadastros', { preHandler: [auth, editar] }, async (req: any) => {
    const d = z.object({ telefone: z.string().min(8).max(30), descadastrar: z.boolean() }).parse(req.body ?? {});
    return definirDescadastro(req.user.empresaId, d.telefone, d.descadastrar);
  });

  // --- Lojas online (WooCommerce, Shopify, Nuvemshop): importação automática liga/desliga ----
  const CanalPedidos = z.object({ provedor: z.enum(['woocommerce', 'shopify', 'nuvemshop']) });
  const TIPO_CANAL = { woocommerce: 'WOOCOMMERCE', shopify: 'SHOPIFY', nuvemshop: 'NUVEMSHOP' } as const;
  app.put('/integracoes/central/:provedor/automatico', { preHandler: [auth, editar] }, async (req: any) => {
    const { provedor } = CanalPedidos.parse(req.params);
    const d = z.object({ ativo: z.boolean(), filialId: z.string().min(1).max(40).optional() }).parse(req.body ?? {});
    const reg = await prisma.integracaoExterno.findUnique({ where: { empresaId_tipo: { empresaId: req.user.empresaId, tipo: TIPO_CANAL[provedor] } } });
    if (!reg) throw new ErroDeNegocio('Configure a loja antes.', 409);
    if (d.ativo) {
      if (!d.filialId || !(await prisma.filial.findFirst({ where: { id: d.filialId, empresaId: req.user.empresaId, status: 'ATIVO' }, select: { id: true } }))) throw new ErroDeNegocio('Escolha uma filial ativa desta empresa.', 400);
    }
    const config = { ...((reg.config ?? {}) as Record<string, string>), importarAutomatico: d.ativo ? 'SIM' : 'NAO', ...(d.ativo ? { filialPedidos: d.filialId! } : {}) };
    await prisma.integracaoExterno.update({ where: { id: reg.id }, data: { config, ...(d.ativo ? { proximoSyncEm: new Date() } : {}) } });
    return { importarAutomatico: config.importarAutomatico, filialPedidos: config.filialPedidos ?? null };
  });

  // --- Lojas online: importação de pedidos para Vendas (manual, por filial) ------------------
  app.post('/integracoes/central/:provedor/pedidos/importar', { preHandler: [auth, editar, limiteConexao] }, async (req: any) => {
    const { provedor } = CanalPedidos.parse(req.params);
    const d = z.object({ filialId: z.string().min(1).max(40), limite: z.number().int().min(1).max(200).default(50) }).parse(req.body ?? {});
    return provedor === 'woocommerce'
      ? importarPedidosWoo(req.user.empresaId, req.user.id, d.filialId, d.limite)
      : importarPedidosLoja(provedor, req.user.empresaId, req.user.id, d.filialId, d.limite);
  });

  // --- Melhor Envio: cotação de frete real (não compra etiqueta) -----------------------------
  const Cotacao = z.object({
    cepOrigem: z.string().transform((v) => v.replace(/\D/g, '')).pipe(z.string().length(8, 'CEP de origem com 8 dígitos.')).optional(),
    cepDestino: z.string().transform((v) => v.replace(/\D/g, '')).pipe(z.string().length(8, 'CEP de destino com 8 dígitos.')),
    pesoKg: z.number().positive().max(300),
    alturaCm: z.number().positive().max(300),
    larguraCm: z.number().positive().max(300),
    comprimentoCm: z.number().positive().max(300),
    valorDeclarado: z.number().min(0).max(1_000_000).optional(),
  });
  app.post('/integracoes/central/melhor-envio/cotar', { preHandler: [auth, ver, limiteEnvio] }, async (req: any) => {
    const d = Cotacao.parse(req.body ?? {});
    const cred = await credenciaisInternas(req.user.empresaId, 'melhor-envio');
    if (!cred || cred.status !== 'CONECTADO') throw new ErroDeNegocio('Conecte o Melhor Envio na Central de Integrações antes de cotar.', 409);
    const cepOrigem = d.cepOrigem ?? String(cred.config.cepOrigem ?? '').replace(/\D/g, '');
    if (cepOrigem.length !== 8) throw new ErroDeNegocio('Informe o CEP de origem (ou salve um CEP padrão na configuração do Melhor Envio).', 400);
    try {
      return { opcoes: await cotarMelhorEnvio(cred.config, cred.segredos, { ...d, cepOrigem }) };
    } catch (e) {
      if (e instanceof ErroLoja) throw new ErroDeNegocio(e.message, e.codigo === 'CONFIGURACAO_INCOMPLETA' ? 400 : 502);
      throw e;
    }
  });

  app.get('/integracoes/central/email/caixa', { preHandler: [auth, ver, limiteConexao] }, async (req: any) =>
    ({ mensagens: await caixaDeEntrada(req.user.empresaId) }));

  app.post('/integracoes/central/:provedor/testar', { preHandler: [auth, editar, limiteConexao] }, async (req: any) =>
    testar(req.user.empresaId, req.user.id, Params.parse(req.params).provedor, Corpo.parse(req.body ?? {})));

  app.put('/integracoes/central/:provedor', { preHandler: [auth, editar, limiteConexao] }, async (req: any) =>
    salvar(req.user.empresaId, req.user.id, Params.parse(req.params).provedor, Corpo.parse(req.body ?? {})));

  app.post('/integracoes/central/:provedor/desconectar', { preHandler: [auth, editar] }, async (req: any) =>
    desconectar(req.user.empresaId, req.user.id, Params.parse(req.params).provedor));

  app.delete('/integracoes/central/:provedor', { preHandler: [auth, excluir] }, async (req: any) =>
    remover(req.user.empresaId, req.user.id, Params.parse(req.params).provedor));

  app.get('/integracoes/central/:provedor/historico', { preHandler: [auth, ver] }, async (req: any) =>
    ({ eventos: await historico(req.user.empresaId, Params.parse(req.params).provedor) }));
}

/**
 * Webhook PÚBLICO do WhatsApp (a Meta chama sem sessão). Plugin encapsulado: aqui o JSON
 * chega como Buffer bruto, porque a assinatura X-Hub-Signature-256 é calculada sobre os
 * bytes exatos do corpo. A empresa vem do registro (id na URL); a autenticidade, da
 * assinatura com o App Secret dessa empresa. Responde 200 rápido para a Meta não repetir.
 */
export async function whatsappWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 3 * 1024 * 1024 }, (_req, corpo, feito) => feito(null, corpo));
  const IdReg = z.object({ registroId: z.string().regex(/^[a-z0-9]{20,40}$/) });

  app.get('/integracoes/whatsapp/webhook/:registroId', { preHandler: limiteWebhook }, async (req: any, reply: any) => {
    definirSistemaDaRequisicao('whatsapp:webhook');
    const p = IdReg.safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const cred = await verificarAssinaturaWebhook(p.data.registroId);
    const desafio = desafioValido(req.query ?? {}, cred?.segredos.verifyToken);
    if (!cred || !desafio) return reply.code(403).send();
    await registrarEvento({ empresaId: cred.empresaId, provedor: 'whatsapp', operacao: 'CONECTAR', ok: true, mensagem: 'Webhook verificado pela Meta.' });
    return reply.code(200).type('text/plain').send(desafio);
  });

  app.post('/integracoes/whatsapp/webhook/:registroId', { preHandler: limiteWebhook }, async (req: any, reply: any) => {
    definirSistemaDaRequisicao('whatsapp:webhook');
    const p = IdReg.safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const cred = await verificarAssinaturaWebhook(p.data.registroId);
    const bruto: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!cred) return reply.code(401).send();
    if (!assinaturaValida(bruto, req.headers['x-hub-signature-256'], cred.segredos.appSecret)) {
      // Registrado para o monitoramento de segurança da NEXUS AI (regra WEBHOOK_INVALIDO).
      await registrarEvento({ empresaId: cred.empresaId, provedor: 'whatsapp', operacao: 'SINCRONIZAR', ok: false, codigoErro: 'ASSINATURA_INVALIDA', mensagem: 'Aviso de webhook recusado: assinatura inválida.' }).catch(falhaIgnorada('integracoes/central/central.routes'));
      return reply.code(401).send();
    }
    let payload: unknown;
    try { payload = JSON.parse(bruto.toString('utf8')); } catch { return reply.code(400).send(); }
    const inicio = Date.now();
    try {
      const r = await processarWebhook(cred.empresaId, cred.config.phoneNumberId, payload);
      if (r.recebidas || r.status) await registrarEvento({ empresaId: cred.empresaId, provedor: 'whatsapp', operacao: 'SINCRONIZAR', ok: true, mensagem: `Webhook: ${r.recebidas} recebida(s), ${r.status} status atualizado(s).`, duracaoMs: Date.now() - inicio });
      return reply.code(200).send({ ok: true });
    } catch (e) {
      req.log.error({ err: e instanceof Error ? e.message : 'erro' }, 'falha ao processar webhook do WhatsApp');
      await registrarEvento({ empresaId: cred.empresaId, provedor: 'whatsapp', operacao: 'SINCRONIZAR', ok: false, codigoErro: 'PERSISTENCIA', mensagem: 'Falha ao processar evento do webhook.', duracaoMs: Date.now() - inicio });
      return reply.code(500).send(); // a Meta reenvia; o processamento é idempotente
    }
  });
}

/**
 * Webhooks PÚBLICOS de cobrança. O aviso só serve de gatilho: o pagamento é sempre consultado
 * na API do provedor com a credencial da empresa dona do registro (ver cobrancas.service.ts).
 *  - Asaas: exige o cabeçalho asaas-access-token igual ao "Token do webhook" salvo.
 *  - Mercado Pago: notification_url única por empresa; aceita o id em data.id (corpo) ou
 *    na query (data.id / id) e consulta GET /v1/payments/{id}.
 * Sempre 200 rápido quando autenticado (o provedor reenvia em erro; a baixa é idempotente).
 */
/**
 * Assinatura do aviso do Mercado Pago (cabeçalho x-signature: "ts=...,v1=...").
 * Texto assinado: "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" (partes ausentes ficam de fora),
 * HMAC-SHA256 com a assinatura secreta da aplicação, em hexadecimal.
 */
export function assinaturaMercadoPagoValida(p: { assinatura: unknown; requestId: unknown; dataId: string; segredo: string }): boolean {
  const cab = Array.isArray(p.assinatura) ? p.assinatura[0] : p.assinatura;
  if (typeof cab !== 'string' || !p.segredo) return false;
  const partes = Object.fromEntries(cab.split(',').map((x) => x.split('=').map((y) => y.trim()) as [string, string]));
  const ts = partes.ts; const v1 = partes.v1;
  if (!ts || !v1 || !/^\d{1,16}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  // Sem recusar aviso antigo de propósito: o Mercado Pago reenvia avisos que falharam, e o
  // aviso é só um gatilho (o pagamento é consultado na API), então repetir um não faz mal.
  const rid = Array.isArray(p.requestId) ? p.requestId[0] : p.requestId;
  const dataId = /^[a-z0-9]+$/i.test(p.dataId) ? p.dataId.toLowerCase() : p.dataId;
  let texto = '';
  if (dataId) texto += `id:${dataId};`;
  if (typeof rid === 'string' && rid) texto += `request-id:${rid};`;
  texto += `ts:${ts};`;
  const esperado = createHmac('sha256', p.segredo).update(texto).digest();
  const recebido = Buffer.from(v1, 'hex');
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

/** Fase 7 (F7-02): consulta ao provedor falhou por rede/tempo/5xx → pedir reenvio do aviso. */
const falhaTransitoria = (r: { resultado: string }) => r.resultado === 'FALHA_CONSULTA' && (r as { transitoria?: boolean }).transitoria === true;

export async function cobrancasWebhookRoutes(app: FastifyInstance): Promise<void> {
  const IdReg = z.object({ registroId: z.string().regex(/^[a-z0-9]{20,40}$/) });

  app.post('/integracoes/asaas/webhook/:registroId', { preHandler: limiteWebhook }, async (req: any, reply: any) => {
    definirSistemaDaRequisicao('asaas:webhook');
    const p = IdReg.safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const cred = await credenciaisPorRegistro(p.data.registroId, 'ASAAS');
    const recebido = Buffer.from(String(req.headers['asaas-access-token'] ?? ''));
    const esperado = Buffer.from(cred?.segredos.webhookToken ?? '');
    if (!cred) return reply.code(401).send();
    if (!esperado.length || recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) {
      await registrarEvento({ empresaId: cred.empresaId, provedor: 'asaas', operacao: 'SINCRONIZAR', ok: false, codigoErro: 'ASSINATURA_INVALIDA', mensagem: 'Aviso de webhook recusado: token inválido.' }).catch(falhaIgnorada('integracoes/central/central.routes'));
      return reply.code(401).send();
    }
    const evento = String(req.body?.event ?? '');
    const idPagamento = String(req.body?.payment?.id ?? '');
    if (['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED_IN_CASH', 'PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL'].includes(evento) && idPagamento) {
      const r = await conferirPagamento(cred.empresaId, 'asaas', idPagamento);
      if (falhaTransitoria(r)) return reply.code(503).send({ ok: false, reenviar: true });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post('/integracoes/mercadopago/webhook/:registroId', { preHandler: limiteWebhook }, async (req: any, reply: any) => {
    definirSistemaDaRequisicao('mercadopago:webhook');
    const p = IdReg.safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const cred = await credenciaisPorRegistro(p.data.registroId, 'MERCADO_PAGO');
    if (!cred) return reply.code(404).send();
    const tipo = String(req.body?.type ?? req.query?.type ?? req.query?.topic ?? '');
    const id = String(req.body?.data?.id ?? req.query?.['data.id'] ?? req.query?.id ?? '');
    // Auditoria 05/12/2026: com a "Assinatura secreta" salva na Central, o aviso só vale
    // com a assinatura x-signature do Mercado Pago. Sem ela, o aviso continua sendo só um
    // gatilho: o pagamento é sempre consultado na API com o token da loja e o valor é conferido.
    const segredoWebhook = (cred.segredos as Record<string, string | undefined>).webhookSecret;
    if (segredoWebhook && !assinaturaMercadoPagoValida({
      assinatura: req.headers['x-signature'], requestId: req.headers['x-request-id'],
      dataId: String(req.query?.['data.id'] ?? req.body?.data?.id ?? ''), segredo: segredoWebhook,
    })) {
      await registrarEvento({ empresaId: cred.empresaId, provedor: 'mercadopago', operacao: 'SINCRONIZAR', ok: false, codigoErro: 'ASSINATURA_INVALIDA', mensagem: 'Aviso de webhook recusado: assinatura inválida.' }).catch(falhaIgnorada('integracoes/central/central.routes'));
      return reply.code(401).send();
    }
    if (tipo === 'payment' && id) {
      const r = await conferirPagamento(cred.empresaId, 'mercadopago', id);
      if (falhaTransitoria(r)) return reply.code(503).send({ ok: false, reenviar: true });
    }
    return reply.code(200).send({ ok: true });
  });
}
