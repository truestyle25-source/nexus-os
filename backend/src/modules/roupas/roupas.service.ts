/**
 * Etapa E (roupas e calçados): grade de tamanho e cor, troca/devolução com vale-troca e
 * comissão de vendedor.
 *
 * GRADE: cada combinação tamanho × cor é um produto próprio ligado ao modelo (gradePaiId).
 * Assim estoque por loja, código de barras, caixa, NFC-e e marketplaces continuam iguais,
 * sem nenhuma mudança no caminho da venda.
 */
import { randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { comRetryDeConcorrencia } from '../../lib/retry-concorrencia.js';
import { criarEstoqueParaProduto } from '../estoque/estoque.service.js';
import { devolverItensAoEstoque } from '../vendas/estoque-da-venda.service.js';
import { situacaoPixDaVenda } from '../payments/pix-devolucao.js';
import { FORMA_ABATIMENTO } from '../../lib/crediario-no-caixa.js';
import { abaterCrediarioDaVenda } from './crediario.service.js';

type Tx = Prisma.TransactionClient;
const DIA = 86_400_000;
const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Ordem natural dos tamanhos (PP < P < M < G < GG < XG; números em ordem). */
const ORDEM_LETRAS = ['RN', 'PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'EG', 'EGG', 'U', 'ÚNICO'];
export function ordenarTamanhos(t: string[]): string[] {
  const peso = (x: string) => {
    const n = Number(x.replace(',', '.'));
    if (Number.isFinite(n)) return 1000 + n;
    const i = ORDEM_LETRAS.indexOf(x.toUpperCase());
    return i >= 0 ? i : 5000;
  };
  return [...t].sort((a, b) => peso(a) - peso(b) || a.localeCompare(b));
}

function limparLista(v: string[], max: number): string[] {
  return [...new Set(v.map((x) => x.trim().slice(0, 20)).filter(Boolean))].slice(0, max);
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const pedacoSku = (s: string) => semAcento(s).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'X';

export function eanComDv(doze: string): string {
  const soma = doze.split('').reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return doze + String((10 - (soma % 10)) % 10);
}

/** EAN-13 de uso interno (prefixo 29, faixa de circulação restrita), único na empresa. */
async function novoEanInterno(tx: Tx, empresaId: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const ean = eanComDv('29' + String(randomInt(0, 10_000_000_000)).padStart(10, '0'));
    const usado = await tx.produto.findFirst({ where: { empresaId, codigoBarras: ean }, select: { id: true } })
      ?? await tx.produtoCodigoBarras.findFirst({ where: { empresaId, codigo: ean }, select: { id: true } });
    if (!usado) return ean;
  }
  throw new ErroDeNegocio('Não consegui gerar um código de barras livre. Tente de novo.', 500);
}

export async function gerarGrade(p: {
  empresaId: string; usuarioId: string; paiId: string; tamanhos: string[]; cores: string[];
  precoVenda?: number | null; gerarCodigos: boolean; colecao?: string | null;
}) {
  const tamanhos = ordenarTamanhos(limparLista(p.tamanhos, 20));
  const cores = limparLista(p.cores.length ? p.cores : ['Única'], 30);
  if (!tamanhos.length) throw new ErroDeNegocio('Informe ao menos um tamanho.', 422);
  if (tamanhos.length * cores.length > 300) throw new ErroDeNegocio('Grade grande demais (máximo de 300 combinações).', 422);
  return prisma.$transaction(async (tx) => {
    const pai = await tx.produto.findFirst({ where: { id: p.paiId, empresaId: p.empresaId }, include: { fiscal: true } });
    if (!pai) throw NaoEncontrado('Produto não encontrado.');
    if (pai.gradePaiId) throw new ErroDeNegocio('Este produto já é uma variação. Abra a grade pelo modelo.', 422);
    const existentes = await tx.produto.findMany({ where: { empresaId: p.empresaId, gradePaiId: pai.id }, select: { gradeTamanho: true, gradeCor: true } });
    const ja = new Set(existentes.map((e) => `${e.gradeTamanho}|${e.gradeCor}`));
    const baseSku = pai.sku || pai.referencia || pai.id.slice(-6).toUpperCase();
    const criados: Array<{ id: string; nome: string; sku: string | null; codigoBarras: string | null }> = [];
    for (const cor of cores) {
      for (const tam of tamanhos) {
        if (ja.has(`${tam}|${cor}`)) continue;
        const sku = `${baseSku}-${pedacoSku(cor)}-${pedacoSku(tam)}`.slice(0, 60);
        if (await tx.produto.findFirst({ where: { empresaId: p.empresaId, sku }, select: { id: true } })) throw Conflito(`Já existe um produto com o código ${sku}.`);
        const codigoBarras = p.gerarCodigos ? await novoEanInterno(tx, p.empresaId) : null;
        const preco = p.precoVenda ?? Number(pai.precoVenda);
        const v = await tx.produto.create({
          data: {
            empresaId: p.empresaId, nome: `${pai.nome} ${cor === 'Única' ? '' : `${cor} `}${tam}`.replace(/\s+/g, ' ').trim(),
            sku, codigoBarras, categoriaId: pai.categoriaId, fornecedorId: pai.fornecedorId, tipoProdutoId: pai.tipoProdutoId, unidadeBaseId: pai.unidadeBaseId,
            marca: pai.marca, referencia: pai.referencia, fabricante: pai.fabricante, ncm: pai.ncm, custo: pai.custo, precoVenda: preco,
            margem: preco > 0 ? arred2(((preco - Number(pai.custo)) / preco) * 100) : 0, unidade: pai.unidade, comissaoPercentual: pai.comissaoPercentual,
            mostrarNoClube: pai.mostrarNoClube, imagem: pai.imagem, imagemChave: pai.imagemChave, descricao: pai.descricao,
            gradePaiId: pai.id, gradeTamanho: tam, gradeCor: cor, colecao: p.colecao ?? pai.colecao, origem: 'MANUAL',
          },
          select: { id: true, nome: true, sku: true, codigoBarras: true },
        });
        if (pai.fiscal) {
          const { id: _id, produtoId: _p, empresaId: _e, ...fiscal } = pai.fiscal as any;
          await tx.produtoFiscal.create({ data: { ...fiscal, empresaId: p.empresaId, produtoId: v.id } });
        }
        if (codigoBarras) await tx.produtoCodigoBarras.create({ data: { empresaId: p.empresaId, produtoId: v.id, codigo: codigoBarras, tipo: 'INTERNO', principal: true, descricao: 'Grade' } });
        await criarEstoqueParaProduto(tx, p.empresaId, v.id);
        criados.push(v);
      }
    }
    // O modelo deixa de aparecer no caixa: vende-se a variação (tamanho/cor).
    await tx.produto.update({ where: { id: pai.id }, data: { disponivelPdv: false, ...(p.colecao ? { colecao: p.colecao } : {}) } });
    const estoquePai = await tx.estoque.aggregate({ where: { empresaId: p.empresaId, produtoId: pai.id }, _sum: { quantidade: true } });
    return {
      criados: criados.length, ignorados: tamanhos.length * cores.length - criados.length, variacoes: criados,
      aviso: Number(estoquePai._sum.quantidade ?? 0) > 0 ? 'O modelo ainda tem estoque próprio. Transfira esse estoque para as variações por ajuste de estoque.' : null,
    };
  }, { timeout: 60_000 });
}

/** Grade em forma de tabela: tamanhos × cores, com estoque e vendas de 90 dias de cada célula. */
export async function matrizDaGrade(empresaId: string, paiId: string, filialId?: string) {
  const pai = await prisma.produto.findFirst({ where: { id: paiId, empresaId }, select: { id: true, nome: true, precoVenda: true, colecao: true, gradePaiId: true } });
  if (!pai) throw NaoEncontrado('Produto não encontrado.');
  const modeloId = pai.gradePaiId ?? pai.id;
  const variacoes = await prisma.produto.findMany({ where: { empresaId, gradePaiId: modeloId }, select: { id: true, nome: true, sku: true, codigoBarras: true, gradeTamanho: true, gradeCor: true, precoVenda: true, status: true } });
  const ids = variacoes.map((v) => v.id);
  const [estoques, vendidos] = await Promise.all([
    prisma.estoque.groupBy({ by: ['produtoId'], where: { empresaId, produtoId: { in: ids.length ? ids : ['-'] }, ...(filialId ? { filialId } : {}) }, _sum: { quantidade: true } }),
    ids.length ? prisma.$queryRaw<Array<{ produtoId: string; qtd: number }>>(Prisma.sql`
      SELECT vi."produtoId", SUM(vi."quantidade")::float8 AS qtd FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId"
      WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${new Date(Date.now() - 90 * DIA)}
        AND vi."produtoId" IN (${Prisma.join(ids)}) ${filialId ? Prisma.sql`AND v."filialId" = ${filialId}` : Prisma.empty}
      GROUP BY vi."produtoId"`) : Promise.resolve([]),
  ]);
  const est = new Map(estoques.map((e) => [e.produtoId, Number(e._sum.quantidade ?? 0)]));
  const ven = new Map(vendidos.map((v) => [v.produtoId, Number(v.qtd)]));
  const tamanhos = ordenarTamanhos([...new Set(variacoes.map((v) => v.gradeTamanho ?? '?'))]);
  const cores = [...new Set(variacoes.map((v) => v.gradeCor ?? '?'))].sort((a, b) => a.localeCompare(b));
  const modelo = pai.gradePaiId ? await prisma.produto.findFirst({ where: { id: modeloId, empresaId }, select: { nome: true, colecao: true } }) : pai;
  return {
    modeloId, nome: modelo?.nome ?? pai.nome, colecao: modelo?.colecao ?? null, tamanhos, cores,
    celulas: variacoes.map((v) => ({
      produtoId: v.id, nome: v.nome, sku: v.sku, codigoBarras: v.codigoBarras, tamanho: v.gradeTamanho, cor: v.gradeCor,
      preco: Number(v.precoVenda), ativo: v.status === 'ATIVO', estoque: est.get(v.id) ?? 0, vendidos90: ven.get(v.id) ?? 0,
    })),
    totais: { estoque: [...est.values()].reduce((s, x) => s + x, 0), vendidos90: [...ven.values()].reduce((s, x) => s + x, 0) },
  };
}

// ---------------------------------------------------------------------------
// Troca e devolução
// ---------------------------------------------------------------------------

async function novoCodigoVale(tx: Tx, empresaId: string) {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 20; i++) {
    let c = 'VT-';
    for (let j = 0; j < 8; j++) c += alfabeto[randomInt(0, alfabeto.length)];
    if (!(await tx.valeTroca.findFirst({ where: { empresaId, codigo: c }, select: { id: true } }))) return c;
  }
  throw new ErroDeNegocio('Não consegui gerar o código do vale. Tente de novo.', 500);
}

export type DestinoDevolucao = 'VALE_TROCA' | 'DINHEIRO' | 'PIX';
/** Gravado quando a devolução inteira abateu a dívida do crediário e nada foi entregue ao cliente. */
const SO_CREDIARIO = 'CREDIARIO';

export interface PedidoDevolucao {
  empresaId: string; usuarioId: string; vendaId: string; itens: Array<{ produtoId: string; quantidade: number }>; motivo: string; validadeDias?: number;
  /** 10/12: como o cliente recebe o valor. Padrão: vale-troca (como antes). */
  destino?: DestinoDevolucao;
  /** Supervisor que autorizou a saída de dinheiro/PIX (quando o operador não é gestor). */
  autorizadoPorId?: string | null;
  /** PIX: a chave da devolução já feita no provedor (ver pix-devolucao.ts). */
  chavePix?: string;
  /** Chamado dentro da transação, antes de concluir (ex.: gastar a autorização do supervisor). */
  aoConcluir?: (tx: Tx) => Promise<void>;
}

/** Erro de propósito para desfazer a simulação (a transação roda inteira e volta atrás). */
class SimulacaoDevolucao extends Error {
  constructor(public resultado: { valor: number; aEntregar: number; anteriores: number }) { super('simulação'); }
}

/**
 * Quanto da venda o cliente pagou de verdade (e ainda não recebeu de volta em dinheiro ou PIX).
 * Vale-troca e crediário não são dinheiro que entrou: a parte paga assim só volta em vale. No
 * crediário, contam as parcelas já recebidas.
 */
async function pagoADevolver(tx: Tx, empresaId: string, venda: { id: string; total: unknown }): Promise<number> {
  const [pagamentos, recebido, devolvido] = await Promise.all([
    tx.vendaPagamento.findMany({ where: { vendaId: venda.id }, select: { forma: true, valor: true, referencia: true } }),
    tx.crediarioRecebimento.aggregate({ where: { empresaId, estornadoEm: null, forma: { not: FORMA_ABATIMENTO }, parcela: { contrato: { vendaId: venda.id } } }, _sum: { principal: true } }),
    // O que já saiu em dinheiro ou PIX (a parte abatida do crediário tem outra categoria).
    tx.financeiro.aggregate({ where: { empresaId, vendaId: venda.id, tipo: 'DESPESA', categoria: 'devolucoes', status: { not: 'CANCELADO' } }, _sum: { valor: true } }),
  ]);
  const semDinheiro = pagamentos.filter((x) => x.forma === 'OUTRO' && /^(VT-|CRED-)/i.test(x.referencia?.trim() ?? '')).reduce((s, x) => s + Number(x.valor), 0);
  return arred2(Math.max(0, Number(venda.total) - semDinheiro + Number(recebido._sum.principal ?? 0) - Number(devolvido._sum.valor ?? 0)));
}

/**
 * Núcleo da devolução, dentro de uma transação: volta ao estoque (DEVOLUCAO) e entrega o
 * valor pago pelas peças (descontos proporcionais). Na compra no crediário, o valor abate primeiro
 * o que o cliente ainda deve desta venda; só o que sobra vai pelo destino escolhido:
 *  - VALE_TROCA: gera o vale (como sempre foi);
 *  - DINHEIRO: sai da gaveta aberta de quem devolve, como ESTORNO (com saldo suficiente);
 *  - PIX: o PIX já foi devolvido pelo provedor antes (fora da transação); aqui só registra.
 * DINHEIRO e PIX também lançam a devolução no financeiro (despesa "devolucoes").
 */
async function devolverNaTransacao(tx: Tx, p: PedidoDevolucao, simular: boolean) {
  const destino = p.destino ?? 'VALE_TROCA';
  const agora = new Date();
  // D4 (SIM-C) — trava a linha da venda: duas trocas simultâneas (ou troca e cancelamento)
  // passam uma de cada vez, e a segunda já enxerga o que a primeira devolveu.
  const trava = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Venda" WHERE "id" = ${p.vendaId} AND "empresaId" = ${p.empresaId} FOR UPDATE`;
  if (!trava.length) throw NaoEncontrado('Venda não encontrada.');
  const venda = await tx.venda.findFirst({ where: { id: p.vendaId, empresaId: p.empresaId }, include: { itens: true } });
  if (!venda) throw NaoEncontrado('Venda não encontrada.');
  if (venda.status !== 'FINALIZADA') throw Conflito('Só dá para trocar itens de uma venda finalizada.');
  const anteriores = await tx.devolucaoVenda.findMany({ where: { empresaId: p.empresaId, vendaId: venda.id }, select: { itens: true } });
  const jaDevolvido = new Map<string, number>();
  for (const d of anteriores) for (const i of d.itens as Array<{ produtoId: string; quantidade: number }>) jaDevolvido.set(i.produtoId, (jaDevolvido.get(i.produtoId) ?? 0) + Number(i.quantidade));
  const subtotalVenda = venda.itens.reduce((s, i) => s + Number(i.total), 0);
  const fatorGeral = subtotalVenda > 0 ? Number(venda.total) / subtotalVenda : 1;
  const linhas: Array<{ produtoId: string; nome: string; quantidade: number; valor: number }> = [];
  const nomes = new Map((await tx.produto.findMany({ where: { empresaId: p.empresaId, id: { in: p.itens.map((i) => i.produtoId) } }, select: { id: true, nome: true } })).map((x) => [x.id, x.nome]));
  // O mesmo produto pode vir em mais de uma linha: soma antes de conferir o limite.
  const pedidos = new Map<string, number>();
  for (const i of p.itens) pedidos.set(i.produtoId, Math.round(((pedidos.get(i.produtoId) ?? 0) + i.quantidade) * 1000) / 1000);
  const voltas: Array<{ produtoId: string; quantidade: number; vendida: number; jaDevolvida: number }> = [];
  for (const pedido of [...pedidos].map(([produtoId, quantidade]) => ({ produtoId, quantidade }))) {
    const itensDoProduto = venda.itens.filter((i) => i.produtoId === pedido.produtoId);
    const vendida = itensDoProduto.reduce((s, i) => s + Number(i.quantidade), 0);
    if (!vendida) throw new ErroDeNegocio('Este produto não está nesta venda.', 422);
    const pode = vendida - (jaDevolvido.get(pedido.produtoId) ?? 0);
    if (!(pedido.quantidade > 0) || pedido.quantidade > pode + 1e-9) throw new ErroDeNegocio(`${nomes.get(pedido.produtoId) ?? 'Produto'}: dá para devolver no máximo ${pode}.`, 422);
    const totalLinha = itensDoProduto.reduce((s, i) => s + Number(i.total), 0);
    const valor = arred2((totalLinha / vendida) * pedido.quantidade * fatorGeral);
    linhas.push({ produtoId: pedido.produtoId, nome: nomes.get(pedido.produtoId) ?? '', quantidade: pedido.quantidade, valor });
    voltas.push({ produtoId: pedido.produtoId, quantidade: pedido.quantidade, vendida, jaDevolvida: jaDevolvido.get(pedido.produtoId) ?? 0 });
  }
  await devolverItensAoEstoque(tx, { venda, usuarioId: p.usuarioId, motivo: `Troca/devolução da venda ${venda.id.slice(-8)}: ${p.motivo}`, itens: voltas });
  const valor = arred2(linhas.reduce((s, l) => s + l.valor, 0));
  if (!(valor > 0)) throw new ErroDeNegocio('Estes itens não têm valor a devolver.', 422);
  const vendidoTotal = venda.itens.reduce((s, i) => s + Number(i.quantidade), 0);
  const devolvidoTotal = [...jaDevolvido.values(), ...pedidos.values()].reduce((s, q) => s + q, 0);
  const abatimento = await abaterCrediarioDaVenda(tx, {
    empresaId: p.empresaId, vendaId: venda.id, valor, devolveuTudo: devolvidoTotal >= vendidoTotal - 1e-6, usuarioId: p.usuarioId, chave: `DEV:${venda.id}:${anteriores.length + 1}`,
  });
  const aEntregar = arred2(valor - (abatimento?.coberto ?? 0));
  if (destino !== 'VALE_TROCA' && aEntregar > 0) {
    const pago = await pagoADevolver(tx, p.empresaId, venda);
    if (aEntregar > pago + 0.005) {
      throw new ErroDeNegocio(`Desta venda, só R$ ${pago.toFixed(2).replace('.', ',')} podem voltar em dinheiro ou PIX: o restante foi pago com vale-troca ou já foi devolvido. Devolva em vale-troca.`, 422);
    }
  }

  let vale: { id: string; codigo: string; saldo: unknown; validade: Date | null } | null = null;
  let caixaId: string | null = null;
  if (!(aEntregar > 0)) {
    // Tudo abatido da dívida: não há vale, dinheiro nem PIX a entregar.
  } else if (destino === 'VALE_TROCA') {
    vale = await tx.valeTroca.create({
      data: {
        empresaId: p.empresaId, codigo: await novoCodigoVale(tx, p.empresaId), clienteId: venda.clienteId, valorOriginal: aEntregar, saldo: aEntregar,
        validade: p.validadeDias ? new Date(agora.getTime() + p.validadeDias * DIA) : null, vendaOrigemId: venda.id, criadoPorId: p.usuarioId,
      },
    });
  } else if (destino === 'DINHEIRO') {
    const caixa = await tx.caixa.findFirst({ where: { empresaId: p.empresaId, usuarioId: p.usuarioId, status: 'ABERTO' }, select: { id: true, saldo: true } });
    if (!caixa) throw new ErroDeNegocio('Abra o seu caixa para devolver o dinheiro ao cliente.', 422);
    // Trava a gaveta e confere o saldo na hora da saída (dois estornos ao mesmo tempo não passam do que há).
    const saiu = await tx.caixa.updateMany({ where: { id: caixa.id, status: 'ABERTO', saldo: { gte: aEntregar } }, data: { saldo: { decrement: aEntregar } } });
    if (!saiu.count) throw new ErroDeNegocio(`Não há dinheiro suficiente na gaveta para devolver R$ ${aEntregar.toFixed(2)}.`, 422);
    await tx.movimentacaoCaixa.create({ data: { caixaId: caixa.id, vendaId: venda.id, tipo: 'ESTORNO', valor: aEntregar, motivo: `Devolução de itens: ${p.motivo}`.slice(0, 255), usuarioId: p.usuarioId, origem: 'AUTOMATICO', autorizadoPorId: p.autorizadoPorId ?? null } });
    caixaId = caixa.id;
  } else if (!simular) {
    // PIX: a devolução já foi aceita pelo provedor com esta chave e este valor.
    if (!p.chavePix) throw new ErroDeNegocio('Devolução de PIX sem confirmação do provedor.', 422);
    const feitas = await tx.pixDevolucao.findMany({ where: { empresaId: p.empresaId, vendaId: venda.id, chave: { startsWith: `${p.empresaId}:${p.chavePix}:` }, status: { in: ['CONCLUIDA', 'EM_PROCESSAMENTO'] } }, select: { valor: true } });
    const devolvido = arred2(feitas.reduce((s, f) => s + Number(f.valor), 0));
    if (Math.abs(devolvido - aEntregar) > 0.005) throw Conflito('A venda mudou enquanto o PIX era devolvido. Confira as devoluções da venda antes de tentar de novo.');
  }

  if (simular) throw new SimulacaoDevolucao({ valor, aEntregar, anteriores: anteriores.length });

  const comoFoi = aEntregar > 0 ? destino : SO_CREDIARIO;
  const dev = await tx.devolucaoVenda.create({
    data: {
      empresaId: p.empresaId, vendaId: venda.id, itens: linhas as any, valor, motivo: p.motivo.slice(0, 200), destino: comoFoi, valeTrocaId: vale?.id ?? null,
      usuarioId: p.usuarioId, caixaId, autorizadoPorId: p.autorizadoPorId ?? null,
    },
  });
  if (destino !== 'VALE_TROCA' && aEntregar > 0) {
    await tx.financeiro.create({
      data: {
        empresaId: p.empresaId, filialId: venda.filialId, tipo: 'DESPESA', categoria: 'devolucoes', descricao: `Devolução da venda ${venda.id} (${destino === 'PIX' ? 'PIX' : 'dinheiro'}): ${p.motivo}`.slice(0, 255),
        valor: aEntregar, status: 'PAGO', vendaId: venda.id, origem: 'MANUAL', pagoEm: agora,
      },
    });
  }
  if (p.aoConcluir) await p.aoConcluir(tx);
  if (destino === 'PIX' && p.chavePix) {
    await tx.pixDevolucao.updateMany({ where: { empresaId: p.empresaId, chave: { startsWith: `${p.empresaId}:${p.chavePix}:` }, status: { not: 'FALHOU' } }, data: { devolucaoVendaId: dev.id } });
  }
  return {
    devolucaoId: dev.id, valor, entregue: aEntregar, destino: comoFoi, itens: linhas,
    abatimento: abatimento ? { valor: abatimento.valor, saldoRestante: abatimento.saldoRestante, contrato: abatimento.contrato, cobrancaEmAberto: abatimento.cobrancaEmAberto } : null,
    vale: vale ? { codigo: vale.codigo, saldo: Number(vale.saldo), validade: vale.validade } : null,
    estorno: caixaId ? { dinheiro: aEntregar, caixaId } : null,
  };
}

/** Roda a devolução inteira e desfaz tudo: devolve o valor exato e quantas devoluções a venda já tinha. */
export async function simularDevolucao(p: PedidoDevolucao): Promise<{ valor: number; aEntregar: number; anteriores: number }> {
  try {
    await comRetryDeConcorrencia(() => prisma.$transaction((tx) => devolverNaTransacao(tx, p, true)));
  } catch (e) {
    if (e instanceof SimulacaoDevolucao) return e.resultado;
    throw e;
  }
  throw new Error('simulação da devolução não concluiu');
}

/**
 * Cliente devolve peças de uma venda: volta ao estoque (DEVOLUCAO) e recebe o valor pago por
 * elas em vale-troca, dinheiro (gaveta) ou PIX (já devolvido pelo provedor; ver a rota).
 */
export async function devolverItens(p: PedidoDevolucao) {
  return comRetryDeConcorrencia(() => prisma.$transaction((tx) => devolverNaTransacao(tx, p, false)));
}

/** O que ainda dá para devolver de uma venda (para a tela de troca). */
export async function itensDevolviveis(empresaId: string, vendaId: string) {
  const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId }, include: { itens: true, cliente: { select: { nome: true } } } });
  if (!venda) throw NaoEncontrado('Venda não encontrada.');
  const anteriores = await prisma.devolucaoVenda.findMany({ where: { empresaId, vendaId }, select: { itens: true } });
  const ja = new Map<string, number>();
  for (const d of anteriores) for (const i of d.itens as Array<{ produtoId: string; quantidade: number }>) ja.set(i.produtoId, (ja.get(i.produtoId) ?? 0) + Number(i.quantidade));
  const porProduto = new Map<string, { quantidade: number; total: number }>();
  for (const i of venda.itens) {
    const a = porProduto.get(i.produtoId) ?? { quantidade: 0, total: 0 };
    porProduto.set(i.produtoId, { quantidade: a.quantidade + Number(i.quantidade), total: a.total + Number(i.total) });
  }
  const nomes = new Map((await prisma.produto.findMany({ where: { empresaId, id: { in: [...porProduto.keys()] } }, select: { id: true, nome: true } })).map((x) => [x.id, x.nome]));
  const [pix, noCrediario] = await Promise.all([
    situacaoPixDaVenda(empresaId, vendaId),
    prisma.crediarioParcela.aggregate({ where: { empresaId, status: 'ABERTA', contrato: { vendaId, status: 'ABERTO' } }, _sum: { valor: true, valorPago: true } }),
  ]);
  return {
    id: venda.id, status: venda.status, data: venda.createdAt, total: Number(venda.total), cliente: venda.cliente?.nome ?? null,
    // 10/12: quanto ainda dá para devolver em PIX pelo provedor (destino PIX).
    pix: { recebido: pix.recebido, devolvido: pix.devolvido, devolvivel: pix.devolvivelAutomatico, semProvedor: pix.semProvedor },
    // Dívida desta venda no crediário: a devolução abate dela primeiro.
    crediarioEmAberto: arred2(Number(noCrediario._sum.valor ?? 0) - Number(noCrediario._sum.valorPago ?? 0)),
    itens: [...porProduto.entries()].map(([produtoId, v]) => ({
      produtoId, nome: nomes.get(produtoId) ?? 'Produto', vendida: v.quantidade, precoMedio: v.quantidade ? arred2(v.total / v.quantidade) : 0,
      jaDevolvida: ja.get(produtoId) ?? 0, podeDevolver: Math.max(0, v.quantidade - (ja.get(produtoId) ?? 0)),
    })),
  };
}

