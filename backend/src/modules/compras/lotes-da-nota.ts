import type { Prisma } from '@prisma/client';
import { registrarLote } from '../mercado/mercado.service.js';

/**
 * Lotes e validades de uma nota (XML) que ainda não entrou no estoque, porque a compra esperava
 * aprovação. Ficam em CompraNotaFiscal.dadosFiscais.lotesPendentes e viram lotes no recebimento.
 */
export interface LotePendente { produtoId: string; numero: string | null; fabricacao: string | null; validade: string; quantidade: number }

const arred3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

/** Registra os lotes do que foi aceito agora (vence primeiro, entra primeiro); o resto continua guardado. */
export async function registrarLotesPendentes(tx: Prisma.TransactionClient, p: {
  empresaId: string; usuarioId: string; compraId: string; filialId: string; aceitos: Array<{ produtoId: string; quantidadeBase: number }>;
}) {
  const notas = await tx.compraNotaFiscal.findMany({ where: { empresaId: p.empresaId, compraId: p.compraId }, orderBy: { createdAt: 'asc' }, select: { id: true, chaveAcesso: true, dadosFiscais: true } });
  const chegou = new Map<string, number>();
  for (const a of p.aceitos) chegou.set(a.produtoId, (chegou.get(a.produtoId) ?? 0) + a.quantidadeBase);
  for (const n of notas) {
    const dados = n.dadosFiscais as ({ lotesPendentes?: LotePendente[] } & Record<string, unknown>) | null;
    const guardados = dados?.lotesPendentes;
    if (!Array.isArray(guardados) || !guardados.length) continue;
    const sobra: LotePendente[] = [];
    for (const l of [...guardados].sort((a, b) => a.validade.localeCompare(b.validade))) {
      const cabe = arred3(Math.min(l.quantidade, chegou.get(l.produtoId) ?? 0));
      if (cabe > 0) {
        await registrarLote({
          empresaId: p.empresaId, usuarioId: p.usuarioId, filialId: p.filialId, produtoId: l.produtoId, numero: l.numero,
          fabricacao: l.fabricacao ? new Date(l.fabricacao) : null, validade: new Date(l.validade), quantidade: cabe,
          origem: 'XML', compraId: p.compraId, notaChave: n.chaveAcesso,
        }, tx);
        chegou.set(l.produtoId, arred3((chegou.get(l.produtoId) ?? 0) - cabe));
      }
      if (arred3(l.quantidade - cabe) > 0) sobra.push({ ...l, quantidade: arred3(l.quantidade - cabe) });
    }
    if (sobra.length === guardados.length && sobra.every((s) => guardados.some((g) => g.numero === s.numero && g.validade === s.validade && g.quantidade === s.quantidade && g.produtoId === s.produtoId))) continue;
    await tx.compraNotaFiscal.update({ where: { id: n.id }, data: { dadosFiscais: { ...dados, lotesPendentes: sobra } as unknown as Prisma.InputJsonValue } });
  }
}
