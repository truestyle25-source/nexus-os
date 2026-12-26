/**
 * Fase 5 — alimentação.
 *
 * 5.1 Impressão por setor: cada produto de preparo vai para o setor que o faz (por produto ou por
 *     grupo; sem regra = "Cozinha"). Cada lançamento gera um ticket na fila do setor. Quem imprime é
 *     a estação do setor (tablet/PC com a impressora, pelo navegador) ou o agente local
 *     (`tools/agente-impressao`, para impressora de rede ESC/POS na porta 9100): o servidor na nuvem
 *     não alcança a rede da loja. Ticket confirmado não volta; falhou volta para a fila; reimprimir
 *     cria outro ticket igual (com "REIMPRESSÃO").
 * 5.2 Garçom no celular: painel da filial com as mesas, o que está pronto para levar e os pedidos
 *     feitos pelo QR esperando aceite.
 * 5.3 Cardápio por QR Code: página pública só com nome, descrição, foto, preço e opções (nada de
 *     custo ou estoque). Pedido pelo QR (se ligado na mesa) entra como "aguardando": o garçom aceita
 *     e só então vira item da conta, com o preço do servidor na hora.
 */
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { abrirComanda, lancarItem, normalizarOpcoes, validarEscolhas } from './comandas.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

type Db = Prisma.TransactionClient | typeof prisma;

// ------------------------------------------------------------------ setores

export const SetorEntrada = z.object({
  nome: z.string().trim().min(2).max(40),
  filialId: z.string().min(1).nullable().optional(),
  categoriaIds: z.array(z.string().min(1)).max(200).default([]),
  produtoIds: z.array(z.string().min(1)).max(1000).default([]),
  impressao: z.enum(['NAVEGADOR', 'REDE']).default('NAVEGADOR'),
  impressoraEndereco: z.string().trim().regex(/^(\d{1,3}\.){3}\d{1,3}(:\d{2,5})?$/, 'Endereço da impressora no formato 192.168.0.50:9100.').nullable().optional(),
  colunas: z.number().int().min(32).max(64).default(48),
  ativo: z.boolean().default(true),
  ordem: z.number().int().min(0).max(100).default(0),
});

export async function validarSetor(empresaId: string, d: z.infer<typeof SetorEntrada>) {
  if (d.impressao === 'REDE' && !d.impressoraEndereco) throw new ErroDeNegocio('Informe o endereço IP da impressora de rede.', 422);
  if (d.filialId && !(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  if (d.produtoIds.length && (await prisma.produto.count({ where: { empresaId, id: { in: d.produtoIds } } })) !== new Set(d.produtoIds).size) throw NaoEncontrado('Produto do setor não encontrado.');
  if (d.categoriaIds.length && (await prisma.categoria.count({ where: { empresaId, id: { in: d.categoriaIds } } })) !== new Set(d.categoriaIds).size) throw NaoEncontrado('Grupo do setor não encontrado.');
}

/** Setor do produto nesta filial: regra por produto vence a regra por grupo; sem regra = null. */
export async function setorDoProduto(db: Db, empresaId: string, filialId: string, produtoId: string, categoriaId: string | null) {
  const setores = await db.setorProducao.findMany({ where: { empresaId, ativo: true, OR: [{ filialId: null }, { filialId }] }, orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }] });
  return setores.find((s) => s.produtoIds.includes(produtoId)) ?? (categoriaId ? setores.find((s) => s.categoriaIds.includes(categoriaId)) : undefined) ?? null;
}

// ------------------------------------------------------------------ tickets

const ROTULO_TIPO: Record<string, string> = { MESA: 'MESA', COMANDA: 'COMANDA', BALCAO: 'BALCÃO', ENTREGA: 'ENTREGA' };

