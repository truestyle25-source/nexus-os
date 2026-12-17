// TOTP (RFC 6238) para os gerentes fictícios: o NEXUS exige 2 etapas para gerentes,
// então o laboratório faz o papel do aplicativo autenticador. Segredos ficam só em memória.
import { createHmac } from 'crypto';
const ALF = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32(texto) {
  const s = texto.replace(/[\s=]/g, '').toUpperCase(); let bits = 0, val = 0; const out = [];
  for (const c of s) { val = (val << 5) | ALF.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export function codigo(segredo, passo = Math.floor(Date.now() / 30000)) {
  const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(passo));
  const h = createHmac('sha1', b32(segredo)).update(c).digest(); const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}
// o servidor recusa reutilizar o mesmo passo de 30 s: espera o próximo se preciso
export async function codigoNovo(ator) {
  let passo = Math.floor(Date.now() / 30000);
  if (ator._ultimoPasso && passo <= ator._ultimoPasso) { await new Promise((r) => setTimeout(r, (ator._ultimoPasso + 1) * 30000 - Date.now() + 300)); passo = Math.floor(Date.now() / 30000); }
  ator._ultimoPasso = passo; return codigo(ator._segredo2fa, passo);
}
