/**
 * Fase 3 com banco: promoções do mercado aplicadas na venda (leve 3 pague 2, por filial), caixa
 * offline que cobrou sem a promoção, consulta de preço, isolamento entre empresas, cotação de rede
 * (propostas → pedidos por fornecedor → distribuição com transferência), rebaixa por validade sem
 * duplicar, painel de perdas com meta, quebra por operador e fechamento cego.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { mercadoFase3Routes } from '../src/modules/mercado/mercado-fase3.routes.js';
import { registrarLote } from '../src/modules/mercado/mercado.service.js';
import { limparCacheParametros } from '../src/modules/parametros/parametros.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('Fase 3 com banco: promoções, cotação de rede, perdas e caixa', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, mercadoFase3Routes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F3 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F3 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const cd = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'CD' } });
  const loja = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 2' } });
  const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
  const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `f3-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Operador', email: `f3-op-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar', 'editar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
  const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f3-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const grupo = await prisma.categoria.create({ data: { empresaId: empresa.id, nome: 'Mercearia' } });
  const leite = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Leite ${suf}`, sku: `f3l-${suf}`, codigoBarras: `789${suf.replace(/\D/g, '1').padEnd(10, '0').slice(0, 10)}`, custo: 3, precoVenda: 5, unidade: 'UN', status: 'ATIVO', categoriaId: grupo.id, marca: 'Vaca' } });
  const arroz = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Arroz ${suf}`, sku: `f3a-${suf}`, custo: 10, precoVenda: 20, unidade: 'UN', status: 'ATIVO', categoriaId: grupo.id } });
  for (const [f, p, q] of [[cd.id, leite.id, 100], [loja.id, leite.id, 50], [cd.id, arroz.id, 0]] as const) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f, produtoId: p, quantidade: q, valorTotal: 0 } });
  const fA = await prisma.fornecedor.create({ data: { empresaId: empresa.id, nome: 'Fornecedor A', status: 'Ativo' } });
  const fB = await prisma.fornecedor.create({ data: { empresaId: empresa.id, nome: 'Fornecedor B', status: 'Ativo' } });
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const agora = new Date();
  const inicio = new Date(agora.getTime() - 3600_000).toISOString(); const fim = new Date(agora.getTime() + 86_400_000).toISOString();

  try {
    // ---------------- promoções: validação, isolamento e venda ----------------
    const ruim = await app.inject({ method: 'POST', url: '/mercado/promocoes', headers: h(gerente), payload: { nome: 'Errada', tipo: 'LEVE_PAGUE', alvo: 'PRODUTO', alvoIds: [leite.id], leve: 2, pague: 2, inicio, fim } });
    assert.equal(ruim.statusCode, 422, ruim.body);
    const alheio = await app.inject({ method: 'POST', url: '/mercado/promocoes', headers: h(outroUser), payload: { nome: 'Alheia', tipo: 'PERCENTUAL', percentual: 10, alvo: 'PRODUTO', alvoIds: [leite.id], inicio, fim } });
    assert.equal(alheio.statusCode, 404, 'produto de outra empresa não entra em promoção');
    const promo = await app.inject({ method: 'POST', url: '/mercado/promocoes', headers: h(gerente), payload: { nome: 'Leve 3 pague 2 leite', tipo: 'LEVE_PAGUE', alvo: 'PRODUTO', alvoIds: [leite.id], leve: 3, pague: 2, inicio, fim, todasFiliais: false, filialIds: [cd.id] } });
    assert.equal(promo.statusCode, 201, promo.body);
    assert.equal((await app.inject({ method: 'GET', url: '/mercado/promocoes', headers: h(outroUser) })).json().length, 0, 'outra empresa não vê a promoção');
    assert.equal((await app.inject({ method: 'POST', url: `/mercado/promocoes/${promo.json().id}/encerrar`, headers: h(outroUser) })).statusCode, 404);

    const carrinho = await app.inject({ method: 'POST', url: '/pdv/promocoes-mercado', headers: h(gerente), payload: { filialId: cd.id, itens: [{ produtoId: leite.id, quantidade: 3, precoUnitario: 5 }] } });
    assert.equal(carrinho.json().total, 5, carrinho.body);
    assert.equal((await app.inject({ method: 'POST', url: '/pdv/promocoes-mercado', headers: h(gerente), payload: { filialId: loja.id, itens: [{ produtoId: leite.id, quantidade: 3, precoUnitario: 5 }] } })).json().total, 0, 'promoção só da filial CD');
    const consulta = await app.inject({ method: 'GET', url: `/pdv/consulta-preco?filialId=${cd.id}&codigo=${encodeURIComponent(leite.sku!)}`, headers: h(gerente) });
    assert.equal(consulta.json().preco, 5); assert.match(consulta.json().promocoes[0].descricao, /Leve 3 pague 2/);

    const cx = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(gerente), payload: { filialId: cd.id, fundoTroco: 0 } });
    const v1 = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f3-a-${suf}` }, payload: { filialId: cd.id, caixaId: cx.json().id, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: leite.id, quantidade: 3, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 10 }] } });
    assert.equal(v1.statusCode, 201, v1.body);
    const vendaId = v1.json().id ?? v1.json().venda?.id;
    const venda = await prisma.venda.findUniqueOrThrow({ where: { id: vendaId }, include: { itens: true } });
    assert.equal(Number(venda.total), 10);
    assert.equal(venda.itens[0].regraPromocionalId, promo.json().id);
    // Caixa offline cobrou 15 (sem a promoção): a venda fica com o valor recebido e a diferença vai para a auditoria.
    const v2 = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f3-b-${suf}` }, payload: { filialId: cd.id, caixaId: cx.json().id, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: leite.id, quantidade: 3, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 15 }] } });
    assert.equal(v2.statusCode, 201, v2.body);
    assert.equal(Number((await prisma.venda.findUniqueOrThrow({ where: { id: v2.json().id ?? v2.json().venda?.id } })).total), 15);
    // Mesma regra só uma vez por linha: com 6 unidades, 2 grátis (R$ 10).
    const v3 = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f3-c-${suf}` }, payload: { filialId: cd.id, caixaId: cx.json().id, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: leite.id, quantidade: 6, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 20 }] } });
    assert.equal(v3.statusCode, 201, v3.body);

    // ---------------- fechamento cego e quebra por operador ----------------
    await prisma.parametro.create({ data: { empresaId: empresa.id, chave: 'pdv.fechamentoCego', valor: true } });
    limparCacheParametros(empresa.id);
    const cxOp = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(operador), payload: { filialId: loja.id, fundoTroco: 50 } });
    assert.equal(cxOp.statusCode, 200, cxOp.body);
    const resOp = (await app.inject({ method: 'GET', url: '/pdv/caixa/resumo', headers: h(operador) })).json();
    assert.equal(resOp.dinheiroEsperado, null); assert.equal(resOp.fechamentoCego, true);
    assert.equal(typeof (await app.inject({ method: 'GET', url: '/pdv/caixa/resumo', headers: h(gerente) })).json().dinheiroEsperado, 'number', 'supervisor vê o esperado');
    const fechar = await app.inject({ method: 'POST', url: '/pdv/caixa/fechar', headers: h(operador), payload: { valorContado: 40, observacao: 'Faltou dinheiro na contagem do turno' } });
    assert.equal(fechar.statusCode, 200, fechar.body);
    const quebras = (await app.inject({ method: 'GET', url: '/relatorios/caixa/quebras', headers: h(gerente) })).json();
    const linhaOp = quebras.operadores.find((o: any) => o.usuarioId === operador.id);
    assert.equal(linhaOp.faltas, 10); assert.equal(linhaOp.divergenciasAbertas, 1);
    assert.equal((await app.inject({ method: 'GET', url: '/relatorios/caixa/quebras', headers: h(operador) })).statusCode, 403, 'operador não vê quebra dos outros');

    // ---------------- cotação de rede ----------------
    const cot = await app.inject({ method: 'POST', url: '/compras/cotacoes', headers: h(gerente), payload: { titulo: 'Compra semanal', filialCompraId: cd.id, fornecedorIds: [fA.id, fB.id], itens: [{ produtoId: arroz.id, quantidade: 10, distribuicao: [{ filialId: loja.id, quantidade: 4 }] }, { produtoId: leite.id, quantidade: 20 }] } });
    assert.equal(cot.statusCode, 201, cot.body);
    const q0 = cot.json();
    const [cfA, cfB] = [q0.fornecedores.find((f: any) => f.fornecedorId === fA.id), q0.fornecedores.find((f: any) => f.fornecedorId === fB.id)];
    const itArroz = q0.itens.find((i: any) => i.produtoId === arroz.id).cotacaoItemId; const itLeite = q0.itens.find((i: any) => i.produtoId === leite.id).cotacaoItemId;
    assert.equal((await app.inject({ method: 'GET', url: `/compras/cotacoes/${q0.id}`, headers: h(outroUser) })).statusCode, 404, 'outra empresa não abre a cotação');
    await app.inject({ method: 'PUT', url: `/compras/cotacoes/${q0.id}/fornecedores/${cfA.id}/proposta`, headers: h(gerente), payload: { prazoEntregaDias: 3, condicaoPagamento: '28 dias', itens: [{ cotacaoItemId: itArroz, precoUnitario: 9.5 }, { cotacaoItemId: itLeite, precoUnitario: 3.2 }] } });
    const qB = await app.inject({ method: 'PUT', url: `/compras/cotacoes/${q0.id}/fornecedores/${cfB.id}/proposta`, headers: h(gerente), payload: { itens: [{ cotacaoItemId: itArroz, precoUnitario: 8.9, quantidadeDisponivel: 5 }, { cotacaoItemId: itLeite, precoUnitario: 2.9 }] } });
    const quadro = qB.json();
    // Arroz: B é mais barato mas só tem 5 de 10 → vence A; leite: vence B.
    assert.equal(quadro.itens.find((i: any) => i.produtoId === arroz.id).melhor.fornecedorId, fA.id);
    assert.equal(quadro.itens.find((i: any) => i.produtoId === leite.id).melhor.fornecedorId, fB.id);
    const fechou = await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/fechar`, headers: h(gerente), payload: {} });
    assert.equal(fechou.statusCode, 200, fechou.body);
    assert.equal(fechou.json().compras.length, 2);
    assert.equal((await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/fechar`, headers: h(gerente), payload: {} })).statusCode, 409, 'fechar de novo não duplica pedido');
    const compraA = await prisma.compra.findFirstOrThrow({ where: { empresaId: empresa.id, fornecedorId: fA.id }, include: { itens: true } });
    assert.equal(compraA.status, 'RASCUNHO'); assert.equal(Number(compraA.valorTotal), 95); assert.equal(compraA.filialId, cd.id);
    // Antes de chegar o arroz no CD a distribuição fica pendente; depois sai a transferência e não repete.
    const d1 = (await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/distribuir`, headers: h(gerente), payload: {} })).json();
    assert.equal(d1.feitas.length, 0); assert.equal(d1.pendentes.length, 1);
    await prisma.estoque.update({ where: { filialId_produtoId: { filialId: cd.id, produtoId: arroz.id } }, data: { quantidade: 10 } }); 
    // Estoque já no CD não basta: só distribui depois de a compra ser recebida (D8 da simulação de dia inteiro).
    const dSemReceber = (await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/distribuir`, headers: h(gerente), payload: {} })).json();
    assert.equal(dSemReceber.feitas.length, 0, 'compra não recebida não distribui');
    await prisma.compra.update({ where: { id: compraA.id }, data: { status: 'RECEBIDA' } });
    const d2 = (await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/distribuir`, headers: h(gerente), payload: {} })).json();
    assert.equal(d2.feitas.length, 1, JSON.stringify(d2));
    const transf = await prisma.transferenciaEstoque.findUniqueOrThrow({ where: { id: d2.feitas[0].transferenciaId } });
    assert.equal(Number(transf.quantidade), 4); assert.equal(transf.filialDestinoId, loja.id);
    assert.equal((await app.inject({ method: 'POST', url: `/compras/cotacoes/${q0.id}/distribuir`, headers: h(gerente), payload: {} })).json().feitas.length, 0, 'distribuir de novo não repete');

    // ---------------- rebaixa por validade ----------------
    await prisma.parametro.createMany({ data: [{ empresaId: empresa.id, chave: 'mercado.rebaixaValidadeDias', valor: 5 }, { empresaId: empresa.id, chave: 'mercado.rebaixaValidadePercentual', valor: 30 }] });
    limparCacheParametros(empresa.id);
    await registrarLote({ empresaId: empresa.id, usuarioId: gerente.id, filialId: loja.id, produtoId: leite.id, numero: 'L1', validade: new Date(Date.now() + 3 * 86_400_000), quantidade: 10 });
    const rb1 = (await app.inject({ method: 'POST', url: '/mercado/rebaixa-validade', headers: h(gerente) })).json();
    const rb2 = (await app.inject({ method: 'POST', url: '/mercado/rebaixa-validade', headers: h(gerente) })).json();
    assert.equal(rb1.criadas, 1, JSON.stringify(rb1)); assert.equal(rb2.criadas, 0, 'rodar de novo não duplica');
    const oferta = await app.inject({ method: 'POST', url: '/pdv/promocoes-mercado', headers: h(gerente), payload: { filialId: loja.id, itens: [{ produtoId: leite.id, quantidade: 1, precoUnitario: 5 }] } });
    assert.equal(oferta.json().total, 1.5, oferta.body);
    const etiquetas = (await app.inject({ method: 'GET', url: `/mercado/etiquetas-oferta?filialId=${loja.id}`, headers: h(gerente) })).json();
    assert.equal(etiquetas.itens[0].por, 3.5);

    // ---------------- perdas com meta ----------------
    await prisma.estoqueMovimentacao.createMany({ data: [
      { empresaId: empresa.id, filialId: cd.id, produtoId: leite.id, quantidade: -4, tipo: 'DESCARTE', motivo: 'vencido', origem: 'MANUAL', custoUnitario: 3 },
      { empresaId: empresa.id, filialId: cd.id, produtoId: arroz.id, quantidade: -1, tipo: 'AJUSTE', motivo: 'furto', origem: 'MANUAL', custoUnitario: 10 },
      { empresaId: empresa.id, filialId: cd.id, produtoId: arroz.id, quantidade: 5, tipo: 'AJUSTE', motivo: 'sobra', origem: 'MANUAL', custoUnitario: 10 },
    ] });
    assert.equal((await app.inject({ method: 'PUT', url: '/mercado/metas-perda', headers: h(gerente), payload: { percentualMaximo: 10 } })).statusCode, 200);
    const perdas = (await app.inject({ method: 'GET', url: '/mercado/perdas', headers: h(gerente) })).json();
    assert.equal(perdas.total, 22, JSON.stringify(perdas)); // 4×3 + 1×10 (a sobra não conta)
    assert.equal(perdas.faturamento, 45);
    assert.equal(perdas.acimaDaMeta, true); // 48,9% > 10%
    assert.deepEqual(perdas.porTipo.map((t: any) => t.tipo).sort(), ['FURTO', 'VENCIDO']);
    assert.equal((await app.inject({ method: 'GET', url: '/mercado/perdas', headers: h(outroUser) })).json().total, 0, 'outra empresa não vê as perdas');
  } finally {
    await app.close();
    for (const empresaId of empresas) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      for (const del of [
        () => prisma.cotacao.deleteMany({ where: { empresaId } }), () => prisma.compra.deleteMany({ where: { empresaId } }),
        () => prisma.transferenciaEstoque.deleteMany({ where: { empresaId } }), () => prisma.estoqueLote.deleteMany({ where: { empresaId } }),
        () => prisma.regraPromocional.deleteMany({ where: { empresaId } }), () => prisma.metaPerda.deleteMany({ where: { empresaId } }),
        () => prisma.parametro.deleteMany({ where: { empresaId } }), () => prisma.divergenciaCaixa.deleteMany({ where: { empresaId } }),
        () => prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }),
        () => prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.idempotencyKey.deleteMany({ where: { empresaId } }),
        () => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }), () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }),
        () => prisma.venda.deleteMany({ where: { empresaId } }), () => prisma.indicadorDiario.deleteMany({ where: { empresaId } }),
        () => prisma.caixa.deleteMany({ where: { empresaId } }), () => prisma.estoque.deleteMany({ where: { empresaId } }),
        () => prisma.produto.deleteMany({ where: { empresaId } }), () => prisma.categoria.deleteMany({ where: { empresaId } }),
        () => prisma.fornecedor.deleteMany({ where: { empresaId } }), () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
