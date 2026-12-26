/**
 * 26/12 — monitor da mesa: o cliente vê o cardápio, pede, chama o atendente e paga a conta com PIX
 * num monitor fixo na mesa (sem login, por um endereço próprio: `CardapioQr.tokenMonitor`).
 *
 *  - O pedido segue o caminho do QR: o garçom confirma e só então vai para a cozinha.
 *  - O PIX é o mesmo do caixa (Asaas/Mercado Pago da empresa): só vale como pago depois de
 *    conferido no provedor.
 *  - O caixa continua sendo o único lugar que vende: quando o PIX cai, a tela de quem está com o
 *    caixa aberto registra a venda sozinha (POST /vendas com `pagamentoMesaId`), e é ela que baixa o
 *    estoque. Sem caixa aberto, fica o botão "Registrar venda" em Mesas › Garçom.
 *  - Enquanto um pagamento do monitor está de pé, os itens dele não podem ser cobrados, cancelados
 *    nem trocados de mesa por outro caminho.
 */
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { falhaIgnorada } from '../../lib/logger.js';
import { enviarEmail as enviarPeloServidor } from '../../lib/email.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { enviarEmail as enviarPelaEmpresa } from '../integracoes/central/email.service.js';
import { consultarPixPdv, gerarPixPdv, pixDisponivel } from '../payments/pix-dinamico.js';
import { linksDasFotos } from '../produtos/produto-foto.js';
import { cardapioPublico, itensDoPedidoQr } from './alimentacao.service.js';
import { fecharParaCaixa, normalizarOpcoes, type EscolhaFeita } from './comandas.service.js';
import { acrescimosPrevistos, aplicarAcrescimos, fusoDaFilial, horaLocal, precoEspecial, regrasAtivas } from './operacao-restaurante.service.js';

const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const reais = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
/** As fotos do cardápio ficam horas na tela: o link assinado vale um dia. */
const VALIDADE_FOTO_S = 24 * 60 * 60;
/** Depois disso um PIX cancelado não é mais procurado no provedor (a cobrança já venceu). */
const JANELA_PIX_TARDIO_MS = 40 * 60_000;
const VIVOS = ['AGUARDANDO', 'PAGO'];

type Db = typeof prisma | Prisma.TransactionClient;
type Qr = Prisma.CardapioQrGetPayload<object>;
type PagamentoComPartes = Prisma.PagamentoMesaGetPayload<{ include: { partes: true } }>;

export async function monitorPeloToken(token: string): Promise<Qr & { mesa: string }> {
  if (!/^[A-Za-z0-9_-]{20,60}$/.test(token)) throw NaoEncontrado('Monitor não encontrado.');
  const qr = await prisma.cardapioQr.findUnique({ where: { tokenMonitor: token } });
  if (!qr || !qr.ativo || !qr.mesa) throw NaoEncontrado('Monitor não encontrado.');
  return { ...qr, mesa: qr.mesa };
}

// ------------------------------------------------------------------ configuração (loja)

export async function ligarMonitor(empresaId: string, id: string, ligar: boolean) {
  const qr = await prisma.cardapioQr.findFirst({ where: { id, empresaId } });
  if (!qr) throw NaoEncontrado('Mesa não encontrada.');
  if (ligar && !qr.mesa) throw new ErroDeNegocio('O monitor precisa de uma mesa. Gere o QR com o número da mesa.', 422);
  if (ligar && !qr.ativo) throw new ErroDeNegocio('O QR desta mesa está desativado. Gere de novo antes de ligar o monitor.', 409);
  // Ligar de novo troca o endereço: o monitor antigo para de abrir.
  return prisma.cardapioQr.update({ where: { id }, data: { tokenMonitor: ligar ? randomBytes(24).toString('base64url') : null } });
}

export async function configurarMonitores(empresaId: string, filialId: string, d: { tema?: 'ESCURO' | 'CLARO'; pix?: boolean }) {
  const r = await prisma.cardapioQr.updateMany({ where: { empresaId, filialId }, data: { ...(d.tema ? { monitorTema: d.tema } : {}), ...(d.pix === undefined ? {} : { monitorPix: d.pix }) } });
  return { mesas: r.count };
}

// ------------------------------------------------------------------ cardápio e situação da mesa

async function emailDaEmpresaConectado(empresaId: string) {
  const c = await credenciaisInternas(empresaId, 'email-conta').catch(falhaIgnorada('comandas/monitor-mesa', null));
  return c?.status === 'CONECTADO';
}

/** Os mais pedidos nas mesas desta loja nos últimos 30 dias (vazio enquanto há pouca história). */
async function maisPedidos(qr: Qr, noCardapio: string[]) {
  const r = await prisma.comandaItem.groupBy({
    by: ['produtoId'], _count: { _all: true }, orderBy: { _count: { produtoId: 'desc' } }, take: 6,
    where: { empresaId: qr.empresaId, produtoId: { in: noCardapio }, canceladoEm: null, acrescimo: null, lancadoEm: { gt: new Date(Date.now() - 30 * 86_400_000) }, comanda: { filialId: qr.filialId } },
  });
  return r.length >= 3 ? r.map((x) => x.produtoId) : [];
}

