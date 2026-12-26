/**
 * Três regras decididas pelo dono em 26/12/2026:
 *  - pedido de loja online pago gera lançamento no Financeiro;
 *  - devolução de compra no crediário abate primeiro a dívida;
 *  - pagamento parcial de parcela entra no fluxo de caixa no dia em que foi recebido.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { SEM_BANCO, montarLoja } from './helpers/auditoria-app.js';
import { prisma } from '../src/lib/prisma.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { crediarioCondicionalRoutes } from '../src/modules/roupas/crediario-condicional.routes.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { apurarDre } from '../src/modules/gestao/dre.service.js';
import { importarPedidoWoo } from '../src/modules/integracoes/central/woocommerce-pedidos.service.js';
import { importarPedidoML } from '../src/modules/integracoes/mercadolivre-sync.service.js';
import { aplicarPagamento } from '../src/modules/integracoes/central/cobrancas.service.js';
import { limparCacheParametros } from '../src/modules/parametros/parametros.service.js';

const DIA = 86_400_000;
type Loja = Awaited<ReturnType<typeof montarLoja>> & { caixaId: string };
const lojas: Loja[] = [];
/** Cada teste usa uma empresa própria: os totais conferidos são só os dele. */
async function novaLoja(): Promise<Loja> {
  const L = await montarLoja([vendasRoutes, pdvRoutes, roupasRoutes, crediarioCondicionalRoutes, gestaoRoutes]) as Loja;
  L.caixaId = await L.abrirCaixa(L.gerente, 500);
  lojas.push(L);
  return L;
}
after(async () => { for (const L of lojas) await L.fechar(); });

const vender = async (L: Loja, itens: any[], pagamentos: any[], extra: any = {}) => {
  const r = await L.chamar(L.gerente, 'POST', '/vendas', { filialId: L.loja.id, caixaId: L.caixaId, origem: 'PDV', formaPagamento: pagamentos[0].forma, itens, pagamentos, ...extra });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  return (r.b.venda ?? r.b).id as string;
};
const devolver = (L: Loja, vendaId: string, itens: any[], destino = 'VALE_TROCA') => L.chamar(L.gerente, 'POST', `/vendas/${vendaId}/devolucao`, { itens, motivo: 'devolução de teste', destino });
const cliente = async (L: Loja) => {
  const c = await prisma.cliente.create({ data: { empresaId: L.empresaId, nome: 'Cliente do crediário' } });
  assert.equal((await L.chamar(L.gerente, 'PUT', `/crediario/clientes/${c.id}`, { limite: 5000, rendaInformada: 9000 })).s, 200);
  return c.id;
};
const contratoDe = (vendaId: string) => prisma.crediarioContrato.findFirstOrThrow({ where: { vendaId }, include: { itens: { orderBy: { numero: 'asc' }, include: { recebimentos: true } } } });
const fluxo = async (L: Loja, de = -1, ate = 1) => {
  const q = new URLSearchParams({ periodoInicio: new Date(Date.now() + de * DIA).toISOString(), periodoFim: new Date(Date.now() + ate * DIA).toISOString() });
  const r = await L.chamar(L.gerente, 'GET', `/fluxo-caixa?${q}`);
  assert.equal(r.s, 200, JSON.stringify(r.b));
  return { entradas: r.b.resumo.totalEntradas, saidas: r.b.resumo.totalSaidas, aReceber30: r.b.projecao30dias.entradas };
};
const dre = async (L: Loja) => (await apurarDre(L.empresaId, { inicio: new Date(Date.now() - DIA), fim: new Date(Date.now() + DIA) })).detalhes;
const receber = (L: Loja, parcelaId: string, valor: number, forma = 'PIX') => L.chamar(L.gerente, 'POST', `/crediario/parcelas/${parcelaId}/receber`, { valor, forma });
const deVenda = (vendaId: string) => prisma.financeiro.findMany({ where: { vendaId } });

