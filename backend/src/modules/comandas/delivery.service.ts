/**
 * Fase 7 (Alimentação) — delivery próprio.
 *
 * Um pedido de entrega é uma comanda tipo ENTREGA (itens, cozinha, impressão por setor e caixa
 * são os mesmos das mesas) + um PedidoDelivery com cliente, endereço, taxa, entregador, status e
 * um link público de acompanhamento (sem endereço nem telefone).
 *
 * Status: RECEBIDO → CONFIRMADO → PREPARANDO → PRONTO → SAIU (só entrega) → ENTREGUE; ou CANCELADO.
 * Pedidos do iFood avisam o iFood a cada mudança (ver ifood.service.ts); se o iFood recusar,
 * o status no NEXUS não muda (os dois lados ficam iguais).
 */
import { randomBytes } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { abrirComanda, lancarItem } from './comandas.service.js';
import { enfileirarItem } from './alimentacao.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const STATUS_DELIVERY = ['RECEBIDO', 'CONFIRMADO', 'PREPARANDO', 'PRONTO', 'SAIU', 'ENTREGUE', 'CANCELADO'] as const;
export type StatusDelivery = (typeof STATUS_DELIVERY)[number];

const PROXIMOS: Record<string, string[]> = {
  RECEBIDO: ['CONFIRMADO', 'PREPARANDO', 'CANCELADO'],
  CONFIRMADO: ['PREPARANDO', 'CANCELADO'],
  PREPARANDO: ['PRONTO', 'CANCELADO'],
  PRONTO: ['SAIU', 'ENTREGUE', 'CANCELADO'],
  SAIU: ['ENTREGUE'],
  ENTREGUE: [],
  CANCELADO: [],
};

/** Pode ir de `de` para `para`? Retirada não passa por SAIU. */
export function transicaoValida(de: string, para: string, modalidade: string): boolean {
  if (para === 'SAIU' && modalidade !== 'ENTREGA') return false;
  if (de === 'PRONTO' && para === 'ENTREGUE' && modalidade === 'ENTREGA') return false;
  return (PROXIMOS[de] ?? []).includes(para);
}

const normBairro = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Taxa: a digitada; senão a do bairro (cadastro de bairros do Clube); senão a padrão (parâmetro de cada pedido). */
export async function taxaDoBairro(empresaId: string, bairro: string | null | undefined): Promise<number | null> {
  if (!bairro) return null;
  const t = await prisma.clubeTaxaEntrega.findFirst({ where: { empresaId, bairroNorm: normBairro(bairro) }, select: { taxa: true } });
  return t ? Number(t.taxa) : null;
}

export interface ItemPedido { produtoId: string; quantidade: number; escolhas?: Array<{ grupo: string; nome: string }>; observacao?: string | null }
export interface NovoPedido {
  empresaId: string; usuarioId: string; filialId: string; origem: 'BALCAO' | 'TELEFONE' | 'WHATSAPP' | 'SITE' | 'IFOOD';
  modalidade: 'ENTREGA' | 'RETIRADA'; clienteId?: string | null; clienteNome: string; telefone?: string | null;
  endereco?: { logradouro?: string; numero?: string; complemento?: string; bairro?: string; cidade?: string; referencia?: string } | null;
  taxaEntrega?: number | null; pagamentoPrevisto?: string | null; trocoPara?: number | null; previsaoMin?: number | null;
  itens: ItemPedido[];
  externo?: { id: string; numero?: string | null; prePago: boolean; valorPrePago: number };
}

async function proximoNumero(empresaId: string) {
  const ult = await prisma.pedidoDelivery.findFirst({ where: { empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } });
  return (ult?.numero ?? 0) + 1;
}