/** Cardápio do monitor: o do QR, com as fotos enviadas, o preço dos adicionais e o preço da hora (happy hour). */
export async function cardapioDoMonitor(qr: Qr) {
  const base = await cardapioPublico({ ...qr, permitePedido: true });
  const produtos = await prisma.produto.findMany({ where: { empresaId: qr.empresaId, id: { in: base.itens.map((i) => i.id) } }, select: { id: true, categoriaId: true, imagemChave: true, opcoesPreparo: true } });
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const idsAdicionais = [...new Set(produtos.flatMap((p) => normalizarOpcoes(p.opcoesPreparo).flatMap((g) => g.opcoes.map((o) => o.produtoId))).filter((x): x is string => Boolean(x)))];
  const [adicionais, fotos, regras, fuso, pix, email, destaques] = await Promise.all([
    idsAdicionais.length ? prisma.produto.findMany({ where: { empresaId: qr.empresaId, id: { in: idsAdicionais } }, select: { id: true, precoVenda: true } }) : [],
    linksDasFotos(qr.empresaId, produtos.map((p) => p.imagemChave), VALIDADE_FOTO_S),
    regrasAtivas(qr.empresaId, qr.filialId), fusoDaFilial(qr.empresaId, qr.filialId),
    qr.monitorPix ? pixDisponivel(qr.empresaId) : false, emailDaEmpresaConectado(qr.empresaId), maisPedidos(qr, base.itens.map((i) => i.id)),
  ]);
  const precoAdicional = new Map(adicionais.map((a) => [a.id, Number(a.precoVenda)]));
  const { dia, hhmm } = horaLocal(new Date(), fuso);
  return {
    loja: base.loja, filial: base.filial, mesa: qr.mesa, tema: qr.monitorTema, pix, email: email || Boolean(process.env.RESEND_API_KEY), destaques,
    itens: base.itens.map((i) => {
      const p = porId.get(i.id);
      const especial = precoEspecial(regras, { id: i.id, categoriaId: p?.categoriaId ?? null }, i.preco, dia, hhmm);
      return {
        ...i, preco: especial?.preco ?? i.preco, precoDe: especial ? i.precoDe ?? i.preco : i.precoDe,
        foto: (p?.imagemChave ? fotos.get(p.imagemChave)?.lista : null) ?? i.foto, fotoGrande: (p?.imagemChave ? fotos.get(p.imagemChave)?.detalhe : null) ?? i.foto,
        opcoes: normalizarOpcoes(p?.opcoesPreparo).map((g) => ({ grupo: g.grupo, obrigatorio: g.obrigatorio, maximo: g.maximo, opcoes: g.opcoes.map((o) => ({ nome: o.nome, preco: o.produtoId ? precoAdicional.get(o.produtoId) ?? 0 : 0 })) })),
      };
    }),
  };
}

/** Cardápio do QR no celular: o mesmo do monitor, sem pagamento (o QR impresso pode ser fotografado por qualquer um). */
export async function cardapioDoCelular(qr: Qr) {
  const { pix: _pix, email: _email, ...cardapio } = await cardapioDoMonitor({ ...qr, monitorPix: false });
  return { ...cardapio, permitePedido: qr.permitePedido && !!qr.mesa };
}

const comandaDaMesa = (qr: Qr) => prisma.comanda.findFirst({ where: { empresaId: qr.empresaId, filialId: qr.filialId, tipo: 'MESA', identificacao: qr.mesa!, status: { in: ['ABERTA', 'FECHANDO'] } }, include: { itens: { orderBy: { lancadoEm: 'asc' } } } });
const valorDoItem = (i: { quantidade: unknown; precoUnit: unknown }) => arred2(Number(i.quantidade) * Number(i.precoUnit));

/** Pagamentos do monitor que ainda valem (pagando agora, ou pagos e esperando o caixa registrar a venda). */
export function pagamentosVivos(db: Db, empresaId: string, comandaId: string) {
  return db.pagamentoMesa.findMany({ where: { empresaId, comandaId, vendaId: null, status: { in: VIVOS } }, include: { partes: true } });
}

