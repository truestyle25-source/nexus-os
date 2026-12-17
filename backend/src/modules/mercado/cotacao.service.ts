/**
 * Fase 3 · 3.2 — compras de rede: cotação com vários fornecedores, comparação, fechamento
 * (gera um pedido de compra por fornecedor vencedor, no fluxo de Compras que já existe) e
 * distribuição da filial que comprou (centro de distribuição) para as lojas, usando a
 * transferência de estoque que já existe (envio → recebimento com divergência) e a NF-e de
 * transferência da Fase 2. Nada aqui duplica regra: só orquestra o que Compras e Estoque fazem.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { gerarPdf } from '../../lib/pdf.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { STATUS_QUE_RECEBEM_PEDIDO } from '../fornecedores/fornecedor-ficha.service.js';
import { calcularTotais, proximoNumeroCompra } from '../compras/compra.service.js';
import { enviarPedidoPorEmail, enviarPedidoPorWhatsApp, linkConversaWhatsApp } from '../compras/canais-envio.js';
import { transferirEstoque } from '../estoque/estoque.service.js';
import { emitirAposTransferencia } from '../fiscal/notas-avulsas.service.js';
import { zDataReal } from '../../lib/data-calendario.js';

const qtd3 = z.number().finite().positive().max(1_000_000).refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-8, 'Até 3 casas decimais.');
export const CotacaoEntrada = z.object({
  titulo: z.string().trim().min(3).max(120),
  filialCompraId: z.string().min(1),
  prazoResposta: zDataReal().optional().nullable(),
  observacoes: z.string().trim().max(500).optional().nullable(),
  fornecedorIds: z.array(z.string().min(1)).min(1, 'Escolha ao menos um fornecedor.').max(30),
  itens: z.array(z.object({
    produtoId: z.string().min(1),
    quantidade: qtd3,
    distribuicao: z.array(z.object({ filialId: z.string().min(1), quantidade: qtd3 })).max(200).default([]),
  })).min(1, 'Adicione ao menos um produto.').max(300),
});
export type CotacaoEntradaT = z.infer<typeof CotacaoEntrada>;

type Distribuicao = Array<{ filialId: string; quantidade: number; transferenciaId?: string | null }>;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const numeroCot = (n: number) => `COT-${String(n).padStart(5, '0')}`;

export async function criarCotacao(empresaId: string, usuarioId: string, d: CotacaoEntradaT) {
  const filiais = new Set((await prisma.filial.findMany({ where: { empresaId }, select: { id: true } })).map((f) => f.id));
  if (!filiais.has(d.filialCompraId)) throw NaoEncontrado('Filial de compra não encontrada.');
  const produtoIds = [...new Set(d.itens.map((i) => i.produtoId))];
  if (produtoIds.length !== d.itens.length) throw new ErroDeNegocio('Produto repetido na cotação: junte as quantidades numa linha só.', 422);
  const nProd = await prisma.produto.count({ where: { empresaId, id: { in: produtoIds } } });
  if (nProd !== produtoIds.length) throw NaoEncontrado('Produto da cotação não encontrado.');
  const forn = await prisma.fornecedor.findMany({ where: { empresaId, id: { in: d.fornecedorIds } }, select: { id: true, nome: true, status: true } });
  if (forn.length !== new Set(d.fornecedorIds).size) throw NaoEncontrado('Fornecedor não encontrado.');
  const parado = forn.find((f) => !STATUS_QUE_RECEBEM_PEDIDO.includes(f.status));
  if (parado) throw new ErroDeNegocio(`Fornecedor ${parado.nome} está ${parado.status.toLowerCase()} e não recebe pedidos.`, 422);
  for (const i of d.itens) {
    for (const x of i.distribuicao) {
      if (!filiais.has(x.filialId)) throw NaoEncontrado('Filial da distribuição não encontrada.');
      if (x.filialId === d.filialCompraId) throw new ErroDeNegocio('A filial que compra já fica com o que não for distribuído: não a coloque na distribuição.', 422);
    }
    const soma = i.distribuicao.reduce((t, x) => t + x.quantidade, 0);
    if (soma - i.quantidade > 1e-9) throw new ErroDeNegocio('A distribuição para as lojas passa da quantidade comprada.', 422);
  }
  return prisma.$transaction(async (tx) => {
    const ult = await tx.cotacao.findFirst({ where: { empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } });
    return tx.cotacao.create({
      data: {
        empresaId, numero: (ult?.numero ?? 0) + 1, titulo: d.titulo, filialCompraId: d.filialCompraId, prazoResposta: d.prazoResposta ?? null,
        observacoes: d.observacoes ?? null, criadoPorId: usuarioId,
        itens: { create: d.itens.map((i) => ({ empresaId, produtoId: i.produtoId, quantidade: i.quantidade, distribuicao: i.distribuicao as unknown as Prisma.InputJsonValue })) },
        fornecedores: { create: [...new Set(d.fornecedorIds)].map((fornecedorId) => ({ empresaId, fornecedorId })) },
      },
      include: { itens: true, fornecedores: true },
    });
  });
}

async function carregar(empresaId: string, id: string) {
  const c = await prisma.cotacao.findFirst({
    where: { id, empresaId },
    include: { itens: { include: { propostas: true } }, fornecedores: true },
  });
  if (!c) throw NaoEncontrado('Cotação não encontrada.');
  return c;
}

/** Quadro comparativo: por item, as propostas de cada fornecedor, a melhor e quanto se economiza. */
export async function quadroComparativo(empresaId: string, id: string) {
  const c = await carregar(empresaId, id);
  const [produtos, fornecedores] = await Promise.all([
    prisma.produto.findMany({ where: { empresaId, id: { in: c.itens.map((i) => i.produtoId) } }, select: { id: true, nome: true, unidade: true, custo: true } }),
    prisma.fornecedor.findMany({ where: { empresaId, id: { in: c.fornecedores.map((f) => f.fornecedorId) } }, select: { id: true, nome: true } }),
  ]);
  const nomeForn = new Map(fornecedores.map((f) => [f.id, f.nome]));
  const cfPorId = new Map(c.fornecedores.map((f) => [f.id, f]));
  const itens = c.itens.map((i) => {
    const p = produtos.find((x) => x.id === i.produtoId);
    const qtd = Number(i.quantidade);
    const propostas = i.propostas.map((pr) => {
      const cf = cfPorId.get(pr.cotacaoFornecedorId)!;
      const disp = pr.quantidadeDisponivel == null ? null : Number(pr.quantidadeDisponivel);
      return { propostaId: pr.id, cotacaoFornecedorId: cf.id, fornecedorId: cf.fornecedorId, fornecedor: nomeForn.get(cf.fornecedorId) ?? '—', precoUnitario: Number(pr.precoUnitario), atendeTudo: disp == null || disp >= qtd, quantidadeDisponivel: disp, total: r2(Number(pr.precoUnitario) * qtd), vencedora: pr.vencedora, prazoEntregaDias: cf.prazoEntregaDias, condicaoPagamento: cf.condicaoPagamento };
    }).sort((a, b) => a.precoUnitario - b.precoUnitario);
    const melhor = propostas.find((x) => x.atendeTudo) ?? null;
    const pior = propostas.length ? propostas[propostas.length - 1] : null;
    return {
      cotacaoItemId: i.id, produtoId: i.produtoId, produto: p?.nome ?? '—', unidade: p?.unidade ?? 'UN', quantidade: qtd, custoAtual: p ? Number(p.custo) : null,
      distribuicao: i.distribuicao as unknown as Distribuicao, propostas, melhor,
      economiaVsPior: melhor && pior ? r2((pior.precoUnitario - melhor.precoUnitario) * qtd) : 0,
    };
  });
  return {
    id: c.id, numero: numeroCot(c.numero), titulo: c.titulo, status: c.status, filialCompraId: c.filialCompraId, prazoResposta: c.prazoResposta,
    fornecedores: c.fornecedores.map((f) => ({ id: f.id, fornecedorId: f.fornecedorId, nome: nomeForn.get(f.fornecedorId) ?? '—', status: f.status, enviadoEm: f.enviadoEm, respondeuEm: f.respondeuEm, compraId: f.compraId })),
    itens,
    totalMelhor: r2(itens.reduce((t, i) => t + (i.melhor?.total ?? 0), 0)),
    itensSemProposta: itens.filter((i) => !i.melhor).length,
  };
}

