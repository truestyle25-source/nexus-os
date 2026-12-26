/**
 * Etapa D (alimentação): mesas e comandas, escolhas do preparo, cozinha e custo do prato.
 *
 * O caixa continua sendo o único lugar que vende: ao fechar a conta, os itens da comanda
 * (e os adicionais cobrados, que são produtos) vão para o carrinho do PDV. Assim pagamento,
 * estoque, ficha técnica e NFC-e seguem exatamente o caminho de qualquer venda.
 */
import { prisma } from '../../lib/prisma.js';
import { aplicarAcrescimos, fusoDaFilial, horaLocal, precoEspecial, regrasAtivas, SKU_CONSUMACAO, SKU_COUVERT, SKU_TAXA_ENTREGA } from './operacao-restaurante.service.js';

const SKUS_ACRESCIMO = new Set([SKU_COUVERT, SKU_CONSUMACAO, SKU_TAXA_ENTREGA]);
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';

const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface GrupoOpcoes { grupo: string; obrigatorio: boolean; maximo: number; opcoes: Array<{ nome: string; produtoId?: string | null }> }
export interface EscolhaFeita { grupo: string; nome: string; produtoId?: string | null; preco: number }

export function normalizarOpcoes(v: unknown): GrupoOpcoes[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 10).map((g: any) => ({
    grupo: String(g?.grupo ?? '').trim().slice(0, 40),
    obrigatorio: Boolean(g?.obrigatorio),
    maximo: Math.max(1, Math.min(20, Number(g?.maximo) || 1)),
    opcoes: Array.isArray(g?.opcoes) ? g.opcoes.slice(0, 30).map((o: any) => ({ nome: String(o?.nome ?? '').trim().slice(0, 40), produtoId: o?.produtoId ? String(o.produtoId) : null })).filter((o: any) => o.nome) : [],
  })).filter((g) => g.grupo && g.opcoes.length);
}

/**
 * Confere as escolhas do cliente contra o cadastro do prato: grupo obrigatório escolhido,
 * máximo respeitado, só opções que existem. O preço de cada adicional é o do produto dele.
 */
export function validarEscolhas(grupos: GrupoOpcoes[], escolhidas: Array<{ grupo: string; nome: string }>, precos: Map<string, number>): EscolhaFeita[] {
  const r: EscolhaFeita[] = [];
  for (const g of grupos) {
    const doGrupo = escolhidas.filter((e) => e.grupo === g.grupo);
    if (g.obrigatorio && doGrupo.length === 0) throw new ErroDeNegocio(`Escolha "${g.grupo}".`, 422);
    if (doGrupo.length > g.maximo) throw new ErroDeNegocio(`"${g.grupo}": no máximo ${g.maximo}.`, 422);
    for (const e of doGrupo) {
      const op = g.opcoes.find((o) => o.nome === e.nome);
      if (!op) throw new ErroDeNegocio(`Opção "${e.nome}" não existe em "${g.grupo}".`, 422);
      r.push({ grupo: g.grupo, nome: op.nome, produtoId: op.produtoId ?? null, preco: op.produtoId ? precos.get(op.produtoId) ?? 0 : 0 });
    }
  }
  const desconhecida = escolhidas.find((e) => !grupos.some((g) => g.grupo === e.grupo));
  if (desconhecida) throw new ErroDeNegocio(`Grupo "${desconhecida.grupo}" não existe neste produto.`, 422);
  return r;
}

async function comandaDaEmpresa(empresaId: string, id: string) {
  const c = await prisma.comanda.findFirst({ where: { id, empresaId } });
  if (!c) throw NaoEncontrado('Comanda não encontrada.');
  return c;
}