/** O que o monitor mostra agora: pedidos, andamento da cozinha e a conta. */
export async function situacaoDaMesa(qr: Qr) {
  const comanda = await comandaDaMesa(qr);
  const vivos = comanda ? await pagamentosVivos(prisma, qr.empresaId, comanda.id) : [];
  const situacao = new Map<string, 'PAGANDO' | 'PAGO'>();
  for (const p of vivos) for (const id of p.itemIds) situacao.set(id, p.status === 'PAGO' ? 'PAGO' : 'PAGANDO');
  const ativos = (comanda?.itens ?? []).filter((i) => !i.canceladoEm && !i.acrescimo);
  const itens = ativos.map((i) => ({
    id: i.id, nome: i.nome, quantidade: Number(i.quantidade), total: valorDoItem(i), escolhas: ((i.escolhas ?? []) as unknown as EscolhaFeita[]).map((e) => e.nome),
    observacao: i.observacao, cozinha: i.statusCozinha, lancadoEm: i.lancadoEm, situacao: i.vendaId ? 'PAGO' as const : situacao.get(i.id) ?? 'ABERTO' as const,
  }));
  const abertos = itens.filter((i) => i.situacao !== 'PAGO');
  // Tudo pago: a conta sai da tela (quem sentar depois não vê o consumo de quem já foi).
  const quitada = itens.length > 0 && abertos.length === 0;
  const pct = Number(comanda?.taxaServicoPct ?? 0);
  const acrescimosPagos = new Set((comanda?.itens ?? []).filter((i) => i.acrescimo && situacao.get(i.id) === 'PAGO').map((i) => i.acrescimo));
  const acrescimos = comanda && abertos.length ? (await acrescimosPrevistos(qr.empresaId, comanda)).filter((a) => !acrescimosPagos.has(a.tipo)).map((a) => ({ nome: a.nome, total: arred2(a.quantidade * a.precoUnit) })) : [];
  const subtotal = arred2(abertos.reduce((s, i) => s + i.total, 0));
  const taxa = arred2(subtotal * (pct / 100));
  const recentes = await prisma.pedidoQr.findMany({
    where: { cardapioQrId: qr.id, OR: [{ status: 'AGUARDANDO' }, { status: 'RECUSADO', decididoEm: { gt: new Date(Date.now() - 20 * 60_000) } }] }, orderBy: { createdAt: 'asc' }, take: 20,
  });
  const nomes = new Map((await prisma.produto.findMany({ where: { empresaId: qr.empresaId, id: { in: [...new Set(recentes.flatMap((p) => itensDoPedidoQr(p.itens).map((i) => String(i?.produtoId ?? ''))))] } }, select: { id: true, nome: true } })).map((p) => [p.id, p.nome]));
  const chamados = await prisma.chamadoMesa.findMany({ where: { cardapioQrId: qr.id, status: 'ABERTO', createdAt: { gt: new Date(Date.now() - 3 * 60 * 60_000) } }, select: { motivo: true } });
  const pagando = vivos.find((p) => p.status === 'AGUARDANDO');
  return {
    pedidos: recentes.map((p) => ({ id: p.id, status: p.status, motivo: p.status === 'RECUSADO' ? p.motivo : null, criadoEm: p.createdAt, itens: itensDoPedidoQr(p.itens).map((i) => ({ nome: nomes.get(String(i?.produtoId ?? '')) ?? 'Item', quantidade: Number(i?.quantidade ?? 1) })) })),
    itens: quitada ? [] : itens,
    conta: quitada || !comanda ? { subtotal: 0, acrescimos: [], taxaPct: 0, taxa: 0, total: 0, pago: 0 } : {
      subtotal, acrescimos, taxaPct: pct, taxa, total: arred2(subtotal + taxa + acrescimos.reduce((s, a) => s + a.total, 0)), pago: arred2(itens.filter((i) => i.situacao === 'PAGO').reduce((s, i) => s + i.total, 0)),
    },
    comCaixa: comanda?.status === 'FECHANDO' && !vivos.some((p) => p.fechouConta) && !quitada,
    pagamentoAberto: pagando?.id ?? null,
    chamados: chamados.map((c) => c.motivo),
  };
}

export const MOTIVOS_CHAMADO = ['ATENDENTE', 'MAQUININHA', 'DINHEIRO'] as const;
export async function chamarAtendente(qr: Qr & { mesa: string }, motivo: (typeof MOTIVOS_CHAMADO)[number]) {
  const aberto = await prisma.chamadoMesa.findFirst({ where: { cardapioQrId: qr.id, motivo, status: 'ABERTO', createdAt: { gt: new Date(Date.now() - 3 * 60 * 60_000) } } });
  if (!aberto) await prisma.chamadoMesa.create({ data: { empresaId: qr.empresaId, filialId: qr.filialId, cardapioQrId: qr.id, mesa: qr.mesa, motivo } });
  return { ok: true };
}

// ------------------------------------------------------------------ pagamento pelo cliente

export const PagamentoEntrada = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('TUDO'), cobrarTaxa: z.boolean().default(true) }),
  z.object({ tipo: z.literal('IGUAL'), pessoas: z.number().int().min(2).max(20), cobrarTaxa: z.boolean().default(true) }),
  z.object({ tipo: z.literal('ITENS'), itens: z.array(z.object({ itemId: z.string().min(1).max(40), quantidade: z.number().positive().max(999) })).min(1).max(100), cobrarTaxa: z.boolean().default(true) }),
]);

/** Valor da conta destes itens, somado linha a linha (é o mesmo total que a venda vai gravar). */
function valorDosItens(itens: Array<{ quantidade: unknown; precoUnit: unknown; acrescimo?: string | null }>, pct: number, cobrarTaxa: boolean) {
  const subtotal = arred2(itens.reduce((s, i) => s + valorDoItem(i), 0));
  const base = arred2(itens.filter((i) => !i.acrescimo).reduce((s, i) => s + valorDoItem(i), 0));
  const taxa = cobrarTaxa ? arred2(base * (pct / 100)) : 0;
  return { taxa, total: arred2(subtotal + taxa) };
}