/** Pedido de cotação para o fornecedor (texto + PDF), enviado pelo e-mail/WhatsApp que Compras já usa. */
export async function enviarCotacao(empresaId: string, usuarioId: string, id: string, canal: 'EMAIL' | 'WHATSAPP', modo: 'API' | 'CONVERSA' = 'API') {
  const c = await carregar(empresaId, id);
  if (!['ABERTA', 'ENVIADA'].includes(c.status)) throw new ErroDeNegocio('Cotação fechada ou cancelada não é enviada.', 409);
  const [empresa, produtos, fornecedores] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { nome: true, cnpj: true } }),
    prisma.produto.findMany({ where: { empresaId, id: { in: c.itens.map((i) => i.produtoId) } }, select: { id: true, nome: true, unidade: true, sku: true } }),
    prisma.fornecedor.findMany({ where: { empresaId, id: { in: c.fornecedores.map((f) => f.fornecedorId) } }, include: { contatos: { orderBy: [{ principal: 'desc' }, { createdAt: 'asc' }] } } }),
  ]);
  const linhas = c.itens.map((i) => { const p = produtos.find((x) => x.id === i.produtoId); return `• ${p?.nome ?? i.produtoId}${p?.sku ? ` (${p.sku})` : ''}: ${Number(i.quantidade)} ${p?.unidade ?? 'UN'}`; });
  const prazo = c.prazoResposta ? c.prazoResposta.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null;
  const resultados = [];
  for (const cf of c.fornecedores) {
    if (cf.status === 'RESPONDEU') continue;
    const f = fornecedores.find((x) => x.id === cf.fornecedorId);
    if (!f) continue;
    const texto = [`Olá, ${f.nomeFantasia ?? f.nome}!`, `${empresa?.nome ?? ''} pede cotação ${numeroCot(c.numero)} (${c.titulo}):`, '', ...linhas, '',
      ...(prazo ? [`Responder até ${prazo}.`] : []), 'Informe o preço unitário, a quantidade que consegue atender, o prazo de entrega e a condição de pagamento.'].join('\n');
    const pdf = gerarPdf({ titulo: `Cotação ${numeroCot(c.numero)}`, subtitulo: `${empresa?.nome ?? ''}${empresa?.cnpj ? ` · CNPJ ${empresa.cnpj}` : ''}`, blocos: texto.split('\n').map((t) => ({ texto: t || ' ' })) });
    const principal = f.contatos[0];
    const destino = canal === 'EMAIL' ? (f.emailPedidos ?? principal?.email ?? f.email ?? null) : (principal?.whatsapp || principal?.celular || f.whatsapp || f.telefone || null);
    if (!destino) { resultados.push({ fornecedor: f.nome, status: 'SEM_CONTATO' as const }); continue; }
    let status: string; let link: string | null = null; let erro: string | null = null;
    if (canal === 'EMAIL') {
      const r = await enviarPedidoPorEmail(empresaId, usuarioId, { para: destino, assunto: `Cotação ${numeroCot(c.numero)} — ${empresa?.nome ?? ''}`, html: `<p>${texto.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!)).replace(/\n/g, '<br>')}</p>`, texto, pdf: { nome: `cotacao-${c.numero}.pdf`, base64: pdf.toString('base64') } });
      status = r.status; erro = r.erro ?? null;
    } else if (modo === 'CONVERSA') {
      link = linkConversaWhatsApp(destino, texto); status = link ? 'CONVERSA_ABERTA' : 'FALHOU'; if (!link) erro = 'Telefone inválido para WhatsApp.';
    } else {
      const r = await enviarPedidoPorWhatsApp(empresaId, usuarioId, { telefone: destino, mensagem: texto, pdf: { nome: `cotacao-${c.numero}.pdf`, base64: pdf.toString('base64') } });
      status = r.status; erro = r.erro ?? null;
    }
    if (status === 'ENVIADO') await prisma.cotacaoFornecedor.update({ where: { id: cf.id }, data: { status: 'ENVIADA', enviadoEm: new Date() } });
    resultados.push({ fornecedor: f.nome, status, link, erro });
  }
  if (resultados.some((r) => r.status === 'ENVIADO') && c.status === 'ABERTA') await prisma.cotacao.update({ where: { id }, data: { status: 'ENVIADA' } });
  return { resultados };
}

