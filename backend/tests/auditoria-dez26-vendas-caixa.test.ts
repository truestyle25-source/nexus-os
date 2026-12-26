/**
 * Auditoria geral de dez/2026: devolução, crediário, condicional, kit, cancelamento, loja online,
 * fechamento cego, mesa e cartão. Cada teste falhava antes da correção correspondente.
 */
import { SEM_BANCO, montarLoja } from './helpers/auditoria-app.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { crediarioCondicionalRoutes } from '../src/modules/roupas/crediario-condicional.routes.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { fluxoCaixaRoutes } from '../src/modules/fluxo-caixa/fluxo-caixa.routes.js';
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { importarPedidoWoo } from '../src/modules/integracoes/central/woocommerce-pedidos.service.js';
import { limparCacheParametros } from '../src/modules/parametros/parametros.service.js';
import { cancelarCartaoPdv, cobrarCartaoPdv, definirProvedorCartaoDeTeste } from '../src/modules/payments/pagamento-cartao.js';

let L: Awaited<ReturnType<typeof montarLoja>>;
let caixaId = '';
before(async () => {
  if (SEM_BANCO.skip) return;
  L = await montarLoja([vendasRoutes, pdvRoutes, roupasRoutes, crediarioCondicionalRoutes, gestaoRoutes, fluxoCaixaRoutes, comandasRoutes]);
  caixaId = await L.abrirCaixa(L.gerente, 500);
});
after(async () => { definirProvedorCartaoDeTeste(null); await L?.fechar(); });

const vender = async (itens: any[], pagamentos: any[], extra: any = {}) => {
  const r = await L.chamar(L.gerente, 'POST', '/vendas', { filialId: L.loja.id, caixaId, origem: 'PDV', formaPagamento: pagamentos[0].forma, itens, pagamentos, ...extra });
  return { s: r.s, b: r.b.venda ?? r.b };
};
const devolver = (vendaId: string, itens: any[], destino = 'VALE_TROCA') => L.chamar(L.gerente, 'POST', `/vendas/${vendaId}/devolucao`, { itens, motivo: 'teste de auditoria', destino, ...(destino === 'DINHEIRO' ? { caixaId } : {}) });
const saldoCaixa = async () => Number((await prisma.caixa.findUniqueOrThrow({ where: { id: caixaId } })).saldo);
const clienteComCrediario = async () => {
  const c = await prisma.cliente.create({ data: { empresaId: L.empresaId, nome: `Cliente ${Math.random()}` } });
  const r = await L.chamar(L.gerente, 'PUT', `/crediario/clientes/${c.id}`, { limite: 1000, rendaInformada: 5000 });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  return c.id;
};

test('A1: o mesmo item repetido na devolução não passa do que foi vendido', SEM_BANCO, async () => {
  const p = await L.produto(50);
  const v = await vender([{ produtoId: p.id, quantidade: 1 }], [{ forma: 'DINHEIRO', valor: 50 }]);
  assert.equal(v.s, 201, JSON.stringify(v.b));
  const linha = { produtoId: p.id, quantidade: 1 };
  assert.equal((await devolver(v.b.id, [linha, linha])).s, 422);
  assert.equal(await L.saldo(p.id), 9);
  assert.equal(await prisma.valeTroca.count({ where: { empresaId: L.empresaId } }), 0);
  const certa = await devolver(v.b.id, [linha]);
  assert.equal(certa.s, 201, JSON.stringify(certa.b));
  assert.equal(certa.b.valor, 50);
  assert.equal(await L.saldo(p.id), 10);
});