export async function iniciarPagamento(qr: Qr & { mesa: string }, d: z.infer<typeof PagamentoEntrada>) {
  if (!qr.monitorPix || !(await pixDisponivel(qr.empresaId))) throw new ErroDeNegocio('O PIX não está disponível nesta mesa. Chame o atendente para pagar.', 409);
  const comanda = await comandaDaMesa(qr);
  if (!comanda) throw new ErroDeNegocio('Esta mesa não tem conta aberta.', 409);
  // Um PIX abandonado e vencido não pode prender a conta.
  for (const p of await pagamentosVivos(prisma, qr.empresaId, comanda.id)) if (p.status === 'AGUARDANDO') await sincronizarPagamento(qr.empresaId, p.id);
  const vivos = await pagamentosVivos(prisma, qr.empresaId, comanda.id);
  const presos = new Set(vivos.flatMap((p) => p.itemIds));
  const livresDe = (itens: typeof comanda.itens) => itens.filter((i) => !i.canceladoEm && !i.vendaId && !presos.has(i.id));
  const livres = livresDe(comanda.itens);
  if (comanda.status === 'FECHANDO' && !vivos.some((p) => p.fechouConta)) throw Conflito('A conta já está com o caixa. Chame o atendente para pagar.');
  if (!livres.some((i) => !i.acrescimo)) throw Conflito(vivos.some((p) => p.status === 'AGUARDANDO') ? 'Já existe um pagamento em andamento nesta mesa.' : 'Não há itens a pagar nesta mesa.');

  // "Cada um o seu" marcando tudo o que falta é a conta inteira (entra couvert e consumação mínima).
  const marcouTudo = d.tipo === 'ITENS' && livres.filter((i) => !i.acrescimo).every((i) => d.itens.some((x) => x.itemId === i.id && Math.abs(x.quantidade - Number(i.quantidade)) < 1e-9));
  let ids: string[];
  if (d.tipo === 'ITENS' && !marcouTudo) {
    if (d.itens.some((x) => !livres.some((i) => i.id === x.itemId && !i.acrescimo))) throw Conflito('Algum item já foi pago ou mudou. Confira a conta de novo.');
    ids = (await fecharParaCaixa(qr.empresaId, comanda.id, d.itens)).itemIds;
  } else {
    await aplicarAcrescimos(qr.empresaId, comanda.id, comanda.abertaPorId);
    ids = livresDe(await prisma.comandaItem.findMany({ where: { empresaId: qr.empresaId, comandaId: comanda.id } })).map((i) => i.id);
  }
  const inteira = d.tipo !== 'ITENS' || marcouTudo;

  const pagamento = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Comanda" WHERE "id" = ${comanda.id} AND "empresaId" = ${qr.empresaId} FOR UPDATE`;
    const agora = await tx.comanda.findUniqueOrThrow({ where: { id: comanda.id }, include: { itens: true } });
    const outros = await pagamentosVivos(tx, qr.empresaId, comanda.id);
    if (!['ABERTA', 'FECHANDO'].includes(agora.status) || (agora.status === 'FECHANDO' && !outros.some((p) => p.fechouConta))) throw Conflito('A conta já está com o caixa. Chame o atendente para pagar.');
    if (outros.some((p) => p.itemIds.some((id) => ids.includes(id)))) throw Conflito('Já existe um pagamento em andamento para estes itens.');
    const alvo = agora.itens.filter((i) => ids.includes(i.id) && !i.canceladoEm && !i.vendaId);
    // Conta inteira: um item lançado neste instante também precisa entrar.
    const faltou = inteira && agora.itens.some((i) => !i.canceladoEm && !i.vendaId && !ids.includes(i.id) && !outros.some((p) => p.itemIds.includes(i.id)));
    if (alvo.length !== ids.length || faltou) throw Conflito('A conta mudou agora mesmo. Confira o valor e tente de novo.');
    const v = valorDosItens(alvo, Number(agora.taxaServicoPct), d.cobrarTaxa);
    if (!(v.total > 0)) throw new ErroDeNegocio('Não há valor a pagar.', 422);
    const n = d.tipo === 'IGUAL' ? d.pessoas : 1;
    const parte = Math.floor((v.total * 100) / n) / 100;
    if (!(parte > 0)) throw new ErroDeNegocio('O valor é pequeno demais para dividir assim.', 422);
    const fecha = inteira && agora.status === 'ABERTA';
    if (fecha) await tx.comanda.update({ where: { id: comanda.id }, data: { status: 'FECHANDO' } });
    return tx.pagamentoMesa.create({
      data: {
        empresaId: qr.empresaId, filialId: qr.filialId, cardapioQrId: qr.id, mesa: qr.mesa, comandaId: comanda.id, tipo: marcouTudo ? 'TUDO' : d.tipo, itemIds: ids,
        total: v.total, taxaServico: v.taxa, cobrarTaxa: d.cobrarTaxa, fechouConta: fecha,
        partes: { create: Array.from({ length: n }, (_, k) => ({ empresaId: qr.empresaId, ordem: k + 1, valor: k === n - 1 ? arred2(v.total - parte * (n - 1)) : parte })) },
      },
      include: { partes: { orderBy: { ordem: 'asc' } } },
    });
  });
  try {
    return await gerarPixDaParte(qr, pagamento.id, pagamento.partes[0].id);
  } catch (e) {
    // Sem QR Code não há o que pagar: a conta volta como estava.
    await soltarPagamento(qr.empresaId, pagamento.id);
    throw e;
  }
}

