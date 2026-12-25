/**
 * Pedido automático: transforma o que o cálculo de reposição manda comprar em pedidos por fornecedor
 * (plano da IA, Fase 2). A pessoa revisa na tela e confirma; só então nascem os pedidos, sempre como
 * RASCUNHO. Aprovação, envio e recebimento continuam sendo os que Compras já tem.
 *
 * REGRAS
 *  - Uma filial por vez. Quantidades na unidade do ESTOQUE (não dependem de conversão cadastrada); a caixa
 *    fechada entra como múltiplo: 20 UN com caixa de 12 vira 24.
 *  - Caixa: a que o fornecedor usou na última nota (vínculo) ou o fator de conversão cadastrado no produto.
 *  - Pedido mínimo do vínculo é por quantidade; o do fornecedor é em R$ e só avisa, não impede.
 *  - O que já está em rascunho é descontado da sugestão, como o que está a caminho.
 *  - Preço: o combinado com o fornecedor, senão o da última compra dele, senão o custo do produto. Quem
 *    define é o servidor; a tela só envia fornecedor, produto e quantidade.
 *  - Sem pedido em dobro: a chave de idempotência cobre o clique repetido, e a conferência do que já está
 *    pedido, sob a trava do número da compra, cobre duas pessoas (ou duas abas) confirmando juntas.
 */
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { falhaIgnorada } from '../../lib/logger.js';
import { IdempotencyEmUso, adquirirIdempotencia } from '../../lib/idempotencia.js';
import { STATUS_QUE_RECEBEM_PEDIDO } from '../fornecedores/fornecedor-ficha.service.js';
import { calcularTotais, numeroExibido, proximoNumeroCompra } from './compra.service.js';
import { calcularReposicao, reposicaoLigada } from './reposicao.service.js';

const PERIODO_DIAS = 30;
const COBERTURA_DIAS = 15;
/** Mesmo limite da ficha da compra: um pedido maior que isto não poderia ser editado depois. */
export const MAX_ITENS_POR_PEDIDO = 300;
/** Rascunho sem alteração há mais que isto foi esquecido: não pode esconder a falta para sempre. */
const DIAS_DE_RASCUNHO = 30;
const EM_RASCUNHO = ['RASCUNHO', 'SOLICITADA', 'AGUARDANDO_APROVACAO'];
const EM_ABERTO = [...EM_RASCUNHO, 'APROVADA', 'ENVIADA', 'PEDIDO', 'PARCIAL'];
/** Unidade de medida não é embalagem: nota em KG de um produto em G não é "caixa de 1.000". */
const MEDIDAS = new Set(['KG', 'G', 'MG', 'L', 'LT', 'ML', 'M', 'CM', 'MM', 'M2', 'M3', 'T', 'TON']);

const N = (v: unknown) => Number(v ?? 0);
const positivo = (v: unknown) => (N(v) > 0 ? N(v) : null);
const arred = (n: number, casas: number) => Math.round((n + Number.EPSILON) * 10 ** casas) / 10 ** casas;

export interface Caixa { unidade: string; quantidade: number }

/** Quantidade do pedido: o que falta, no mínimo o pedido mínimo do item, fechando caixas inteiras. */
export function quantidadeDoPedido(necessario: number, p: { caixa?: Caixa | null; minimo?: number | null }): number {
  if (necessario <= 0) return 0;
  const base = Math.max(necessario, p.minimo ?? 0);
  const caixa = p.caixa?.quantidade ?? 0;
  // arred antes do ceil: 0,3 ÷ 0,1 em ponto flutuante passa de 3 e pediria uma caixa a mais.
  return caixa > 0 ? arred(Math.ceil(arred(base / caixa, 6)) * caixa, 3) : arred(base, 3);
}

function caixaDe(unidade: string | null | undefined, fator: unknown): Caixa | null {
  return unidade && N(fator) > 1 && !MEDIDAS.has(unidade.trim().toUpperCase()) ? { unidade: unidade.trim(), quantidade: N(fator) } : null;
}

type Db = Prisma.TransactionClient | typeof prisma;
type EmAberto = { id: string; numero: number | null; produtoId: string; rascunho: boolean; q: number };

