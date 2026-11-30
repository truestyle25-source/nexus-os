import type { FastifyRequest } from 'fastify';

/**
 * IP do cliente usado nos limites de requisição e na auditoria.
 *
 * Por padrão vale `req.ip`, que o Fastify extrai do `X-Forwarded-For` conforme
 * `trustProxy` (ver `configuracaoTrustProxy`). Com `trustProxy: true` o Fastify
 * confia em QUALQUER valor do cabeçalho — um cliente pode forjar o IP enviando
 * `X-Forwarded-For` próprio. Por isso o comportamento é configurável:
 *
 * - `TRUST_PROXY_HOPS=N`: confia só nos N proxies mais próximos (o IP vem da
 *   N-ésima posição a partir da direita, que o cliente não controla).
 * - `CLIENT_IP_HEADER=<nome>`: usa um cabeçalho que o PROXY sobrescreve sempre
 *   (ex.: `cf-connecting-ip` atrás do Cloudflare). Só configure depois de
 *   confirmar nos logs de produção que o cabeçalho existe e não vem do cliente.
 *
 * Sem nenhuma das duas variáveis, o comportamento anterior é mantido.
 */
export function ipDoCliente(req: FastifyRequest): string {
  const nome = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (nome) {
    const bruto = req.headers[nome];
    const valor = (Array.isArray(bruto) ? bruto[0] : bruto)?.split(',')[0]?.trim();
    if (valor && /^[0-9a-fA-F:.]{3,45}$/.test(valor)) return valor;
  }
  return req.ip || 'desconhecido';
}

/**
 * Valor de `trustProxy` do Fastify: com `TRUST_PROXY_HOPS=N`, confia só nos N saltos
 * mais próximos (função `(endereço, salto) => salto < N`, o mesmo que o número de
 * saltos do proxy-addr); sem a variável, `true` (comportamento anterior).
 */
export function configuracaoTrustProxy(valor = process.env.TRUST_PROXY_HOPS): boolean | ((endereco: string, salto: number) => boolean) {
  const n = Number(valor);
  if (valor !== undefined && valor !== '' && Number.isInteger(n) && n >= 0) return (_endereco: string, salto: number) => salto < n;
  return true;
}

/**
 * P13 — retrato da cadeia de proxies da PRÓPRIA requisição de quem chama, para
 * descobrir o valor certo de `TRUST_PROXY_HOPS` em produção sem chutar: o
 * administrador abre a rota, compara `ipComProxiesConfiaveis` com o seu IP
 * público e escolhe o número de proxies em que os dois batem.
 *
 * Segue a mesma regra do Fastify/proxy-addr: a lista de endereços começa no
 * socket (o proxy mais próximo) e segue o `X-Forwarded-For` da direita para a
 * esquerda; confiar em N proxies devolve o endereço na posição N.
 */
export function diagnosticoCadeiaIp(req: FastifyRequest) {
  const bruto = req.headers['x-forwarded-for'];
  const xff = (Array.isArray(bruto) ? bruto.join(',') : bruto ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const socket = req.raw.socket?.remoteAddress ?? 'desconhecido';
  const cadeia = [socket, ...[...xff].reverse()];
  const ipComProxiesConfiaveis: Record<string, string> = {};
  for (let n = 0; n <= 3; n++) ipComProxiesConfiaveis[String(n)] = cadeia[Math.min(n, cadeia.length - 1)];
  const presente = (nome: string) => req.headers[nome] !== undefined;
  return {
    configuracaoAtual: {
      TRUST_PROXY_HOPS: process.env.TRUST_PROXY_HOPS?.trim() || null,
      CLIENT_IP_HEADER: process.env.CLIENT_IP_HEADER?.trim() || null,
    },
    ipUsadoHoje: ipDoCliente(req),
    enderecosNoXForwardedFor: xff.length,
    ipComProxiesConfiaveis,
    cabecalhosDeProxy: {
      'cf-connecting-ip': presente('cf-connecting-ip'),
      'x-real-ip': presente('x-real-ip'),
      'true-client-ip': presente('true-client-ip'),
    },
    comoUsar: 'Compare com o seu IP público. O número de proxies cujo IP bate com o seu é o valor de TRUST_PROXY_HOPS.',
  };
}

/**
 * P13 — aviso de configuração: sem `TRUST_PROXY_HOPS` nem `CLIENT_IP_HEADER`, o
 * servidor confia em qualquer `X-Forwarded-For`, e o cliente escolhe o próprio IP.
 */
export function avisoConfiguracaoProxy(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.TRUST_PROXY_HOPS?.trim() || env.CLIENT_IP_HEADER?.trim()) return null;
  return 'TRUST_PROXY_HOPS e CLIENT_IP_HEADER não definidos: o IP do cliente pode ser forjado via X-Forwarded-For e os limites por IP podem ser contornados. Use GET /auth/diagnostico-ip para descobrir o valor certo.';
}