/** Gera o PIX de uma parte (ou devolve o que já está valendo). */
export async function gerarPixDaParte(qr: Qr & { mesa: string }, pagamentoId: string, parteId: string) {
  const p = await sincronizarPagamento(qr.empresaId, pagamentoId, { qrId: qr.id });
  const parte = p.partes.find((x) => x.id === parteId);
  if (!parte) throw NaoEncontrado('Pagamento não encontrado.');
  if (p.status !== 'AGUARDANDO' || p.vendaId) throw Conflito(p.status === 'PAGO' ? 'Este pagamento já foi confirmado.' : 'Este pagamento não está mais aberto.');
  if (parte.pagoEm) throw Conflito('Esta parte já foi paga.');
  const atual = parte.txids.length ? await prisma.pixCobranca.findFirst({ where: { empresaId: qr.empresaId, txid: parte.txids[parte.txids.length - 1] } }) : null;
  if (!atual || atual.status !== 'PENDENTE' || atual.expiraEm.getTime() < Date.now() + 60_000) {
    const comanda = await prisma.comanda.findUniqueOrThrow({ where: { id: p.comandaId }, select: { abertaPorId: true } });
    const quem = await prisma.usuario.findFirst({ where: { id: comanda.abertaPorId, empresaId: qr.empresaId }, select: { email: true } });
    const env = (process.env.API_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
    const pix = await gerarPixPdv({
      empresaId: qr.empresaId, usuarioId: null, emailUsuario: quem?.email ?? '', filialId: qr.filialId, valor: Number(parte.valor),
      baseUrlPublica: /^https:\/\/\S+$/.test(env) ? env : null, descricao: `Mesa ${qr.mesa}${p.partes.length > 1 ? ` - parte ${parte.ordem} de ${p.partes.length}` : ''}`,
    });
    // Dois toques ao mesmo tempo geram um PIX só na tela; o outro fica guardado e também é reconhecido.
    await prisma.pagamentoMesaParte.update({ where: { id: parte.id }, data: { txids: { push: pix.txid } } });
  }
  return verPagamento(qr, pagamentoId);
}

/** Itens de um pagamento que ainda podem virar venda (nenhum pago, cancelado, mudado ou em outro pagamento). */
async function itensAindaValem(p: PagamentoComPartes) {
  const comanda = await prisma.comanda.findUnique({ where: { id: p.comandaId }, include: { itens: { where: { id: { in: p.itemIds } } } } });
  if (!comanda || !['ABERTA', 'FECHANDO'].includes(comanda.status)) return false;
  if (comanda.itens.length !== p.itemIds.length || comanda.itens.some((i) => i.vendaId || i.canceladoEm)) return false;
  if (Math.abs(arred2(comanda.itens.reduce((s, i) => s + valorDoItem(i), 0) + Number(p.taxaServico)) - Number(p.total)) > 0.001) return false;
  const outros = (await pagamentosVivos(prisma, p.empresaId, p.comandaId)).filter((o) => o.id !== p.id);
  return !outros.some((o) => o.itemIds.some((id) => p.itemIds.includes(id)));
}

/**
 * Confere no provedor o que ainda não foi pago e atualiza o pagamento. PIX vencido sem ninguém
 * ter pago solta a conta; PIX que cai depois de cancelar volta a valer (ou vira DEVOLVER, se os
 * itens já foram cobrados de outro jeito).
 */
export async function sincronizarPagamento(empresaId: string, id: string, o: { qrId?: string; intervaloMs?: number } = {}): Promise<PagamentoComPartes> {
  const ler = async () => {
    const p = await prisma.pagamentoMesa.findFirst({ where: { id, empresaId, ...(o.qrId ? { cardapioQrId: o.qrId } : {}) }, include: { partes: { orderBy: { ordem: 'asc' } } } });
    if (!p) throw NaoEncontrado('Pagamento não encontrado.');
    return p;
  };
  const p = await ler();
  if (p.vendaId || !['AGUARDANDO', 'CANCELADO'].includes(p.status)) return p;
  const limite = new Date(Date.now() - (o.intervaloMs ?? 0));
  const vez = await prisma.pagamentoMesa.updateMany({ where: { id, OR: [{ verificadoEm: null }, { verificadoEm: { lte: limite } }] }, data: { verificadoEm: new Date() } });
  const abertas = p.partes.filter((x) => !x.pagoEm);
  for (const parte of abertas) {
    if (vez.count) for (const txid of parte.txids) await consultarPixPdv(empresaId, txid, null).catch(falhaIgnorada('comandas/monitor-mesa'));
    const pago = parte.txids.length ? await prisma.pixCobranca.findFirst({ where: { empresaId, txid: { in: parte.txids }, status: 'PAGO' }, orderBy: { pagoEm: 'asc' } }) : null;
    if (pago) await prisma.pagamentoMesaParte.updateMany({ where: { id: parte.id, pagoEm: null }, data: { pagoEm: pago.pagoEm ?? new Date(), txidPago: pago.txid } });
  }
  const n = await ler();
  if (n.vendaId || n.status !== p.status) return n;
  const pagas = n.partes.filter((x) => x.pagoEm).length;
  if (n.status === 'CANCELADO') {
    if (!pagas) return n;
    const vale = await itensAindaValem(n);
    await prisma.pagamentoMesa.updateMany({ where: { id, status: 'CANCELADO' }, data: vale ? { status: pagas === n.partes.length ? 'PAGO' : 'AGUARDANDO', pagoEm: new Date() } : { status: 'DEVOLVER' } });
    return ler();
  }
  if (pagas === n.partes.length) {
    await prisma.pagamentoMesa.updateMany({ where: { id, status: 'AGUARDANDO' }, data: { status: 'PAGO', pagoEm: new Date() } });
    return ler();
  }
  if (!pagas) {
    const txids = n.partes.flatMap((x) => x.txids);
    const pendentes = await prisma.pixCobranca.count({ where: { empresaId, txid: { in: txids }, status: 'PENDENTE' } });
    if (txids.length && !pendentes) { await soltarPagamento(empresaId, id); return ler(); }
  }
  return n;
}

/** Desfaz um pagamento sem nada pago e reabre a conta que o monitor tinha fechado. */
async function soltarPagamento(empresaId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const p = await tx.pagamentoMesa.findFirstOrThrow({ where: { id, empresaId } });
    await tx.$queryRaw`SELECT "id" FROM "Comanda" WHERE "id" = ${p.comandaId} AND "empresaId" = ${empresaId} FOR UPDATE`;
    const r = await tx.pagamentoMesa.updateMany({ where: { id, status: 'AGUARDANDO', vendaId: null, partes: { none: { pagoEm: { not: null } } } }, data: { status: 'CANCELADO' } });
    if (r.count && p.fechouConta) await tx.comanda.updateMany({ where: { id: p.comandaId, empresaId, status: 'FECHANDO' }, data: { status: 'ABERTA' } });
  });
}