/** Pedidos ainda não recebidos dos produtos na filial, na unidade do estoque. Rascunho esquecido não conta como `rascunho`. */
async function pedidosEmAberto(db: Db, empresaId: string, filialId: string, produtoIds: string[]): Promise<EmAberto[]> {
  return db.$queryRaw<EmAberto[]>(Prisma.sql`
    SELECT c."id", c."numero", i."produtoId",
      (c."status"::text IN (${Prisma.join(EM_RASCUNHO)}) AND COALESCE(c."atualizadoEm", c."createdAt") >= ${new Date(Date.now() - DIAS_DE_RASCUNHO * 86400_000)}) AS rascunho,
      SUM(GREATEST(0, i."quantidade" - i."quantidadeRecebida") * COALESCE(i."quantidadeBase" / NULLIF(i."quantidade", 0), i."fatorAplicado", 1))::float8 AS q
    FROM "CompraItem" i JOIN "Compra" c ON c."id" = i."compraId"
    WHERE c."empresaId" = ${empresaId} AND c."filialId" = ${filialId}
      AND c."status"::text IN (${Prisma.join(EM_ABERTO)}) AND i."produtoId" = ANY(${produtoIds}::text[])
    GROUP BY 1, 2, 3, 4 ORDER BY 2`);
}
const somar = (l: EmAberto[]) => l.reduce((m, x) => m.set(x.produtoId, arred((m.get(x.produtoId) ?? 0) + N(x.q), 3)), new Map<string, number>());

const nomeDe = (f: { nome: string; nomeFantasia: string | null }) => f.nomeFantasia ?? f.nome;
const precoDe = (v: { preco: unknown; ultimoPrecoCompra: unknown } | undefined, custo: unknown) => arred(positivo(v?.preco) ?? positivo(v?.ultimoPrecoCompra) ?? N(custo), 6);

