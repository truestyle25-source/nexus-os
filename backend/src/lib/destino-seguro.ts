/**
 * Proteção contra SSRF para destinos informados pelo usuário (URL da loja WooCommerce,
 * servidores SMTP/IMAP). Antes de qualquer conexão:
 *  - o host é resolvido por DNS e TODOS os endereços precisam ser públicos (bloqueia
 *    loopback, redes privadas, link-local/metadados de nuvem 169.254.0.0/16, CGNAT,
 *    multicast, reservados e equivalentes IPv6, inclusive IPv4 mapeado em IPv6);
 *  - URLs só em HTTPS, sem usuário/senha embutidos, portas restritas;
 *  - quem chama não segue redirecionamentos (redirect: 'manual').
 * Limitação conhecida: entre a checagem e a conexão o DNS pode mudar (rebinding); o
 * risco é reduzido por não seguir redirecionamentos e por timeouts curtos.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

export class DestinoBloqueado extends Error {}

function ipv4Privado(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19));
}

/** Expande um IPv6 para 8 grupos de 16 bits (aceita o sufixo IPv4 pontuado). */
function gruposIpv6(ip: string): number[] | null {
  let v = ip.toLowerCase().split('%')[0];
  const v4 = v.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[2].split('.').map(Number);
    v = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [esq, dir] = v.split('::');
  const partes = (t?: string) => (t ? t.split(':') : []);
  const e = partes(esq), d2 = partes(dir);
  const faltam = v.includes('::') ? 8 - e.length - d2.length : 0;
  const todos = [...e, ...Array(Math.max(0, faltam)).fill('0'), ...d2];
  if (todos.length !== 8) return null;
  return todos.map((h) => parseInt(h || '0', 16));
}

export function enderecoPrivado(ip: string): boolean {
  if (isIP(ip) === 4) return ipv4Privado(ip);
  const v = ip.toLowerCase();
  // P12: IPv4 embutido em IPv6 em QUALQUER grafia (::ffff:7f00:1 é como o URL
  // normaliza [::ffff:127.0.0.1]; ::7f00:1 é o "compatível" antigo; ::ffff:0:x:y o
  // "traduzido"). Antes só a forma pontuada era reconhecida.
  const g = gruposIpv6(v);
  if (!g) return true; // grafia que não sabemos ler: trata como interna
  const v4 = (h1: number, h2: number) => `${h1 >> 8}.${h1 & 255}.${h2 >> 8}.${h2 & 255}`;
  const zerosAte = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zerosAte(5) && g[5] === 0xffff) return ipv4Privado(v4(g[6], g[7]));
  if (zerosAte(4) && g[4] === 0xffff && g[5] === 0) return ipv4Privado(v4(g[6], g[7]));
  if (zerosAte(6) && !(g[6] === 0 && g[7] <= 1)) return ipv4Privado(v4(g[6], g[7]));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff') || v.startsWith('64:ff9b') || v.startsWith('2001:db8');
}

/**
 * Garante que o host só resolve para endereços públicos e devolve o primeiro deles.
 * Quem conecta deve usar ESSE endereço (com o nome original no TLS/SNI): resolver de novo
 * na hora da conexão abriria espaço para DNS rebinding (público na checagem, interno depois).
 */
export async function exigirHostPublico(host: string): Promise<string> {
  const h = host.trim().replace(/^\[|\]$/g, '');
  if (!h || h.length > 253) throw new DestinoBloqueado('Endereço do servidor inválido.');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(h)) throw new DestinoBloqueado('Endereços internos não são permitidos.');
  let enderecos: { address: string }[];
  try {
    enderecos = isIP(h) ? [{ address: h }] : await lookup(h, { all: true, verbatim: true });
  } catch {
    throw new DestinoBloqueado('Não foi possível localizar o servidor (DNS).');
  }
  if (!enderecos.length || enderecos.some((e) => enderecoPrivado(e.address))) {
    throw new DestinoBloqueado('Endereços internos ou privados não são permitidos.');
  }
  return enderecos[0].address;
}

/** Normaliza e valida uma URL base HTTPS pública. Devolve a origem + caminho sem barra final. */
export async function exigirUrlHttpsPublica(bruta: string): Promise<URL> {
  let url: URL;
  try { url = new URL(bruta.trim()); } catch { throw new DestinoBloqueado('URL inválida.'); }
  if (url.protocol !== 'https:') throw new DestinoBloqueado('Use um endereço https://.');
  if (url.username || url.password) throw new DestinoBloqueado('A URL não pode conter usuário ou senha.');
  if (url.port && !['443', '8443'].includes(url.port)) throw new DestinoBloqueado('Porta não permitida (use 443).');
  url.hash = ''; url.search = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  await exigirHostPublico(url.hostname);
  return url;
}