export async function criarPedido(p: NovoPedido) {
  if (!p.itens.length) throw new ErroDeNegocio('O pedido precisa de ao menos um item.', 422);
  if (p.modalidade === 'ENTREGA' && !p.endereco?.logradouro) throw new ErroDeNegocio('Informe o endereço da entrega.', 422);
  if (p.clienteId && !(await prisma.cliente.count({ where: { id: p.clienteId, empresaId: p.empresaId } }))) throw NaoEncontrado('Cliente não encontrado.');
  if (p.externo && await prisma.pedidoDelivery.findFirst({ where: { empresaId: p.empresaId, origem: p.origem, externoId: p.externo.id }, select: { id: true } })) {
    throw Conflito('Este pedido já foi importado.');
  }
  const bairro = p.endereco?.bairro?.trim() || null;
  let taxa = p.modalidade === 'ENTREGA' ? (p.taxaEntrega ?? (await taxaDoBairro(p.empresaId, bairro))) : 0;
  if (taxa == null) throw new ErroDeNegocio(`Sem taxa cadastrada para o bairro ${bairro ?? '(vazio)'}: digite a taxa desta entrega.`, 422);
  taxa = arred2(taxa);

  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const numero = await proximoNumero(p.empresaId);
    const comanda = await abrirComanda({ empresaId: p.empresaId, usuarioId: p.usuarioId, filialId: p.filialId, tipo: 'ENTREGA', identificacao: `D${numero}`, clienteNome: p.clienteNome, taxaServicoPct: 0 }).catch((e) => {
      if (e?.status === 409 || /já está aberta/.test(String(e?.message))) return null;
      throw e;
    });
    if (!comanda) continue;
    let pedido;
    try {
      pedido = await prisma.pedidoDelivery.create({
        data: {
          empresaId: p.empresaId, filialId: p.filialId, numero, comandaId: comanda.id, origem: p.origem, modalidade: p.modalidade,
          externoId: p.externo?.id ?? null, externoNumero: p.externo?.numero ?? null, clienteId: p.clienteId ?? null,
          clienteNome: p.clienteNome.trim().slice(0, 80), telefone: p.telefone?.replace(/\D/g, '').slice(0, 15) || null,
          endereco: (p.endereco ?? undefined) as any, bairro, taxaEntrega: taxa, pagamentoPrevisto: p.pagamentoPrevisto ?? null,
          trocoPara: p.trocoPara ?? null, prePago: p.externo?.prePago ?? false, valorPrePago: p.externo?.valorPrePago ?? 0,
          previsaoEm: p.previsaoMin ? new Date(Date.now() + p.previsaoMin * 60_000) : null,
          tokenAcompanhamento: randomBytes(18).toString('base64url'),
          historico: [{ status: 'RECEBIDO', em: new Date().toISOString(), por: p.usuarioId }] as any,
        },
      });
    } catch (e: any) {
      await prisma.comanda.update({ where: { id: comanda.id }, data: { status: 'CANCELADA', observacao: 'Número de pedido repetido; refeito' } });
      if (e?.code === 'P2002') continue;
      throw e;
    }
    try {
      for (const it of p.itens) {
        const item = await lancarItem({ empresaId: p.empresaId, usuarioId: p.usuarioId, comandaId: comanda.id, produtoId: it.produtoId, quantidade: it.quantidade, escolhas: it.escolhas ?? [], observacao: it.observacao ?? null });
        await enfileirarItem(p.empresaId, item.id).catch(falhaIgnorada('comandas/delivery.service'));
      }
    } catch (e) {
      // Item inválido: desfaz o pedido inteiro (nada fica pela metade na cozinha).
      await prisma.comandaItem.deleteMany({ where: { empresaId: p.empresaId, comandaId: comanda.id } });
      await prisma.pedidoDelivery.delete({ where: { id: pedido.id } });
      await prisma.comanda.update({ where: { id: comanda.id }, data: { status: 'CANCELADA', observacao: 'Pedido de entrega não criado (item inválido)' } });
      throw e;
    }
    await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'PedidoDelivery', entidadeId: pedido.id, valorNovo: { numero, origem: p.origem, modalidade: p.modalidade, taxa, itens: p.itens.length }, origem: p.origem === 'IFOOD' ? 'INTEGRACAO' : 'MANUAL' });
    return pedido;
  }
  throw new ErroDeNegocio('Não consegui numerar o pedido. Tente de novo.', 503);
}

export type AvisoCanal = (pedido: { id: string; empresaId: string; origem: string; externoId: string | null }, para: string, extra: { motivo?: string; codigoCancelamento?: string }) => Promise<void>;