export const PropostaEntrada = z.object({
  prazoEntregaDias: z.number().int().min(0).max(365).optional().nullable(),
  condicaoPagamento: z.string().trim().max(80).optional().nullable(),
  recusou: z.boolean().default(false),
  itens: z.array(z.object({ cotacaoItemId: z.string().min(1), precoUnitario: z.number().finite().positive().max(1e9), quantidadeDisponivel: z.number().finite().min(0).max(1e9).optional().nullable(), observacao: z.string().trim().max(200).optional().nullable() })).max(300).default([]),
});

/** Lança (ou corrige) a resposta de um fornecedor. Quem digita é a loja, a partir do que o fornecedor mandou. */
export async function registrarProposta(empresaId: string, cotacaoId: string, cotacaoFornecedorId: string, d: z.infer<typeof PropostaEntrada>) {
  const c = await carregar(empresaId, cotacaoId);
  if (!['ABERTA', 'ENVIADA'].includes(c.status)) throw new ErroDeNegocio('Cotação fechada ou cancelada não recebe propostas.', 409);
  const cf = c.fornecedores.find((f) => f.id === cotacaoFornecedorId);
  if (!cf) throw NaoEncontrado('Fornecedor não faz parte desta cotação.');
  const itensValidos = new Set(c.itens.map((i) => i.id));
  if (d.itens.some((i) => !itensValidos.has(i.cotacaoItemId))) throw NaoEncontrado('Item não faz parte desta cotação.');
  if (!d.recusou && !d.itens.length) throw new ErroDeNegocio('Informe o preço de ao menos um item (ou marque que o fornecedor recusou).', 422);
  await prisma.$transaction(async (tx) => {
    await tx.cotacaoFornecedor.update({ where: { id: cf.id }, data: { status: d.recusou ? 'RECUSOU' : 'RESPONDEU', respondeuEm: new Date(), prazoEntregaDias: d.prazoEntregaDias ?? null, condicaoPagamento: d.condicaoPagamento ?? null } });
    if (d.recusou) { await tx.cotacaoProposta.deleteMany({ where: { cotacaoFornecedorId: cf.id } }); return; }
    for (const i of d.itens) {
      await tx.cotacaoProposta.upsert({
        where: { cotacaoItemId_cotacaoFornecedorId: { cotacaoItemId: i.cotacaoItemId, cotacaoFornecedorId: cf.id } },
        create: { empresaId, cotacaoItemId: i.cotacaoItemId, cotacaoFornecedorId: cf.id, precoUnitario: i.precoUnitario, quantidadeDisponivel: i.quantidadeDisponivel ?? null, observacao: i.observacao ?? null },
        update: { precoUnitario: i.precoUnitario, quantidadeDisponivel: i.quantidadeDisponivel ?? null, observacao: i.observacao ?? null },
      });
    }
  });
  return quadroComparativo(empresaId, cotacaoId);
}