/** Texto do ticket (largura da bobina em colunas). Sem preço: é para quem prepara. */
export function textoDoTicket(p: { setor: string; local: string; garcom?: string | null; quando: Date; itens: Array<{ quantidade: number; nome: string; escolhas: string[]; observacao?: string | null }>; colunas: number; reimpressao?: boolean }) {
  const c = p.colunas;
  const linha = '-'.repeat(c);
  const centro = (t: string) => { const s = t.slice(0, c); const e = Math.floor((c - s.length) / 2); return ' '.repeat(Math.max(0, e)) + s; };
  const quebrar = (t: string, recuo: string) => { const out: string[] = []; let atual = ''; for (const w of t.split(/\s+/)) { if ((recuo + atual + ' ' + w).trim().length > c) { out.push(recuo + atual.trim()); atual = w; } else atual += ` ${w}`; } if (atual.trim()) out.push(recuo + atual.trim()); return out; };
  const hora = p.quando.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const linhas = [centro(p.setor.toUpperCase()), ...(p.reimpressao ? [centro('*** REIMPRESSÃO ***')] : []), linha, `${p.local}`.slice(0, c), `Hora: ${hora}${p.garcom ? `  Garçom: ${p.garcom}` : ''}`.slice(0, c), linha];
  for (const i of p.itens) {
    linhas.push(...quebrar(`${i.quantidade % 1 === 0 ? i.quantidade : i.quantidade.toFixed(3)} x ${i.nome}`, ''));
    for (const e of i.escolhas) linhas.push(...quebrar(`+ ${e}`, '   '));
    if (i.observacao) linhas.push(...quebrar(`OBS: ${i.observacao}`, '   '));
  }
  linhas.push(linha, '', '', '');
  return linhas.join('\n');
}

/** Bytes ESC/POS do ticket (init, texto em CP860 simplificado para ASCII, corte). */
export function escposDoTexto(texto: string): Buffer {
  const semAcento = texto.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E\n]/g, '?');
  const linhas = semAcento.split('\n');
  const partes: Buffer[] = [Buffer.from([0x1b, 0x40])]; // ESC @
  linhas.forEach((l, k) => {
    if (k === 0) partes.push(Buffer.from([0x1b, 0x45, 1, 0x1d, 0x21, 0x11])); // negrito + dupla altura/largura no título
    partes.push(Buffer.from(`${l}\n`, 'ascii'));
    if (k === 0) partes.push(Buffer.from([0x1b, 0x45, 0, 0x1d, 0x21, 0x00]));
  });
  partes.push(Buffer.from([0x1d, 0x56, 0x42, 0x03])); // GS V B: corte parcial
  return Buffer.concat(partes);
}

/** Chamado depois de lançar um item de preparo: grava o setor no item e o ticket na fila do setor. */
export async function enfileirarItem(empresaId: string, itemId: string) {
  const item = await prisma.comandaItem.findFirst({ where: { id: itemId, empresaId }, include: { comanda: { select: { id: true, filialId: true, tipo: true, identificacao: true } } } });
  if (!item || !item.statusCozinha) return null;
  const prod = await prisma.produto.findFirst({ where: { id: item.produtoId, empresaId }, select: { categoriaId: true } });
  const setor = await setorDoProduto(prisma, empresaId, item.comanda.filialId, item.produtoId, prod?.categoriaId ?? null);
  const garcom = await prisma.usuario.findFirst({ where: { id: item.lancadoPorId, empresaId }, select: { nome: true } });
  if (setor) await prisma.comandaItem.update({ where: { id: item.id }, data: { setorProducaoId: setor.id } });
  const conteudo = textoDoTicket({
    setor: setor?.nome ?? 'Cozinha', local: `${ROTULO_TIPO[item.comanda.tipo] ?? item.comanda.tipo} ${item.comanda.identificacao}`, garcom: garcom?.nome.split(' ')[0] ?? null, quando: item.lancadoEm,
    itens: [{ quantidade: Number(item.quantidade), nome: item.nome, escolhas: ((item.escolhas ?? []) as Array<{ nome: string }>).map((e) => e.nome), observacao: item.observacao }], colunas: setor?.colunas ?? 48,
  });
  return prisma.impressaoCozinha.create({ data: { empresaId, filialId: item.comanda.filialId, setorProducaoId: setor?.id ?? null, comandaId: item.comanda.id, itemIds: [item.id], conteudo } });
}