export async function mudarStatus(p: { empresaId: string; usuarioId: string; id: string; status: string; entregadorId?: string | null; motivo?: string; codigoCancelamento?: string; avisarCanal?: AvisoCanal; doCanal?: boolean }) {
  const ped = await prisma.pedidoDelivery.findFirst({ where: { id: p.id, empresaId: p.empresaId } });
  if (!ped) throw NaoEncontrado('Pedido não encontrado.');
  if (ped.status === p.status) return ped;
  if (!transicaoValida(ped.status, p.status, ped.modalidade)) throw Conflito(`O pedido não pode ir de ${ped.status} para ${p.status}.`);
  let entregadorId = ped.entregadorId;
  if (p.status === 'SAIU') {
    entregadorId = p.entregadorId ?? ped.entregadorId;
    if (!entregadorId) throw new ErroDeNegocio('Escolha o entregador.', 422);
    const e = await prisma.entregador.findFirst({ where: { id: entregadorId, empresaId: p.empresaId, ativo: true }, select: { id: true } });
    if (!e) throw NaoEncontrado('Entregador não encontrado.');
  }
  if (p.status === 'CANCELADO') {
    if (!p.motivo || p.motivo.trim().length < 3) throw new ErroDeNegocio('Informe o motivo do cancelamento.', 422);
    const pagos = await prisma.comandaItem.count({ where: { empresaId: p.empresaId, comandaId: ped.comandaId, vendaId: { not: null } } });
    if (pagos) throw Conflito('Este pedido já foi recebido no caixa. Para desfazer, cancele a venda.');
  }
  // Pedido de canal (iFood): avisa o canal ANTES; se recusar, nada muda aqui.
  if (ped.origem !== 'BALCAO' && ped.origem !== 'TELEFONE' && ped.origem !== 'WHATSAPP' && ped.origem !== 'SITE' && !p.doCanal && p.avisarCanal) {
    await p.avisarCanal(ped, p.status, { motivo: p.motivo, codigoCancelamento: p.codigoCancelamento });
  }
  const agora = new Date();
  const historico = [...((ped.historico as any[]) ?? []), { status: p.status, em: agora.toISOString(), por: p.doCanal ? 'canal' : p.usuarioId, ...(p.motivo ? { motivo: p.motivo.slice(0, 140) } : {}) }];
  const r = await prisma.$transaction(async (tx) => {
    const atual = await tx.pedidoDelivery.updateMany({ where: { id: ped.id, empresaId: p.empresaId, status: ped.status }, data: {
      status: p.status, entregadorId, historico: historico as any,
      ...(p.status === 'SAIU' ? { saiuEm: agora } : {}), ...(p.status === 'ENTREGUE' ? { entregueEm: agora } : {}),
      ...(p.status === 'CANCELADO' ? { canceladoMotivo: p.motivo!.slice(0, 140) } : {}),
    } });
    if (!atual.count) throw Conflito('O pedido mudou enquanto você alterava. Atualize a tela.');
    if (p.status === 'CANCELADO') await tx.comanda.updateMany({ where: { id: ped.comandaId, empresaId: p.empresaId, status: { in: ['ABERTA', 'FECHANDO'] } }, data: { status: 'CANCELADA', fechadaEm: agora, observacao: `Entrega cancelada: ${p.motivo}`.slice(0, 200) } });
    return tx.pedidoDelivery.findUniqueOrThrow({ where: { id: ped.id } });
  });
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'EDITAR', entidade: 'PedidoDelivery', entidadeId: ped.id, valorAnterior: { status: ped.status }, valorNovo: { status: p.status, entregadorId }, origem: p.doCanal ? 'INTEGRACAO' : 'MANUAL', contexto: p.motivo });
  return r;
}

export async function listarPedidos(empresaId: string, f: { filialId?: string; status?: string[]; de?: Date }) {
  const ps = await prisma.pedidoDelivery.findMany({
    where: { empresaId, ...(f.filialId ? { filialId: f.filialId } : {}), ...(f.status?.length ? { status: { in: f.status } } : {}), ...(f.de ? { createdAt: { gte: f.de } } : {}) },
    orderBy: { createdAt: 'desc' }, take: 300,
  });
  const comandas = await prisma.comanda.findMany({ where: { empresaId, id: { in: ps.map((x) => x.comandaId) } }, include: { itens: { where: { canceladoEm: null } } } });
  const porId = new Map(comandas.map((c) => [c.id, c]));
  const entregadores = new Map((await prisma.entregador.findMany({ where: { empresaId, id: { in: ps.map((x) => x.entregadorId).filter((x): x is string => Boolean(x)) } }, select: { id: true, nome: true } })).map((e) => [e.id, e.nome]));
  return ps.map((x) => {
    const c = porId.get(x.comandaId);
    const itens = (c?.itens ?? []).filter((i) => !i.acrescimo);
    const subtotal = arred2(itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.precoUnit), 0));
    return {
      id: x.id, numero: x.numero, origem: x.origem, externoNumero: x.externoNumero, modalidade: x.modalidade, status: x.status, clienteNome: x.clienteNome,
      telefone: x.telefone, endereco: x.endereco, bairro: x.bairro, taxaEntrega: Number(x.taxaEntrega), subtotal, total: arred2(subtotal + Number(x.taxaEntrega)),
      prePago: x.prePago, pagamentoPrevisto: x.pagamentoPrevisto, trocoPara: x.trocoPara == null ? null : Number(x.trocoPara), entregador: x.entregadorId ? entregadores.get(x.entregadorId) ?? null : null,
      tokenAcompanhamento: x.tokenAcompanhamento, comandaId: x.comandaId, contaPaga: c?.status === 'PAGA', previsaoEm: x.previsaoEm, createdAt: x.createdAt, saiuEm: x.saiuEm, entregueEm: x.entregueEm,
      itens: itens.map((i) => ({ nome: i.nome, quantidade: Number(i.quantidade), observacao: i.observacao, cozinha: i.statusCozinha })),
    };
  });
}

