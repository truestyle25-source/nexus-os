import type { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { comoSistema } from '../lib/tenant-context.js';
import { ipDoCliente } from '../lib/client-ip.js';
import { logDe } from '../lib/logger.js';

const log = logDe('rate-limit');

/** Senhas erradas por hora para o mesmo e-mail antes de travar por 15 minutos. */
export const LIMITE_FALHAS_LOGIN_HORA = 30;

/**
 * Incrementa, de forma ATÔMICA, o contador da janela fixa de `chave` e devolve
 * o valor depois do incremento. Um único comando SQL (INSERT ... ON CONFLICT),
 * então duas instâncias que contam ao mesmo tempo nunca perdem incremento.
 */
export async function incrementarJanela(chave: string, windowMs: number, agora = Date.now()): Promise<{ contador: number; fimJanela: number }> {
  const inicio = Math.floor(agora / windowMs) * windowMs;
  const fimJanela = inicio + windowMs;
  const linhas = await comoSistema('rate-limit:contar', () => prisma.$queryRaw<{ contador: number }[]>`
    INSERT INTO "RateLimitJanela" ("chave", "janelaInicio", "contador", "expiraEm")
    VALUES (${chave}, ${new Date(inicio)}, 1, ${new Date(fimJanela)})
    ON CONFLICT ("chave", "janelaInicio")
    DO UPDATE SET "contador" = "RateLimitJanela"."contador" + 1
    RETURNING "contador"`);
  // Limpeza oportunista das janelas vencidas (~1 a cada 200 chamadas), sem bloquear a requisição.
  if (Math.random() < 0.005) {
    void comoSistema('rate-limit:limpar', () => prisma.rateLimitJanela.deleteMany({ where: { expiraEm: { lt: new Date(agora) } } }))
      .catch((err) => log.warn({ err }, 'falha ao limpar janelas vencidas de rate limit'));
  }
  return { contador: Number(linhas[0]?.contador ?? 1), fimJanela };
}

/**
 * Rate limiter distribuído (janela fixa), persistido no banco (`RateLimitJanela`).
 *
 * - Compartilhado por TODAS as instâncias do backend e preservado em reinícios
 *   (antes era um `Map` em memória por processo).
 * - Chave: nome do limite + usuário autenticado (quando o limiter roda depois de
 *   `authenticate`) ou IP do cliente (`ipDoCliente`, que respeita
 *   `TRUST_PROXY_HOPS`/`CLIENT_IP_HEADER` contra IP forjado).
 * - `chaveExtra(req)` permite limitar por outro identificador (ex.: chave de API).
 * - Se o banco falhar, a requisição SEGUE (fail-open) e o erro vai para o log:
 *   indisponibilidade do contador não pode derrubar o sistema inteiro.
 */
export function createRateLimiter(
  maxRequests: number,
  windowMs: number,
  opcoes: { nome?: string; chaveExtra?: (req: FastifyRequest) => string | null | undefined } = {},
) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const nome = opcoes.nome ?? `${req.method}:${req.routeOptions?.url ?? req.url.split('?')[0]}`;
    const usuarioId = (req as any).usuarioValidado?.id ?? (req as any).user?.id;
    const sujeito = opcoes.chaveExtra?.(req) ?? (usuarioId ? `u:${usuarioId}` : `ip:${ipDoCliente(req)}`);
    const chave = `${nome}|${sujeito}`.slice(0, 300);
    let resultado: { contador: number; fimJanela: number };
    try {
      resultado = await incrementarJanela(chave, windowMs);
    } catch (err) {
      req.log.warn({ err, limite: nome }, 'rate limit indisponível (banco); requisição liberada');
      return;
    }
    const restante = Math.max(0, maxRequests - resultado.contador);
    reply.header('X-RateLimit-Limit', String(maxRequests));
    reply.header('X-RateLimit-Remaining', String(restante));
    if (resultado.contador > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((resultado.fimJanela - Date.now()) / 1000));
      req.log.info({ limite: nome, sujeito: sujeito.startsWith('u:') ? 'usuario' : 'ip' }, 'rate limit excedido');
      reply.header('Retry-After', String(retryAfter)).status(429).send({ error: 'Muitas tentativas. Tente novamente em instantes.' });
    }
  };
}

/**
 * Rate limiter persistente para tentativas de login.
 * Armazena cada tentativa no banco de dados (tabela `LoginAttempt`), de modo
 * que o contador sobreviva a reinícios do servidor e seja compartilhado por
 * todas as instâncias atrás de um load balancer.
 *
 * A chave de rate limit é composta por IP + email, de modo que:
 *  - Um IP não pode bloquear tentativas de outro email (importante atrás de
 *    proxy onde vários usuários compartilham o mesmo IP).
 *  - Um email não pode ser atacado de vários IPs simultaneamente sem que cada
 *    IP tenha seu próprio contador.
 *
 * Com `trustProxy: true`, `req.ip` já contém o IP real do cliente.
 */