export async function ticketsPendentes(empresaId: string, filialId: string, setorId?: string | null) {
  const lista = await prisma.impressaoCozinha.findMany({
    where: { empresaId, filialId, status: { in: ['PENDENTE', 'FALHOU'] }, ...(setorId === undefined ? {} : { setorProducaoId: setorId }), tentativas: { lt: 5 } },
    orderBy: { createdAt: 'asc' }, take: 50,
  });
  const setores = await prisma.setorProducao.findMany({ where: { empresaId, id: { in: lista.map((t) => t.setorProducaoId).filter((x): x is string => !!x) } }, select: { id: true, nome: true, impressao: true, impressoraEndereco: true } });
  return lista.map((t) => ({ ...t, setor: setores.find((s) => s.id === t.setorProducaoId) ?? null, escposBase64: escposDoTexto(t.conteudo).toString('base64') }));
}

export async function confirmarTicket(empresaId: string, usuarioId: string, id: string, ok: boolean, motivo?: string | null) {
  const r = await prisma.impressaoCozinha.updateMany({
    where: { id, empresaId, status: { in: ['PENDENTE', 'FALHOU'] } },
    data: ok ? { status: 'IMPRESSO', impressoEm: new Date(), impressoPorId: usuarioId } : { status: 'FALHOU', tentativas: { increment: 1 }, motivo: motivo?.slice(0, 200) ?? 'Falha na impressora' },
  });
  if (r.count !== 1) throw Conflito('Este pedido já foi impresso.');
  return { ok: true };
}

export async function reimprimir(empresaId: string, id: string) {
  const t = await prisma.impressaoCozinha.findFirst({ where: { id, empresaId } });
  if (!t) throw NaoEncontrado('Impressão não encontrada.');
  const linhas = t.conteudo.split('\n');
  if (!linhas[1]?.includes('REIMPRESSÃO')) linhas.splice(1, 0, '*** REIMPRESSÃO ***');
  return prisma.impressaoCozinha.create({ data: { empresaId, filialId: t.filialId, setorProducaoId: t.setorProducaoId, comandaId: t.comandaId, itemIds: t.itemIds, conteudo: linhas.join('\n') } });
}

// ------------------------------------------------------------------ garçom

/** Itens do pedido do QR (JSON). Registro fora do formato (não lista) não derruba o painel do garçom. */
export function itensDoPedidoQr(itens: unknown): any[] {
  return Array.isArray(itens) ? itens : [];
}

export async function painelDoGarcom(empresaId: string, filialId: string, agora = new Date()) {
  const comandas = await prisma.comanda.findMany({ where: { empresaId, filialId, status: { in: ['ABERTA', 'FECHANDO'] } }, include: { itens: { where: { canceladoEm: null } } }, orderBy: { abertaEm: 'asc' } });
  const pedidosQr = await prisma.pedidoQr.findMany({ where: { empresaId, filialId, status: 'AGUARDANDO' }, orderBy: { createdAt: 'asc' } });
  // Nome dos pratos para o garçom conferir o pedido (o JSON do pedido guarda só o produtoId).
  const idsQr = [...new Set(pedidosQr.flatMap((p) => itensDoPedidoQr(p.itens).map((i) => String(i?.produtoId ?? ''))).filter(Boolean))];
  const nomes = new Map(idsQr.length ? (await prisma.produto.findMany({ where: { empresaId, id: { in: idsQr } }, select: { id: true, nome: true } })).map((x) => [x.id, x.nome]) : []);
  return {
    mesas: comandas.map((c) => ({
      id: c.id, tipo: c.tipo, identificacao: c.identificacao, status: c.status, pessoas: c.pessoas,
      minutosAberta: Math.round((agora.getTime() - c.abertaEm.getTime()) / 60_000),
      total: Math.round(c.itens.filter((i) => !i.vendaId).reduce((t, i) => t + Number(i.quantidade) * Number(i.precoUnit), 0) * 100) / 100,
      prontosParaLevar: c.itens.filter((i) => i.statusCozinha === 'PRONTO').map((i) => ({ id: i.id, nome: i.nome, quantidade: Number(i.quantidade), prontoEm: i.prontoEm })),
      emPreparo: c.itens.filter((i) => i.statusCozinha === 'PENDENTE' || i.statusCozinha === 'PREPARANDO').length,
    })),
    pedidosQr: pedidosQr.map((p) => ({ id: p.id, mesa: p.mesa, itens: itensDoPedidoQr(p.itens).map((i) => ({ ...i, nome: nomes.get(String(i?.produtoId ?? '')) ?? 'Item' })), observacao: p.observacao, minutos: Math.round((agora.getTime() - p.createdAt.getTime()) / 60_000) })),
  };
}