test('loja online: pedido pago lança uma vez; cancelado deixa de valer; antigo e não pago não lançam', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(60);
  const pedido = (id: number, status: string, extra: any = {}) => ({ id, status, currency: 'BRL', total: '120.00', payment_method: 'cod', line_items: [{ sku: p.sku, quantity: 2, price: 60, name: 'x' }], ...extra });
  const importar = (ped: any, inicioIntegracao: Date | null = null) => importarPedidoWoo({ empresaId: L.empresaId, filialId: L.loja.id, usuarioId: L.gerente.id, loja: 'teste', inicioIntegracao, fusoHorario: null, pedido: ped } as any);

  const pago = (await importar(pedido(1, 'completed'))).vendaId!;
  await importar(pedido(1, 'completed'));
  const [l, ...mais] = await deVenda(pago);
  assert.equal(mais.length, 0, 'reimportar não duplica');
  assert.deepEqual([l.tipo, l.categoria, l.status, Number(l.valor), l.filialId, l.origem], ['RECEITA', 'vendas', 'PAGO', 120, L.loja.id, 'INTEGRACAO']);
  assert.equal((await fluxo(L)).entradas, 120);
  const d = await dre(L);
  assert.deepEqual([d.receitaBruta, d.receitaDeVendas, d.custos], [120, 120, 10]);

  const espera = (await importar(pedido(2, 'pending'))).vendaId!;
  assert.equal((await deVenda(espera)).length, 0, 'sem pagamento confirmado não há lançamento');
  await importar(pedido(2, 'completed'));
  assert.deepEqual((await deVenda(espera)).map((x) => [Number(x.valor), x.status]), [[120, 'PAGO']]);

  assert.equal((await importar(pedido(1, 'cancelled'))).acao, 'atualizada');
  assert.deepEqual((await deVenda(pago)).map((x) => x.status), ['CANCELADO']);
  assert.equal((await fluxo(L)).entradas, 120, 'sobra só o segundo pedido');

  const antigo = (await importar(pedido(3, 'completed', { date_created_gmt: '2026-01-05T10:00:00' }), new Date('2026-06-01'))).vendaId!;
  assert.equal((await deVenda(antigo)).length, 0, 'histórico de antes da integração não vira dinheiro novo');
});

test('Mercado Livre: pedido pago lança; confirmação posterior e cancelamento acompanham', SEM_BANCO, async () => {
  const L = await novaLoja();
  // O anúncio já está ligado ao produto pelo SKU da sincronização (ML-<anúncio>).
  await L.produto(80, 10, { sku: 'ML-MLB100' });
  const pedido = (id: number, status: string) => ({ id, status, currency_id: 'BRL', total_amount: 80, date_created: new Date().toISOString(), order_items: [{ item: { id: 'MLB100' }, quantity: 1, unit_price: 80 }], payments: status === 'paid' ? [{ status: 'approved', transaction_amount: 80 }] : [] });
  const importar = (o: any) => importarPedidoML({ empresaId: L.empresaId, cadastroId: 'sem-cadastro', filialId: L.loja.id, fusoHorario: null, usuarioId: L.gerente.id, order: o });
  const r = await importar(pedido(71, 'paid'));
  assert.equal(r.acao, 'importada', JSON.stringify(r));
  const doPedido = async (id: number) => {
    const v = await prisma.venda.findFirstOrThrow({ where: { empresaId: L.empresaId, idempotencyKey: `ml:order:${id}` } });
    return (await deVenda(v.id)).map((x) => [Number(x.valor), x.status]);
  };
  assert.deepEqual(await doPedido(71), [[80, 'PAGO']]);
  await importar(pedido(72, 'payment_required'));
  assert.deepEqual(await doPedido(72), []);
  await importar(pedido(72, 'paid'));
  await importar(pedido(72, 'paid'));
  assert.deepEqual(await doPedido(72), [[80, 'PAGO']]);
  await importar(pedido(72, 'cancelled'));
  assert.deepEqual(await doPedido(72), [[80, 'CANCELADO']]);
});

