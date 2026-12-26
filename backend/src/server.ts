import './lib/fuso-processo.js';
import { financeiroAvancadoRoutes } from './modules/financeiro/financeiro-avancado.routes.js';
import { iniciarAgendadorDeRecorrencias, pararAgendadorDeRecorrencias } from './modules/financeiro/financeiro-avancado.service.js';
import Fastify, { LogController } from 'fastify';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { opcoesCors } from './lib/cors.js';
import { ehHomologacao } from './lib/ambiente.js';
import jwt from '@fastify/jwt';
import cookie from '@fastify/cookie';
import dotenv from 'dotenv';
import { pathToFileURL } from 'node:url';
import { classificarErro } from './lib/resposta-erro.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { dashboardRealRoutes } from './modules/dashboard/dashboard.routes.js';
import { empresaRoutes } from './modules/empresa/empresa.routes.js';
import { usuariosRoutes } from './modules/usuarios/usuarios.routes.js';
import { produtosRoutes } from './modules/produtos/produtos.routes.js';
import { chatFornecedorRoutes } from './modules/fornecedores/chat-fornecedor.routes.js';
import { importacaoPlanilhaRoutes } from './modules/produtos/importacao-planilha.routes.js';
import { importacaoCadastrosRoutes } from './modules/importacao/importacao-cadastros.js';
import { kitsRoutes } from './modules/produtos/kits.routes.js';
import { estoqueRoutes } from './modules/estoque/estoque.routes.js';
import { comprasRoutes } from './modules/compras/compras.routes.js';
import { vendasRoutes } from './modules/vendas/vendas.routes.js';
import { pdvRoutes } from './modules/pdv/pdv.routes.js';
import { fluxoCaixaRoutes } from './modules/fluxo-caixa/fluxo-caixa.routes.js';
import { indicadoresRoutes } from './modules/indicadores/indicadores.routes.js';
import { gestaoRoutes } from './modules/gestao/gestao.routes.js';
import { rhRoutes } from './modules/rh/rh.routes.js';
// Ciclo 1 — Plano de Desenvolvimento DISC. Registro separado de `rhRoutes`
// porque é um módulo com rotas, regra e IA próprios; o cadastro das rotas do RH
// continua exatamente como estava.
import { planoDesenvolvimentoRoutes } from './modules/rh/plano-desenvolvimento.routes.js';
// Ciclo 2 — Treinamentos, participantes e presença. Mesmo motivo: módulo
// próprio, rotas na raiz (padrão do RH: `/funcionarios`, e não `/rh/...`).
import { treinamentosRoutes } from './modules/rh/treinamentos.routes.js';
// Ciclo 3 — Liderança Empática (feedback) e Gestão de Tempo (leitura de ponto).
// Nenhuma das duas grava jornada: a Gestão de Tempo só LÊ o `Ponto`.
import { liderancaRoutes } from './modules/rh/lideranca.routes.js';
import { gestaoTempoRoutes } from './modules/rh/gestao-tempo.routes.js';
// Ciclo 4 — Loja de Recompensas e resgates. Catálogo e estoque próprios; o
// saldo de pontos é calculado, nunca gravado.
import { lojaRoutes } from './modules/rh/loja.routes.js';
// Ciclo 6: sessao de inventario. A folha conta quem contou e quando, e o
// saldo do sistema fica congelado no momento em que a sessao abre.
import { inventarioRoutes } from './modules/rh/inventario.routes.js';
// Ciclo 5 — Pontuação configurável por empresa. Os critérios, os valores e as
// condições são da empresa; o NEXUS só mede o evento real e credita o que ela
// configurou.
import { pontuacaoRoutes } from './modules/rh/pontuacao.routes.js';
import { folhaRoutes } from './modules/rh/folha.routes.js';
import { iaRoutes } from './modules/ia/ia.routes.js';
import { importacaoRoutes } from './modules/importacao/importacao.routes.js';
import { assinaturaRoutes } from './modules/assinatura/assinatura.routes.js';
import { plataformaRoutes } from './modules/assinatura/plataforma.routes.js';
import { mercadoRoutes } from './modules/mercado/mercado.routes.js';
import { mercadoFase3Routes } from './modules/mercado/mercado-fase3.routes.js';
import { crediarioCondicionalRoutes } from './modules/roupas/crediario-condicional.routes.js';
import { alimentacaoRoutes } from './modules/comandas/alimentacao.routes.js';
import { monitorMesaRoutes } from './modules/comandas/monitor-mesa.routes.js';
import { gradeVendedoresRoutes } from './modules/roupas/grade-vendedores.routes.js';
import { deliveryRoutes } from './modules/comandas/delivery.routes.js';
import { iniciarPollingIfood, pararPollingIfood } from './modules/comandas/ifood.service.js';
import { fase8Routes } from './modules/gestao/fase8.routes.js';
import { iniciarEnviosPainel, pararEnviosPainel } from './modules/gestao/painel-dono.service.js';
import { iniciarAvisosCrediario, pararAvisosCrediario } from './modules/roupas/crediario.service.js';
import { iniciarAgendadorDeRebaixa, pararAgendadorDeRebaixa } from './modules/mercado/promocoes-mercado.service.js';
import { comandasRoutes } from './modules/comandas/comandas.routes.js';
import { cardapioFotoRoutes } from './modules/comandas/cardapio-foto.routes.js';
import { receitaFotoRoutes } from './modules/produtos/receita-foto.routes.js';
import { roupasRoutes } from './modules/roupas/roupas.routes.js';
import { suporteRoutes } from './modules/suporte/suporte.routes.js';
import { suporteConversaRoutes } from './modules/suporte/suporte-conversa.routes.js';
import { parametrosRoutes } from './modules/parametros/parametros.routes.js';
import { acessoRoutes } from './modules/usuarios/acesso.routes.js';
import { integracoesRoutes } from './modules/integracoes/integracoes.routes.js';
import { shopeeRoutes } from './modules/integracoes/shopee/shopee.routes.js';
import { centralIntegracoesRoutes, whatsappWebhookRoutes, cobrancasWebhookRoutes } from './modules/integracoes/central/central.routes.js';
import { pixRoutes } from './modules/payments/pix.routes.js';
import { cartaoRoutes } from './modules/payments/cartao.routes.js';
import { lgpdRoutes } from './modules/lgpd/lgpd.routes.js';
import { termosRoutes } from './modules/termos/termos.routes.js';
import { apiPublicaRoutes } from './modules/api-publica/api-publica.routes.js';
import { ttsRoutes } from './modules/tts/tts.controller.js';
import { relatoriosRoutes } from './modules/relatorios/relatorios.routes.js';
import { relatoriosProntosRoutes } from './modules/relatorios/relatorios-prontos.js';
import { fornecedoresRoutes } from './modules/fornecedores/fornecedores.routes.js';
import { fornecedorFichaRoutes } from './modules/fornecedores/fornecedor-ficha.routes.js';
import { compraFichaRoutes } from './modules/compras/compra-ficha.routes.js';
import { compraXmlRoutes } from './modules/compras/compra-xml.routes.js';
import { notaFotoRoutes } from './modules/compras/nota-foto.routes.js';
import { produtoFichaRoutes } from './modules/produtos/produto-ficha.routes.js';
import { produtoFotoRoutes } from './modules/produtos/produto-foto.routes.js';
import { consumidorAuthRoutes } from './modules/clube/consumidor-auth.routes.js';
import { areaClienteRoutes } from './modules/clube/area-cliente.routes.js';
import { adminClubeRoutes } from './modules/clube/admin-clube.routes.js';
import { lojaClubeRoutes } from './modules/clube/loja-clube.routes.js';
import { promocoesClubeRoutes } from './modules/clube/promocoes.routes.js';
import { radarRoutes } from './modules/radar/radar.routes.js';
import { fiscalRoutes } from './modules/fiscal/fiscal.routes.js';
import { registerAuthentication } from './middlewares/auth.js';
import { prisma } from './lib/prisma.js';
import { comoSistema } from './lib/tenant-context.js';
import { opcoesDeLog } from './lib/logger.js';
import { avisoConfiguracaoProxy, configuracaoTrustProxy } from './lib/client-ip.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createRateLimiter, criarLimiteGeralPorIp } from './middlewares/rateLimiter.js';
import { iniciarAgendadorDeSnapshot, pararAgendadorDeSnapshot, TAREFAS_DIARIAS } from './scripts/scheduler.js';
import { tarefasAtrasadas } from './lib/tarefa-agendada.js';
import { iniciarAgendadorML, pararAgendadorML } from './modules/integracoes/agendador-ml.js';
import { iniciarAgendadorShopee, pararAgendadorShopee } from './modules/integracoes/shopee/shopee-scheduler.js';
import { iniciarAgendadorIntegracoes, pararAgendadorIntegracoes } from './modules/integracoes/central/integracoes-agendador.js';
import { nexusAiRoutes } from './modules/nexus-ai/gateway.routes.js';
import { iniciarMonitorNexusAI, pararMonitorNexusAI } from './modules/nexus-ai/eventos/agendador.js';
import { iniciarAgendadorDeAutomacoes, pararAgendadorDeAutomacoes } from './modules/ia/automacoes-agendador.js';
import { registrarExportacaoSeFor } from './modules/nexus-ai/eventos/exportacoes.js';
import { alertarErro, alertaErroConfigurado, limparTexto } from './lib/alerta-erro.js';
import { anotarSobrecarga, diagnosticarFalha, ligarMonitorDeServicosExternos, moduloDaRota, registrarLogDeRequisicao } from './lib/observabilidade.js';
import { capturarFalhasDoProcesso, iniciarMonitor, pararMonitor } from './lib/monitor-processo.js';