test('A2: compra no crediário ou com vale não volta em dinheiro', SEM_BANCO, async () => {
  const p = await L.produto(100);
  const clienteId = await clienteComCrediario();
  const itens = [{ produtoId: p.id, quantidade: 2 }];
  // 50 em dinheiro + 150 no crediário: em dinheiro só voltam os 50.
  const v = await vender(itens, [{ forma: 'DINHEIRO', valor: 50 }, { forma: 'OUTRO', valor: 150, referencia: 'CRED-2' }], { clienteId, formaPagamento: 'OUTRO' });
  assert.equal(v.s, 201, JSON.stringify(v.b));
  const antes = await saldoCaixa();
  const r = await devolver(v.b.id, itens, 'DINHEIRO');
  // Devolver tudo abate os 150 da dívida; só os 50 pagos voltam em dinheiro.
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.deepEqual([r.b.valor, r.b.abatimento.valor, r.b.entregue], [200, 150, 50]);
  assert.equal(await saldoCaixa(), antes - 50, 'da gaveta só sai o que o cliente pagou');
  const pago = await vender([{ produtoId: p.id, quantidade: 1 }], [{ forma: 'DINHEIRO', valor: 100 }]);
  const vale = await devolver(pago.b.id, [{ produtoId: p.id, quantidade: 1 }]);
  assert.equal(vale.s, 201);
  const v2 = await vender([{ produtoId: p.id, quantidade: 1 }], [{ forma: 'OUTRO', valor: 100, referencia: vale.b.vale.codigo }]);
  assert.equal(v2.s, 201, JSON.stringify(v2.b));
  assert.equal((await devolver(v2.b.id, [{ produtoId: p.id, quantidade: 1 }], 'DINHEIRO')).s, 422);
});

test('B1: condicional não devolve nem vende a mesma peça duas vezes', SEM_BANCO, async () => {
  const p = await L.produto(80);
  const cliente = await prisma.cliente.create({ data: { empresaId: L.empresaId, nome: 'Condicional' } });
  const c = await L.chamar(L.gerente, 'POST', '/condicionais', { filialId: L.loja.id, clienteId: cliente.id, prazoDias: 3, termoAceito: true, itens: [{ produtoId: p.id, quantidade: 1 }] });
  assert.equal(c.s, 201, JSON.stringify(c.b));
  const linha = { itemId: c.b.itens[0].id, quantidade: 1 };
  assert.equal((await L.chamar(L.gerente, 'POST', `/condicionais/${c.b.id}/devolver`, { devolver: [linha, linha] })).s, 422);
  assert.equal((await L.chamar(L.gerente, 'POST', `/condicionais/${c.b.id}/comprar`, { caixaId, formaPagamento: 'DINHEIRO', itens: [linha, linha], pagamentos: [{ forma: 'DINHEIRO', valor: 160 }] })).s, 422);
  assert.equal(await L.saldo(p.id), 9);
});

test('B2: devolver kit volta o componente; serviço não ganha estoque', SEM_BANCO, async () => {
  const peca = await L.produto(10, 20);
  const tipo = await prisma.tipoProduto.create({ data: { empresaId: L.empresaId, nome: 'Kit', codigo: 'KIT' } as any });
  const kit = await L.produto(100, 0, { ehKit: true, controlaEstoque: false, tipoProdutoId: tipo.id });
  await prisma.composicaoKit.create({ data: { empresaId: L.empresaId, kitProdutoId: kit.id, ingredienteProdutoId: peca.id, quantidadePorKit: 2 } });
  const servico = await L.produto(30, 0, { controlaEstoque: false });
  const itens = [{ produtoId: kit.id, quantidade: 1 }, { produtoId: servico.id, quantidade: 1 }];
  const v = await vender(itens, [{ forma: 'DINHEIRO', valor: 130 }]);
  assert.equal(v.s, 201, JSON.stringify(v.b));
  assert.equal(await L.saldo(peca.id), 18);
  const d = await devolver(v.b.id, itens);
  assert.equal(d.s, 201, JSON.stringify(d.b));
  assert.deepEqual([await L.saldo(peca.id), await L.saldo(kit.id), await L.saldo(servico.id)], [20, 0, 0]);
});