test('crediário: a devolução abate a parcela mais antiga primeiro e não entrega vale', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(50);
  const c = await cliente(L);
  const v = await vender(L, [{ produtoId: p.id, quantidade: 6 }], [{ forma: 'OUTRO', valor: 300, referencia: 'CRED-3' }], { clienteId: c });
  assert.equal((await L.chamar(L.gerente, 'GET', `/vendas/${v}/devolvivel`)).b.crediarioEmAberto, 300);
  const r = await devolver(L, v, [{ produtoId: p.id, quantidade: 3 }], 'DINHEIRO');
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.deepEqual([r.b.valor, r.b.entregue, r.b.destino, r.b.vale, r.b.estorno, r.b.abatimento.valor, r.b.abatimento.saldoRestante], [150, 0, 'CREDIARIO', null, null, 150, 150]);
  assert.equal(await L.saldo(p.id), 7, 'a peça voltou ao estoque');
  const k = await contratoDe(v);
  assert.deepEqual(k.itens.map((i) => [Number(i.valorPago), i.status]), [[100, 'PAGA'], [50, 'ABERTA'], [0, 'ABERTA']]);
  assert.equal(await prisma.valeTroca.count({ where: { empresaId: L.empresaId } }), 0);

  // Não é dinheiro: nada no caixa, nada como recebido; a dívida e o "a receber" caem.
  const f = await fluxo(L, -1, 1);
  assert.deepEqual([f.entradas, f.saidas], [0, 0]);
  const ext = (await L.chamar(L.gerente, 'GET', `/crediario/clientes/${c}`)).b;
  assert.deepEqual([ext.saldoDevedor, ext.disponivel], [150, 4850]);
  assert.equal((await L.chamar(L.gerente, 'GET', '/financeiro')).b.fluxo.contasAReceber, 150);
  const d = await dre(L);
  assert.deepEqual([d.receitaBruta, d.deducoes, d.receitaLiquida, d.custos], [300, 150, 150, 15]);

  // Abatimento não se estorna como recebimento.
  const rec = k.itens[0].recebimentos[0];
  assert.equal((await L.chamar(L.gerente, 'POST', `/crediario/recebimentos/${rec.id}/estornar`, { motivo: 'tentativa de estorno' })).s, 409);

  // Devolver o resto quita o contrato sem sobrar dívida. Por PIX, com tudo abatido, nada é pedido ao provedor.
  const resto = await devolver(L, v, [{ produtoId: p.id, quantidade: 3 }], 'PIX');
  assert.equal(await prisma.pixDevolucao.count({ where: { vendaId: v } }), 0);
  assert.deepEqual([resto.s, resto.b.entregue, resto.b.abatimento.saldoRestante], [201, 0, 0]);
  assert.equal((await contratoDe(v)).status, 'QUITADO');
  const fim = await dre(L);
  assert.deepEqual([fim.receitaLiquida, fim.custos], [0, 0]);
});

test('crediário: o que o cliente já pagou volta em vale ou dinheiro, e nada além disso', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(100);
  for (const destino of ['VALE_TROCA', 'DINHEIRO']) {
    const v = await vender(L, [{ produtoId: p.id, quantidade: 2 }], [{ forma: 'OUTRO', valor: 200, referencia: 'CRED-2' }], { clienteId: await cliente(L) });
    assert.equal((await receber(L, (await contratoDe(v)).itens[0].id, 100)).s, 200);
    // A dívida é 100: a primeira peça zera, a segunda volta para o cliente.
    const um = await devolver(L, v, [{ produtoId: p.id, quantidade: 1 }], destino);
    assert.deepEqual([um.s, um.b.entregue, um.b.abatimento?.valor], [201, 0, 100], JSON.stringify(um.b));
    const dois = await devolver(L, v, [{ produtoId: p.id, quantidade: 1 }], destino);
    assert.deepEqual([dois.s, dois.b.entregue, dois.b.abatimento, dois.b.destino], [201, 100, null, destino], JSON.stringify(dois.b));
    if (destino === 'VALE_TROCA') assert.equal(dois.b.vale.saldo, 100); else assert.equal(dois.b.estorno.dinheiro, 100);
  }
  const f = await fluxo(L);
  assert.deepEqual([f.entradas, f.saidas], [200, 100], 'entraram os dois recebimentos; saiu a devolução em dinheiro');
  const d = await dre(L);
  assert.deepEqual([d.receitaBruta, d.receitaLiquida, d.custos], [400, 0, 0]);
});

test('crediário com juros: devolver tudo zera a dívida com os juros; vale só do que foi pago', SEM_BANCO, async () => {
  const L = await novaLoja();
  await prisma.parametro.create({ data: { empresaId: L.empresaId, chave: 'crediario.jurosMensalPct', valor: 5 } });
  limparCacheParametros(L.empresaId);
  const p = await L.produto(33.33);
  const v = await vender(L, [{ produtoId: p.id, quantidade: 3 }], [{ forma: 'DINHEIRO', valor: 19.99 }, { forma: 'OUTRO', valor: 80, referencia: 'CRED-3' }], { clienteId: await cliente(L), formaPagamento: 'OUTRO' });
  const total = Number((await contratoDe(v)).valorTotal);
  assert.ok(total > 80);
  const meio = await devolver(L, v, [{ produtoId: p.id, quantidade: 1 }]);
  assert.equal(meio.b.entregue, 0, JSON.stringify(meio.b));
  const fim = await devolver(L, v, [{ produtoId: p.id, quantidade: 2 }]);
  assert.equal(fim.b.abatimento.saldoRestante, 0, JSON.stringify(fim.b));
  assert.ok(Math.abs(fim.b.entregue - 19.99) <= 0.03, `voltou ${fim.b.entregue}`);
  assert.ok(Math.abs(meio.b.abatimento.valor + fim.b.abatimento.valor - total) < 0.001);
  assert.equal((await contratoDe(v)).status, 'QUITADO');
  assert.ok(Math.abs((await dre(L)).receitaLiquida) <= 0.03);
});

