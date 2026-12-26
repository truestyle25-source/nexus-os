/**
 * Fase 4 · 4.2 — venda condicional (o cliente leva as peças para provar).
 *
 * Retirada: as peças SAEM do estoque da loja na hora (movimento SAIDA com documento COND-n), então
 * ninguém vende a mesma peça duas vezes e o inventário confere. Devolução (parcial ou total) volta
 * com DEVOLUCAO. Compra: a peça escolhida volta ao estoque e é vendida pelo POST /vendas normal
 * (mesmo preço, caixa, pagamento, nota e auditoria de qualquer venda); se a venda falhar, a peça
 * sai de novo (compensação). Troca dentro da condicional = devolver uma peça e incluir outra.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { aplicarMovimento, travarEstoquesEmOrdem } from '../estoque/estoque.service.js';
import { comRetryDeConcorrencia } from '../../lib/retry-concorrencia.js';
import { parametroNumero } from '../parametros/parametros.service.js';

type Tx = Prisma.TransactionClient;
const r3 = (v: number) => Math.round((v + Number.EPSILON) * 1000) / 1000;
const DIA = 86_400_000;
const doc = (n: number) => `COND-${String(n).padStart(5, '0')}`;

const qtd = z.number().finite().positive().max(1000).refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-8, 'Até 3 casas decimais.');
export const CondicionalEntrada = z.object({
  filialId: z.string().min(1),
  clienteId: z.string().min(1),
  prazoDias: z.number().int().min(1).max(30),
  responsavelId: z.string().min(1).optional().nullable(),
  observacoes: z.string().trim().max(300).optional().nullable(),
  termoAceito: z.literal(true, { message: 'O cliente precisa aceitar o termo de responsabilidade pelas peças.' }),
  itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: qtd })).min(1).max(50),
});

async function precoNaFilial(tx: Tx, empresaId: string, filialId: string, produtoId: string) {
  const p = await tx.produto.findFirst({ where: { id: produtoId, empresaId, status: 'ATIVO' }, select: { precoVenda: true, filiaisConfig: { where: { filialId }, select: { precoVenda: true } } } });
  if (!p) throw NaoEncontrado('Produto não encontrado ou inativo.');
  return Number(p.filiaisConfig[0]?.precoVenda ?? p.precoVenda);
}

export async function abrirCondicional(empresaId: string, usuarioId: string, d: z.infer<typeof CondicionalEntrada>) {
  const max = await parametroNumero(empresaId, 'condicional.prazoMaximoDias', d.filialId);
  if (d.prazoDias > max) throw new ErroDeNegocio(`Prazo máximo da condicional: ${max} dias.`, 422);
  const cliente = await prisma.cliente.findFirst({ where: { id: d.clienteId, empresaId }, select: { id: true, status: true } });
  if (!cliente) throw NaoEncontrado('Cliente não encontrado.');
  if (cliente.status !== 'ATIVO') throw new ErroDeNegocio('Cliente inativo não leva condicional.', 422);
  const atrasada = await prisma.condicional.findFirst({ where: { empresaId, clienteId: d.clienteId, status: 'ABERTA', prazo: { lt: new Date() } }, select: { numero: true } });
  if (atrasada) throw Conflito(`O cliente tem a condicional ${doc(atrasada.numero)} com prazo vencido. Resolva antes de abrir outra.`);
  return comRetryDeConcorrencia(() => prisma.$transaction(async (tx) => {
    // Numeração em sequência sem repetir quando duas vendedoras abrem condicional ao mesmo tempo.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`condicional:${empresaId}`}, 0)) IS NULL AS "ok"`;
    const ult = await tx.condicional.findFirst({ where: { empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } });
    const numero = (ult?.numero ?? 0) + 1;
    const itens = [];
    await travarEstoquesEmOrdem(tx, d.itens.map((i) => ({ filialId: d.filialId, produtoId: i.produtoId })));
    for (const i of d.itens) {
      const preco = await precoNaFilial(tx, empresaId, d.filialId, i.produtoId);
      await aplicarMovimento(tx, { empresaId, filialId: d.filialId, produtoId: i.produtoId, usuarioId, tipo: 'SAIDA', quantidade: i.quantidade, motivo: `Condicional ${doc(numero)} (com o cliente)`, documento: doc(numero), origem: 'MANUAL' });
      itens.push({ empresaId, produtoId: i.produtoId, quantidade: i.quantidade, preco });
    }
    return tx.condicional.create({
      data: { empresaId, filialId: d.filialId, clienteId: d.clienteId, numero, prazo: new Date(Date.now() + d.prazoDias * DIA), responsavelId: d.responsavelId ?? usuarioId, observacoes: d.observacoes ?? null, termoAceito: true, criadoPorId: usuarioId, itens: { create: itens } },
      include: { itens: true },
    });
  }));
}

/** Lê a condicional travada (FOR UPDATE) e confere se está aberta. */
async function travar(tx: Tx, empresaId: string, id: string) {
  const t = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Condicional" WHERE "id" = ${id} AND "empresaId" = ${empresaId} FOR UPDATE`;
  if (!t.length) throw NaoEncontrado('Condicional não encontrada.');
  const c = await tx.condicional.findUniqueOrThrow({ where: { id }, include: { itens: true } });
  if (c.status !== 'ABERTA') throw Conflito('Esta condicional já foi encerrada.');
  return c;
}