/**
 * Fecha a cotação: por item, vence a proposta escolhida (ou a mais barata que atende a quantidade);
 * gera UM pedido de compra (RASCUNHO, para passar pela aprovação de sempre) por fornecedor vencedor,
 * para a filial que compra. Fechar de novo não gera pedido duplicado (status FECHADA).
 */
export async function fecharCotacao(empresaId: string, usuarioId: string, id: string, escolhas: Record<string, string> = {}) {
  const quadro = await quadroComparativo(empresaId, id);
  if (!['ABERTA', 'ENVIADA'].includes(quadro.status)) throw new ErroDeNegocio('Esta cotação já foi fechada ou cancelada.', 409);
  const vencedoras: Array<{ cotacaoItemId: string; propostaId: string; cotacaoFornecedorId: string; fornecedorId: string; produtoId: string; quantidade: number; preco: number; unidade: string }> = [];
  for (const it of quadro.itens) {
    const escolhida = escolhas[it.cotacaoItemId] ? it.propostas.find((p) => p.propostaId === escolhas[it.cotacaoItemId]) : it.melhor;
    if (escolhas[it.cotacaoItemId] && !escolhida) throw NaoEncontrado('Proposta escolhida não é deste item.');
    if (!escolhida) continue; // item sem proposta fica de fora (aparece no retorno)
    vencedoras.push({ cotacaoItemId: it.cotacaoItemId, propostaId: escolhida.propostaId, cotacaoFornecedorId: escolhida.cotacaoFornecedorId, fornecedorId: escolhida.fornecedorId, produtoId: it.produtoId, quantidade: escolhida.atendeTudo ? it.quantidade : (escolhida.quantidadeDisponivel ?? it.quantidade), preco: escolhida.precoUnitario, unidade: it.unidade });
  }
  if (!vencedoras.length) throw new ErroDeNegocio('Nenhum item tem proposta: lance as respostas dos fornecedores antes de fechar.', 422);
  const porFornecedor = new Map<string, typeof vencedoras>();
  for (const v of vencedoras) porFornecedor.set(v.cotacaoFornecedorId, [...(porFornecedor.get(v.cotacaoFornecedorId) ?? []), v]);
  const compras = await prisma.$transaction(async (tx) => {
    const trava = await tx.cotacao.updateMany({ where: { id, empresaId, status: { in: ['ABERTA', 'ENVIADA'] } }, data: { status: 'FECHADA', fechadaEm: new Date(), fechadaPorId: usuarioId } });
    if (trava.count !== 1) throw new ErroDeNegocio('Esta cotação já foi fechada.', 409);
    await tx.cotacaoProposta.updateMany({ where: { empresaId, item: { cotacaoId: id } }, data: { vencedora: false } });
    await tx.cotacaoProposta.updateMany({ where: { empresaId, id: { in: vencedoras.map((v) => v.propostaId) } }, data: { vencedora: true } });
    const criadas = [];
    for (const [cfId, itens] of porFornecedor) {
      const cf = quadro.fornecedores.find((f) => f.id === cfId)!;
      const linhas = itens.map((v) => ({ produtoId: v.produtoId, quantidade: v.quantidade, unidadeCompra: v.unidade, fatorAplicado: 1, quantidadeBase: v.quantidade, valorUnit: v.preco, desconto: 0, observacao: `Cotação ${quadro.numero}` }));
      const { valorProdutos, valorTotal } = calcularTotais(linhas, {});
      const prop = quadro.itens.flatMap((i) => i.propostas).find((p) => p.cotacaoFornecedorId === cfId);
      const compra = await tx.compra.create({
        data: {
          empresaId, filialId: quadro.filialCompraId, fornecedorId: cf.fornecedorId, numero: await proximoNumeroCompra(tx, empresaId), status: 'RASCUNHO',
          responsavelId: usuarioId, condPagamento: prop?.condicaoPagamento ?? null, previsaoEntrega: prop?.prazoEntregaDias != null ? new Date(Date.now() + prop.prazoEntregaDias * 86_400_000) : null,
          observacoes: `Gerado pela cotação ${quadro.numero} (${quadro.titulo}).`, valorProdutos, valorTotal, criadoPorId: usuarioId, atualizadoPorId: usuarioId, atualizadoEm: new Date(), origem: 'MANUAL',
          itens: { create: linhas },
        },
      });
      await tx.cotacaoFornecedor.update({ where: { id: cfId }, data: { compraId: compra.id } });
      criadas.push({ compraId: compra.id, numero: compra.numero, fornecedor: cf.nome, valorTotal });
    }
    return criadas;
  });
  return { compras, itensSemProposta: quadro.itens.filter((i) => !vencedoras.some((v) => v.cotacaoItemId === i.cotacaoItemId)).map((i) => i.produto) };
}