// ------------------------------------------------------------------ cardápio por QR

export async function criarQr(empresaId: string, d: { filialId: string; mesa?: string | null; permitePedido?: boolean; categoriaIds?: string[] }) {
  if (!(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  if (d.permitePedido && !d.mesa) throw new ErroDeNegocio('Pedido pelo QR precisa de uma mesa ligada ao código.', 422);
  const mesa = d.mesa?.trim().slice(0, 30) || null;
  const existente = await prisma.cardapioQr.findFirst({ where: { empresaId, filialId: d.filialId, mesa } });
  const dados = { permitePedido: Boolean(d.permitePedido), categoriaIds: d.categoriaIds ?? [], ativo: true };
  // Mesa nova nasce com a cor e o PIX do monitor já escolhidos para a loja.
  const vizinho = existente ? null : await prisma.cardapioQr.findFirst({ where: { empresaId, filialId: d.filialId }, orderBy: { updatedAt: 'desc' }, select: { monitorTema: true, monitorPix: true } });
  return existente
    ? prisma.cardapioQr.update({ where: { id: existente.id }, data: dados })
    : prisma.cardapioQr.create({ data: { empresaId, filialId: d.filialId, mesa, token: randomBytes(18).toString('base64url'), ...(vizinho ?? {}), ...dados } });
}

/** Token → QR ativo (rota pública: a consulta é feita em escopo de sistema pelo chamador). */
export async function qrPeloToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) throw NaoEncontrado('Cardápio não encontrado.');
  const qr = await prisma.cardapioQr.findUnique({ where: { token } });
  if (!qr || !qr.ativo) throw NaoEncontrado('Cardápio não encontrado.');
  return qr;
}

/** Cardápio público: só o que o cliente precisa ver (sem custo, sem estoque, sem ids internos de outros cadastros). */
export async function cardapioPublico(qr: { empresaId: string; filialId: string; mesa: string | null; permitePedido: boolean; categoriaIds: string[] }) {
  const [empresa, filial, produtos] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: qr.empresaId }, select: { nome: true } }),
    prisma.filial.findUnique({ where: { id: qr.filialId }, select: { nome: true } }),
    prisma.produto.findMany({
      where: { empresaId: qr.empresaId, status: 'ATIVO', ...(qr.categoriaIds.length ? { categoriaId: { in: qr.categoriaIds } } : { enviaCozinha: true }), OR: [{ sku: null }, { NOT: { sku: { startsWith: 'NXC-' } } }] },
      select: { id: true, nome: true, descricao: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, imagem: true, opcoesPreparo: true, categoria: { select: { nome: true } }, filiaisConfig: { where: { filialId: qr.filialId }, select: { precoVenda: true, ativo: true, disponivelVenda: true } } },
      orderBy: [{ categoriaId: 'asc' }, { nome: 'asc' }], take: 500,
    }),
  ]);
  const agora = new Date();
  const itens = produtos.filter((p) => { const f = p.filiaisConfig[0]; return !f || (f.ativo && f.disponivelVenda); }).map((p) => {
    const base = Number(p.filiaisConfig[0]?.precoVenda ?? p.precoVenda);
    const promo = p.precoPromocional != null && (!p.promocaoInicio || p.promocaoInicio <= agora) && (!p.promocaoFim || p.promocaoFim >= agora) ? Number(p.precoPromocional) : null;
    return { id: p.id, nome: p.nome, descricao: p.descricao, grupo: p.categoria?.nome ?? 'Outros', preco: promo ?? base, precoDe: promo != null ? base : null, foto: p.imagem && /^https:\/\//.test(p.imagem) ? p.imagem : null, opcoes: normalizarOpcoes(p.opcoesPreparo).map((g) => ({ grupo: g.grupo, obrigatorio: g.obrigatorio, maximo: g.maximo, opcoes: g.opcoes.map((o) => ({ nome: o.nome })) })) };
  });
  return { loja: empresa?.nome ?? '', filial: filial?.nome ?? '', mesa: qr.mesa, permitePedido: qr.permitePedido && !!qr.mesa, itens };
}

