/**
 * Sessão em cookie HttpOnly (plano nota 10, etapa 0.8).
 *
 * Desligada por padrão. Com `SESSAO_COOKIE=1`:
 *  - toda resposta de login (/auth/login, /auth/register-company, login em duas
 *    etapas) grava o JWT num cookie `nexus_sessao` HttpOnly + Secure + SameSite=Lax,
 *    que o JavaScript da página não consegue ler (um script injetado não rouba a sessão);
 *  - o corpo da resposta passa a levar só um "marcador": o mesmo JWT SEM a
 *    assinatura (`cabecalho.conteudo.`). Ele serve para o PDV offline saber a
 *    empresa e o usuário (lib/pdv/contextoLocal.ts), mas não vale como sessão;
 *  - o servidor aceita o cookie no lugar do cabeçalho Authorization.
 *
 * O cookie só funciona quando o app e a API estão no MESMO site (ex.:
 * app.nexusos.app.br e api.nexusos.app.br). Com a API em onrender.com o
 * navegador do iPhone recusa o cookie; por isso a chave fica desligada até a API
 * ter o endereço próprio. `SESSAO_COOKIE_DOMINIO` (ex.: `.nexusos.app.br`) é opcional.
 *
 * Proteção contra CSRF: SameSite=Lax (outro site não manda o cookie num POST),
 * CORS só para FRONTEND_URLS e, quando a sessão vem do cookie, toda requisição
 * que muda dados precisa do cabeçalho `x-nexus-app: 1` (um formulário de outro
 * site não consegue mandar cabeçalho próprio).
 */
export const COOKIE_SESSAO = 'nexus_sessao';
export const CABECALHO_APP = 'x-nexus-app';

const ROTAS_DE_LOGIN = [/^\/auth\/login$/, /^\/auth\/login\/dois-fatores$/, /^\/auth\/register-company$/];

export function sessaoCookieLigada(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SESSAO_COOKIE === '1';
}

/** O JWT sem a assinatura: legível pelo navegador, inútil como sessão. */
export function marcadorDoToken(token: string): string {
  const partes = token.split('.');
  return partes.length === 3 ? `${partes[0]}.${partes[1]}.` : '';
}

/** Marcador (sem assinatura) ou token vazio: não é uma sessão de verdade. */
export function ehMarcador(valor: string | undefined | null): boolean {
  if (!valor) return true;
  const partes = valor.split('.');
  return partes.length !== 3 || partes[2] === '';
}

export function opcoesDoCookie(maxAgeSegundos: number, env: NodeJS.ProcessEnv = process.env) {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production' || env.SESSAO_COOKIE_SEGURO === '1',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSegundos,
    ...(env.SESSAO_COOKIE_DOMINIO ? { domain: env.SESSAO_COOKIE_DOMINIO } : {}),
  };
}

function segundosAteExpirar(token: string): number {
  try {
    const conteudo = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp?: number };
    if (conteudo.exp) return Math.max(60, conteudo.exp - Math.floor(Date.now() / 1000));
  } catch { /* usa o padrão */ }
  return 8 * 3600;
}

/**
 * Troca o token da resposta de login pelo marcador e grava o cookie.
 * Devolve o corpo novo (ou o mesmo, se não for uma resposta de login com token).
 */
export function aplicarSessaoNaResposta(
  url: string,
  statusCode: number,
  corpo: string,
  gravarCookie: (valor: string, maxAge: number) => void,
): string {
  const caminho = url.split('?')[0];
  if (statusCode < 200 || statusCode >= 300 || !ROTAS_DE_LOGIN.some((r) => r.test(caminho))) return corpo;
  let dados: Record<string, unknown>;
  try { dados = JSON.parse(corpo); } catch { return corpo; }
  const token = dados?.token;
  if (typeof token !== 'string' || ehMarcador(token)) return corpo;
  gravarCookie(token, segundosAteExpirar(token));
  return JSON.stringify({ ...dados, token: marcadorDoToken(token), sessaoCookie: true });
}

/**
 * Escolhe o token da requisição: o do cabeçalho Authorization quando é um JWT
 * completo; senão, o do cookie. Devolve também de onde veio.
 */
export function tokenDaRequisicao(authorization: string | undefined, cookie: string | undefined): { token: string; origem: 'cabecalho' | 'cookie' } | null {
  const doCabecalho = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (doCabecalho && !ehMarcador(doCabecalho)) return { token: doCabecalho, origem: 'cabecalho' };
  if (cookie && !ehMarcador(cookie)) return { token: cookie, origem: 'cookie' };
  return null;
}

const METODOS_SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Sessão pelo cookie + método que muda dados sem o cabeçalho do app = possível CSRF. */
export function pareceCsrf(metodo: string, origem: 'cabecalho' | 'cookie', cabecalhoApp: string | string[] | undefined): boolean {
  return origem === 'cookie' && !METODOS_SEGUROS.has(metodo.toUpperCase()) && cabecalhoApp !== '1';
}