/**
 * Distribui para as lojas o que chegou na filial que comprou: uma transferência (com NF-e de
 * transferência quando a Focus está ligada) por item e loja. Só sai o que já está no estoque da
 * filial de compra; cada linha distribuída guarda a transferência, então repetir não duplica.
 */
export async function distribuirCotacao(empresaId: string, usuarioId: string, id: string) {
  const c = await carregar(empresaId, id);
  if (c.status !== 'FECHADA') throw new ErroDeNegocio('Feche a cotação e receba a compra antes de distribuir.', 409);
  const feitas: Array<{ produtoId: string; filialId: string; quantidade: number; transferenciaId: string }> = [];
  const pendentes: Array<{ produtoId: string; filialId: string; quantidade: number; motivo: string }> = [];
  // A distribuição só sai depois que a compra do item chegou (entrada no estoque da filial que
  // compra). Antes disso a transferência levaria o estoque que já estava na loja (e emitiria a
  // NF-e de transferência de uma mercadoria que ainda não chegou).
  const compraIds = [...new Set(c.fornecedores.map((f) => f.compraId).filter((x): x is string => !!x))];
  const statusCompra = new Map((compraIds.length ? await prisma.compra.findMany({ where: { empresaId, id: { in: compraIds } }, select: { id: true, status: true } }) : []).map((x) => [x.id, String(x.status)]));
  const recebida = (st?: string) => st === 'RECEBIDA' || st === 'CONCLUIDA';
  for (const item of c.itens) {
    const dist = (item.distribuicao as unknown as Distribuicao) ?? [];
    let mudou = false;
    const vencedora = item.propostas.find((p) => p.vencedora);
    const compraId = vencedora ? c.fornecedores.find((f) => f.id === vencedora.cotacaoFornecedorId)?.compraId ?? null : null;
    if (!compraId || !recebida(statusCompra.get(compraId))) {
      for (const linha of dist) if (!linha.transferenciaId) pendentes.push({ produtoId: item.produtoId, filialId: linha.filialId, quantidade: linha.quantidade, motivo: compraId ? 'A compra deste item ainda não foi recebida. Receba a mercadoria antes de distribuir.' : 'Item sem fornecedor vencedor na cotação.' });
      continue;
    }
    for (const linha of dist) {
      if (linha.transferenciaId) continue;
      try {
        const r = await prisma.$transaction((tx) => transferirEstoque(tx, { empresaId, produtoId: item.produtoId, filialOrigemId: c.filialCompraId, filialDestinoId: linha.filialId, quantidade: linha.quantidade, usuarioId, motivo: `Distribuição da cotação ${numeroCot(c.numero)}`, origem: 'MANUAL' }));
        linha.transferenciaId = r.transferencia.id; mudou = true;
        feitas.push({ produtoId: item.produtoId, filialId: linha.filialId, quantidade: linha.quantidade, transferenciaId: r.transferencia.id });
        await emitirAposTransferencia(empresaId, r.transferencia.id, usuarioId);
      } catch (e) {
        if (!(e instanceof ErroDeNegocio)) throw e;
        pendentes.push({ produtoId: item.produtoId, filialId: linha.filialId, quantidade: linha.quantidade, motivo: e.message });
      }
    }
    if (mudou) await prisma.cotacaoItem.update({ where: { id: item.id }, data: { distribuicao: dist as unknown as Prisma.InputJsonValue } });
  }
  return { feitas, pendentes };
}

export async function listarCotacoes(empresaId: string, status?: string) {
  const lista = await prisma.cotacao.findMany({ where: { empresaId, ...(status ? { status } : {}) }, orderBy: { numero: 'desc' }, take: 200, include: { _count: { select: { itens: true, fornecedores: true } } } });
  return lista.map((c) => ({ id: c.id, numero: numeroCot(c.numero), titulo: c.titulo, status: c.status, filialCompraId: c.filialCompraId, prazoResposta: c.prazoResposta, itens: c._count.itens, fornecedores: c._count.fornecedores, criadaEm: c.createdAt, fechadaEm: c.fechadaEm }));
}

export async function cancelarCotacao(empresaId: string, id: string) {
  const r = await prisma.cotacao.updateMany({ where: { id, empresaId, status: { in: ['ABERTA', 'ENVIADA'] } }, data: { status: 'CANCELADA' } });
  if (r.count !== 1) throw new ErroDeNegocio('Só cotação aberta pode ser cancelada.', 409);
  return { ok: true };
}