export const PedidoQrEntrada = z.object({
  itens: z.array(z.object({ produtoId: z.string().min(1).max(40), quantidade: z.number().int().min(1).max(20), escolhas: z.array(z.object({ grupo: z.string().max(60), nome: z.string().max(60) })).max(20).default([]), observacao: z.string().trim().max(140).optional().nullable() })).min(1).max(30),
  observacao: z.string().trim().max(200).optional().nullable(),
});

export async function registrarPedidoQr(qr: { id: string; empresaId: string; filialId: string; mesa: string | null; permitePedido: boolean; categoriaIds: string[] }, d: z.infer<typeof PedidoQrEntrada>) {
  if (!qr.permitePedido || !qr.mesa) throw new ErroDeNegocio('Esta mesa não recebe pedidos pelo celular. Chame o garçom.', 403);
  const ids = [...new Set(d.itens.map((i) => i.produtoId))];
  const ok = await prisma.produto.count({ where: { empresaId: qr.empresaId, id: { in: ids }, status: 'ATIVO', ...(qr.categoriaIds.length ? { categoriaId: { in: qr.categoriaIds } } : { enviaCozinha: true }) } });
  if (ok !== ids.length) throw new ErroDeNegocio('Algum item não está no cardápio.', 422);
  // Opções obrigatórias (ex.: ponto da carne) conferidas já no celular: o pedido não chega ao
  // garçom incompleto. Os preços dos adicionais são recalculados ao lançar na mesa.
  const prods = await prisma.produto.findMany({ where: { empresaId: qr.empresaId, id: { in: ids } }, select: { id: true, nome: true, opcoesPreparo: true } });
  for (const i of d.itens) {
    const prod = prods.find((x) => x.id === i.produtoId)!;
    const grupos = normalizarOpcoes(prod.opcoesPreparo);
    const precos = new Map(grupos.flatMap((g) => g.opcoes.map((o) => o.produtoId)).filter((x): x is string => Boolean(x)).map((id) => [id, 0]));
    try { validarEscolhas(grupos, i.escolhas ?? [], precos); } catch (e) { throw new ErroDeNegocio(`${prod.nome}: ${e instanceof Error ? e.message : 'opção inválida'}`, 422); }
  }
  const abertos = await prisma.pedidoQr.count({ where: { cardapioQrId: qr.id, status: 'AGUARDANDO' } });
  if (abertos >= 5) throw new ErroDeNegocio('Já há pedidos desta mesa esperando o garçom. Aguarde um instante.', 429);
  const p = await prisma.pedidoQr.create({ data: { empresaId: qr.empresaId, filialId: qr.filialId, cardapioQrId: qr.id, mesa: qr.mesa, itens: d.itens as unknown as Prisma.InputJsonValue, observacao: d.observacao ?? null } });
  return { id: p.id, status: p.status, mensagem: 'Pedido enviado. O garçom vai confirmar em instantes.' };
}

export async function situacaoPedidoQr(qrId: string, pedidoId: string) {
  const p = await prisma.pedidoQr.findFirst({ where: { id: pedidoId, cardapioQrId: qrId }, select: { id: true, empresaId: true, status: true, motivo: true, createdAt: true, itens: true } });
  if (!p) throw NaoEncontrado('Pedido não encontrado.');
  const pedidos = itensDoPedidoQr(p.itens);
  const lancados = p.status === 'ACEITO' ? pedidos.map((i) => i?.itemId).filter((x): x is string => typeof x === 'string') : [];
  const [produtos, naConta] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId: p.empresaId, id: { in: [...new Set(pedidos.map((i) => String(i?.produtoId ?? '')))] } }, select: { id: true, nome: true } }),
    lancados.length ? prisma.comandaItem.findMany({ where: { empresaId: p.empresaId, id: { in: lancados } }, select: { id: true, quantidade: true, precoUnit: true, statusCozinha: true, canceladoEm: true, vendaId: true } }) : [],
  ]);
  // Só o que este pedido lançou: quem lê o QR não vê o resto da conta da mesa.
  return {
    id: p.id, status: p.status, motivo: p.status === 'RECUSADO' ? p.motivo : null, createdAt: p.createdAt,
    itens: pedidos.map((i) => {
      const item = naConta.find((x) => x.id === i?.itemId);
      return {
        nome: produtos.find((x) => x.id === i?.produtoId)?.nome ?? 'Item', quantidade: item ? Number(item.quantidade) : Number(i?.quantidade ?? 1),
        escolhas: (Array.isArray(i?.escolhas) ? i.escolhas : []).map((e: { nome?: string }) => String(e?.nome ?? '')),
        total: item ? Math.round(Number(item.quantidade) * Number(item.precoUnit) * 100) / 100 : null,
        cozinha: item?.statusCozinha ?? null, cancelado: Boolean(item?.canceladoEm), pago: Boolean(item?.vendaId),
      };
    }),
  };
}