/** Sugestão para revisar. Nada é gravado aqui. */
export async function sugerirPedidos(empresaId: string, p: { filialId?: string; limite?: string | null; podeVerCustos: boolean; agora?: Date }) {
  const filiais = await prisma.filial.findMany({ where: { empresaId, status: 'ATIVO', ...(p.limite ? { id: p.limite } : {}) }, select: { id: true, nome: true }, orderBy: { nome: 'asc' } });
  const filial = p.filialId ? filiais.find((f) => f.id === p.filialId) : filiais[0];
  if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
  const [calculo, cadastro] = await Promise.all([
    calcularReposicao(empresaId, { dias: PERIODO_DIAS, coberturaDias: COBERTURA_DIAS, filialId: filial.id, agora: p.agora }),
    prisma.fornecedor.findMany({ where: { empresaId }, select: { id: true, nome: true, nomeFantasia: true, status: true, pedidoMinimo: true, prazoEntregaDias: true }, orderBy: { nome: 'asc' } }),
  ]);
  const recebe = new Map(cadastro.filter((f) => STATUS_QUE_RECEBEM_PEDIDO.includes(f.status)).map((f) => [f.id, f]));
  const faltando = calculo.filter((i) => i.acao === 'COMPRAR' && i.repor > 0);
  const ids = faltando.map((i) => i.produtoId);
  const [vinculos, fatores, produtos, foraDaFilial, abertos] = await Promise.all([
    prisma.fornecedorProduto.findMany({ where: { empresaId, produtoId: { in: ids } }, select: { fornecedorId: true, produtoId: true, preco: true, ultimoPrecoCompra: true, pedidoMinimo: true, unidadeNota: true, fatorNota: true, status: true, principal: true } }),
    prisma.fatorConversao.findMany({ where: { empresaId, produtoId: { in: ids }, ativo: true }, select: { produtoId: true, fornecedorId: true, unidadeOrigemId: true, fator: true, vigenciaDe: true, vigenciaAte: true, unidadeOrigem: { select: { simbolo: true } }, unidadeDestino: { select: { simbolo: true } } } }),
    prisma.produto.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, unidade: true, unidadeCompraId: true, unidadeBase: { select: { simbolo: true } } } }),
    prisma.produtoFilial.findMany({ where: { empresaId, filialId: filial.id, produtoId: { in: ids }, ativo: false }, select: { produtoId: true } }),
    pedidosEmAberto(prisma, empresaId, filial.id, ids),
  ]);
  const unidadeDe = new Map(produtos.map((x) => [x.id, x.unidadeBase?.simbolo ?? x.unidade]));
  const unidadeCompraDe = new Map(produtos.map((x) => [x.id, x.unidadeCompraId]));
  const fora = new Set(foraDaFilial.map((x) => x.produtoId));
  const emPedidos = somar(abertos);
  const rascunhos = abertos.filter((x) => x.rascunho);
  const emRascunho = somar(rascunhos);
  const agora = p.agora ?? new Date();
  /** Embalagem cadastrada no produto: a da "Unidade de compra" da ficha. Sem ela e com mais de uma (caixa e fardo), não dá para saber qual: não arredonda. */
  const caixaCadastrada = (produtoId: string, fornecedorId: string | null) => {
    const daFicha = unidadeCompraDe.get(produtoId);
    const l = fatores.filter((f) => f.produtoId === produtoId && (!daFicha || f.unidadeOrigemId === daFicha) && f.fornecedorId === fornecedorId && (!f.vigenciaDe || f.vigenciaDe <= agora) && (!f.vigenciaAte || f.vigenciaAte >= agora)
      && f.unidadeDestino.simbolo.toUpperCase() === unidadeDe.get(produtoId)?.toUpperCase());
    const caixas = l.map((f) => caixaDe(f.unidadeOrigem.simbolo, f.fator)).filter((c): c is Caixa => !!c);
    return caixas.length === 1 ? caixas[0] : null;
  };
  const jaPedidos: Array<{ produtoId: string; nome: string; unidade: string; quantidade: number; pedidos: Array<{ id: string; numero: string | null }> }> = [];
  const itens = [];
  for (const i of faltando) {
    if (fora.has(i.produtoId)) continue;
    const unidade = unidadeDe.get(i.produtoId) ?? i.unidade;
    const rascunho = emRascunho.get(i.produtoId) ?? 0;
    const necessario = Math.max(0, Math.ceil(arred(i.repor - rascunho, 3)));
    if (!necessario) {
      jaPedidos.push({ produtoId: i.produtoId, nome: i.nome, unidade, quantidade: rascunho, pedidos: rascunhos.filter((x) => x.produtoId === i.produtoId).map((x) => ({ id: x.id, numero: numeroExibido(x.numero) })) });
      continue;
    }
    const doProduto = vinculos.filter((v) => v.produtoId === i.produtoId);
    const caixaPadrao = caixaCadastrada(i.produtoId, null);
    const opcoes = doProduto.filter((v) => v.status === 'ATIVO' && recebe.has(v.fornecedorId)).map((v) => ({
      fornecedorId: v.fornecedorId, principal: v.principal, preco: precoDe(v, i.custo), minimo: positivo(v.pedidoMinimo),
      caixa: caixaDe(v.unidadeNota, v.fatorNota) ?? caixaCadastrada(i.produtoId, v.fornecedorId) ?? caixaPadrao,
    })).sort((a, b) => Number(b.principal) - Number(a.principal) || a.preco - b.preco);
    // Quem manda é o fornecedor do cadastro do produto; suspenso para este item ou bloqueado, não serve.
    const suspenso = doProduto.some((v) => v.fornecedorId === i.fornecedorId && v.status !== 'ATIVO');
    const doCadastro = i.fornecedorId && recebe.has(i.fornecedorId) && !suspenso ? i.fornecedorId : null;
    // Sem fornecedor no cadastro, vale o vínculo; com o do cadastro impedido, a escolha é da pessoa.
    const fornecedorId = doCadastro ?? (i.fornecedorId ? null : opcoes[0]?.fornecedorId ?? null);
    const escolhida = opcoes.find((o) => o.fornecedorId === fornecedorId);
    const caixa = escolhida ? escolhida.caixa : caixaPadrao;
    itens.push({
      produtoId: i.produtoId, nome: i.nome, sku: i.sku, unidade,
      mediaDia: i.mediaDia, saldo: i.saldo, aCaminho: i.aCaminho, reserva: i.reserva, diasDeEstoque: i.diasDeEstoque, poucosDados: i.poucosDados,
      urgente: i.diasComPedidos! < i.prazoEntregaDias, emRascunho: rascunho, emPedidos: emPedidos.get(i.produtoId) ?? 0,
      necessario, quantidade: quantidadeDoPedido(necessario, { caixa, minimo: escolhida?.minimo }),
      fornecedorId, impedido: !fornecedorId && i.fornecedor ? i.fornecedor : null, caixaPadrao,
      opcoes: opcoes.map(({ principal: _p, preco, ...o }) => ({ ...o, ...(p.podeVerCustos ? { preco } : {}) })),
      ...(p.podeVerCustos ? { custo: i.custo } : {}),
    });
  }
  itens.sort((a, b) => Number(b.urgente) - Number(a.urgente) || (a.diasDeEstoque ?? 0) - (b.diasDeEstoque ?? 0) || b.mediaDia - a.mediaDia);
  return {
    filial, filiais, coberturaDias: COBERTURA_DIAS, periodoDias: PERIODO_DIAS, mostraValores: p.podeVerCustos, itens, jaPedidos,
    fornecedores: [...recebe.values()].map((f) => ({ id: f.id, nome: nomeDe(f), prazoEntregaDias: f.prazoEntregaDias, ...(p.podeVerCustos ? { pedidoMinimo: positivo(f.pedidoMinimo) } : {}) })),
  };
}