dotenv.config();

/**
 * `bodyLimit` de 20 MB — obrigatório, não é folga.
 *
 * O upload de documentos do RH viaja em base64 dentro do JSON (ver o comentário
 * de transporte em `modules/rh/rh.routes.ts`). Base64 custa ~33% de overhead:
 * um arquivo de 10 MB — o limite anunciado na interface — vira um corpo de
 * ~13,3 MB. O padrão do Fastify é 1 MB, que derrubaria a requisição com
 * `413 FST_ERR_CTP_BODY_TOO_LARGE` ANTES de qualquer validação nossa, e o
 * operador veria só "arquivo grande demais" num arquivo que está dentro do
 * limite real. 20 MB dão folga para o base64 + o resto do JSON do mesmo body.
 */
/**
 * `logger` como objeto (antes: `true`) — configuração padrão do Pino
 * (nível info, stdout; desde a Fase 9 uma linha por requisição, ver
 * lib/observabilidade.ts), com um acréscimo: o serializer `req` que mascara valores
 * de parâmetros sensíveis na URL (code/state do callback OAuth do Mercado
 * Livre, tokens) nas linhas de log. Nenhum log é desativado; nas demais rotas
 * só as chaves sensíveis conhecidas são afetadas (ver `lib/log-redacao.ts`).
 */