const pendente = (i: { quantidade: unknown; devolvida: unknown; vendida: unknown }) => r3(Number(i.quantidade) - Number(i.devolvida) - Number(i.vendida));

/** A mesma peça pode vir em mais de uma linha do pedido: soma antes de conferir o que está com o cliente. */
function somarPorItem(linhas: Array<{ itemId: string; quantidade: number }>) {
  const soma = new Map<string, number>();
  for (const l of linhas) soma.set(l.itemId, r3((soma.get(l.itemId) ?? 0) + l.quantidade));
  return [...soma].map(([itemId, quantidade]) => ({ itemId, quantidade }));
}

async function encerrarSeAcabou(tx: Tx, id: string) {
  const c = await tx.condicional.findUniqueOrThrow({ where: { id }, include: { itens: true } });
  if (c.itens.every((i) => pendente(i) <= 0)) await tx.condicional.update({ where: { id }, data: { status: 'ENCERRADA', encerradaEm: new Date() } });
}

/** Devolução de peças (parcial ou total). Opcionalmente inclui peças novas (troca dentro da condicional). */
export async function devolverPecas(empresaId: string, usuarioId: string, id: string, d: { devolver: Array<{ itemId: string; quantidade: number }>; incluir?: Array<{ produtoId: string; quantidade: number }> }) {
  const devolver = somarPorItem(d.devolver);
  return comRetryDeConcorrencia(() => prisma.$transaction(async (tx) => {
    const c = await travar(tx, empresaId, id);
    const produtos = [...c.itens.filter((i) => devolver.some((dv) => dv.itemId === i.id)), ...(d.incluir ?? [])];
    await travarEstoquesEmOrdem(tx, produtos.map((i) => ({ filialId: c.filialId, produtoId: i.produtoId })));
    for (const dv of devolver) {
      const item = c.itens.find((i) => i.id === dv.itemId);
      if (!item) throw NaoEncontrado('Peça não faz parte desta condicional.');
      if (dv.quantidade > pendente(item) + 1e-9) throw new ErroDeNegocio('Quantidade devolvida maior que a que está com o cliente.', 422);
      await aplicarMovimento(tx, { empresaId, filialId: c.filialId, produtoId: item.produtoId, usuarioId, tipo: 'DEVOLUCAO', quantidade: dv.quantidade, motivo: `Devolução da condicional ${doc(c.numero)}`, documento: doc(c.numero), origem: 'MANUAL' });
      await tx.condicionalItem.update({ where: { id: item.id }, data: { devolvida: { increment: dv.quantidade } } });
    }
    for (const n of d.incluir ?? []) {
      const preco = await precoNaFilial(tx, empresaId, c.filialId, n.produtoId);
      await aplicarMovimento(tx, { empresaId, filialId: c.filialId, produtoId: n.produtoId, usuarioId, tipo: 'SAIDA', quantidade: n.quantidade, motivo: `Troca na condicional ${doc(c.numero)}`, documento: doc(c.numero), origem: 'MANUAL' });
      await tx.condicionalItem.create({ data: { empresaId, condicionalId: c.id, produtoId: n.produtoId, quantidade: n.quantidade, preco } });
    }
    await encerrarSeAcabou(tx, c.id);
    return tx.condicional.findUniqueOrThrow({ where: { id: c.id }, include: { itens: true } });
  }));
}

/**
 * Passo 1 da compra: as peças escolhidas voltam ao estoque (para a venda normal baixar) e ficam
 * reservadas na condicional como "vendida". Devolve as linhas para o POST /vendas.
 */