test('B3 e B8: multa cobrada uma vez só; baixa no Financeiro quita a parcela', SEM_BANCO, async () => {
  const p = await L.produto(100);
  const parcelaDe = async (vendaId: string) => (await prisma.crediarioContrato.findFirstOrThrow({ where: { vendaId }, include: { itens: true } })).itens[0];
  const nova = async () => {
    const v = await vender([{ produtoId: p.id, quantidade: 2 }], [{ forma: 'OUTRO', valor: 200, referencia: 'CRED-1' }], { clienteId: await clienteComCrediario() });
    assert.equal(v.s, 201, JSON.stringify(v.b));
    return parcelaDe(v.b.id);
  };
  const atrasada = await nova();
  await prisma.crediarioParcela.update({ where: { id: atrasada.id }, data: { vencimento: new Date(Date.now() - 10 * 86_400_000) } });
  for (const valor of [80, 60]) {
    const r = await L.chamar(L.gerente, 'POST', `/crediario/parcelas/${atrasada.id}/receber`, { valor, forma: 'PIX' });
    assert.equal(r.s, 200, JSON.stringify(r.b));
  }
  const recs = await prisma.crediarioRecebimento.findMany({ where: { parcelaId: atrasada.id }, orderBy: { createdAt: 'asc' } });
  assert.deepEqual(recs.map((r) => Number(r.multa)), [4, 0], '2% de 200 cobrados só no primeiro pagamento');

  const emDia = await nova();
  const baixa = await L.chamar(L.gerente, 'POST', `/financeiro/${emDia.financeiroId}/baixa`, {});
  assert.equal(baixa.s, 200, JSON.stringify(baixa.b));
  assert.equal((await prisma.crediarioParcela.findUniqueOrThrow({ where: { id: emDia.id } })).status, 'PAGA');
  assert.equal((await L.chamar(L.gerente, 'POST', `/crediario/parcelas/${emDia.id}/receber`, { valor: 200, forma: 'PIX' })).s, 409, 'não recebe de novo');
});

test('B4: cancelar e devolver a mesma venda ao mesmo tempo volta a peça uma vez só', SEM_BANCO, async () => {
  const p = await L.produto(20, 50);
  for (let i = 0; i < 6; i++) {
    const v = await vender([{ produtoId: p.id, quantidade: 3 }], [{ forma: 'DINHEIRO', valor: 60 }]);
    const antes = await L.saldo(p.id);
    const cancelar = () => L.chamar(L.gerente, 'POST', `/vendas/${v.b.id}/cancelar`, { motivo: 'cancelamento de teste', estornarEstoque: true, estornarFinanceiro: true });
    const rs = await Promise.all([cancelar(), devolver(v.b.id, [{ produtoId: p.id, quantidade: 3 }]), cancelar()]);
    assert.ok(rs.every((r) => r.s < 500), JSON.stringify(rs));
    assert.equal(await L.saldo(p.id), antes + 3, JSON.stringify(rs.map((r) => r.s)));
  }
});

test('B7: pedido da loja online cancelado no NEXUS não volta ao estoque outra vez', SEM_BANCO, async () => {
  const p = await L.produto(60);
  const pedido = (status: string) => ({ id: 987001, status, currency: 'BRL', total: '120.00', payment_method: 'cod', line_items: [{ sku: p.sku, quantity: 2, price: 60, name: 'x' }] });
  const base = { empresaId: L.empresaId, filialId: L.loja.id, usuarioId: L.gerente.id, loja: 'teste', inicioIntegracao: null, fusoHorario: null };
  const r = await importarPedidoWoo({ ...base, pedido: pedido('completed') } as any);
  assert.equal(r.acao, 'importada', JSON.stringify(r));
  assert.equal(await L.saldo(p.id), 8);
  // Cancelada no NEXUS com a peça devolvida à prateleira.
  await prisma.vendaPagamento.updateMany({ where: { vendaId: r.vendaId! }, data: { forma: 'DINHEIRO' } });
  await prisma.venda.update({ where: { id: r.vendaId! }, data: { formaPagamento: 'DINHEIRO' } });
  const c = await L.chamar(L.gerente, 'POST', `/vendas/${r.vendaId}/cancelar`, { motivo: 'cancelamento de teste', estornarEstoque: true, estornarFinanceiro: true });
  assert.equal(c.s, 200, JSON.stringify(c.b));
  assert.equal(await L.saldo(p.id), 10);
  await importarPedidoWoo({ ...base, pedido: pedido('cancelled') } as any);
  await importarPedidoWoo({ ...base, pedido: pedido('cancelled') } as any);
  assert.equal(await L.saldo(p.id), 10);
});