export const PORTAS_SMTP = [25, 465, 587, 2525];
export const PORTAS_IMAP = [143, 993];

/** Como exigirUrlHttpsPublica, mas devolve também o IP validado (para conexão fixada). */
export async function resolverUrlHttpsPublica(bruta: string): Promise<{ url: URL; ip: string }> {
  const url = await exigirUrlHttpsPublica(bruta);
  return { url, ip: await exigirHostPublico(url.hostname) };
}

/**
 * GET HTTPS fixado no IP já validado: a conexão vai direto ao IP (sem nova consulta DNS) e o
 * nome original fica no TLS (SNI e conferência do certificado) e no cabeçalho Host. Fecha a
 * brecha de DNS rebinding entre a checagem e a conexão. Não segue redirecionamentos; corpo
 * limitado a `limiteBytes`; timeout total.
 */
export function getHttpsFixado(url: URL, ip: string, cabecalhos: Record<string, string>, opcoes: { timeoutMs?: number; limiteBytes?: number } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; corpo: string }> {
  const timeoutMs = opcoes.timeoutMs ?? 20_000;
  const limite = opcoes.limiteBytes ?? 10 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: ip, servername: url.hostname, port: url.port ? Number(url.port) : 443, method: 'GET',
      path: `${url.pathname}${url.search}`, headers: { Host: url.host, ...cabecalhos }, timeout: timeoutMs,
      minVersion: 'TLSv1.2',
    }, (res) => {
      const partes: Buffer[] = []; let total = 0;
      res.on('data', (c: Buffer) => { total += c.length; if (total > limite) { req.destroy(new Error('Resposta grande demais.')); return; } partes.push(c); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, corpo: Buffer.concat(partes).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
    req.end();
  });
}

/**
 * P12 — para equipamentos que só falam HTTP (relógio de ponto Control iD): aceita
 * http:// ou https://, sem usuário/senha embutidos, e exige host PÚBLICO. A porta é
 * livre (equipamentos costumam ser expostos em portas próprias); o que se bloqueia é
 * alcançar a rede interna do servidor. Devolve a URL normalizada e o IP validado.
 */
export async function resolverUrlHttpPublica(bruta: string): Promise<{ url: URL; ip: string }> {
  let url: URL;
  try { url = new URL(bruta.trim()); } catch { throw new DestinoBloqueado('URL inválida.'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new DestinoBloqueado('Use um endereço http:// ou https://.');
  if (url.username || url.password) throw new DestinoBloqueado('A URL não pode conter usuário ou senha.');
  url.hash = ''; url.search = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  return { url, ip: await exigirHostPublico(url.hostname) };
}

/**
 * Pedido HTTP(S) fixado no IP já validado (como `getHttpsFixado`, mas para http e
 * https, com método e corpo). Não segue redirecionamentos, tem timeout total e limite
 * de tamanho da resposta.
 */
export function pedidoFixado(
  url: URL, ip: string,
  opcoes: { method?: string; cabecalhos?: Record<string, string>; corpo?: string; timeoutMs?: number; limiteBytes?: number } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; corpo: string }> {
  const timeoutMs = opcoes.timeoutMs ?? 10_000;
  const limite = opcoes.limiteBytes ?? 5 * 1024 * 1024;
  const https = url.protocol === 'https:';
  const fazer = https ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let encerrado = false;
    const prazo = setTimeout(() => req.destroy(Object.assign(new Error('Tempo esgotado ao falar com o equipamento.'), { name: 'TimeoutError' })), timeoutMs);
    const terminar = (fn: () => void) => { if (encerrado) return; encerrado = true; clearTimeout(prazo); fn(); };
    const req = fazer({
      host: ip, port: url.port ? Number(url.port) : (https ? 443 : 80), method: opcoes.method ?? 'GET',
      path: `${url.pathname || '/'}${url.search}`,
      headers: { Host: url.host, ...(opcoes.corpo !== undefined ? { 'Content-Length': String(Buffer.byteLength(opcoes.corpo)) } : {}), ...opcoes.cabecalhos },
      ...(https ? { servername: isIP(url.hostname) ? undefined : url.hostname, minVersion: 'TLSv1.2' as const } : {}),
    }, (res) => {
      const partes: Buffer[] = []; let total = 0;
      res.on('data', (c: Buffer) => { total += c.length; if (total > limite) { req.destroy(new Error('Resposta grande demais.')); return; } partes.push(c); });
      res.on('end', () => terminar(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, corpo: Buffer.concat(partes).toString('utf8') })));
      res.on('error', (e) => terminar(() => reject(e)));
    });
    req.on('error', (e) => terminar(() => reject(e)));
    if (opcoes.corpo !== undefined) req.write(opcoes.corpo);
    req.end();
  });
}