/** O garçom aceita: abre a mesa se preciso e lança cada item (preço e opções conferidos agora). */
export async function aceitarPedidoQr(empresaId: string, usuarioId: string, id: string) {
  const trava = await prisma.pedidoQr.updateMany({ where: { id, empresaId, status: 'AGUARDANDO' }, data: { status: 'ACEITO', decididoPorId: usuarioId, decididoEm: new Date() } });
  if (trava.count !== 1) throw Conflito('Este pedido já foi aceito ou recusado.');
  const p = await prisma.pedidoQr.findUniqueOrThrow({ where: { id } });
  const lancados: Array<{ id: string }> = [];
  try {
    let comanda = await prisma.comanda.findFirst({ where: { empresaId, filialId: p.filialId, tipo: 'MESA', identificacao: p.mesa, status: { in: ['ABERTA', 'FECHANDO'] } } });
    if (comanda && comanda.status !== 'ABERTA') throw Conflito(`A mesa ${p.mesa} está fechando a conta. Reabra para lançar.`);
    if (!comanda) comanda = await abrirComanda({ empresaId, usuarioId, filialId: p.filialId, tipo: 'MESA', identificacao: p.mesa });
    for (const i of p.itens as Array<{ produtoId: string; quantidade: number; escolhas: Array<{ grupo: string; nome: string }>; observacao?: string | null }>) {
      const item = await lancarItem({ empresaId, usuarioId, comandaId: comanda.id, produtoId: i.produtoId, quantidade: i.quantidade, escolhas: i.escolhas ?? [], observacao: [i.observacao, p.observacao].filter(Boolean).join(' · ') || null });
      lancados.push(item);
      await enfileirarItem(empresaId, item.id);
    }
    // O item lançado fica anotado no pedido: é por ele que o celular do cliente acompanha o preparo.
    await prisma.pedidoQr.update({ where: { id }, data: { comandaId: comanda.id, itens: itensDoPedidoQr(p.itens).map((i, k) => ({ ...i, itemId: lancados[k].id })) as Prisma.InputJsonValue } });
    return { comandaId: comanda.id, itens: lancados.length };
  } catch (e) {
    // Nada fica na conta pela metade: tira o que este aceite chegou a lançar (e os tickets dele)
    // e o pedido volta a esperar (o garçom vê o motivo). Aceitar de novo não duplica itens.
    if (lancados.length) {
      const idsLancados = lancados.map((x) => x.id);
      await prisma.impressaoCozinha.deleteMany({ where: { empresaId, itemIds: { hasSome: idsLancados } } }).catch(falhaIgnorada('comandas/alimentacao.service'));
      await prisma.comandaItem.deleteMany({ where: { empresaId, id: { in: idsLancados }, vendaId: null } });
    }
    await prisma.pedidoQr.update({ where: { id }, data: { status: 'AGUARDANDO', decididoPorId: null, decididoEm: null, motivo: e instanceof Error ? e.message.slice(0, 200) : 'Erro ao lançar' } });
    throw e;
  }
}

export async function recusarPedidoQr(empresaId: string, usuarioId: string, id: string, motivo: string) {
  const r = await prisma.pedidoQr.updateMany({ where: { id, empresaId, status: 'AGUARDANDO' }, data: { status: 'RECUSADO', decididoPorId: usuarioId, decididoEm: new Date(), motivo: motivo.slice(0, 200) } });
  if (r.count !== 1) throw Conflito('Este pedido já foi aceito ou recusado.');
  return { ok: true };
}