export async function consultarVale(empresaId: string, codigo: string) {
  const v = await prisma.valeTroca.findFirst({ where: { empresaId, codigo: codigo.trim().toUpperCase() } });
  if (!v) throw NaoEncontrado('Vale-troca não encontrado.');
  const vencido = v.validade != null && v.validade < new Date();
  return { codigo: v.codigo, saldo: Number(v.saldo), valorOriginal: Number(v.valorOriginal), status: vencido && v.status === 'ATIVO' ? 'VENCIDO' : v.status, validade: v.validade };
}

/**
 * Usa vale-troca como pagamento DENTRO da transação da venda. Baixa condicional
 * (saldo suficiente, ativo, no prazo): dois caixas não gastam o mesmo saldo.
 */
export async function usarValesNaVenda(tx: Tx, empresaId: string, pagamentos: Array<{ forma: string; valor: number; referencia?: string | null }>) {
  for (const p of pagamentos) {
    if (p.forma !== 'OUTRO' || !p.referencia || !/^VT-/i.test(p.referencia.trim())) continue;
    const codigo = p.referencia.trim().toUpperCase();
    const valor = arred2(p.valor);
    const r = await tx.valeTroca.updateMany({
      where: { empresaId, codigo, status: 'ATIVO', saldo: { gte: valor }, OR: [{ validade: null }, { validade: { gte: new Date() } }] },
      data: { saldo: { decrement: valor } },
    });
    if (!r.count) throw Conflito(`Vale-troca ${codigo} sem saldo suficiente, vencido ou inexistente.`);
    await tx.valeTroca.updateMany({ where: { empresaId, codigo, saldo: { lte: 0 } }, data: { status: 'USADO' } });
  }
}

/**
 * D5 (SIM-C) — cancelamento de venda paga com vale-troca: o valor pago com cada vale volta
 * para o saldo dele, e um vale que tinha zerado (USADO) volta a valer. Roda dentro da
 * transação do cancelamento.
 */
export async function devolverValesDaVenda(tx: Tx, empresaId: string, pagamentos: Array<{ forma: string; valor: unknown; referencia?: string | null }>) {
  for (const p of pagamentos) {
    if (p.forma !== 'OUTRO' || !p.referencia || !/^VT-/i.test(p.referencia.trim())) continue;
    const codigo = p.referencia.trim().toUpperCase();
    const valor = arred2(Number(p.valor));
    if (!(valor > 0)) continue;
    await tx.valeTroca.updateMany({ where: { empresaId, codigo, status: { in: ['ATIVO', 'USADO'] } }, data: { saldo: { increment: valor } } });
    await tx.valeTroca.updateMany({ where: { empresaId, codigo, status: 'USADO', saldo: { gt: 0 } }, data: { status: 'ATIVO' } });
  }
}

// ---------------------------------------------------------------------------
// Comissão
// ---------------------------------------------------------------------------

// Comissão: ver vendedores.service.ts (Fase 6: regras por faixa/categoria e ranking).