const app = Fastify({
  // Configuração única de log (redação de segredos, nível por LOG_LEVEL): lib/logger.ts.
  logger: opcoesDeLog,
  // Fase 9: as duas linhas padrão ("incoming request"/"request completed") não diziam rota,
  // módulo nem empresa. Foram trocadas por UMA linha completa (lib/observabilidade.ts).
  logController: new LogController({ disableRequestLogging: true }),
  bodyLimit: 20 * 1024 * 1024,
  // `true` (padrão anterior) ou o número de proxies confiáveis em TRUST_PROXY_HOPS: lib/client-ip.ts.
  trustProxy: configuracaoTrustProxy(),
  // Identificador de requisição: reaproveita o `X-Request-Id` recebido (se tiver formato seguro)
  // ou gera um UUID. Vai em toda linha de log (`reqId`) e volta no cabeçalho da resposta.
  requestIdHeader: false,
  genReqId: (req) => {
    const recebido = req.headers['x-request-id'];
    const valor = Array.isArray(recebido) ? recebido[0] : recebido;
    return valor && /^[A-Za-z0-9._-]{8,64}$/.test(valor) ? valor : randomUUID();
  },
});

// Cabeçalhos de segurança em TODA resposta da API.
// A CSP restritiva vale só para respostas JSON (a API não serve páginas); PDFs e
// downloads continuam abrindo normalmente.
// Toda exportação bem-sucedida fica na auditoria (monitoramento de exportação em massa da NEXUS AI).
app.addHook('onResponse', registrarExportacaoSeFor);
// Fase 9: uma linha de log por requisição (rota, módulo, status, duração, empresa) + métricas.
registrarLogDeRequisicao(app);
ligarMonitorDeServicosExternos();