export async function abrirComanda(p: { empresaId: string; usuarioId: string; filialId: string; tipo: string; identificacao: string; pessoas?: number | null; clienteNome?: string | null; taxaServicoPct?: number }) {
  const filial = await prisma.filial.findFirst({ where: { id: p.filialId, empresaId: p.empresaId }, select: { id: true } });
  if (!filial) throw NaoEncontrado('Filial inválida.');
  const ident = p.identificacao.trim().slice(0, 30);
  return prisma.$transaction(async (tx) => {
    // Dois garçons abrindo a mesma mesa juntos: o segundo espera aqui e recebe "já está aberta".
    const trava = `comanda:${p.filialId}:${p.tipo}:${ident}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${trava}, 0)) IS NULL AS "locked"`;
    const aberta = await tx.comanda.findFirst({ where: { empresaId: p.empresaId, filialId: p.filialId, tipo: p.tipo, identificacao: ident, status: { in: ['ABERTA', 'FECHANDO'] } }, select: { id: true } });
    if (aberta) throw Conflito(`${p.tipo === 'MESA' ? 'A mesa' : 'A comanda'} ${ident} já está aberta.`);
    return tx.comanda.create({
      data: { empresaId: p.empresaId, filialId: p.filialId, tipo: p.tipo, identificacao: ident, pessoas: p.pessoas ?? null, clienteNome: p.clienteNome?.slice(0, 80) ?? null, taxaServicoPct: p.taxaServicoPct ?? 0, abertaPorId: p.usuarioId },
    });
  });
}

export async function lancarItem(p: { empresaId: string; usuarioId: string; comandaId: string; produtoId: string; quantidade: number; escolhas: Array<{ grupo: string; nome: string }>; observacao?: string | null }) {
  const c = await comandaDaEmpresa(p.empresaId, p.comandaId);
  if (c.status !== 'ABERTA') throw Conflito('Esta comanda não está aberta para novos pedidos.');
  const prod = await prisma.produto.findFirst({ where: { id: p.produtoId, empresaId: p.empresaId, status: 'ATIVO' }, select: { id: true, nome: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, enviaCozinha: true, opcoesPreparo: true, vendaFracionada: true, categoriaId: true, sku: true } });
  if (!prod) throw NaoEncontrado('Produto não encontrado.');
  if (prod.sku && SKUS_ACRESCIMO.has(prod.sku)) throw new ErroDeNegocio('Couvert, consumação e taxa de entrega são lançados pelo sistema ao fechar a conta.', 422);
  if (!(p.quantidade > 0) || (!prod.vendaFracionada && !Number.isInteger(p.quantidade))) throw new ErroDeNegocio('Quantidade inválida.', 422);
  const grupos = normalizarOpcoes(prod.opcoesPreparo);
  const idsAdic = grupos.flatMap((g) => g.opcoes.map((o) => o.produtoId)).filter((x): x is string => Boolean(x));
  const adicionais = idsAdic.length ? await prisma.produto.findMany({ where: { id: { in: idsAdic }, empresaId: p.empresaId }, select: { id: true, precoVenda: true } }) : [];
  const escolhas = validarEscolhas(grupos, p.escolhas, new Map(adicionais.map((a) => [a.id, Number(a.precoVenda)])));
  const agora = new Date();
  const emPromo = prod.precoPromocional != null && (!prod.promocaoInicio || prod.promocaoInicio <= agora) && (!prod.promocaoFim || prod.promocaoFim >= agora);
  const precoNormal = Number(emPromo ? prod.precoPromocional : prod.precoVenda);
  // Fase 7: horário especial (happy hour) vigente agora, no fuso da loja. Vale o preço da hora do pedido.
  const { dia, hhmm } = horaLocal(agora, await fusoDaFilial(p.empresaId, c.filialId));
  const especial = precoEspecial(await regrasAtivas(p.empresaId, c.filialId), { id: prod.id, categoriaId: prod.categoriaId }, precoNormal, dia, hhmm);
  const preco = especial ? especial.preco : precoNormal;
  return prisma.comandaItem.create({
    data: {
      empresaId: p.empresaId, comandaId: c.id, produtoId: prod.id, nome: prod.nome, quantidade: p.quantidade,
      descontoUnit: especial ? arred2(precoNormal - especial.preco) : 0, horarioEspecialId: especial?.regraId ?? null,
      precoUnit: arred2(preco + escolhas.reduce((s, e) => s + e.preco, 0)), escolhas: escolhas as any,
      observacao: p.observacao?.trim().slice(0, 140) || null, statusCozinha: prod.enviaCozinha ? 'PENDENTE' : null, lancadoPorId: p.usuarioId,
    },
  });
}