/** Cancelar (cliente ou loja): confere antes no provedor, para nunca soltar uma conta que acabou de ser paga. */
export async function cancelarPagamento(empresaId: string, id: string, qrId?: string) {
  const p = await sincronizarPagamento(empresaId, id, { qrId });
  if (p.status === 'PAGO') throw Conflito('O PIX já foi confirmado. Não dá para cancelar.');
  if (p.status !== 'AGUARDANDO') return p;
  if (p.partes.some((x) => x.pagoEm)) throw Conflito('Uma parte desta conta já foi paga. Chame o atendente para acertar o resto.');
  await soltarPagamento(empresaId, id);
  return sincronizarPagamento(empresaId, id, { intervaloMs: 60_000 });
}

/** O pagamento como o monitor mostra, com o QR Code do PIX que está valendo em cada parte. */
export async function verPagamento(qr: Qr, id: string) {
  const p = await sincronizarPagamento(qr.empresaId, id, { qrId: qr.id, intervaloMs: 4_000 });
  const pix = await prisma.pixCobranca.findMany({ where: { empresaId: qr.empresaId, txid: { in: p.partes.flatMap((x) => x.txids) } }, select: { txid: true, payload: true, expiraEm: true, status: true } });
  return {
    id: p.id, tipo: p.tipo, status: p.vendaId ? 'PAGO' : p.status, total: Number(p.total),
    partes: await Promise.all(p.partes.map(async (x) => {
      const c = pix.find((y) => y.txid === x.txids[x.txids.length - 1]);
      const vale = !x.pagoEm && p.status === 'AGUARDANDO' && c?.status === 'PENDENTE' && c.payload;
      return { id: x.id, ordem: x.ordem, valor: Number(x.valor), paga: Boolean(x.pagoEm), pix: vale ? { copiaECola: c.payload, expiraEm: c.expiraEm, imagem: await QRCode.toDataURL(c.payload, { margin: 0, width: 744 }) } : null };
    })),
  };
}

// ------------------------------------------------------------------ comprovante por e-mail (opcional)

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const MAX_COMPROVANTES = 3;

