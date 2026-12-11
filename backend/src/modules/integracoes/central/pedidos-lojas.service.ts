/**
 * Importação de pedidos da Shopify e da Nuvemshop para Vendas.
 *
 * Mesmas regras do WooCommerce (woocommerce-pedidos.service.ts): item casado pelo SKU, baixa de
 * estoque na filial escolhida só para pedidos feitos depois da conexão, cancelamento devolve uma
 * vez, reimportar nunca duplica (chave "shopify:order:<loja>:<id>" / "nuvemshop:order:<loja>:<id>").
 * Cada pedido é convertido para o formato do WooCommerce e passa pela mesma função de gravação.
 *
 *  - Shopify (Admin REST, /orders.json?status=any): financial_status pending/authorized/paid/
 *    partially_paid/partially_refunded/refunded/voided; cancelled_at preenchido = cancelado.
 *  - Nuvemshop (/orders): status open/closed/cancelled; payment_status pending/authorized/paid/
 *    abandoned/refunded/voided. Carrinho abandonado não é importado.
 */
import { prisma } from '../../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../../lib/erros.js';
import { credenciaisInternas, registrarEvento } from './central.service.js';
import { importarPedidoWoo, type ItemRelatorioWoo, type PedidoWoo } from './woocommerce-pedidos.service.js';
import { ErroLoja, getNuvemshop, getShopify, normalizarLojaShopify } from './lojas-online.js';

export type CanalLoja = 'shopify' | 'nuvemshop';
const NOME: Record<CanalLoja, string> = { shopify: 'Shopify', nuvemshop: 'Nuvemshop' };

/** Data da plataforma (com fuso) → "AAAA-MM-DDTHH:mm:ss" em UTC, o formato que a importação Woo espera. */
export function paraUtcSemZona(valor: unknown): string | null {
  if (typeof valor !== 'string' || !valor) return null;
  const d = new Date(valor.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19);
}

export function pedidoShopifyParaWoo(o: any): PedidoWoo {
  const fin = String(o?.financial_status ?? '');
  const status = o?.cancelled_at ? 'cancelled'
    : fin === 'refunded' || fin === 'voided' ? 'refunded'
    : fin === 'paid' || fin === 'partially_refunded' ? 'completed'
    : 'pending';
  return {
    id: o?.id, status, currency: o?.currency, total: o?.total_price,
    date_created_gmt: paraUtcSemZona(o?.created_at), date_paid_gmt: null,
    payment_method: Array.isArray(o?.payment_gateway_names) ? o.payment_gateway_names.join(' ') : '',
    line_items: (Array.isArray(o?.line_items) ? o.line_items : []).map((l: any) => ({ sku: l?.sku ?? null, quantity: Number(l?.quantity), price: l?.price, name: String(l?.title ?? l?.name ?? ''), variacaoId: l?.variant_id != null ? String(l.variant_id) : null, anuncioId: l?.product_id != null ? String(l.product_id) : null })),
  };
}

export function pedidoNuvemshopParaWoo(o: any): PedidoWoo {
  const pag = String(o?.payment_status ?? '');
  const status = pag === 'abandoned' ? 'failed'
    : o?.status === 'cancelled' ? 'cancelled'
    : pag === 'refunded' || pag === 'voided' ? 'refunded'
    : pag === 'paid' ? 'completed'
    : 'pending';
  const nomeItem = (n: unknown) => (typeof n === 'string' ? n : String((n as any)?.pt ?? Object.values((n as any) ?? {})[0] ?? ''));
  return {
    // A chave de idempotência usa o id interno do pedido ("number" é só o número exibido).
    id: o?.id, status, currency: o?.currency, total: o?.total,
    date_created_gmt: paraUtcSemZona(o?.created_at), date_paid_gmt: null,
    payment_method: `${o?.gateway ?? ''} ${o?.payment_details?.method ?? ''}`.trim(),
    line_items: (Array.isArray(o?.products) ? o.products : []).map((l: any) => ({ sku: l?.sku ?? null, quantity: Number(l?.quantity), price: l?.price, name: nomeItem(l?.name), variacaoId: l?.variant_id != null ? String(l.variant_id) : null, anuncioId: l?.product_id != null ? String(l.product_id) : null })),
  };
}