app.addHook('onSend', async (request, reply, payload) => {
  reply.header('X-Request-Id', request.id);
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const tipo = String(reply.getHeader('content-type') ?? '');
  if (tipo.startsWith('application/json')) {
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  return payload;
});

// Métodos declarados e origens normalizadas: ver lib/cors.ts.
await app.register(cors, opcoesCors());
// Limite geral por IP em toda a API (auditoria de segurança 05/12/2026). Depois do CORS,
// para a resposta 429 também levar os cabeçalhos de CORS e a tela mostrar a mensagem.
app.addHook('onRequest', criarLimiteGeralPorIp());
await app.register(cookie);
validarJwtSecret();
await app.register(jwt, { secret: process.env.JWT_SECRET! });

await app.register(registerAuthentication);
// O Enterprise Pack (pasta Nexus-OS-Enterprise-Pack/ na raiz) ainda não está integrado ao backend.

/**
 * Tratamento de erros centralizado (Seção 45). Ordem importa:
 *  1. Zod (validação de entrada) -> 400 com os issues detalhados.
 *  2. ErroDeNegocio -> usa o status explícito que a rota escolheu.
 *  3. Erros conhecidos do Prisma (unicidade, registro não encontrado) ->
 *     status apropriado sem vazar detalhes internos do banco.
 *  4. `new Error('mensagem')` lançado deliberadamente dentro de uma rota
 *     (convenção usada em todos os módulos deste projeto) -> 400 com a
 *     própria mensagem, porque foi escrita para o usuário final.
 *  5. Qualquer outra coisa (bug real, exceção não prevista) -> 500 genérico;
 *     o detalhe completo vai só para o log do servidor, nunca na resposta.
 */
app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
  // P2 — a tradução erro → resposta pública vive em lib/resposta-erro.ts, a
  // mesma regra que a idempotência das vendas usa ao gravar o desfecho.
  // Nível de log pelo TIPO do erro: falha do cliente (validação, regra de negócio,
  // 4xx) é `info`; só o que vira 500 é `error` — é o que monitoramento e alertas contam.
  const rota = request.routeOptions?.url ?? request.url.split('?')[0];
  const resposta = classificarErro(error, request.id);
  if (resposta.tipo === 'sobrecarga') {
    anotarSobrecarga();
    // Capacidade esgotada (fila de conexões/transação além do tempo): 503 com Retry-After,
    // para o cliente tentar de novo — não é bug, é sobrecarga. Registrado para o monitoramento.
    request.log.warn({ rota, evento: 'capacidade_excedida', mensagem: error.message?.slice(0, 200) }, 'transação sem conexão disponível a tempo');
  } else if (resposta.tipo === 'cliente') {
    request.log.info({ rota, erro: error.name, mensagem: error.message?.slice(0, 300) }, 'requisição recusada');
  } else if (resposta.tipo === 'indisponivel') {
    // Plano 7.1 — "não configurado" (PIX, cartão, fiscal…) não é falha do servidor: aviso, não erro.
    request.log.warn({ rota, evento: 'funcionalidade_nao_configurada', mensagem: error.message?.slice(0, 300) }, 'funcionalidade não configurada');
  } else {
    // Fase 9: onde (rota/módulo), qual dependência, se gravou e se é seguro repetir.
    const temChave = Boolean(request.headers['x-idempotency-key'] ?? (request.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey);
    const diagnostico = diagnosticarFalha(error, request.method, temChave);
    request.log.error({ err: error, rota, modulo: moduloDaRota(request.routeOptions?.url), metodo: request.method, evento: 'erro_interno', ...diagnostico }, 'erro interno não tratado');
    // Fase 0.3: avisa o dono (e-mail/webhook), com o mesmo código de referência que o usuário vê.
    alertarErro({ origem: 'api', onde: `${request.method} ${rota}`, referencia: request.id, erro: error, empresaId: (request.user as { empresaId?: string } | undefined)?.empresaId });
  }
  for (const [nome, valor] of Object.entries(resposta.headers ?? {})) reply.header(nome, valor);
  // `referencia` = id da requisição: o usuário pode informá-lo e o erro é achado no log.
  return reply.status(resposta.status).send(resposta.corpo);
});