export async function cancelarItem(p: { empresaId: string; usuarioId: string; itemId: string; motivo: string }) {
  const item = await prisma.comandaItem.findFirst({ where: { id: p.itemId, empresaId: p.empresaId, canceladoEm: null }, include: { comanda: { select: { status: true } } } });
  if (!item) throw NaoEncontrado('Item não encontrado.');
  if (item.comanda.status !== 'ABERTA') throw Conflito('A conta já foi fechada.');
  if (item.vendaId) throw Conflito('Este item já foi pago no caixa. Para desfazer, cancele a venda dele.');
  return prisma.comandaItem.update({ where: { id: item.id }, data: { canceladoEm: new Date(), canceladoPor: p.usuarioId, motivoCancel: p.motivo.slice(0, 140) } });
}

/** Passa itens de uma comanda para outra (troca de mesa ou junção de contas). */
export async function transferirItens(p: { empresaId: string; deId: string; paraId: string; itemIds?: string[] }) {
  const [de, para] = await Promise.all([comandaDaEmpresa(p.empresaId, p.deId), comandaDaEmpresa(p.empresaId, p.paraId)]);
  if (de.status !== 'ABERTA' || para.status !== 'ABERTA') throw Conflito('As duas comandas precisam estar abertas.');
  if (de.filialId !== para.filialId) throw new ErroDeNegocio('As comandas são de lojas diferentes.', 422);
  const r = await prisma.comandaItem.updateMany({ where: { empresaId: p.empresaId, comandaId: de.id, canceladoEm: null, vendaId: null, ...(p.itemIds?.length ? { id: { in: p.itemIds } } : {}) }, data: { comandaId: para.id } });
  return { transferidos: r.count };
}

/**
 * Totais da conta. 10/12 (divisão por item): `pago` é o que já foi recebido no caixa em partes
 * (itens com venda) e `restante`, o que falta; a divisão por pessoa é feita sobre o restante.
 */
export function totaisDaConta(itens: Array<{ quantidade: unknown; precoUnit: unknown; canceladoEm: Date | null; vendaId?: string | null; acrescimo?: string | null; descontoUnit?: unknown }>, taxaPct: number, pessoas?: number | null) {
  const ativos = itens.filter((i) => !i.canceladoEm);
  const soma = (l: typeof ativos) => arred2(l.reduce((s, i) => s + Number(i.quantidade) * Number(i.precoUnit), 0));
  // Fase 7: couvert, consumação mínima e taxa de entrega ficam fora da taxa de serviço.
  const baseTaxa = (l: typeof ativos) => soma(l.filter((i) => !i.acrescimo));
  const subtotal = soma(ativos);
  const taxa = arred2(baseTaxa(ativos) * (taxaPct / 100));
  const total = arred2(subtotal + taxa);
  const restantes = ativos.filter((i) => !i.vendaId);
  const subtotalRestante = soma(restantes);
  const taxaRestante = arred2(baseTaxa(restantes) * (taxaPct / 100));
  const restante = arred2(subtotalRestante + taxaRestante);
  return {
    subtotal, taxaServico: taxa, total, porPessoa: pessoas && pessoas > 1 ? arred2(restante / pessoas) : null,
    pago: arred2(subtotal - subtotalRestante), subtotalRestante, taxaRestante, restante,
    acrescimos: soma(ativos.filter((i) => i.acrescimo)),
    descontoHorario: arred2(ativos.filter((i) => !i.acrescimo).reduce((s, i) => s + Number(i.quantidade) * Number(i.descontoUnit ?? 0), 0)),
  };
}

export async function detalharComanda(empresaId: string, id: string) {
  const c = await prisma.comanda.findFirst({ where: { id, empresaId }, include: { itens: { orderBy: { lancadoEm: 'asc' } } } });
  if (!c) throw NaoEncontrado('Comanda não encontrada.');
  return { ...c, totais: totaisDaConta(c.itens, Number(c.taxaServicoPct), c.pessoas) };
}

/**
 * Fechar a conta: devolve as linhas para o carrinho do PDV. Cada prato entra pelo produto
 * dele; cada adicional cobrado entra como linha do produto do adicional (estoque e nota certos).
 */