async function buscarPedidos(canal: CanalLoja, config: Record<string, string>, segredos: Record<string, string>, limite: number): Promise<{ loja: string; pedidos: PedidoWoo[] }> {
  try {
    if (canal === 'shopify') {
      const r = await getShopify(config, segredos, `/orders.json?status=any&limit=${Math.min(250, limite)}&order=created_at+desc`);
      if (!Array.isArray(r.json?.orders)) throw new ErroDeNegocio('Resposta inesperada do Shopify ao listar pedidos.', 502);
      return { loja: normalizarLojaShopify(config.loja)!, pedidos: r.json.orders.map(pedidoShopifyParaWoo) };
    }
    const r = await getNuvemshop(config, segredos, `/orders?per_page=${Math.min(200, limite)}&sort_by=created-at-descending`);
    if (!Array.isArray(r.json)) throw new ErroDeNegocio('Resposta inesperada da Nuvemshop ao listar pedidos.', 502);
    return { loja: `loja-${config.lojaId}`, pedidos: r.json.map(pedidoNuvemshopParaWoo) };
  } catch (e) {
    if (e instanceof ErroLoja) throw new ErroDeNegocio(e.message, 502);
    throw e;
  }
}

/** Busca os pedidos mais recentes da loja e importa cada um para Vendas. */
export async function importarPedidosLoja(canal: CanalLoja, empresaId: string, usuarioId: string, filialId: string, limite = 50) {
  const cred = await credenciaisInternas(empresaId, canal);
  if (!cred || cred.status !== 'CONECTADO') throw new ErroDeNegocio(`${NOME[canal]} não está conectado na Central de Integrações.`, 409);
  const filial = await prisma.filial.findFirst({ where: { id: filialId, empresaId, status: 'ATIVO' }, select: { id: true, fusoHorario: true, empresa: { select: { fusoHorario: true } } } });
  if (!filial) throw NaoEncontrado('Filial não encontrada ou inativa.');
  const reg = await prisma.integracaoExterno.findUniqueOrThrow({ where: { id: cred.id }, select: { conectadoEm: true } });
  const fuso = filial.fusoHorario ?? filial.empresa.fusoHorario ?? null;
  const teto = Math.min(Math.max(limite, 1), 200);
  const inicio = Date.now();
  const { loja, pedidos } = await buscarPedidos(canal, cred.config, cred.segredos, teto);
  const relatorio: ItemRelatorioWoo[] = [];
  for (const p of pedidos.slice(0, teto)) {
    relatorio.push(await importarPedidoWoo({ empresaId, filialId, usuarioId, loja, inicioIntegracao: reg.conectadoEm, fusoHorario: fuso, pedido: p, canal: { prefixo: canal, nome: NOME[canal] } }));
  }
  const conta = (a: ItemRelatorioWoo['acao']) => relatorio.filter((x) => x.acao === a).length;
  const resumo = { consultados: relatorio.length, importados: conta('importada'), atualizados: conta('atualizada'), duplicados: conta('duplicada'), semVinculo: conta('semVinculoProduto'), ignorados: conta('ignorado') + conta('moedaNaoSuportada'), erros: conta('erro') };
  await prisma.integracaoExterno.update({ where: { id: cred.id }, data: { ultimoSyncEm: new Date() } });
  await registrarEvento({ empresaId, provedor: canal, operacao: 'SINCRONIZAR', ok: resumo.erros === 0, codigoErro: resumo.erros ? 'PEDIDOS_COM_ERRO' : null, mensagem: `Pedidos: ${resumo.importados} importado(s), ${resumo.atualizados} atualizado(s), ${resumo.duplicados} já existente(s), ${resumo.semVinculo} sem produto.`, duracaoMs: Date.now() - inicio, usuarioId });
  return { resumo, relatorio };
}