export function createLoginRateLimiter(
  maxRequests: number,
  windowMs: number,
  prismaClient: typeof prisma = prisma,
) {
  // LoginAttempt não pertence a uma empresa: acesso em escopo de sistema (RLS).
  return (req: FastifyRequest, reply: FastifyReply): Promise<void> =>
    comoSistema('auth:rate-limit', () => verificarLimiteLogin(req, reply, maxRequests, windowMs, prismaClient));
}

async function verificarLimiteLogin(
  req: FastifyRequest,
  reply: FastifyReply,
  maxRequests: number,
  windowMs: number,
  prismaClient: typeof prisma,
): Promise<void> {
  {
    const ip = ipDoCliente(req);
    const body = req.body as { email?: string } | undefined;
    const email = body?.email ? String(body.email).toLowerCase().trim() : null;
    const now = Date.now();
    const windowStart = new Date(now - windowMs);

    const baseWhere: any = {
      sucesso: false,
      createdAt: { gte: windowStart },
    };

    // 1. Limite por combinação (ip, email) — evita que um IP esgote o limite
    //    de todos os emails atrás de um mesmo proxy (Vercel).
    if (email) {
      const attemptsIpEmail = await prismaClient.loginAttempt.count({
        where: { ...baseWhere, ip, email },
      });
      if (attemptsIpEmail >= maxRequests) {
        const oldest = await prismaClient.loginAttempt.findFirst({
          where: { ...baseWhere, ip, email },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        const retryAfter = oldest
          ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + windowMs - now) / 1000))
          : Math.max(1, Math.ceil(windowMs / 1000));
        reply.header('Retry-After', String(retryAfter));
        reply.status(429).send({ error: 'Muitas tentativas de login. Tente novamente em instantes.' });
        return;
      }
    }

    // 2. Limite por email (independentemente do IP) — evita brute force contra
    //    um email específico vindo de muitos IPs diferentes.
    if (email) {
      const attemptsEmail = await prismaClient.loginAttempt.count({
        where: { ...baseWhere, email },
      });
      if (attemptsEmail >= maxRequests) {
        const oldest = await prismaClient.loginAttempt.findFirst({
          where: { ...baseWhere, email },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        const retryAfter = oldest
          ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + windowMs - now) / 1000))
          : Math.max(1, Math.ceil(windowMs / 1000));
        reply.header('Retry-After', String(retryAfter));
        reply.status(429).send({ error: 'Muitas tentativas de login. Tente novamente em instantes.' });
        return;
      }
    }

    // 3. Sem email: limita apenas por IP (caso raro, body malformado).
    // Força bruta lenta (auditoria 05/12/2026): o limite de 10 por minuto, sozinho,
    // ainda deixava 14.400 senhas por dia contra a mesma conta. Agora são no máximo
    // LIMITE_FALHAS_LOGIN_HORA senhas erradas por hora para o mesmo e-mail, de
    // qualquer IP. Login certo não conta (ver `registrarLoginSucesso`).
    if (email) {
      const umaHora = 60 * 60_000;
      const falhasHora = await prismaClient.loginAttempt.count({
        where: { sucesso: false, email, createdAt: { gte: new Date(now - umaHora) } },
      });
      if (falhasHora >= LIMITE_FALHAS_LOGIN_HORA) {
        reply.header('Retry-After', String(15 * 60));
        reply.status(429).send({ error: 'Muitas senhas erradas para esta conta. Espere 15 minutos ou use "Esqueci minha senha".' });
        return;
      }
    }

    if (!email) {
      const attemptsIp = await prismaClient.loginAttempt.count({
        where: { ...baseWhere, ip },
      });
      if (attemptsIp >= maxRequests) {
        const oldest = await prismaClient.loginAttempt.findFirst({
          where: { ...baseWhere, ip },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        const retryAfter = oldest
          ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + windowMs - now) / 1000))
          : Math.max(1, Math.ceil(windowMs / 1000));
        reply.header('Retry-After', String(retryAfter));
        reply.status(429).send({ error: 'Muitas tentativas de login. Tente novamente em instantes.' });
        return;
      }
    }

    // Registra a tentativa (será marcada como sucesso ou falha pelo handler da rota)
    await prismaClient.loginAttempt.create({
      data: {
        ip,
        email: email ?? undefined,
        sucesso: false,
      },
    });
  }
}