/** Linhas que a conta manda para o caixa: cada prato pelo produto dele e cada adicional cobrado pelo produto do adicional. */
export function linhasDaComanda(itens: Array<{ produtoId: string; quantidade: unknown; canceladoEm: Date | null; escolhas: unknown; acrescimo?: string | null }>): Map<string, number> {
  const linhas = new Map<string, number>();
  // Fase 7: acréscimos (couvert, consumação, entrega) a venda cobra pelo servidor, não pelo carrinho.
  for (const i of itens.filter((x) => !x.canceladoEm && !x.acrescimo)) {
    const q = Number(i.quantidade);
    linhas.set(i.produtoId, (linhas.get(i.produtoId) ?? 0) + q);
    for (const e of (Array.isArray(i.escolhas) ? i.escolhas : []) as unknown as EscolhaFeita[]) {
      if (e.produtoId) linhas.set(e.produtoId, (linhas.get(e.produtoId) ?? 0) + q);
    }
  }
  for (const [k, v] of linhas) linhas.set(k, Math.round(v * 1000) / 1000);
  return linhas;
}

/**
 * Manda a conta (ou uma parte dela) para o caixa.
 *  - Sem `itens`: a conta inteira que falta pagar; a mesa fica "no caixa" (FECHANDO).
 *  - Com `itens` (10/12, divisão por item): só esses itens e quantidades. Quando a quantidade
 *    é menor que a da linha, a linha é separada em duas (ex.: 1 de 3 cervejas). A mesa continua
 *    aberta para novos pedidos e só fica paga quando o último item for pago.
 */
export async function fecharParaCaixa(empresaId: string, id: string, itens?: Array<{ itemId: string; quantidade?: number }>, usuarioId?: string) {
  // Fase 7: conta inteira → o sistema lança couvert, consumação mínima e taxa de entrega.
  if (!itens?.length && usuarioId) {
    const st = await prisma.comanda.findFirst({ where: { id, empresaId }, select: { status: true } });
    if (st && (st.status === 'ABERTA' || st.status === 'FECHANDO')) await aplicarAcrescimos(empresaId, id, usuarioId);
  }
  const c = await detalharComanda(empresaId, id);
  if (c.status !== 'ABERTA' && c.status !== 'FECHANDO') throw Conflito('Esta comanda já foi paga ou cancelada.');
  const naoPagos = c.itens.filter((i) => !i.canceladoEm && !i.vendaId);
  let alvo = naoPagos;
  if (itens?.length) {
    const ids = new Set<string>();
    alvo = [];
    for (const pedido of itens) {
      if (ids.has(pedido.itemId)) throw new ErroDeNegocio('Item repetido na divisão.', 422);
      ids.add(pedido.itemId);
      const item = naoPagos.find((i) => i.id === pedido.itemId);
      if (!item) throw Conflito('Algum item já foi pago, cancelado ou mudou de mesa. Atualize a conta.');
      const total = Number(item.quantidade);
      const q = pedido.quantidade == null ? total : Math.round(pedido.quantidade * 1000) / 1000;
      if (!(q > 0) || q > total + 1e-9) throw new ErroDeNegocio(`${item.nome}: escolha de 1 a ${total}.`, 422);
      if (q < total - 1e-9) {
        // Separa a linha: a parte escolhida vira uma linha nova, com o mesmo preço e as mesmas escolhas.
        const nova = await prisma.$transaction(async (tx) => {
          const sobrou = await tx.comandaItem.updateMany({ where: { id: item.id, empresaId, vendaId: null, canceladoEm: null, quantidade: item.quantidade }, data: { quantidade: Math.round((total - q) * 1000) / 1000 } });
          if (!sobrou.count) throw Conflito('Este item mudou enquanto a conta era dividida. Atualize a conta.');
          return tx.comandaItem.create({
            data: {
              empresaId, comandaId: c.id, produtoId: item.produtoId, nome: item.nome, quantidade: q, precoUnit: item.precoUnit, escolhas: item.escolhas ?? undefined,
              descontoUnit: (item as any).descontoUnit ?? 0, horarioEspecialId: (item as any).horarioEspecialId ?? null,
              observacao: item.observacao, statusCozinha: item.statusCozinha, lancadoPorId: item.lancadoPorId, lancadoEm: item.lancadoEm, prontoEm: item.prontoEm,
            },
          });
        });
        alvo.push(nova);
      } else {
        alvo.push(item);
      }
    }
  }
  const linhas = linhasDaComanda(alvo);
  if (!linhas.size && !alvo.some((i) => i.acrescimo)) throw new ErroDeNegocio(itens?.length ? 'Escolha ao menos um item.' : 'A comanda está vazia.', 422);
  const parcial = Boolean(itens?.length);
  if (!parcial) await prisma.comanda.update({ where: { id: c.id }, data: { status: 'FECHANDO' } });
  const t = totaisDaConta(alvo, Number(c.taxaServicoPct), null);
  return {
    comandaId: c.id, filialId: c.filialId, identificacao: c.identificacao, taxaServicoPct: Number(c.taxaServicoPct), parcial,
    itemIds: alvo.map((i) => i.id),
    totais: { subtotal: t.subtotal, taxaServico: t.taxaServico, total: t.total, acrescimos: t.acrescimos, descontoHorario: t.descontoHorario },
    acrescimos: alvo.filter((i) => i.acrescimo).map((i) => ({ tipo: i.acrescimo, nome: i.nome, quantidade: Number(i.quantidade), valor: arred2(Number(i.quantidade) * Number(i.precoUnit)) })),
    itens: [...linhas.entries()].map(([produtoId, quantidade]) => ({ produtoId, quantidade })),
  };
}