export async function prepararCompra(empresaId: string, usuarioId: string, id: string, itens: Array<{ itemId: string; quantidade: number }>) {
  const pedidos = somarPorItem(itens);
  return comRetryDeConcorrencia(() => prisma.$transaction(async (tx) => {
    const c = await travar(tx, empresaId, id);
    const linhas = [];
    await travarEstoquesEmOrdem(tx, c.itens.filter((i) => pedidos.some((v) => v.itemId === i.id)).map((i) => ({ filialId: c.filialId, produtoId: i.produtoId })));
    for (const v of pedidos) {
      const item = c.itens.find((i) => i.id === v.itemId);
      if (!item) throw NaoEncontrado('Peça não faz parte desta condicional.');
      if (v.quantidade > pendente(item) + 1e-9) throw new ErroDeNegocio('Quantidade comprada maior que a que está com o cliente.', 422);
      await aplicarMovimento(tx, { empresaId, filialId: c.filialId, produtoId: item.produtoId, usuarioId, tipo: 'DEVOLUCAO', quantidade: v.quantidade, motivo: `Condicional ${doc(c.numero)} virou venda`, documento: doc(c.numero), origem: 'MANUAL' });
      await tx.condicionalItem.update({ where: { id: item.id }, data: { vendida: { increment: v.quantidade } } });
      linhas.push({ itemId: item.id, produtoId: item.produtoId, quantidade: v.quantidade, preco: Number(item.preco) });
    }
    return { condicional: c, linhas };
  }));
}

/** Passo 2: a venda deu certo (liga a venda e encerra se não sobrou peça) ou falhou (desfaz o passo 1). */
export async function concluirCompra(empresaId: string, usuarioId: string, id: string, linhas: Array<{ itemId: string; produtoId: string; quantidade: number }>, vendaId: string | null) {
  return comRetryDeConcorrencia(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Condicional" WHERE "id" = ${id} AND "empresaId" = ${empresaId} FOR UPDATE`;
    const c = await tx.condicional.findFirstOrThrow({ where: { id, empresaId } });
    // Venda que já está ligada = a mesma compra enviada duas vezes: a segunda separação é desfeita.
    if (vendaId && !c.vendaIds.includes(vendaId)) {
      await tx.condicional.update({ where: { id }, data: { vendaIds: { push: vendaId } } });
      await encerrarSeAcabou(tx, id);
      return;
    }
    for (const l of linhas) {
      await aplicarMovimento(tx, { empresaId, filialId: c.filialId, produtoId: l.produtoId, usuarioId, tipo: 'SAIDA', quantidade: l.quantidade, motivo: `Venda da condicional ${doc(c.numero)} não concluída: peça segue com o cliente`, documento: doc(c.numero), origem: 'MANUAL' });
      await tx.condicionalItem.update({ where: { id: l.itemId }, data: { vendida: { decrement: l.quantidade } } });
    }
  }));
}

export async function listarCondicionais(empresaId: string, f: { status?: string; filialId?: string | null; vencidas?: boolean }) {
  const agora = new Date();
  const lista = await prisma.condicional.findMany({
    where: { empresaId, ...(f.status ? { status: f.status } : {}), ...(f.filialId ? { filialId: f.filialId } : {}), ...(f.vencidas ? { status: 'ABERTA', prazo: { lt: agora } } : {}) },
    orderBy: [{ status: 'asc' }, { prazo: 'asc' }], take: 300, include: { itens: true },
  });
  const clientes = await prisma.cliente.findMany({ where: { empresaId, id: { in: [...new Set(lista.map((c) => c.clienteId))] } }, select: { id: true, nome: true, telefone: true } });
  const produtos = new Map((await prisma.produto.findMany({ where: { empresaId, id: { in: [...new Set(lista.flatMap((c) => c.itens.map((i) => i.produtoId)))] } }, select: { id: true, nome: true, sku: true } })).map((p) => [p.id, p]));
  return lista.map((c) => {
    const comCliente = c.itens.reduce((t, i) => t + pendente(i) * Number(i.preco), 0);
    return { ...c, itens: c.itens.map((i) => ({ ...i, produto: produtos.get(i.produtoId)?.nome ?? '—', sku: produtos.get(i.produtoId)?.sku ?? null, pendente: pendente(i) })), documento: doc(c.numero), cliente: clientes.find((x) => x.id === c.clienteId) ?? null, valorComCliente: Math.round(comCliente * 100) / 100, vencida: c.status === 'ABERTA' && c.prazo < agora, pecasComCliente: r3(c.itens.reduce((t, i) => t + pendente(i), 0)) };
  });
}
