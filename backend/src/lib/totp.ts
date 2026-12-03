/**
 * Códigos de 6 dígitos do aplicativo autenticador (TOTP, RFC 6238 — o mesmo do
 * Google Authenticator, Microsoft Authenticator, Authy, 1Password).
 *
 * Implementado com o crypto do Node, sem dependência nova:
 * HMAC-SHA1, passo de 30 s, 6 dígitos, tolerância de ±1 passo (relógio do celular adiantado/atrasado).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const PASSO_SEGUNDOS = 30;

export function base32Codificar(buf: Buffer): string {
  let bits = 0; let valor = 0; let saida = '';
  for (const byte of buf) {
    valor = (valor << 8) | byte; bits += 8;
    while (bits >= 5) { saida += ALFABETO[(valor >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) saida += ALFABETO[(valor << (5 - bits)) & 31];
  return saida;
}

export function base32Decodificar(texto: string): Buffer {
  const limpo = texto.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let valor = 0; const bytes: number[] = [];
  for (const c of limpo) {
    const i = ALFABETO.indexOf(c);
    if (i < 0) throw new Error('segredo base32 inválido');
    valor = (valor << 5) | i; bits += 5;
    if (bits >= 8) { bytes.push((valor >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}

/** Segredo novo de 160 bits, em base32 (o formato que o aplicativo lê). */
export function novoSegredo(): string {
  return base32Codificar(randomBytes(20));
}

export function passoAtual(agoraMs = Date.now()): number {
  return Math.floor(agoraMs / 1000 / PASSO_SEGUNDOS);
}

export function codigoNoPasso(segredoBase32: string, passo: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(passo));
  const hmac = createHmac('sha1', base32Decodificar(segredoBase32)).update(contador).digest();
  const deslocamento = hmac[hmac.length - 1] & 0x0f;
  const numero = ((hmac[deslocamento] & 0x7f) << 24) | (hmac[deslocamento + 1] << 16) | (hmac[deslocamento + 2] << 8) | hmac[deslocamento + 3];
  return String(numero % 1_000_000).padStart(6, '0');
}

function iguais(a: string, b: string): boolean {
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Confere o código. Devolve o passo aceito (para impedir reuso) ou null.
 * `ultimoPassoUsado`: passos iguais ou anteriores a ele são recusados.
 */
export function verificarCodigo(segredoBase32: string, codigo: string, opcoes: { agoraMs?: number; ultimoPassoUsado?: number | null; janela?: number } = {}): number | null {
  const limpo = String(codigo ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(limpo)) return null;
  const atual = passoAtual(opcoes.agoraMs);
  const janela = opcoes.janela ?? 1;
  for (let d = -janela; d <= janela; d++) {
    const passo = atual + d;
    if (opcoes.ultimoPassoUsado != null && passo <= opcoes.ultimoPassoUsado) continue;
    if (iguais(codigoNoPasso(segredoBase32, passo), limpo)) return passo;
  }
  return null;
}

/** Endereço otpauth:// que vira o QR code lido pelo aplicativo. */
export function urlOtpauth(segredoBase32: string, conta: string, emissor = 'NEXUS OS'): string {
  const rotulo = encodeURIComponent(`${emissor}:${conta}`);
  return `otpauth://totp/${rotulo}?secret=${segredoBase32}&issuer=${encodeURIComponent(emissor)}&algorithm=SHA1&digits=6&period=${PASSO_SEGUNDOS}`;
}

/** 10 códigos de recuperação no formato XXXXX-XXXXX (para quando perder o celular). */
export function novosCodigosRecuperacao(qtd = 10): string[] {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O e 1/I
  return Array.from({ length: qtd }, () => {
    const b = randomBytes(10);
    const s = Array.from(b, (x) => alfabeto[x % alfabeto.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export function hashCodigoRecuperacao(codigo: string): string {
  const normal = String(codigo).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHash('sha256').update(`nexus-2fa:${normal}`).digest('hex');
}
