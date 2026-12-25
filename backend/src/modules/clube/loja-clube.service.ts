/**
 * Fase 4 · plano 4 — loja do NEXUS CLUB: catálogo e pedidos pelo app.
 *
 * Regras combinadas com a loja (01/12/2026):
 *  - preço: o do dia do pedido (fica gravado em cada item; o caixa cobra exatamente esse valor);
 *  - retirada na loja ou entrega feita pela própria loja, com taxa por bairro (ou taxa padrão) ou por
 *    distância pela rua (valor fixo + R$ por km, até um raio máximo; ver taxa-entrega.ts);
 *  - pagamento: PIX pelo app ANTES de sair (a entrega/separação só começa depois de pago), ou
 *    dinheiro na entrega / no balcão;
 *  - o pedido segura o estoque (reserva) enquanto está aberto; o estoque só baixa na venda,
 *    registrada no caixa (POST /vendas com pedidoClubeId).
 *
 * O preço é calculado aqui no servidor com a MESMA regra do PDV (plano 5a e 5b); o app nunca manda preço.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, FuncionalidadeNaoConfigurada, NaoEncontrado } from '../../lib/erros.js';
import { produtoEhTipoKit } from '../produtos/kit.service.js';
import { travarEstoquesEmOrdem } from '../estoque/estoque.service.js';
import { gerarPixPdv, pixDisponivel } from '../payments/pix-dinamico.js';
import { calcularTaxaEntrega, configTaxaDe } from './taxa-entrega.js';
import { carregarPromocoesClube, dividirLinhaPeloClube, valorBeneficioClube, distribuirBeneficio } from './preco-clube-pdv.js';
import { falhaIgnorada } from '../../lib/logger.js';

type Tx = Prisma.TransactionClient;
const arred2 = (v: number) => Math.round(v * 100) / 100;
const arred3 = (v: number) => Math.round(v * 1000) / 1000;

/** Pedido ainda em andamento: segura o estoque. */
export const STATUS_ABERTOS = ['RECEBIDO', 'AGUARDANDO_PAGAMENTO', 'SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA'] as const;
/** Pedido que o caixa pode transformar em venda. */
export const STATUS_PARA_VENDA = ['RECEBIDO', 'SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA'] as const;
/** Produto de serviço usado para cobrar a taxa de entrega na venda (criado na primeira vez). */
export const SKU_TAXA_ENTREGA = 'NXC-TAXA-ENTREGA';
const VALIDADE_PIX_MIN = 60;