test('crediário: devolver e receber ao mesmo tempo não perde nem dobra valor', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(100, 100);
  for (let i = 0; i < 5; i++) {
    const v = await vender(L, [{ produtoId: p.id, quantidade: 1 }], [{ forma: 'OUTRO', valor: 100, referencia: 'CRED-1' }], { clienteId: await cliente(L) });
    const parcela = (await contratoDe(v)).itens[0];
    const [dev, rec] = await Promise.all([devolver(L, v, [{ produtoId: p.id, quantidade: 1 }]), receber(L, parcela.id, 60)]);
    assert.equal(dev.s, 201, JSON.stringify(dev.b));
    const recebido = rec.s === 200 ? 60 : 0;
    assert.ok(rec.s === 200 || (rec.s >= 400 && rec.s < 500), JSON.stringify(rec.b));
    assert.equal(dev.b.entregue, recebido, 'só volta o que entrou');
    const k = (await contratoDe(v)).itens[0];
    assert.deepEqual([Number(k.valorPago), k.status], [100, 'PAGA']);
  }
});

test('parcial: entra no fluxo no dia do recebimento e a quitação não conta de novo', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(100);
  const v = await vender(L, [{ produtoId: p.id, quantidade: 1 }], [{ forma: 'OUTRO', valor: 100, referencia: 'CRED-1' }], { clienteId: await cliente(L) });
  const parcela = (await contratoDe(v)).itens[0];
  await prisma.crediarioParcela.update({ where: { id: parcela.id }, data: { vencimento: new Date(Date.now() + 5 * DIA) } });
  await prisma.financeiro.update({ where: { id: parcela.financeiroId! }, data: { vencimento: new Date(Date.now() + 5 * DIA) } });
  assert.deepEqual(await fluxo(L), { entradas: 0, saidas: 0, aReceber30: 100 });

  const r1 = await receber(L, parcela.id, 40);
  assert.equal(r1.s, 200, JSON.stringify(r1.b));
  assert.deepEqual(await fluxo(L), { entradas: 40, saidas: 0, aReceber30: 60 });
  assert.equal((await L.chamar(L.gerente, 'GET', '/financeiro')).b.fluxo.contasAReceber, 60);

  // O primeiro pagamento foi há 10 dias; a quitação é de hoje.
  await prisma.crediarioRecebimento.update({ where: { id: r1.b.recebimento.id }, data: { createdAt: new Date(Date.now() - 10 * DIA) } });
  const r2 = await receber(L, parcela.id, 60);
  assert.equal(r2.b.quitou, true);
  assert.equal((await fluxo(L)).entradas, 60, 'hoje entrou só o que foi pago hoje');
  assert.equal((await fluxo(L, -20, 1)).entradas, 100, 'no período todo, o valor da parcela uma vez só');

  assert.equal((await L.chamar(L.gerente, 'POST', `/crediario/recebimentos/${r2.b.recebimento.id}/estornar`, { motivo: 'pagamento devolvido' })).s, 200);
  assert.deepEqual([(await fluxo(L)).entradas, (await fluxo(L, -20, 1)).entradas, (await fluxo(L)).aReceber30], [0, 40, 60]);

  // Baixa pelo Financeiro cobre só o que falta. Parcela antiga baixada sem registro no crediário continua contando.
  assert.equal((await L.chamar(L.gerente, 'POST', `/financeiro/${parcela.financeiroId}/baixa`, {})).s, 200);
  assert.equal((await fluxo(L, -20, 1)).entradas, 100);
  await prisma.crediarioRecebimento.deleteMany({ where: { parcelaId: parcela.id } });
  assert.equal((await fluxo(L, -20, 1)).entradas, 100);
});

test('cobrança da parcela paga em parte confere com o saldo, e o aviso repetido não vira divergência', SEM_BANCO, async () => {
  const L = await novaLoja();
  const p = await L.produto(100);
  const v = await vender(L, [{ produtoId: p.id, quantidade: 1 }], [{ forma: 'OUTRO', valor: 100, referencia: 'CRED-1' }], { clienteId: await cliente(L) });
  const parcela = (await contratoDe(v)).itens[0];
  await receber(L, parcela.id, 40);
  const pagar = (valor: number) => aplicarPagamento(L.empresaId, parcela.financeiroId!, { provedor: 'ASAAS', pago: true, valor, idPagamento: `pay_${L.suf}`, statusProvedor: 'RECEIVED' });
  assert.equal((await pagar(100)).resultado, 'VALOR_DIVERGENTE');
  assert.equal((await pagar(60)).resultado, 'BAIXADO');
  assert.equal((await pagar(60)).resultado, 'JA_BAIXADO');
  assert.equal((await fluxo(L)).entradas, 100);
});