/** Página pública de acompanhamento: só número, loja, status, previsão e histórico. */
export async function acompanhamento(token: string) {
  const p = await prisma.pedidoDelivery.findFirst({ where: { tokenAcompanhamento: token }, select: { empresaId: true, filialId: true, numero: true, status: true, modalidade: true, previsaoEm: true, historico: true, createdAt: true } });
  if (!p) throw NaoEncontrado('Pedido não encontrado.');
  const filial = await prisma.filial.findFirst({ where: { id: p.filialId, empresaId: p.empresaId }, select: { nome: true } });
  return {
    numero: p.numero, loja: filial?.nome ?? '', status: p.status, modalidade: p.modalidade, previsaoEm: p.previsaoEm, pedidoEm: p.createdAt,
    etapas: ((p.historico as any[]) ?? []).map((h) => ({ status: h.status, em: h.em })),
  };
}

// ---------------- Entregadores ----------------

export async function salvarEntregador(empresaId: string, usuarioId: string, d: { nome: string; telefone?: string | null; veiculo?: string | null; filialId?: string | null; ativo?: boolean }, id?: string) {
  if (d.filialId && !(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  const dados = { nome: d.nome.trim().slice(0, 80), telefone: d.telefone?.replace(/\D/g, '').slice(0, 15) || null, veiculo: d.veiculo?.slice(0, 40) || null, filialId: d.filialId ?? null, ativo: d.ativo ?? true };
  let r;
  if (id) {
    if (!(await prisma.entregador.count({ where: { id, empresaId } }))) throw NaoEncontrado('Entregador não encontrado.');
    r = await prisma.entregador.update({ where: { id }, data: dados });
  } else r = await prisma.entregador.create({ data: { empresaId, ...dados } });
  await registrarAuditoria({ usuarioId, empresaId, acao: id ? 'EDITAR' : 'CRIAR', entidade: 'Entregador', entidadeId: r.id, valorNovo: { nome: dados.nome, ativo: dados.ativo }, origem: 'MANUAL' });
  return r;
}

export const listarEntregadores = (empresaId: string) => prisma.entregador.findMany({ where: { empresaId }, orderBy: [{ ativo: 'desc' }, { nome: 'asc' }] });

/** Acerto do entregador: entregas e taxas do período (para pagar por entrega). */
export async function acertoEntregadores(empresaId: string, de: Date, ate: Date, filialId?: string | null) {
  const ps = await prisma.pedidoDelivery.findMany({ where: { empresaId, status: 'ENTREGUE', entregueEm: { gte: de, lt: ate }, entregadorId: { not: null }, ...(filialId ? { filialId } : {}) }, select: { entregadorId: true, taxaEntrega: true, saiuEm: true, entregueEm: true } });
  const nomes = new Map((await prisma.entregador.findMany({ where: { empresaId }, select: { id: true, nome: true } })).map((e) => [e.id, e.nome]));
  const por = new Map<string, { entregas: number; taxas: number; minutos: number }>();
  for (const p of ps) {
    const a = por.get(p.entregadorId!) ?? { entregas: 0, taxas: 0, minutos: 0 };
    a.entregas++; a.taxas = arred2(a.taxas + Number(p.taxaEntrega));
    if (p.saiuEm && p.entregueEm) a.minutos += (p.entregueEm.getTime() - p.saiuEm.getTime()) / 60_000;
    por.set(p.entregadorId!, a);
  }
  return [...por.entries()].map(([id, a]) => ({ entregadorId: id, nome: nomes.get(id) ?? '—', entregas: a.entregas, taxas: a.taxas, tempoMedioMin: a.entregas ? Math.round(a.minutos / a.entregas) : null })).sort((x, y) => y.entregas - x.entregas);
}