/** Produto de serviço "Taxa de serviço" usado na venda da mesa (sem estoque, fora do PDV e da loja). */
export const SKU_TAXA_SERVICO = 'NXC-TAXA-SERVICO';
export async function produtoTaxaServico(empresaId: string): Promise<string> {
  const achou = await prisma.produto.findFirst({ where: { empresaId, sku: SKU_TAXA_SERVICO }, select: { id: true, status: true } });
  if (achou) {
    if (achou.status !== 'ATIVO') await prisma.produto.update({ where: { id: achou.id }, data: { status: 'ATIVO' } });
    return achou.id;
  }
  try {
    return (await prisma.produto.create({
      data: {
        empresaId, nome: 'Taxa de serviço', sku: SKU_TAXA_SERVICO, custo: 0, precoVenda: 0, unidade: 'UN', status: 'ATIVO',
        controlaEstoque: false, disponivelPdv: false, mostrarNoClube: false, descricao: 'Criado automaticamente para cobrar a taxa de serviço das mesas e comandas.',
      },
      select: { id: true },
    })).id;
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e;
    return (await prisma.produto.findFirstOrThrow({ where: { empresaId, sku: SKU_TAXA_SERVICO }, select: { id: true } })).id;
  }
}

/**
 * D2 (SIM-C) — a mesa só fica PAGA por uma venda de verdade. A venda feita com `comandaId`
 * já conclui a mesa na mesma transação; este caminho fica para ligar uma venda já registrada
 * (finalizada, da mesma filial e ainda sem mesa) ou, sem venda, só para gestor, com motivo.
 */
export async function concluirComanda(empresaId: string, id: string, vendaId: string | null, semVenda?: { motivo: string }) {
  const c = await comandaDaEmpresa(empresaId, id);
  if (c.status === 'PAGA') {
    if (vendaId && c.vendaId && c.vendaId !== vendaId) throw Conflito('Esta mesa já foi paga por outra venda.');
    return c;
  }
  if (c.status === 'CANCELADA') throw Conflito('Esta comanda foi cancelada.');
  if (vendaId) {
    const v = await prisma.venda.findFirst({ where: { id: vendaId, empresaId }, select: { id: true, status: true, filialId: true, total: true } });
    if (!v) throw NaoEncontrado('Venda não encontrada.');
    if (v.status !== 'FINALIZADA') throw Conflito('Esta venda não está finalizada.');
    if (v.filialId !== c.filialId) throw new ErroDeNegocio('A venda é de outra filial.', 422);
    // D2 (SIM-C) — a venda tem de ter o valor da conta (com a taxa de serviço, ou sem ela quando o cliente recusou).
    const itens = await prisma.comandaItem.findMany({ where: { empresaId, comandaId: c.id }, select: { quantidade: true, precoUnit: true, canceladoEm: true } });
    const t = totaisDaConta(itens, Number(c.taxaServicoPct), c.pessoas);
    const totalVenda = Number(v.total);
    if (Math.abs(totalVenda - t.total) > 0.01 && Math.abs(totalVenda - t.subtotal) > 0.01) {
      throw new ErroDeNegocio(`O valor da venda (R$ ${totalVenda.toFixed(2)}) não é o da conta (R$ ${t.total.toFixed(2)}). Receba a mesa pelo caixa, puxando a conta.`, 422);
    }
    const outra = await prisma.comanda.findFirst({ where: { empresaId, vendaId, id: { not: c.id } }, select: { identificacao: true } });
    if (outra) throw Conflito(`Esta venda já pagou a mesa/comanda ${outra.identificacao}.`);
    return prisma.comanda.update({ where: { id: c.id }, data: { status: 'PAGA', fechadaEm: new Date(), vendaId } });
  }
  if (!semVenda) throw new ErroDeNegocio('Para dar a conta como paga, receba no caixa. Sem venda, só o gestor, com motivo.', 422);
  return prisma.comanda.update({ where: { id: c.id }, data: { status: 'PAGA', fechadaEm: new Date(), vendaId: null, observacao: `Paga sem venda no caixa: ${semVenda.motivo}`.slice(0, 200) } });
}