test('B9: com fechamento cego, o operador não descobre o valor da gaveta', SEM_BANCO, async () => {
  await prisma.parametro.create({ data: { empresaId: L.empresaId, chave: 'pdv.fechamentoCego', valor: true } });
  limparCacheParametros(L.empresaId);
  const op = await L.pessoa({}, ['pdv.visualizar', 'pdv.criar', 'pdv.editar', 'vendas.visualizar', 'vendas.criar']);
  const id = await L.abrirCaixa(op, 73);
  assert.equal((await L.chamar(op, 'GET', '/pdv/caixa/atual')).b.saldo, null);
  const resumo = (await L.chamar(op, 'GET', '/pdv/caixa/resumo')).b;
  assert.deepEqual([resumo.fechamentoCego, resumo.dinheiroEsperado, resumo.porForma.DINHEIRO], [true, null, undefined]);
  const f = await L.chamar(op, 'POST', '/pdv/caixa/fechar', { valorContado: 0 });
  assert.equal(f.s, 422, JSON.stringify(f.b));
  assert.doesNotMatch(f.b.error, /73/);
  const ficha = await L.chamar(op, 'GET', `/fluxo/caixas/${id}`);
  assert.equal(ficha.s, 200, JSON.stringify(ficha.b));
  assert.equal(ficha.b.resumo, null);
});

test('B11: a mesma mesa aberta seis vezes ao mesmo tempo vira uma comanda', SEM_BANCO, async () => {
  const rs = await Promise.all(Array.from({ length: 6 }, () => L.chamar(L.gerente, 'POST', '/comandas', { filialId: L.loja.id, tipo: 'MESA', identificacao: '12' })));
  assert.deepEqual(rs.map((r) => r.s).sort(), [201, 409, 409, 409, 409, 409]);
  assert.equal(await prisma.comanda.count({ where: { empresaId: L.empresaId, status: 'ABERTA' } as any }), 1);
});

test('B12: cobrança que a maquininha não retirou continua pendente', SEM_BANCO, async () => {
  let retira = false; let aprovado = false; let ref = '';
  definirProvedorCartaoDeTeste((e) => (e === L.empresaId ? {
    deviceId: 'TESTE',
    async criar(c) { ref = c.referencia; return { idIntencao: `aud-${L.suf}-${ref}` }; },
    async consultar() { return aprovado ? { terminada: true, aprovado: true, valor: 25, status: 'FINISHED', idPagamento: '1', referencia: ref } : { terminada: false, aprovado: false, valor: 0, status: 'ON_TERMINAL', idPagamento: null, referencia: null }; },
    async cancelar() { return retira; },
  } : null));
  const nova = () => cobrarCartaoPdv({ empresaId: L.empresaId, usuarioId: L.gerente.id, filialId: L.loja.id, valor: 25, tipo: 'DEBITO', parcelas: 1 });
  const status = async (id: string) => (await prisma.cartaoCobranca.findUniqueOrThrow({ where: { id } })).status;
  const c = await nova();
  await assert.rejects(cancelarCartaoPdv(L.empresaId, c.id, null), /ainda está na maquininha/);
  assert.equal(await status(c.id), 'PENDENTE');
  aprovado = true; // o cliente pagou depois da tentativa de cancelar
  assert.equal((await cancelarCartaoPdv(L.empresaId, c.id, null)).status, 'APROVADO');
  aprovado = false; retira = true;
  const c2 = await nova();
  assert.equal((await cancelarCartaoPdv(L.empresaId, c2.id, null)).status, 'CANCELADO');
});