// Disponibilidade (liveness): o processo responde. Usado pelo health check do Render.
// `ambiente` só aparece na homologação, para o monitor e as pessoas saberem onde estão.
app.get('/health', async () => ({ status: 'ok', service: 'NEXUS OS', ...(ehHomologacao() ? { ambiente: 'homologacao' } : {}) }));

/**
 * RLS de verdade só vale se (1) o papel que o servidor usa NÃO ignora RLS
 * (superusuário ou BYPASSRLS ignoram) e (2) toda tabela com `empresaId` tem RLS ligado.
 */
async function situacaoRls(): Promise<{ rls: 'ativo' | 'desligado'; tabelasSemRls: number }> {
  return comoSistema('health:rls', async () => {
    const papel = await prisma.$queryRaw<Array<{ ignora: boolean }>>`
      SELECT (r.rolsuper OR r.rolbypassrls) AS ignora FROM pg_roles r WHERE r.rolname = current_user`;
    const sem = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n
        FROM pg_class c
        JOIN pg_namespace ns ON ns.oid = c.relnamespace
       WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
         AND EXISTS (SELECT 1 FROM information_schema.columns col
                      WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'empresaId')`;
    const tabelasSemRls = Number(sem[0]?.n ?? 0);
    const ignora = papel[0]?.ignora !== false;
    return { rls: !ignora && tabelasSemRls === 0 ? 'ativo' : 'desligado', tabelasSemRls };
  });
}

// Prontidão (readiness): o processo consegue falar com o banco. 503 quando não.
// Não expõe host, versão nem mensagem de erro do banco — só o estado e a latência.
app.get('/health/ready', async (request, reply) => {
  const inicio = Date.now();
  try {
    await Promise.race([
      comoSistema('health:ready', () => prisma.$queryRaw`SELECT 1`),
      new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error('timeout do banco (3 s)')), 3000)),
    ]);
    const latenciaBancoMs = Date.now() - inicio;
    // Tarefas diárias sem sucesso há mais de 26 h (o monitor externo alerta). Não derruba a prontidão.
    const atrasadas = await tarefasAtrasadas([...TAREFAS_DIARIAS]).catch(() => [] as string[]);
    // 16/12/2026: confirmação do RLS (isolamento entre empresas no banco). Diz só
    // "ativo"/"desligado" e quantas tabelas com empresaId estão sem RLS; o monitor
    // externo alerta quando não está "ativo". Não expõe nome de papel nem de tabela.
    const rls = await situacaoRls().catch(() => ({ rls: 'desconhecido' as const, tabelasSemRls: null }));
    return { status: 'ok', banco: 'ok', latenciaBancoMs, tarefasAtrasadas: atrasadas, ...rls, uptimeS: Math.round(process.uptime()) };
  } catch (err) {
    request.log.error({ err, evento: 'banco_indisponivel' }, 'health/ready: banco indisponível');
    return reply.status(503).send({ status: 'indisponivel', banco: 'falha', uptimeS: Math.round(process.uptime()) });
  }
});

// Erros de tela do frontend (error.tsx / global-error.tsx): vão para o MESMO log
// estruturado do backend, com o id da requisição, para serem achados e contados.
// Público de propósito (a tela pode quebrar antes do login), com corpo pequeno
// e validado, e limite por IP.
const limiteTelemetria = createRateLimiter(30, 60_000, { nome: 'telemetria-erro' });
const esquemaErroFrontend = z.object({
  mensagem: z.string().trim().min(1).max(500),
  digest: z.string().max(100).optional(),
  pagina: z.string().max(300).optional(),
  pilha: z.string().max(4000).optional(),
});
app.post('/telemetria/erro-frontend', { preHandler: limiteTelemetria, bodyLimit: 16 * 1024 }, async (request, reply) => {
  const dados = esquemaErroFrontend.parse(request.body);
  request.log.warn({ evento: 'erro_frontend', ...dados, userAgent: String(request.headers['user-agent'] ?? '').slice(0, 200) }, 'erro no frontend');
  alertarErro({ origem: 'frontend', onde: dados.pagina, referencia: dados.digest, erro: { nome: 'Erro de tela', mensagem: dados.mensagem, pilha: dados.pilha } });
  return reply.status(204).send();
});

// Fase 9: venda presa na fila do caixa (recusada de vez ou falhando há vários envios).
// O caixa manda só id local, chave, tentativas, idade e o erro; o servidor anota no log
// com a empresa e o operador, diz o que ELE sabe daquela chave (gravou ou não) e avisa o dono.
const limitePdvFila = createRateLimiter(30, 60_000, { nome: 'telemetria-pdv-fila' });
const esquemaPdvFila = z.object({
  operacaoId: z.string().min(8).max(64),
  idempotencyKey: z.string().min(8).max(128),
  tipo: z.string().max(30),
  situacao: z.enum(['DIVERGENCIA', 'PERSISTENTE']),
  tentativas: z.number().int().min(0).max(100000),
  idadeS: z.number().int().min(0).max(10 * 365 * 86400),
  erro: z.string().max(300).optional(),
});
app.post('/telemetria/pdv-fila', { preHandler: [limitePdvFila, (app as any).authenticate], bodyLimit: 8 * 1024 }, async (request, reply) => {
  const dados = esquemaPdvFila.parse(request.body);
  const u = (request as { usuarioValidado?: { id: string; empresaId: string } | null }).usuarioValidado;
  const registro = u
    ? await prisma.idempotencyKey.findFirst({ where: { empresaId: u.empresaId, key: dados.idempotencyKey }, select: { status: true, vendaId: true, updatedAt: true } })
    : null;
  const noServidor = registro ? { chaveNoServidor: registro.status, vendaGravada: Boolean(registro.vendaId), chaveAtualizadaEm: registro.updatedAt.toISOString() } : { chaveNoServidor: 'NAO_RECEBIDA', vendaGravada: false };
  request.log.warn({ evento: 'pdv_fila_falha', modulo: 'pdv', empresaId: u?.empresaId, usuarioId: u?.id, ...dados, erro: dados.erro ? limparTexto(dados.erro) : undefined, ...noServidor }, 'venda presa na fila do caixa');
  alertarErro({
    origem: 'pdv',
    onde: dados.situacao === 'DIVERGENCIA' ? 'venda recusada (precisa revisão)' : 'venda sem confirmar há vários envios',
    referencia: dados.operacaoId,
    empresaId: u?.empresaId,
    chaveAntiSpam: `${u?.empresaId}|${dados.operacaoId}|${dados.situacao}`,
    erro: { nome: dados.situacao, mensagem: `${dados.erro ?? 'sem mensagem'} · tentativas ${dados.tentativas} · na fila há ${Math.round(dados.idadeS / 60)} min · servidor: ${noServidor.chaveNoServidor}${noServidor.vendaGravada ? ' (venda gravada)' : ''}` },
  });
  return reply.status(204).send();
});

await app.register(dashboardRealRoutes, { prefix: "/dashboard" });
await app.register(authRoutes);
await app.register(empresaRoutes);
await app.register(usuariosRoutes);
await app.register(produtosRoutes);
await app.register(importacaoPlanilhaRoutes);
await app.register(importacaoCadastrosRoutes);
await app.register(kitsRoutes);
await app.register(estoqueRoutes);
await app.register(comprasRoutes);
await app.register(vendasRoutes);
await app.register(pdvRoutes);
await app.register(fluxoCaixaRoutes);
await app.register(gestaoRoutes);
await app.register(rhRoutes);
// Ciclo 1: rotas na RAIZ (sem prefixo), igual ao restante do módulo RH —
// `GET /funcionarios`, e não `GET /rh/funcionarios`.
await app.register(planoDesenvolvimentoRoutes);
// Ciclo 2: Treinamentos. Rotas na raiz também, por consistência com o RH.
await app.register(treinamentosRoutes);
// Ciclo 3: Liderança Empática e Gestão de Tempo. Rotas na raiz, mesmo padrão.
await app.register(liderancaRoutes);
await app.register(gestaoTempoRoutes);
// Ciclo 4: Loja de Recompensas e resgates. Rotas na raiz, mesmo padrão.
await app.register(lojaRoutes);
// Ciclo 6: sessoes de inventario e contagens.
await app.register(inventarioRoutes);
// Ciclo 5: critérios de pontuação da empresa, apuração e lançamento manual.
await app.register(pontuacaoRoutes);
// Folha de pagamento: rotas separadas, registradas no mesmo prefixo do RH.
await app.register(folhaRoutes);
await app.register(iaRoutes);
await app.register(importacaoRoutes);
await app.register(assinaturaRoutes);
await app.register(plataformaRoutes);
await app.register(mercadoRoutes);
await app.register(mercadoFase3Routes);
await app.register(crediarioCondicionalRoutes);
await app.register(alimentacaoRoutes);
await app.register(monitorMesaRoutes);
await app.register(gradeVendedoresRoutes);
await app.register(deliveryRoutes);
await app.register(indicadoresRoutes); // Tela Indicadores › Meu ramo
await app.register(fase8Routes); // Fase 8: painel do dono, RH (escala/banco/folha), modelo por ramo
await app.register(comandasRoutes);
await app.register(cardapioFotoRoutes);
await app.register(receitaFotoRoutes);
await app.register(roupasRoutes);
await app.register(suporteRoutes);
await app.register(suporteConversaRoutes);
await app.register(parametrosRoutes);
await app.register(acessoRoutes);
await app.register(integracoesRoutes);
await app.register(shopeeRoutes);
await app.register(centralIntegracoesRoutes);
await app.register(whatsappWebhookRoutes);
await app.register(cobrancasWebhookRoutes);
await app.register(nexusAiRoutes);
await app.register(pixRoutes);
await app.register(cartaoRoutes);
await app.register(lgpdRoutes);
await app.register(termosRoutes);
await app.register(apiPublicaRoutes);
await app.register(ttsRoutes);
await app.register(relatoriosRoutes);
await app.register(relatoriosProntosRoutes);
await app.register(fornecedoresRoutes);
await app.register(fornecedorFichaRoutes);
await app.register(chatFornecedorRoutes);
await app.register(compraFichaRoutes);
await app.register(compraXmlRoutes);
await app.register(notaFotoRoutes);
// Ficha completa do produto (cadastro ERP por abas).
await app.register(produtoFichaRoutes);
// Foto do produto (NEXUS CLUB, F-Foto): envio para o armazenamento privado.
await app.register(produtoFotoRoutes);
// NEXUS CLUB (Fase 3): cadastro e login do consumidor. Desligado até NEXUS_CLUB_HABILITADO=true + segredos.
await app.register(consumidorAuthRoutes);
// NEXUS CLUB (Fase 5): área do cliente — clubes, autorizações, compras, meus dados.
await app.register(areaClienteRoutes);
// NEXUS CLUB (Fase 6): painel da loja (aba NEXUS CLUB em Clientes).
await app.register(adminClubeRoutes);
await app.register(lojaClubeRoutes);
// NEXUS CLUB (Fase 7): promoções do clube (loja) e vitrine (cliente).
await app.register(promocoesClubeRoutes);
await app.register(fiscalRoutes);
// Fase 2 · 2.4: histórico de baixas, recorrências, cartão × extrato, divergências.
await app.register(financeiroAvancadoRoutes);
// Radar Organizacional: uma única chamada (/radar/resumo) alimenta a tela.
await app.register(radarRoutes, { prefix: "/radar" });

// Exportado para testes de integração (o servidor só escuta quando este arquivo é o ponto de entrada).
export { app };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3333);
  capturarFalhasDoProcesso();
  await app.listen({ port, host: '0.0.0.0' });
  iniciarMonitor();
  // P13: avisa (uma vez) quando o IP do cliente pode ser forjado.
  const avisoProxy = process.env.NODE_ENV === 'production' ? avisoConfiguracaoProxy() : null;
  if (avisoProxy) app.log.warn({ evento: 'config_proxy_ausente' }, avisoProxy);
  // Para conferir se o aviso chega: ALERTA_ERRO_ENVIAR_TESTE=1 manda um aviso de teste ao subir.
  if (process.env.ALERTA_ERRO_ENVIAR_TESTE === '1') {
    if (alertaErroConfigurado()) alertarErro({ origem: 'teste', onde: 'início do servidor', erro: { nome: 'Teste', mensagem: 'Se você recebeu isto, o alerta de erro do NEXUS está funcionando. Pode remover ALERTA_ERRO_ENVIAR_TESTE.' } });
    else app.log.warn({ evento: 'alerta_erro_sem_destino' }, 'ALERTA_ERRO_ENVIAR_TESTE=1, mas ALERTA_ERRO_EMAIL e ALERTA_ERRO_WEBHOOK_URL estão vazios');
  }
  // Agendadores rodam fora de requisições: escopo de sistema explícito. Os
  // timers criados aqui herdam este contexto (AsyncLocalStorage).
  void comoSistema('agendador:snapshot-estoque', () => iniciarAgendadorDeSnapshot());
  // Agendador persistente de sync ML: provisiona tarefas das contas CONECTADAS
  // e inicia o despertador recursivo (o estado vive no banco — sobrevive a
  // restart). Desabilitável com ML_SYNC_AUTO=false.
  void comoSistema('agendador:mercadolivre', () => iniciarAgendadorML());
  void comoSistema('agendador:shopee', () => iniciarAgendadorShopee());
  // Central de Integrações: pedidos WooCommerce automáticos e retenção (LGPD). INTEGRACOES_AGENDADOR=false desliga.
  void comoSistema('agendador:integracoes', () => iniciarAgendadorIntegracoes());
  // NEXUS AI: monitoramento de segurança determinístico (funciona sem o provedor de IA). NEXUS_AI_MONITOR=false desliga.
  void comoSistema('agendador:nexus-ai-monitor', () => iniciarMonitorNexusAI());
  // Regras SE/ENTÃO da aba Alertas a cada AUTOMACOES_INTERVALO_MIN (15). AUTOMACOES_AGENDADAS=false desliga.
  void comoSistema('agendador:automacoes', () => iniciarAgendadorDeAutomacoes());
  // Contas recorrentes (aluguel, internet...) a cada 6 h. RECORRENCIAS_AGENDADAS=false desliga.
  void comoSistema('agendador:recorrencias', () => iniciarAgendadorDeRecorrencias());
  // Rebaixa automática de lotes perto de vencer (só em quem ligou o parâmetro). REBAIXA_VALIDADE_AGENDADA=false desliga.
  void comoSistema('agendador:rebaixa-validade', () => iniciarAgendadorDeRebaixa(app.log));
  // Lembretes de parcela do crediário pelo WhatsApp: só com CREDIARIO_AVISOS=1 (mensagem ao cliente final).
  void comoSistema('agendador:avisos-crediario', () => iniciarAvisosCrediario(app.log));
  iniciarPollingIfood(app.log); // Fase 7: só com IFOOD_POLLING=1
  iniciarEnviosPainel(app.log); // Fase 8: só com PAINEL_ENVIO=1

  async function encerrarComCuidado(sinal: string) {
    app.log.info(`${sinal} recebido, encerrando NEXUS OS...`);
    pararAgendadorDeSnapshot();
    pararMonitor();
    await pararAgendadorML();
    await pararAgendadorShopee();
    await pararAgendadorIntegracoes();
    pararMonitorNexusAI();
    pararAgendadorDeAutomacoes();
    pararAgendadorDeRecorrencias();
    pararAgendadorDeRebaixa();
    pararAvisosCrediario();
    pararPollingIfood();
    pararEnviosPainel();
    await app.close();
    await prisma.$disconnect();
  }
  process.once('SIGTERM', () => void encerrarComCuidado('SIGTERM'));
  process.once('SIGINT', () => void encerrarComCuidado('SIGINT'));
}

/**
 * Valida que JWT_SECRET está definido e tem pelo menos 32 caracteres.
 * Lança Error se inválido, impedindo a inicialização do servidor.
 * Exportado para ser testável isoladamente.
 */
export function validarJwtSecret(): void {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      'JWT_SECRET não definido ou com menos de 32 caracteres. O servidor não pode iniciar sem um segredo JWT seguro.'
    );
  }
}