export async function enviarComprovante(qr: Qr & { mesa: string }, pagamentoId: string, d: { email: string; parteId: string }) {
  const p = await sincronizarPagamento(qr.empresaId, pagamentoId, { qrId: qr.id, intervaloMs: 4_000 });
  const parte = p.partes.find((x) => x.id === d.parteId);
  if (!parte?.pagoEm) throw Conflito('Este pagamento ainda não foi confirmado.');
  // A tela é pública: o comprovante só sai logo depois de pagar e poucas vezes.
  if (Date.now() - parte.pagoEm.getTime() > 60 * 60_000) throw new ErroDeNegocio('O prazo para mandar o comprovante por aqui acabou. Peça ao atendente.', 409);
  const vez = await prisma.pagamentoMesaParte.updateMany({ where: { id: parte.id, comprovantes: { lt: MAX_COMPROVANTES } }, data: { comprovantes: { increment: 1 } } });
  if (!vez.count) throw new ErroDeNegocio('O comprovante já foi enviado. Peça ao atendente se não chegou.', 429);
  const [empresa, filial, itens, fuso] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({ where: { id: qr.empresaId }, select: { nome: true, cnpj: true } }),
    prisma.filial.findUniqueOrThrow({ where: { id: qr.filialId }, select: { nome: true } }),
    prisma.comandaItem.findMany({ where: { empresaId: qr.empresaId, id: { in: p.itemIds } }, orderBy: { lancadoEm: 'asc' } }),
    fusoDaFilial(qr.empresaId, qr.filialId),
  ]);
  const quando = new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' }).format(parte.pagoEm);
  const linhas = [...itens.map((i) => [`${Number(i.quantidade).toLocaleString('pt-BR')}× ${i.nome}`, reais(valorDoItem(i))]), ...(Number(p.taxaServico) > 0 ? [['Taxa de serviço', reais(Number(p.taxaServico))]] : [])];
  const dividida = p.partes.length > 1;
  const resumo: string[][] = [...(dividida ? [['Total da conta', reais(Number(p.total))], [`Parte ${parte.ordem} de ${p.partes.length}, paga com PIX`, reais(Number(parte.valor))]] : [['Total pago com PIX', reais(Number(parte.valor))]])];
  const rodape = `Código do PIX: ${parte.txidPago ?? ''}. Este comprovante não substitui a nota fiscal.`;
  const cabecalho = `${filial.nome} · Mesa ${qr.mesa} · ${quando}${empresa.cnpj ? ` · CNPJ ${empresa.cnpj}` : ''}`;
  const td = (l: string[], extra = '') => `<tr><td style="padding:6px 0;${extra}">${esc(l[0])}</td><td style="padding:6px 0 6px 16px;text-align:right;white-space:nowrap;${extra}">${esc(l[1])}</td></tr>`;
  const mensagem = {
    assunto: `Comprovante de pagamento: ${empresa.nome}`,
    texto: [`Comprovante de pagamento`, empresa.nome, cabecalho, '', ...linhas.map((l) => l.join('  ')), '', ...resumo.map((l) => l.join('  ')), '', rodape].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#1D1628"><h2 style="margin:0 0 4px">${esc(empresa.nome)}</h2><p style="margin:0 0 16px;color:#5F5670;font-size:13px">${esc(cabecalho)}</p><table style="width:100%;border-collapse:collapse;font-size:14px">${linhas.map((l) => td(l)).join('')}${resumo.map((l, k) => td(l, `font-weight:bold;${k === 0 ? 'border-top:1px solid #CFC7DE;' : ''}`)).join('')}</table><p style="margin:16px 0 0;color:#5F5670;font-size:12px">${esc(rodape)}</p></div>`,
  };
  const enviado = await emailDaEmpresaConectado(qr.empresaId)
    ? await enviarPelaEmpresa(qr.empresaId, null, { para: [d.email], ...mensagem, origem: 'MONITOR_MESA' }).then((r) => r.status === 'ENVIADO').catch(falhaIgnorada('comandas/monitor-mesa', false))
    : (await enviarPeloServidor({ para: d.email, nomeRemetente: empresa.nome, ...mensagem })).enviado;
  if (!enviado) {
    await prisma.pagamentoMesaParte.updateMany({ where: { id: parte.id }, data: { comprovantes: { decrement: 1 } } });
    throw new ErroDeNegocio('Não foi possível enviar o e-mail agora. Peça o comprovante ao atendente.', 502);
  }
  return { ok: true };
}

// ------------------------------------------------------------------ loja: avisos, trava e venda

/**
 * Impede que a loja mexa numa conta que está sendo paga (ou já foi paga) no monitor.
 * Com `itemIds`, só olha estes itens.
 */
export async function exigirContaLivreDoMonitor(empresaId: string, comandaId: string, itemIds?: string[]) {
  for (const p of await pagamentosVivos(prisma, empresaId, comandaId)) if (p.status === 'AGUARDANDO') await sincronizarPagamento(empresaId, p.id);
  const p = (await pagamentosVivos(prisma, empresaId, comandaId)).find((x) => !itemIds?.length || x.itemIds.some((id) => itemIds.includes(id)));
  if (!p) return;
  if (p.status === 'PAGO') throw Conflito(`A mesa ${p.mesa} já pagou ${reais(Number(p.total))} com PIX no monitor. Registre a venda em Mesas › Garçom.`);
  throw Conflito(`O cliente da mesa ${p.mesa} está pagando com PIX no monitor. Espere confirmar ou cancele esse pagamento em Mesas › Garçom.`);
}

/** O que o caixa e o garçom precisam saber agora: quem chamou e quem pagou. */
export async function avisosDosMonitores(empresaId: string, usuarioId: string, filialId?: string | null) {
  const onde = { empresaId, ...(filialId ? { filialId } : {}) };
  const ativo = (await prisma.cardapioQr.count({ where: { ...onde, ativo: true, mesa: { not: null } } })) > 0;
  const recentes = { gt: new Date(Date.now() - JANELA_PIX_TARDIO_MS) };
  // O caixa é avisado mesmo que o monitor tenha sido desligado logo depois de pagar.
  const aConferir = await prisma.pagamentoMesa.findMany({ where: { ...onde, vendaId: null, OR: [{ status: 'AGUARDANDO' }, { status: 'CANCELADO', createdAt: recentes }] }, select: { id: true }, take: 30 });
  await Promise.all(aConferir.map((p) => sincronizarPagamento(empresaId, p.id, { intervaloMs: 15_000 }).catch(falhaIgnorada('comandas/monitor-mesa'))));
  const [caixas, chamados, pagamentos] = await Promise.all([
    prisma.caixa.findMany({ where: { ...onde, usuarioId, status: 'ABERTO' }, select: { filialId: true } }),
    prisma.chamadoMesa.findMany({ where: { ...onde, status: 'ABERTO', createdAt: { gt: new Date(Date.now() - 3 * 60 * 60_000) } }, orderBy: { createdAt: 'asc' }, take: 50 }),
    prisma.pagamentoMesa.findMany({ where: { ...onde, vendaId: null, status: { in: [...VIVOS, 'DEVOLVER'] } }, include: { partes: true }, orderBy: { createdAt: 'asc' }, take: 100 }),
  ]);
  return {
    ativo: ativo || pagamentos.length > 0,
    // Lojas em que quem está vendo tem o caixa aberto: a tela dele registra sozinha a venda do PIX que caiu.
    meuCaixaEm: caixas.map((c) => c.filialId),
    chamados: chamados.map((c) => ({ id: c.id, filialId: c.filialId, mesa: c.mesa, motivo: c.motivo, criadoEm: c.createdAt })),
    pagamentos: pagamentos.map((p) => {
      const pagas = p.partes.filter((x) => x.pagoEm);
      return { id: p.id, filialId: p.filialId, mesa: p.mesa, comandaId: p.comandaId, tipo: p.tipo, status: p.status, total: Number(p.total), pago: arred2(pagas.reduce((s, x) => s + Number(x.valor), 0)), partes: p.partes.length, partesPagas: pagas.length, pagoEm: p.pagoEm, criadoEm: p.createdAt };
    }),
  };
}