export function normalizarBairro(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

// ───────────────────────── preço ─────────────────────────

export interface LinhaPrecificada {
  produtoId: string; nome: string; unidade: string; quantidade: number;
  preco: number; desconto: number; total: number; promocaoId: string | null;
}

/**
 * Preço de cada item para este cliente nesta filial, agora. Mesma ordem do POST /vendas:
 * promoção do produto na janela > preço da filial > preço do produto; preço do Clube (5a) até o
 * limite por compra; desconto geral do membro (5b) nas linhas elegíveis.
 */
export async function precificar(tx: Tx, p: { empresaId: string; filialId: string; clienteId: string; itens: Array<{ produtoId: string; quantidade: number }>; agora: Date }) {
  const porProduto = new Map<string, number>();
  for (const i of p.itens) porProduto.set(i.produtoId, arred3((porProduto.get(i.produtoId) ?? 0) + i.quantidade));
  const ids = [...porProduto.keys()];
  const [produtos, configs, clube] = await Promise.all([
    tx.produto.findMany({
      where: { id: { in: ids }, empresaId: p.empresaId, status: 'ATIVO', mostrarNoClube: true },
      select: { id: true, nome: true, unidade: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, vendaFracionada: true, clubeSomaPromocao: true },
    }),
    tx.produtoFilial.findMany({ where: { produtoId: { in: ids }, filialId: p.filialId } }),
    carregarPromocoesClube(tx, { empresaId: p.empresaId, filialId: p.filialId, clienteId: p.clienteId, produtoIds: ids, agora: p.agora }),
  ]);
  const produtoPorId = new Map(produtos.map((x) => [x.id, x]));
  const configPorId = new Map(configs.map((c) => [c.produtoId, c]));
  const usado = new Map<string, number>();
  const linhas: Array<LinhaPrecificada & { elegivel: boolean }> = [];
  for (const [produtoId, quantidade] of porProduto) {
    const produto = produtoPorId.get(produtoId);
    if (!produto) throw new ErroDeNegocio('Um dos produtos não está mais na loja do clube. Atualize o carrinho.', 422);
    const cfg = configPorId.get(produtoId);
    if (cfg && (!cfg.ativo || !cfg.disponivelVenda)) throw new ErroDeNegocio(`${produto.nome} não está disponível nesta loja.`, 422);
    if (!(quantidade > 0)) throw new ErroDeNegocio('Quantidade inválida.', 422);
    if (!Number.isInteger(quantidade) && !produto.vendaFracionada) throw new ErroDeNegocio(`${produto.nome} só pode ser pedido em quantidade inteira.`, 422);
    const janela = produto.precoPromocional != null
      && (!produto.promocaoInicio || produto.promocaoInicio <= p.agora)
      && (!produto.promocaoFim || produto.promocaoFim >= p.agora);
    const precoBase = cfg?.precoVenda != null ? cfg.precoVenda : produto.precoVenda;
    const preco = arred2(Number(janela ? produto.precoPromocional : precoBase));
    const partes = dividirLinhaPeloClube({ produtoId, quantidade, precoBase: arred2(Number(precoBase)), precoSemClube: preco }, clube.promocoes, { filialId: p.filialId, membro: clube.membro, agora: p.agora }, usado);
    for (const parte of partes) {
      const total = arred2(parte.preco * parte.quantidade);
      linhas.push({
        produtoId, nome: produto.nome, unidade: produto.unidade, quantidade: parte.quantidade, preco: parte.preco, desconto: 0, total, promocaoId: parte.promocaoId,
        elegivel: (parte.promocaoId == null && !janela) || produto.clubeSomaPromocao === true,
      });
    }
  }
  const elegiveis = linhas.filter((l) => l.elegivel && l.total > 0);
  const beneficio = valorBeneficioClube(arred2(elegiveis.reduce((a, l) => a + l.total, 0)), clube.beneficio);
  if (beneficio > 0) {
    const fatias = distribuirBeneficio(elegiveis.map((l) => l.total), beneficio);
    elegiveis.forEach((l, k) => { l.desconto = arred2(l.desconto + fatias[k]); l.total = arred2(l.total - fatias[k]); });
  }
  const subtotal = arred2(linhas.reduce((a, l) => a + l.preco * l.quantidade, 0));
  const desconto = arred2(linhas.reduce((a, l) => a + l.desconto, 0));
  return { linhas: linhas.map(({ elegivel: _e, ...l }) => l), subtotal, desconto, totalItens: arred2(subtotal - desconto), membro: clube.membro, beneficio: clube.beneficio };
}

// ───────────────────────── estoque ─────────────────────────

/** Componentes de cada kit (quantidade por kit na unidade base do componente). Kit sem composição: lista vazia. */
async function composicaoDosKits(tx: Tx, empresaId: string, produtoIds: string[]): Promise<Map<string, Array<{ produtoId: string; porKit: number }>>> {
  const kits = new Map<string, Array<{ produtoId: string; porKit: number }>>();
  if (!produtoIds.length) return kits;
  const produtos = await tx.produto.findMany({ where: { id: { in: produtoIds }, empresaId }, select: { id: true, tipoProdutoId: true } });
  const kitPorTipo = new Map<string | null, boolean>();
  for (const p of produtos) {
    if (!kitPorTipo.has(p.tipoProdutoId)) kitPorTipo.set(p.tipoProdutoId, await produtoEhTipoKit(tx, empresaId, p.tipoProdutoId));
    // Mesma regra da venda: só o tipo Kit usa os componentes. O que é fabricado (pão, bolo) sai do próprio saldo.
    if (kitPorTipo.get(p.tipoProdutoId)) kits.set(p.id, []);
  }
  if (!kits.size) return kits;
  const linhas = await tx.composicaoKit.findMany({ where: { empresaId, kitProdutoId: { in: [...kits.keys()] } }, select: { kitProdutoId: true, ingredienteProdutoId: true, quantidadePorKit: true } });
  for (const l of linhas) kits.get(l.kitProdutoId)!.push({ produtoId: l.ingredienteProdutoId, porKit: Number(l.quantidadePorKit) });
  return kits;
}

/**
 * Próxima fase · itens 2 e 3 — quanto de cada produto com estoque os pedidos do Clube abertos
 * seguram nesta filial. Um kit pedido no app segura os seus componentes. O PIX vencido (reserva
 * expirada) não segura mais nada, mesmo antes de o pedido ser marcado EXPIRADO. `excetoPedidoId`:
 * o pedido que está virando a venda (o estoque dele é justamente o que vai baixar).
 */
export async function reservadoPeloClube(tx: Tx, empresaId: string, filialId: string, produtoIds: string[], agora: Date, excetoPedidoId?: string | null): Promise<Map<string, number>> {
  if (!produtoIds.length) return new Map();
  const reservas = await tx.pedidoClubeItem.groupBy({
    by: ['produtoId'],
    where: {
      empresaId,
      pedido: {
        filialId,
        ...(excetoPedidoId ? { id: { not: excetoPedidoId } } : {}),
        OR: [{ status: { in: [...STATUS_PARA_VENDA] } }, { status: 'AGUARDANDO_PAGAMENTO', reservaAte: { gte: agora } }],
      },
    },
    _sum: { quantidade: true },
  });
  const kits = await composicaoDosKits(tx, empresaId, reservas.map((r) => r.produtoId));
  const total = new Map<string, number>();
  const somar = (id: string, q: number) => total.set(id, arred3((total.get(id) ?? 0) + q));
  for (const r of reservas) {
    const q = Number(r._sum.quantidade ?? 0);
    const comps = kits.get(r.produtoId);
    if (comps) for (const c of comps) somar(c.produtoId, q * c.porKit);
    else somar(r.produtoId, q);
  }
  const pedidos = new Set(produtoIds);
  return new Map([...total].filter(([id]) => pedidos.has(id)));
}

/**
 * Quanto ainda dá para pedir de cada produto nesta filial: saldo menos o que os pedidos do Clube
 * abertos já seguram. Kit: quantos kits inteiros os componentes livres montam (kit sem composição
 * = 0). `null` = sem limite (não controla estoque ou permite negativo; kit só com componentes assim).
 */
export async function quantidadeLivre(tx: Tx, empresaId: string, filialId: string, produtoIds: string[], agora: Date = new Date()): Promise<Map<string, number | null>> {
  if (!produtoIds.length) return new Map();
  const kits = await composicaoDosKits(tx, empresaId, produtoIds);
  const idsEstoque = [...new Set([...produtoIds.filter((id) => !kits.has(id)), ...[...kits.values()].flat().map((c) => c.produtoId)])];
  const base = await livreEmEstoque(tx, empresaId, filialId, idsEstoque, agora);
  const r = new Map<string, number | null>();
  for (const id of produtoIds) {
    const comps = kits.get(id);
    if (!comps) { if (base.has(id)) r.set(id, base.get(id)!); continue; }
    if (!comps.length) { r.set(id, 0); continue; }
    let menor: number | null = null;
    for (const c of comps) {
      const livre = base.get(c.produtoId);
      if (livre === null) continue;
      const montam = c.porKit > 0 ? Math.floor((livre ?? 0) / c.porKit + 1e-9) : 0;
      menor = menor === null ? montam : Math.min(menor, montam);
    }
    r.set(id, menor);
  }
  return r;
}

/** Saldo livre (saldo − reservas do Clube) dos produtos com estoque próprio; `null` = sem limite. */
async function livreEmEstoque(tx: Tx, empresaId: string, filialId: string, produtoIds: string[], agora: Date, excetoPedidoId?: string | null): Promise<Map<string, number | null>> {
  if (!produtoIds.length) return new Map();
  const [produtos, estoques, reservado] = await Promise.all([
    tx.produto.findMany({ where: { id: { in: produtoIds }, empresaId }, select: { id: true, controlaEstoque: true, permiteEstoqueNegativo: true } }),
    tx.estoque.findMany({ where: { empresaId, filialId, produtoId: { in: produtoIds } }, select: { produtoId: true, quantidade: true } }),
    reservadoPeloClube(tx, empresaId, filialId, produtoIds, agora, excetoPedidoId),
  ]);
  const saldo = new Map(estoques.map((e) => [e.produtoId, Number(e.quantidade)]));
  const r = new Map<string, number | null>();
  for (const p of produtos) {
    r.set(p.id, !p.controlaEstoque || p.permiteEstoqueNegativo ? null : Math.max(0, arred3((saldo.get(p.id) ?? 0) - (reservado.get(p.id) ?? 0))));
  }
  return r;
}

/**
 * Confere se o pedido cabe no estoque livre, somando o que os kits do pedido usam de cada
 * componente com o que o pedido leva do próprio componente. Trava as linhas de estoque antes
 * (mesma trava do PDV). Recusa com 409 e o nome do produto (ou do kit) que não cabe.
 */
async function conferirDisponibilidade(tx: Tx, empresaId: string, filialId: string, pedidoPorProduto: Map<string, number>, nomes: Map<string, string>, agora: Date): Promise<void> {
  const kits = await composicaoDosKits(tx, empresaId, [...pedidoPorProduto.keys()]);
  const demanda = new Map<string, { qtd: number; origem: string }>();
  for (const [id, q] of pedidoPorProduto) {
    const comps = kits.get(id);
    if (comps && !comps.length) throw new ErroDeNegocio(`${nomes.get(id) ?? 'Kit'} está indisponível no momento.`, 409);
    for (const c of comps ?? [{ produtoId: id, porKit: 1 }]) {
      const atual = demanda.get(c.produtoId);
      demanda.set(c.produtoId, { qtd: arred3((atual?.qtd ?? 0) + q * c.porKit), origem: atual && atual.origem !== id ? atual.origem : id });
    }
  }
  await travarEstoquesEmOrdem(tx, [...demanda.keys()].map((produtoId) => ({ filialId, produtoId })));
  const livre = await livreEmEstoque(tx, empresaId, filialId, [...demanda.keys()], agora);
  for (const [id, d] of demanda) {
    const tem = livre.get(id);
    if (tem == null || tem + 1e-9 >= d.qtd) continue;
    const nome = nomes.get(d.origem) ?? 'Produto';
    if (kits.has(d.origem)) throw new ErroDeNegocio(`${nome}: não há componentes suficientes para essa quantidade agora.`, 409);
    throw new ErroDeNegocio(tem > 0 ? `${nome}: só ${tem} disponível agora.` : `${nome} acabou. Tire do carrinho para continuar.`, 409);
  }
}

/**
 * Atualiza os pedidos com PIX: pago → RECEBIDO (a loja pode começar); sem pagar depois da
 * reserva → EXPIRADO (libera o estoque). Chamado nas leituras (não precisa de tarefa agendada).
 */
export async function atualizarPedidosPendentes(tx: Tx, empresaId: string, agora = new Date()) {
  const aguardando = await tx.pedidoClube.findMany({ where: { empresaId, status: 'AGUARDANDO_PAGAMENTO' }, select: { id: true, pixTxid: true, reservaAte: true } });
  if (!aguardando.length) return;
  const txids = aguardando.map((p) => p.pixTxid).filter((t): t is string => !!t);
  const pagos = txids.length
    ? await tx.pixCobranca.findMany({ where: { empresaId, txid: { in: txids }, status: 'PAGO' }, select: { txid: true, pagoEm: true } })
    : [];
  const pagoPorTxid = new Map(pagos.map((p) => [p.txid, p.pagoEm ?? agora]));
  for (const p of aguardando) {
    const pagoEm = p.pixTxid ? pagoPorTxid.get(p.pixTxid) : undefined;
    if (pagoEm) await tx.pedidoClube.updateMany({ where: { id: p.id, status: 'AGUARDANDO_PAGAMENTO' }, data: { status: 'RECEBIDO', pagoEm } });
    else if (p.reservaAte < agora) await tx.pedidoClube.updateMany({ where: { id: p.id, status: 'AGUARDANDO_PAGAMENTO' }, data: { status: 'EXPIRADO', canceladoMotivo: 'O PIX não foi pago dentro do prazo.' } });
  }
}

// ───────────────────────── configuração da loja ─────────────────────────

export async function lojaDoClube(empresaId: string) {
  const [cfg, filiais, bairros] = await Promise.all([
    prisma.clubeConfig.findUnique({ where: { empresaId } }),
    prisma.filial.findMany({ where: { empresaId, status: 'ATIVO' }, select: { id: true, nome: true, cidade: true, estado: true }, orderBy: { nome: 'asc' } }),
    prisma.clubeTaxaEntrega.findMany({ where: { empresaId }, orderBy: { bairro: 'asc' }, select: { id: true, bairro: true, taxa: true } }),
  ]);
  return { cfg, filiais, bairros: bairros.map((b) => ({ id: b.id, bairro: b.bairro, taxa: Number(b.taxa) })) };
}

export function taxaDoBairro(bairro: string, bairros: Array<{ bairro: string; taxa: number }>, taxaPadrao: number | null): number | null {
  const alvo = normalizarBairro(bairro);
  const achou = bairros.find((b) => normalizarBairro(b.bairro) === alvo);
  if (achou) return achou.taxa;
  return taxaPadrao;
}

// ───────────────────────── criar pedido ─────────────────────────

export interface NovoPedido {
  empresaId: string; consumidorId: string; membroId: string; clienteId: string; emailConsumidor: string;
  modalidade: 'RETIRADA' | 'ENTREGA'; filialId?: string; pagamento: 'PIX' | 'DINHEIRO'; trocoPara?: number | null;
  endereco?: { logradouro: string; numero: string; complemento?: string; bairro: string; cidade?: string; referencia?: string } | null;
  telefone?: string | null; observacao?: string | null;
  itens: Array<{ produtoId: string; quantidade: number }>;
  baseUrlPublica: string | null;
}

export async function criarPedido(d: NovoPedido) {
  const { cfg, filiais, bairros } = await lojaDoClube(d.empresaId);
  if (!cfg?.ativo || !cfg.lojaAtiva) throw new ErroDeNegocio('A loja deste clube não está recebendo pedidos pelo app.', 409);
  if (!d.itens.length) throw new ErroDeNegocio('O carrinho está vazio.', 422);
  if (d.itens.length > 60) throw new ErroDeNegocio('Pedido com itens demais. Divida em dois pedidos.', 422);

  let filialId: string;
  let taxaEntrega = 0;
  let distanciaKm: number | null = null;
  if (d.modalidade === 'RETIRADA') {
    if (!cfg.retiradaAtiva) throw new ErroDeNegocio('Esta loja não está aceitando retirada.', 422);
    if (!d.filialId || !filiais.some((f) => f.id === d.filialId)) throw new ErroDeNegocio('Escolha a loja onde vai retirar.', 422);
    filialId = d.filialId;
  } else {
    if (!cfg.entregaAtiva) throw new ErroDeNegocio('Esta loja não está fazendo entregas.', 422);
    if (!cfg.filialEntregaId || !filiais.some((f) => f.id === cfg.filialEntregaId)) throw new ErroDeNegocio('A loja ainda não definiu de onde saem as entregas.', 409);
    if (!d.endereco) throw new ErroDeNegocio('Informe o endereço de entrega.', 422);
    if (!d.telefone) throw new ErroDeNegocio('Informe um telefone para o entregador.', 422);
    const filialEntrega = filiais.find((f) => f.id === cfg.filialEntregaId)!;
    const t = await calcularTaxaEntrega(d.empresaId, configTaxaDe(cfg, bairros), d.endereco, filialEntrega);
    filialId = cfg.filialEntregaId;
    taxaEntrega = arred2(t.taxa);
    distanciaKm = t.distanciaKm;
  }
  if (d.pagamento === 'PIX' && !(await pixDisponivel(d.empresaId))) {
    throw new FuncionalidadeNaoConfigurada('A loja ainda não recebe PIX pelo app. Escolha pagar em dinheiro.');
  }

  const pedido = await prisma.$transaction(async (tx) => {
    // Um pedido por vez nesta empresa: numeração sem buraco e reserva de estoque sem corrida.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pedidoclube:${d.empresaId}`}, 0)) IS NULL AS "ok"`;
    const [{ agora }] = await tx.$queryRaw<Array<{ agora: Date }>>`SELECT CURRENT_TIMESTAMP AS "agora"`;
    await atualizarPedidosPendentes(tx, d.empresaId, agora);
    const preco = await precificar(tx, { empresaId: d.empresaId, filialId, clienteId: d.clienteId, itens: d.itens, agora });
    const pedidoPorProduto = new Map<string, number>();
    for (const l of preco.linhas) pedidoPorProduto.set(l.produtoId, arred3((pedidoPorProduto.get(l.produtoId) ?? 0) + l.quantidade));
    // Mesma trava de linha de estoque do PDV: a venda no balcão e o pedido no app não passam juntos do saldo.
    await conferirDisponibilidade(tx, d.empresaId, filialId, pedidoPorProduto, new Map(preco.linhas.map((l) => [l.produtoId, l.nome])), agora);
    const total = arred2(preco.totalItens + taxaEntrega);
    if (d.pagamento === 'DINHEIRO' && d.trocoPara != null && d.trocoPara < total) throw new ErroDeNegocio('O troco precisa ser para um valor maior que o total.', 422);
    const ultimo = await tx.pedidoClube.findFirst({ where: { empresaId: d.empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } });
    return tx.pedidoClube.create({
      data: {
        empresaId: d.empresaId, numero: (ultimo?.numero ?? 0) + 1, consumidorId: d.consumidorId, membroId: d.membroId, clienteId: d.clienteId, filialId,
        modalidade: d.modalidade, status: d.pagamento === 'PIX' ? 'AGUARDANDO_PAGAMENTO' : 'RECEBIDO', pagamento: d.pagamento,
        trocoPara: d.pagamento === 'DINHEIRO' ? d.trocoPara ?? null : null,
        subtotal: preco.subtotal, desconto: preco.desconto, taxaEntrega, distanciaKm, total,
        endereco: d.modalidade === 'ENTREGA' ? (d.endereco as Prisma.InputJsonValue) : Prisma.JsonNull,
        telefone: d.telefone ?? null, observacao: d.observacao ?? null,
        reservaAte: new Date(agora.getTime() + Math.max(1, cfg.reservaHoras) * 3600_000),
        itens: { create: preco.linhas.map((l) => ({ empresaId: d.empresaId, produtoId: l.produtoId, nome: l.nome, quantidade: l.quantidade, preco: l.preco, desconto: l.desconto, total: l.total, promocaoId: l.promocaoId })) },
      },
      include: { itens: true },
    });
  });

  let pix: Awaited<ReturnType<typeof gerarPixPdv>> | null = null;
  if (d.pagamento === 'PIX') pix = await gerarPixDoPedido(pedido, cfg.nome, d.emailConsumidor, d.baseUrlPublica, true);
  return { pedido: (await prisma.pedidoClube.findUniqueOrThrow({ where: { id: pedido.id }, include: { itens: true } })), pix };
}

/** Gera (ou gera de novo) o PIX do pedido. Na criação, se o provedor falhar, o pedido é cancelado e libera o estoque. */
export async function gerarPixDoPedido(
  pedido: { id: string; empresaId: string; numero: number; filialId: string; total: Prisma.Decimal | number },
  nomeClube: string, email: string, baseUrlPublica: string | null, criando: boolean,
) {
  try {
    const pix = await gerarPixPdv({
      empresaId: pedido.empresaId, usuarioId: null, emailUsuario: email, filialId: pedido.filialId, valor: Number(pedido.total),
      baseUrlPublica, descricao: `Pedido ${pedido.numero} - ${nomeClube}`.slice(0, 80), validadeMin: VALIDADE_PIX_MIN,
    });
    const r = await prisma.pedidoClube.updateMany({ where: { id: pedido.id, status: 'AGUARDANDO_PAGAMENTO' }, data: { pixTxid: pix.txid } });
    if (!r.count) throw Conflito('Este pedido não está mais aguardando pagamento.');
    return pix;
  } catch (e) {
    if (criando) {
      await prisma.pedidoClube.updateMany({ where: { id: pedido.id, status: 'AGUARDANDO_PAGAMENTO' }, data: { status: 'CANCELADO', canceladoMotivo: 'Não foi possível gerar o PIX.' } }).catch(falhaIgnorada('clube/loja-clube.service'));
    }
    throw e;
  }
}

// ───────────────────────── andamento (loja) ─────────────────────────

export type AcaoLoja = 'SEPARANDO' | 'PRONTO' | 'SAIU_PARA_ENTREGA' | 'CANCELADO';

/** Próximo passo pedido pela loja. A conclusão (CONCLUIDO) só acontece com a venda no caixa. */
export async function avancarPedido(p: { empresaId: string; pedidoId: string; para: AcaoLoja; motivo?: string | null; limiteFilial: string | null }) {
  return prisma.$transaction(async (tx) => {
    await atualizarPedidosPendentes(tx, p.empresaId);
    const pedido = await tx.pedidoClube.findFirst({ where: { id: p.pedidoId, empresaId: p.empresaId } });
    if (!pedido || (p.limiteFilial && pedido.filialId !== p.limiteFilial)) throw NaoEncontrado('Pedido não encontrado.');
    const de = pedido.status;
    const pago = pedido.pagamento !== 'PIX' || !!pedido.pagoEm;
    let permitido: string[];
    switch (p.para) {
      case 'SEPARANDO': permitido = ['RECEBIDO']; break;
      case 'PRONTO': permitido = ['RECEBIDO', 'SEPARANDO']; if (pedido.modalidade !== 'RETIRADA') throw new ErroDeNegocio('Pedido de entrega: use "Saiu para entrega".', 422); break;
      case 'SAIU_PARA_ENTREGA': permitido = ['RECEBIDO', 'SEPARANDO', 'PRONTO']; if (pedido.modalidade !== 'ENTREGA') throw new ErroDeNegocio('Pedido de retirada: use "Pronto para retirar".', 422); break;
      case 'CANCELADO': permitido = [...STATUS_ABERTOS]; if (!p.motivo?.trim()) throw new ErroDeNegocio('Informe o motivo do cancelamento.', 422); break;
    }
    if (de === 'AGUARDANDO_PAGAMENTO' && p.para !== 'CANCELADO') throw new ErroDeNegocio('Aguardando o PIX do cliente. O pedido só é liberado depois de pago.', 409);
    if (p.para === 'SAIU_PARA_ENTREGA' && !pago) throw new ErroDeNegocio('O PIX deste pedido ainda não foi pago. A entrega só sai depois do pagamento.', 409);
    if (!permitido.includes(de)) throw Conflito(`O pedido está ${rotuloStatus(de).toLowerCase()} e não pode ir para "${rotuloStatus(p.para)}".`);
    const r = await tx.pedidoClube.updateMany({
      where: { id: pedido.id, status: de },
      data: { status: p.para, ...(p.para === 'CANCELADO' ? { canceladoMotivo: p.motivo!.trim().slice(0, 300) } : {}) },
    });
    if (!r.count) throw Conflito('O pedido mudou enquanto você atualizava. Abra de novo.');
    return { de, para: p.para, pixPagoADevolver: p.para === 'CANCELADO' && pedido.pagamento === 'PIX' && !!pedido.pagoEm, numero: pedido.numero };
  });
}

/** O próprio cliente cancela: só antes de a loja começar e se ainda não pagou. */
export async function cancelarPeloCliente(p: { empresaId: string; consumidorId: string; pedidoId: string }) {
  return prisma.$transaction(async (tx) => {
    await atualizarPedidosPendentes(tx, p.empresaId);
    const pedido = await tx.pedidoClube.findFirst({ where: { id: p.pedidoId, empresaId: p.empresaId, consumidorId: p.consumidorId } });
    if (!pedido) throw NaoEncontrado('Pedido não encontrado.');
    if (pedido.pagoEm) throw new ErroDeNegocio('Este pedido já foi pago. Para cancelar, fale com a loja.', 409);
    if (pedido.status !== 'RECEBIDO' && pedido.status !== 'AGUARDANDO_PAGAMENTO') throw new ErroDeNegocio('A loja já começou a preparar este pedido. Para cancelar, fale com a loja.', 409);
    const r = await tx.pedidoClube.updateMany({ where: { id: pedido.id, status: pedido.status, pagoEm: null }, data: { status: 'CANCELADO', canceladoMotivo: 'Cancelado pelo cliente.' } });
    if (!r.count) throw Conflito('O pedido mudou enquanto você cancelava. Abra de novo.');
    if (pedido.pixTxid) await tx.pixCobranca.updateMany({ where: { empresaId: p.empresaId, txid: pedido.pixTxid, status: 'PENDENTE' }, data: { status: 'CANCELADO' } });
    return { numero: pedido.numero };
  });
}

/** Produto de serviço "Taxa de entrega" usado na venda do pedido (sem estoque, fora do PDV e da loja). */
export async function produtoTaxaEntrega(empresaId: string): Promise<string> {
  const achou = await prisma.produto.findFirst({ where: { empresaId, sku: SKU_TAXA_ENTREGA }, select: { id: true, status: true } });
  if (achou) {
    if (achou.status !== 'ATIVO') await prisma.produto.update({ where: { id: achou.id }, data: { status: 'ATIVO' } });
    return achou.id;
  }
  try {
    return (await prisma.produto.create({
      data: {
        empresaId, nome: 'Taxa de entrega (NEXUS CLUB)', sku: SKU_TAXA_ENTREGA, custo: 0, precoVenda: 0, unidade: 'UN', status: 'ATIVO',
        controlaEstoque: false, disponivelPdv: false, mostrarNoClube: false, descricao: 'Criado automaticamente para cobrar a taxa de entrega dos pedidos do clube.',
      },
      select: { id: true },
    })).id;
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e;
    return (await prisma.produto.findFirstOrThrow({ where: { empresaId, sku: SKU_TAXA_ENTREGA }, select: { id: true } })).id;
  }
}

// ───────────────────────── apresentação ─────────────────────────

const ROTULOS: Record<string, string> = {
  RECEBIDO: 'Recebido', AGUARDANDO_PAGAMENTO: 'Aguardando pagamento', SEPARANDO: 'Separando', PRONTO: 'Pronto para retirar',
  SAIU_PARA_ENTREGA: 'Saiu para entrega', CONCLUIDO: 'Concluído', CANCELADO: 'Cancelado', EXPIRADO: 'Expirado',
};
export const rotuloStatus = (s: string) => ROTULOS[s] ?? s;

type PedidoComItens = Prisma.PedidoClubeGetPayload<{ include: { itens: true } }>;

/** O que o cliente vê do pedido (sem custo, sem ids internos de usuário). */
export function pedidoParaCliente(p: PedidoComItens, filialNome?: string | null) {
  return {
    id: p.id, numero: p.numero, status: p.status, statusRotulo: rotuloStatus(p.status), modalidade: p.modalidade, pagamento: p.pagamento,
    pago: !!p.pagoEm, filial: filialNome ?? null,
    subtotal: Number(p.subtotal), desconto: Number(p.desconto), taxaEntrega: Number(p.taxaEntrega), distanciaKm: p.distanciaKm == null ? null : Number(p.distanciaKm), total: Number(p.total),
    trocoPara: p.trocoPara == null ? null : Number(p.trocoPara), endereco: p.endereco, observacao: p.observacao,
    reservaAte: p.reservaAte, criadoEm: p.createdAt, canceladoMotivo: p.canceladoMotivo,
    itens: p.itens.map((i) => ({ produtoId: i.produtoId, nome: i.nome, quantidade: Number(i.quantidade), preco: Number(i.preco), desconto: Number(i.desconto), total: Number(i.total), precoDoClube: !!i.promocaoId })),
  };
}