export async function reabrirComanda(empresaId: string, id: string) {
  const c = await comandaDaEmpresa(empresaId, id);
  if (c.status !== 'FECHANDO') throw Conflito('Só dá para reabrir uma conta que está fechando.');
  return prisma.comanda.update({ where: { id: c.id }, data: { status: 'ABERTA' } });
}

// ---- Cozinha ----
const PROXIMO: Record<string, string> = { PENDENTE: 'PREPARANDO', PREPARANDO: 'PRONTO', PRONTO: 'ENTREGUE' };

export async function filaCozinha(empresaId: string, filialId?: string) {
  const itens = await prisma.comandaItem.findMany({
    where: { empresaId, canceladoEm: null, statusCozinha: { in: ['PENDENTE', 'PREPARANDO', 'PRONTO'] }, comanda: { status: { in: ['ABERTA', 'FECHANDO'] }, ...(filialId ? { filialId } : {}) } },
    include: { comanda: { select: { id: true, tipo: true, identificacao: true } } }, orderBy: { lancadoEm: 'asc' },
  });
  return itens.map((i) => ({
    id: i.id, comandaId: i.comanda.id, mesa: `${i.comanda.tipo === 'MESA' ? 'Mesa' : i.comanda.tipo === 'COMANDA' ? 'Comanda' : i.comanda.tipo === 'ENTREGA' ? 'Entrega' : 'Balcão'} ${i.comanda.identificacao}`,
    nome: i.nome, quantidade: Number(i.quantidade), escolhas: ((i.escolhas ?? []) as unknown as EscolhaFeita[]).map((e) => e.nome), observacao: i.observacao,
    status: i.statusCozinha, lancadoEm: i.lancadoEm, prontoEm: i.prontoEm,
  }));
}

export async function avancarCozinha(empresaId: string, itemId: string, status?: string) {
  const item = await prisma.comandaItem.findFirst({ where: { id: itemId, empresaId, canceladoEm: null } });
  if (!item || !item.statusCozinha) throw NaoEncontrado('Pedido não encontrado na cozinha.');
  const novo = status ?? PROXIMO[item.statusCozinha];
  if (!novo || !['PENDENTE', 'PREPARANDO', 'PRONTO', 'ENTREGUE'].includes(novo)) throw new ErroDeNegocio('Situação inválida.', 422);
  return prisma.comandaItem.update({ where: { id: item.id }, data: { statusCozinha: novo, ...(novo === 'PRONTO' ? { prontoEm: new Date() } : {}) } });
}

// ---- Custo do prato (ficha técnica) ----
export async function margensDoCardapio(empresaId: string) {
  const kits = await prisma.produto.findMany({
    where: { empresaId, status: 'ATIVO', composicaoComoKit: { some: {} } },
    select: { id: true, nome: true, custo: true, precoVenda: true, categoria: { select: { nome: true } } }, orderBy: { nome: 'asc' },
  });
  return kits.map((k) => {
    const preco = Number(k.precoVenda); const custo = Number(k.custo);
    return { produtoId: k.id, nome: k.nome, categoria: k.categoria?.nome ?? null, custo: arred2(custo), preco, margem: arred2(preco - custo), cmvPct: preco > 0 ? Math.round((custo / preco) * 1000) / 10 : null };
  }).sort((a, b) => (b.cmvPct ?? 0) - (a.cmvPct ?? 0));
}