export async function atenderChamado(empresaId: string, usuarioId: string, id: string) {
  await prisma.chamadoMesa.updateMany({ where: { id, empresaId, status: 'ABERTO' }, data: { status: 'ATENDIDO', atendidoPorId: usuarioId, atendidoEm: new Date() } });
  return { ok: true };
}

/** Corpo do POST /vendas que registra um pagamento do monitor. `completar`: o resto de uma conta dividida, recebido em dinheiro. */
export async function vendaDoPagamento(empresaId: string, usuarioId: string, id: string, completar: boolean) {
  const p = await sincronizarPagamento(empresaId, id);
  if (p.vendaId) return { jaRegistrada: p.vendaId, corpo: null };
  const pagas = p.partes.filter((x) => x.pagoEm);
  const falta = arred2(Number(p.total) - pagas.reduce((s, x) => s + Number(x.valor), 0));
  if (!VIVOS.includes(p.status) || !pagas.length) throw Conflito('Este pagamento ainda não foi confirmado.');
  if (falta > 0 && !completar) throw Conflito(`Ainda faltam ${reais(falta)} desta conta. Receba o resto em dinheiro ou espere os outros PIX.`);
  const caixa = await prisma.caixa.findFirst({ where: { empresaId, usuarioId, filialId: p.filialId, status: 'ABERTO' }, select: { id: true } });
  if (falta > 0 && !caixa) throw Conflito('Abra o seu caixa no PDV para receber o resto em dinheiro.');
  const conta = await fecharParaCaixa(empresaId, p.comandaId, p.itemIds.map((itemId) => ({ itemId })));
  return {
    jaRegistrada: null,
    corpo: {
      filialId: p.filialId, origem: 'PDV', formaPagamento: 'PIX', comandaId: p.comandaId, comandaItemIds: p.itemIds, cobrarTaxaServico: p.cobrarTaxa, pagamentoMesaId: p.id,
      ...(caixa ? { caixaId: caixa.id } : {}), itens: conta.itens.map((i) => ({ ...i, desconto: 0 })),
      pagamentos: [...pagas.map((x) => ({ forma: 'PIX', valor: Number(x.valor), referencia: x.txidPago! })), ...(falta > 0 ? [{ forma: 'DINHEIRO', valor: falta }] : [])],
    },
  };
}

/** O gestor confirma que devolveu por fora um PIX que caiu depois de a conta ter sido paga de outro jeito. */
export async function marcarDevolvido(empresaId: string, id: string) {
  const r = await prisma.pagamentoMesa.updateMany({ where: { id, empresaId, status: 'DEVOLVER' }, data: { status: 'DEVOLVIDO' } });
  if (!r.count) throw Conflito('Este pagamento não está esperando devolução.');
  return { ok: true };
}

/**
 * Dentro da transação da venda (a comanda já está travada): a venda só pode cobrar itens que não
 * estão num pagamento do monitor, a não ser que seja a venda DESSE pagamento, com os PIX dele.
 */
export async function conferirPagamentoDaVenda(tx: Prisma.TransactionClient, d: { empresaId: string; comandaId: string; itemIds: string[]; pagamentoMesaId?: string; txids: string[] }) {
  const vivos = await pagamentosVivos(tx, d.empresaId, d.comandaId);
  if (!d.pagamentoMesaId) {
    const preso = vivos.find((p) => p.itemIds.some((id) => d.itemIds.includes(id)));
    if (preso) throw Conflito(preso.status === 'PAGO' ? `A mesa ${preso.mesa} já pagou esta conta com PIX no monitor. Registre a venda em Mesas › Garçom.` : `O cliente da mesa ${preso.mesa} está pagando esta conta com PIX no monitor.`);
    return null;
  }
  const p = vivos.find((x) => x.id === d.pagamentoMesaId);
  if (!p) throw Conflito('Este pagamento do monitor já foi registrado ou não vale mais.');
  if (p.itemIds.length !== d.itemIds.length || p.itemIds.some((id) => !d.itemIds.includes(id))) throw Conflito('Os itens da venda não são os que o cliente pagou no monitor.');
  const pagos = p.partes.filter((x) => x.txidPago).map((x) => x.txidPago!);
  if (!pagos.length || pagos.some((t) => !d.txids.includes(t))) throw Conflito('Faltam na venda PIX que o cliente já pagou no monitor.');
  return p;
}