/**
 * Marca a tentativa de login como bem-sucedida.
 *
 * O limitador grava a tentativa como `sucesso: false` ANTES de conferir a senha
 * (assim um erro no meio do caminho ainda conta). Antes, o acerto criava uma
 * linha NOVA e deixava a pendente como falha: cada login certo contava como
 * senha errada — 10 logins certos em 1 minuto bloqueavam a pessoa e 5 em
 * 15 minutos disparavam o alerta CRÍTICO de "logins falhos" (auditoria de
 * segurança, 05/12/2026). Agora a linha pendente mais recente desse e-mail
 * (últimos 6 minutos: cobre o código do login em duas etapas, que vale 5) vira
 * acerto; sem ela, grava uma linha de acerto.
 */
export async function registrarLoginSucesso(
  ip: string,
  email: string | null | undefined,
  prismaClient: typeof prisma = prisma,
): Promise<void> {
  if (!email) return;
  const normalizado = email.toLowerCase().trim();
  await comoSistema('auth:registrar-login', async () => {
    const pendente = await prismaClient.loginAttempt.findFirst({
      where: { email: normalizado, sucesso: false, createdAt: { gte: new Date(Date.now() - 6 * 60_000) } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (pendente) {
      await prismaClient.loginAttempt.update({ where: { id: pendente.id }, data: { sucesso: true } });
      return;
    }
    await prismaClient.loginAttempt.create({ data: { ip, email: normalizado, sucesso: true } });
  });
}

/**
 * Falhas de senha recentes do e-mail (para o aviso de "login depois de várias
 * senhas erradas"). Conta só as falhas de verdade: a tentativa atual já foi
 * marcada como acerto por `registrarLoginSucesso`.
 */
export async function falhasRecentesDoEmail(email: string, janelaMs: number, prismaClient: typeof prisma = prisma): Promise<number> {
  const normalizado = email.toLowerCase().trim();
  return comoSistema('auth:falhas-recentes', () => prismaClient.loginAttempt.count({
    where: { email: normalizado, sucesso: false, createdAt: { gte: new Date(Date.now() - janelaMs) } },
  }));
}

/**
 * Limpa tentativas de login antigas (mais velhas que `olderThanMs`).
 * Útil para rodar periodicamente e evitar crescimento indefinido da tabela.
 */
export async function limparLoginAttemptsAntigos(olderThanMs: number = 7 * 24 * 60 * 60 * 1000): Promise<void> {
  const cutoff = new Date(Date.now() - olderThanMs);
  await comoSistema('auth:limpar-tentativas', () => prisma.loginAttempt.deleteMany({
    where: { createdAt: { lt: cutoff } },
  }));
}


/**
 * Limite GERAL da API por IP (auditoria de segurança 05/12/2026).
 *
 * Antes só login, cadastro, IA, telemetria e API pública tinham limite: 600 chamadas
 * seguidas à mesma rota passavam todas (testado). Este limite fica na MEMÓRIA do
 * processo, de propósito: roda em toda requisição e não pode custar uma ida ao banco.
 * É uma proteção grossa contra robô e abuso; os limites finos (login etc.) continuam
 * no banco. O número é alto para uma loja com vários caixas atrás do mesmo IP não
 * esbarrar nele: API_LIMITE_IP_MINUTO (padrão 1200 por minuto; 0 desliga).
 * Webhooks (o provedor pode mandar rajadas) e /health ficam de fora; eles têm limite próprio.
 */
const ROTAS_FORA_DO_LIMITE_GERAL = [/^\/health(\/|$|\?)/, /webhook/i];
export function criarLimiteGeralPorIp(env: NodeJS.ProcessEnv = process.env, agora: () => number = Date.now) {
  const bruto = Number(env.API_LIMITE_IP_MINUTO ?? 1200);
  const maximo = Number.isFinite(bruto) && bruto >= 0 ? Math.floor(bruto) : 1200;
  const janelaMs = 60_000;
  const contadores = new Map<string, { inicio: number; n: number }>();
  let ultimaLimpeza = agora();
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (maximo === 0 || req.method === 'OPTIONS') return;
    const caminho = req.url.split('?')[0];
    if (ROTAS_FORA_DO_LIMITE_GERAL.some((r) => r.test(caminho))) return;
    const t = agora();
    if (t - ultimaLimpeza > janelaMs) {
      for (const [k, v] of contadores) if (t - v.inicio >= janelaMs) contadores.delete(k);
      ultimaLimpeza = t;
    }
    const ip = ipDoCliente(req);
    let c = contadores.get(ip);
    if (!c || t - c.inicio >= janelaMs) { c = { inicio: t, n: 0 }; contadores.set(ip, c); }
    c.n += 1;
    if (c.n > maximo) {
      if (c.n === maximo + 1) req.log.warn({ evento: 'limite_geral_ip', limite: maximo }, 'limite geral de requisições por IP excedido');
      reply.header('Retry-After', String(Math.max(1, Math.ceil((c.inicio + janelaMs - t) / 1000))));
      return reply.status(429).send({ error: 'Muitas requisições. Espere alguns segundos e tente de novo.' }) as unknown as void;
    }
  };
}