export interface PedidosConfirmados {
  filialId: string;
  pedidos: Array<{ fornecedorId: string; itens: Array<{ produtoId: string; quantidade: number; emPedidos: number }> }>;
}
export interface PedidoCriado { id: string; numero: string | null; fornecedor: string; itens: number; valorTotal: number; abaixoDoMinimo: boolean }

/** Cria um RASCUNHO por fornecedor, todos ou nenhum. `repetido` = a chave já foi usada e nada novo foi criado. */
export async function criarPedidos(p: PedidosConfirmados & { empresaId: string; usuarioId: string; chave: string }): Promise<{ repetido: boolean; compras: PedidoCriado[] }> {
  const { empresaId, filialId, usuarioId } = p;
  if (!(await reposicaoLigada(empresaId))) throw new ErroDeNegocio('A Reposição inteligente está desligada em Configurações › Estoque.', 409);
  const fornecedorIds = p.pedidos.map((x) => x.fornecedorId);
  const produtoIds = p.pedidos.flatMap((x) => x.itens.map((i) => i.produtoId));
  if (new Set(fornecedorIds).size !== fornecedorIds.length || new Set(produtoIds).size !== produtoIds.length) throw new ErroDeNegocio('Cada fornecedor e cada produto só pode aparecer uma vez.', 400);
  const conteudo = createHash('sha256').update(JSON.stringify([filialId, p.pedidos.map((x) => [x.fornecedorId, x.itens.map((i) => [i.produtoId, i.quantidade])])])).digest('hex');

  const idem = await adquirirIdempotencia({ key: `pedido-automatico:${p.chave}`, empresaId, filialId, operadorId: usuarioId })
    .catch((e) => { throw e instanceof IdempotencyEmUso ? Conflito('Estes pedidos já estão sendo criados. Aguarde alguns segundos.') : e; });
  if (idem.duplicada) {
    const feito = idem.responseBody as { conteudo: string; compras: PedidoCriado[] };
    if (feito.conteudo !== conteudo) throw Conflito(`Os pedidos desta revisão já foram criados (${feito.compras.map((c) => c.numero).join(', ')}). Altere por lá ou monte uma nova sugestão.`);
    return { repetido: true, compras: feito.compras };
  }
  try {
    const [filial, fornecedores, produtos, vinculos] = await Promise.all([
      prisma.filial.findFirst({ where: { id: filialId, empresaId, status: 'ATIVO' }, select: { id: true } }),
      prisma.fornecedor.findMany({ where: { empresaId, id: { in: fornecedorIds } }, select: { id: true, nome: true, nomeFantasia: true, status: true, pedidoMinimo: true, condicaoPagamento: true } }),
      prisma.produto.findMany({ where: { empresaId, id: { in: produtoIds } }, select: { id: true, nome: true, status: true, custo: true, unidade: true, unidadeBase: { select: { simbolo: true } } } }),
      prisma.fornecedorProduto.findMany({ where: { empresaId, fornecedorId: { in: fornecedorIds }, produtoId: { in: produtoIds }, status: 'ATIVO' }, select: { fornecedorId: true, produtoId: true, preco: true, ultimoPrecoCompra: true } }),
    ]);
    if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
    const forn = new Map(fornecedores.map((f) => [f.id, f]));
    const prod = new Map(produtos.map((x) => [x.id, x]));
    const vinc = new Map(vinculos.map((v) => [`${v.fornecedorId}|${v.produtoId}`, v]));
    const prontos = p.pedidos.map((ped) => {
      const f = forn.get(ped.fornecedorId);
      if (!f) throw NaoEncontrado('Fornecedor inválido para esta empresa.');
      if (!STATUS_QUE_RECEBEM_PEDIDO.includes(f.status)) throw new ErroDeNegocio(`Fornecedor ${f.status.toLowerCase()} não pode receber novos pedidos de compra.`, 422);
      const itens = ped.itens.map((i) => {
        const x = prod.get(i.produtoId);
        if (!x) throw NaoEncontrado('Produto inválido para esta empresa.');
        if (x.status !== 'ATIVO') throw new ErroDeNegocio(`O produto ${x.nome} está inativo e não pode ser pedido.`, 422);
        return { produtoId: x.id, quantidade: i.quantidade, valorUnit: precoDe(vinc.get(`${f.id}|${x.id}`), x.custo), unidadeCompra: x.unidadeBase?.simbolo ?? x.unidade, fatorAplicado: 1, quantidadeBase: i.quantidade, desconto: 0 };
      });
      return { f, itens, ...calcularTotais(itens, {}) };
    });
    const visto = new Map(p.pedidos.flatMap((x) => x.itens.map((i) => [i.produtoId, i.emPedidos] as const)));
    const compras = await prisma.$transaction(async (tx) => {
      // A trava do número vem antes da conferência: quem chegar junto espera aqui e já enxerga o pedido do outro.
      let numero = await proximoNumeroCompra(tx, empresaId);
      const agora = somar(await pedidosEmAberto(tx, empresaId, filialId, produtoIds));
      const novos = produtoIds.filter((id) => (agora.get(id) ?? 0) > visto.get(id)! + 0.0005);
      if (novos.length) throw Conflito(`Já existe um pedido mais novo com ${novos.slice(0, 3).map((id) => prod.get(id)!.nome).join(', ')}${novos.length > 3 ? ` e mais ${novos.length - 3}` : ''}. Atualize a sugestão antes de criar.`);
      const criadas: PedidoCriado[] = [];
      for (const { f, itens, valorProdutos, valorTotal } of prontos) {
        const c = await tx.compra.create({
          data: {
            empresaId, filialId, fornecedorId: f.id, numero: numero++, status: 'RASCUNHO', responsavelId: usuarioId, condPagamento: f.condicaoPagamento,
            valorProdutos, valorTotal, criadoPorId: usuarioId, atualizadoPorId: usuarioId, atualizadoEm: new Date(), origem: 'MANUAL',
            observacoes: 'Pedido montado pela Reposição inteligente e revisado antes de criar.', itens: { create: itens },
          },
        });
        criadas.push({ id: c.id, numero: numeroExibido(c.numero), fornecedor: nomeDe(f), itens: itens.length, valorTotal, abaixoDoMinimo: valorTotal < N(f.pedidoMinimo) });
      }
      // A chave é concluída junto com os pedidos: não há instante em que eles existam e ela não saiba.
      const { count } = await tx.idempotencyKey.updateMany({ where: { id: idem.id, status: 'PROCESSANDO' }, data: { status: 'CONFIRMADA', responseStatus: 201, responseBody: { conteudo, compras: criadas } as unknown as Prisma.InputJsonValue } });
      if (count !== 1) throw Conflito('Estes pedidos já foram criados por outro envio.');
      return criadas;
    }, { timeout: 30_000, maxWait: 10_000 });
    return { repetido: false, compras };
  } catch (e) {
    // Nada foi gravado: marca a chave como vencida para a mesma revisão poder tentar de novo. Só mexe se ela
    // ainda está em processamento; se esta liberação falhar, a chave vence sozinha.
    await prisma.idempotencyKey.updateMany({ where: { id: idem.id, status: 'PROCESSANDO' }, data: { updatedAt: new Date(0) } }).catch(falhaIgnorada('pedido automático: liberar a chave'));
    throw e;
  }
}
