/**
 * Fase 4 · 5c — carteirinha do NEXUS CLUB com QR Code.
 * O código é aleatório (não leva CPF nem nome), único por empresa, e é trocado a cada
 * VALIDADE_HORAS: um print antigo da carteirinha deixa de valer. O caixa lê o código com o
 * leitor (que "digita" o conteúdo do QR no campo de busca do PDV) e o servidor devolve o cliente.
 */
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';

export const PREFIXO_CARTEIRINHA = 'NXC1-';
export const VALIDADE_HORAS = 24;
const VALIDADE_MS = VALIDADE_HORAS * 60 * 60 * 1000;
/** 20 caracteres de base32 (100 bits): impossível de adivinhar. Sem letras ambíguas. */
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function novoCodigoCarteirinha(): string {
  const bytes = randomBytes(20);
  let s = '';
  for (const b of bytes) s += ALFABETO[b % ALFABETO.length];
  return `${PREFIXO_CARTEIRINHA}${s}`;
}

export function pareceCarteirinha(texto: string): boolean {
  return /^NXC1-[A-Z2-9]{20}$/.test(texto.trim().toUpperCase());
}

const vencido = (geradoEm: Date | null, agora: Date) => !geradoEm || agora.getTime() - geradoEm.getTime() >= VALIDADE_MS;

/** Devolve o código vigente da carteirinha, trocando-o se venceu. Só para carteirinha ATIVA. */
export async function codigoVigente(membroId: string, agora = new Date()) {
  const m = await prisma.membroClube.findUniqueOrThrow({ where: { id: membroId } });
  if (m.status !== 'ATIVO') throw new ErroDeNegocio('A carteirinha só funciona depois que a loja confirmar o seu cadastro.', 409);
  if (m.codigoQr && !vencido(m.codigoQrGeradoEm, agora)) {
    return { codigo: m.codigoQr, validoAte: new Date(m.codigoQrGeradoEm!.getTime() + VALIDADE_MS) };
  }
  // Troca só se ninguém trocou ao mesmo tempo (duas abas abertas) — senão usa o que a outra gravou.
  const codigo = novoCodigoCarteirinha();
  const trocou = await prisma.membroClube.updateMany({
    where: { id: m.id, codigoQr: m.codigoQr, status: 'ATIVO' },
    data: { codigoQr: codigo, codigoQrGeradoEm: agora },
  });
  if (!trocou.count) return codigoVigente(membroId, agora);
  return { codigo, validoAte: new Date(agora.getTime() + VALIDADE_MS) };
}

export async function imagemQr(codigo: string): Promise<string> {
  return QRCode.toDataURL(codigo, { errorCorrectionLevel: 'M', margin: 1, width: 320 });
}

/** O caixa leu um código: devolve o cliente do membro, se a carteirinha for desta empresa e estiver valendo. */
export async function clientePelaCarteirinha(empresaId: string, codigoLido: string, agora = new Date()) {
  const codigo = codigoLido.trim().toUpperCase();
  if (!pareceCarteirinha(codigo)) throw new ErroDeNegocio('Isto não é uma carteirinha do NEXUS CLUB.', 400);
  const m = await prisma.membroClube.findUnique({ where: { empresaId_codigoQr: { empresaId, codigoQr: codigo } } });
  if (!m) throw NaoEncontrado('Carteirinha não encontrada nesta loja. Peça para o cliente abrir a carteirinha de novo no app.');
  if (m.status !== 'ATIVO' || !m.clienteId) throw new ErroDeNegocio('Esta carteirinha não está ativa nesta loja.', 409);
  if (vencido(m.codigoQrGeradoEm, agora)) throw new ErroDeNegocio('Este QR Code venceu. Peça para o cliente abrir a carteirinha de novo no app.', 409);
  const cliente = await prisma.cliente.findFirst({ where: { id: m.clienteId, empresaId }, select: { id: true, nome: true } });
  if (!cliente) throw NaoEncontrado('Cliente da carteirinha não encontrado.');
  return { clienteId: cliente.id, nome: cliente.nome, membroId: m.id };
}
