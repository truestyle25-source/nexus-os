/**
 * Correções da simulação completa (SIM-C, 03/12/2026): D1 a D10.
 *  - D1  venda que já teve troca não pode ser cancelada;
 *  - D4  duas trocas simultâneas da mesma peça geram um vale só;
 *  - D5  cancelar venda paga com vale devolve o saldo ao vale;
 *  - D2  mesa só fica paga com venda (sem venda: só gestor, com motivo);
 *  - D3  a taxa de serviço da conta é cobrada no caixa (e o cliente pode recusar);
 *  - D6  comandas, cozinha e trocas respeitam a filial do usuário;
 *  - D7  módulos fora do plano ficam fechados no servidor;
 *  - D8  limites de lojas e usuários do plano;
 *  - D9  exportação LGPD de cliente só para gestão, e vai para a auditoria;
 *  - D10 nota pendente de venda cancelada sai de "precisam de atenção".
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { roupasRoutes } from '../src/modules/roupas/roupas.routes.js';
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { lgpdRoutes } from '../src/modules/lgpd/lgpd.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES, permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';
import { moduloDaRota, rotaNoPlano, modulosDoPlano, limitesDoPlano } from '../src/modules/assinatura/planos.js';
import { exigirLimiteDoPlano, esquecerAcesso } from '../src/modules/assinatura/acesso.service.js';
import { listarPendencias } from '../src/modules/fiscal/fiscal-atencao.service.js';

async function montarApp() {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(vendasRoutes);
  await app.register(roupasRoutes);
  await app.register(comandasRoutes);
  await app.register(lgpdRoutes);
  await app.ready();
  return app;
}

async function montarEmpresa(app: Awaited<ReturnType<typeof montarApp>>, rotulo: string) {
  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `${rotulo} ${s}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 1' } });
  const filial2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 2' } });
  const gestor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gestor', email: `gestor-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: gestor.id, modulo: m, acao: a, permitido: true }))) });
  // Operador (garçom/caixa) limitado à loja 2.
  const operador = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial2.id, nome: 'Operador', email: `op-${s}@teste.local`, senhaHash: 'x', cargo: 'OPERADOR' } });
  await prisma.permissao.createMany({ data: permissoesDoCargo('OPERADOR').map((p) => ({ usuarioId: operador.id, modulo: p.modulo, acao: p.acao, permitido: true })) });
  const token = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` });
  const como = (u: { id: string; email: string }) => async (method: string, url: string, payload?: any) => {
    const r = await app.inject({ method: method as any, url, headers: token(u), payload });
    return { s: r.statusCode, b: r.json() as any };
  };
  return { s, empresa, filial, filial2, gestor, operador, G: como(gestor), O: como(operador) };
}

async function limpar(empresaId: string) {
  const del = async (f: () => Promise<unknown>) => { try { await f(); } catch { /* best effort */ } };
  await del(() => prisma.comandaItem.deleteMany({ where: { empresaId } }));
  await del(() => prisma.comanda.deleteMany({ where: { empresaId } }));
  await del(() => prisma.fiscalDocumento.deleteMany({ where: { empresaId } }));
  await del(() => prisma.valeTroca.deleteMany({ where: { empresaId } }));
  await del(() => prisma.devolucaoVenda.deleteMany({ where: { empresaId } }));
  await del(() => prisma.vendaPagamento.deleteMany({ where: { empresaId } }));
  await del(() => prisma.vendaItem.deleteMany({ where: { venda: { empresaId } } }));
  await del(() => prisma.venda.deleteMany({ where: { empresaId } }));
  await del(() => prisma.financeiro.deleteMany({ where: { empresaId } }));
  await del(() => prisma.indicadorDiario.deleteMany({ where: { empresaId } }));
  await del(() => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }));
  await del(() => prisma.estoque.deleteMany({ where: { empresaId } }));
  await del(() => prisma.produto.deleteMany({ where: { empresaId } }));
  await del(() => prisma.cliente.deleteMany({ where: { empresaId } }));
  await del(() => prisma.auditoria.deleteMany({ where: { empresaId } }));
  await del(() => prisma.assinatura.deleteMany({ where: { empresaId } }));
  await del(() => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }));
  await del(() => prisma.usuario.deleteMany({ where: { empresaId } }));
  await del(() => prisma.filial.deleteMany({ where: { empresaId } }));
  await del(() => prisma.empresa.delete({ where: { id: empresaId } }));
}

const entrada = (empresaId: string, filialId: string, produtoId: string, usuarioId: string, quantidade: number) =>
  prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId, filialId, produtoId, usuarioId, tipo: 'ENTRADA', quantidade, origem: 'MANUAL' }));

test('D1, D4, D5: troca, vale-troca e cancelamento', async () => {
  const app = await montarApp();
  const E = await montarEmpresa(app, 'Moda');
  try {
    const camisa = await prisma.produto.create({ data: { empresaId: E.empresa.id, nome: 'Camisa', unidade: 'UN', custo: 30, precoVenda: 99.9 } });
    await entrada(E.empresa.id, E.filial.id, camisa.id, E.gestor.id, 20);
    const est = async () => Number((await prisma.estoque.findFirstOrThrow({ where: { filialId: E.filial.id, produtoId: camisa.id } })).quantidade);

    // D1 — venda trocada não cancela (nem a peça volta 2 vezes, nem o vale fica sobrando).
    const v1 = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: camisa.id, quantidade: 2 }] });
    assert.equal(v1.s, 201, JSON.stringify(v1.b));
    const troca = await E.G('POST', `/vendas/${v1.b.venda.id}/devolucao`, { itens: [{ produtoId: camisa.id, quantidade: 2 }], motivo: 'Tamanho errado' });
    assert.equal(troca.s, 201, JSON.stringify(troca.b));
    const antes = await est();
    const canc = await E.G('POST', `/vendas/${v1.b.venda.id}/cancelar`, { motivo: 'Tentar cancelar venda trocada' });
    assert.equal(canc.s, 409, JSON.stringify(canc.b));
    assert.match(canc.b.error, /já teve troca/);
    assert.equal(await est(), antes, 'a peça não volta de novo');
    assert.equal((await prisma.venda.findUniqueOrThrow({ where: { id: v1.b.venda.id } })).status, 'FINALIZADA');

    // D6 (moda) — balconista limitado à loja 2 não troca venda da loja 1.
    const balc = await prisma.usuario.create({ data: { empresaId: E.empresa.id, filialId: E.filial2.id, nome: 'Balconista loja 2', email: `balc-${E.s}@teste.local`, senhaHash: 'x' } });
    await prisma.permissao.createMany({ data: [['vendas', 'visualizar'], ['vendas', 'cancelar'], ['pdv', 'visualizar']].map(([modulo, acao]) => ({ usuarioId: balc.id, modulo, acao, permitido: true })) });
    const tokenBalc = { authorization: `Bearer ${app.jwt.sign({ id: balc.id, empresaId: E.empresa.id, email: balc.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` };
    const vOutra = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: camisa.id, quantidade: 1 }] });
    assert.equal((await app.inject({ method: 'GET', url: `/vendas/${vOutra.b.venda.id}/devolvivel`, headers: tokenBalc })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `/vendas/${vOutra.b.venda.id}/devolucao`, headers: tokenBalc, payload: { itens: [{ produtoId: camisa.id, quantidade: 1 }], motivo: 'Outra loja' } })).statusCode, 404);
    assert.equal(await prisma.valeTroca.count({ where: { empresaId: E.empresa.id, vendaOrigemId: vOutra.b.venda.id } }), 0);

    // D4 — duas trocas ao mesmo tempo da mesma peça: um vale só.
    const v2 = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: camisa.id, quantidade: 1 }] });
    const corpo = { itens: [{ produtoId: camisa.id, quantidade: 1 }], motivo: 'Corrida de troca' };
    const [a, b] = await Promise.all([E.G('POST', `/vendas/${v2.b.venda.id}/devolucao`, corpo), E.G('POST', `/vendas/${v2.b.venda.id}/devolucao`, corpo)]);
    assert.deepEqual([a.s, b.s].sort(), [201, 422], `${a.s} ${JSON.stringify(a.b)} / ${b.s} ${JSON.stringify(b.b)}`);
    assert.equal(await prisma.valeTroca.count({ where: { empresaId: E.empresa.id, vendaOrigemId: v2.b.venda.id } }), 1);

    // D5 — venda paga com vale cancelada: o valor volta para o vale (e ele volta a valer).
    const codigo = troca.b.vale.codigo as string;
    const comVale = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'OUTRO', itens: [{ produtoId: camisa.id, quantidade: 2 }], pagamentos: [{ forma: 'OUTRO', valor: 199.8, referencia: codigo }] });
    assert.equal(comVale.s, 201, JSON.stringify(comVale.b));
    assert.deepEqual(await prisma.valeTroca.findFirstOrThrow({ where: { empresaId: E.empresa.id, codigo }, select: { status: true } }), { status: 'USADO' });
    const cancVale = await E.G('POST', `/vendas/${comVale.b.venda.id}/cancelar`, { motivo: 'Cliente desistiu' });
    assert.equal(cancVale.s, 200, JSON.stringify(cancVale.b));
    const vale = await prisma.valeTroca.findFirstOrThrow({ where: { empresaId: E.empresa.id, codigo } });
    assert.deepEqual([Number(vale.saldo), vale.status], [199.8, 'ATIVO']);
  } finally {
    await limpar(E.empresa.id);
    await app.close();
  }
});

test('D2, D3, D6: mesa paga só com venda, taxa de serviço no caixa e filial', async () => {
  const app = await montarApp();
  const E = await montarEmpresa(app, 'Restaurante');
  try {
    const prato = await prisma.produto.create({ data: { empresaId: E.empresa.id, nome: 'Prato feito', unidade: 'UN', custo: 10, precoVenda: 30, controlaEstoque: false } });
    const suco = await prisma.produto.create({ data: { empresaId: E.empresa.id, nome: 'Suco', unidade: 'UN', custo: 2, precoVenda: 8, controlaEstoque: false } });

    // Mesa com 10% de serviço: 2 pratos + 1 suco = 68,00 + 6,80.
    const mesa = await E.G('POST', '/comandas', { filialId: E.filial.id, tipo: 'MESA', identificacao: '3', taxaServicoPct: 10 });
    assert.equal(mesa.s, 201, JSON.stringify(mesa.b));
    await E.G('POST', `/comandas/${mesa.b.id}/itens`, { produtoId: prato.id, quantidade: 2 });
    await E.G('POST', `/comandas/${mesa.b.id}/itens`, { produtoId: suco.id, quantidade: 1 });

    // D6 — operador da loja 2 não vê, não lança e não abre na loja 1.
    assert.equal((await E.O('GET', '/comandas')).b.length, 0);
    assert.equal((await E.O('GET', `/comandas?filialId=${E.filial.id}`)).s, 403);
    assert.equal((await E.O('GET', `/comandas/${mesa.b.id}`)).s, 404);
    assert.equal((await E.O('POST', `/comandas/${mesa.b.id}/itens`, { produtoId: suco.id })).s, 404);
    assert.equal((await E.O('POST', '/comandas', { filialId: E.filial.id, identificacao: '9' })).s, 403);
    assert.equal((await E.O('GET', `/cozinha/pedidos?filialId=${E.filial.id}`)).s, 403);
    const naLoja2 = await E.O('POST', '/comandas', { filialId: E.filial2.id, identificacao: '9' });
    assert.equal(naLoja2.s, 201, JSON.stringify(naLoja2.b));

    const fechar = await E.G('POST', `/comandas/${mesa.b.id}/fechar`);
    assert.equal(fechar.s, 200, JSON.stringify(fechar.b));
    assert.equal(fechar.b.totais.taxaServico, 6.8);

    // D2 — operador não dá a conta como paga sem venda.
    const semVenda = await E.O('POST', `/comandas/${naLoja2.b.id}/concluir`, { vendaId: null });
    assert.equal(semVenda.s, 403, JSON.stringify(semVenda.b));

    // D3 — itens diferentes da conta são recusados; a taxa entra no total.
    const errada = await E.G('POST', '/vendas', { filialId: E.filial.id, comandaId: mesa.b.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: prato.id, quantidade: 1 }] });
    assert.equal(errada.s, 422, JSON.stringify(errada.b));
    const semTaxaPaga = await E.G('POST', '/vendas', { filialId: E.filial.id, comandaId: mesa.b.id, formaPagamento: 'DINHEIRO', itens: fechar.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 68 }] });
    assert.equal(semTaxaPaga.s, 422, 'pagou só os itens com a taxa aceita');
    const venda = await E.G('POST', '/vendas', { filialId: E.filial.id, comandaId: mesa.b.id, formaPagamento: 'DINHEIRO', itens: fechar.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 74.8, valorRecebido: 80 }] });
    assert.equal(venda.s, 201, JSON.stringify(venda.b));
    assert.equal(Number(venda.b.venda.total), 74.8);
    const depois = await prisma.comanda.findUniqueOrThrow({ where: { id: mesa.b.id } });
    assert.deepEqual([depois.status, depois.vendaId], ['PAGA', venda.b.venda.id], 'a mesa ficou paga pela venda');
    const deNovo = await E.G('POST', '/vendas', { filialId: E.filial.id, comandaId: mesa.b.id, formaPagamento: 'DINHEIRO', itens: fechar.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 74.8 }] });
    assert.equal(deNovo.s, 409, 'a mesma mesa não é paga duas vezes');

    // Cliente recusou os 10%: cobra só os itens.
    const m2 = await E.G('POST', '/comandas', { filialId: E.filial.id, identificacao: '4', taxaServicoPct: 10 });
    await E.G('POST', `/comandas/${m2.b.id}/itens`, { produtoId: suco.id, quantidade: 2 });
    const f2 = await E.G('POST', `/comandas/${m2.b.id}/fechar`);
    const v2 = await E.G('POST', '/vendas', { filialId: E.filial.id, comandaId: m2.b.id, cobrarTaxaServico: false, formaPagamento: 'DINHEIRO', itens: f2.b.itens, pagamentos: [{ forma: 'DINHEIRO', valor: 16 }] });
    assert.equal(v2.s, 201, JSON.stringify(v2.b));

    // Concluir com uma venda solta de outro valor (ex.: um suco no balcão) é recusado.
    const m4 = await E.G('POST', '/comandas', { filialId: E.filial.id, identificacao: '6' });
    await E.G('POST', `/comandas/${m4.b.id}/itens`, { produtoId: prato.id, quantidade: 2 });
    const solta = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: suco.id, quantidade: 1 }] });
    const comSolta = await E.G('POST', `/comandas/${m4.b.id}/concluir`, { vendaId: solta.b.venda.id });
    assert.equal(comSolta.s, 422, JSON.stringify(comSolta.b));

    // Gestor dá como paga sem venda só com motivo, e fica na auditoria.
    const m3 = await E.G('POST', '/comandas', { filialId: E.filial.id, identificacao: '5' });
    await E.G('POST', `/comandas/${m3.b.id}/itens`, { produtoId: suco.id });
    assert.equal((await E.G('POST', `/comandas/${m3.b.id}/concluir`, { vendaId: null })).s, 422, 'sem motivo');
    const ok = await E.G('POST', `/comandas/${m3.b.id}/concluir`, { vendaId: null, motivo: 'Pago na maquininha antiga' });
    assert.equal(ok.b.status, 'PAGA');
    assert.equal(await prisma.auditoria.count({ where: { empresaId: E.empresa.id, entidade: 'Comanda', entidadeId: m3.b.id } }), 1);
  } finally {
    await limpar(E.empresa.id);
    await app.close();
  }
});

test('D7, D8: módulos e limites do plano no servidor', async () => {
  // Rotas → módulos do menu.
  assert.equal(moduloDaRota('/comandas?status=ATIVAS'), 'mesas');
  assert.equal(moduloDaRota('/rh/indicadores'), 'rh');
  assert.equal(moduloDaRota('/integracoes/central/focusnfe'), null, 'Focus NFe é de todos os planos');
  assert.equal(moduloDaRota('/integracoes/central/google-maps'), 'central-integracoes');
  assert.equal(moduloDaRota('/vendas'), null);
  const essencialRoupas = modulosDoPlano('ESSENCIAL', 'ROUPAS');
  assert.equal(rotaNoPlano(essencialRoupas, '/comandas'), false);
  assert.equal(rotaNoPlano(essencialRoupas, '/rh/funcionarios'), false);
  assert.equal(rotaNoPlano(modulosDoPlano('ESSENCIAL', 'ALIMENTACAO'), '/comandas'), true, 'mesas é o básico do restaurante');
  assert.equal(rotaNoPlano(null, '/rh/funcionarios'), true, 'empresa antiga sem plano não perde nada');
  assert.deepEqual(limitesDoPlano('ESSENCIAL'), { filiais: 3, usuarios: 5 });
  assert.deepEqual(limitesDoPlano('REDE'), { filiais: null, usuarios: null });

  // Pelo servidor: empresa do plano Essencial (roupas) não abre mesa.
  const app = await montarApp();
  const E = await montarEmpresa(app, 'Moda essencial');
  try {
    await prisma.empresa.update({ where: { id: E.empresa.id }, data: { ramo: 'ROUPAS' } });
    await prisma.assinatura.create({ data: { empresaId: E.empresa.id, status: 'ATIVA', plano: 'ESSENCIAL', valorMensal: 149.9, trialInicio: new Date(), trialFim: new Date(Date.now() + 86_400_000) } as any });
    esquecerAcesso(E.empresa.id);
    const mesa = await E.G('POST', '/comandas', { filialId: E.filial.id, identificacao: '1' });
    assert.equal(mesa.s, 403, JSON.stringify(mesa.b));
    assert.equal(mesa.b.codigo, 'FORA_DO_PLANO');
    // 04/12: o Essencial inclui 1 loja e permite até 3. Com as lojas de teste, a próxima loja
    // passa das incluídas: pede confirmação do valor a mais (409). Usuário ainda cabe.
    await assert.rejects(exigirLimiteDoPlano(E.empresa.id, 'filiais'), (e: any) => e.status === 409 && e.extra?.codigo === 'CONFIRMAR_VALOR_EXTRA');
    await exigirLimiteDoPlano(E.empresa.id, 'usuarios');
  } finally {
    esquecerAcesso(E.empresa.id);
    await limpar(E.empresa.id);
    await app.close();
  }
});

test('D9, D10: exportação LGPD e pendência fiscal de venda cancelada', async () => {
  const app = await montarApp();
  const E = await montarEmpresa(app, 'Mercado');
  try {
    const cliente = await prisma.cliente.create({ data: { empresaId: E.empresa.id, nome: 'Titular Teste' } });
    // D9 — operador não exporta; gestor exporta e fica registrado.
    assert.equal((await E.O('GET', `/lgpd/clientes/${cliente.id}/exportar`)).s, 403);
    const exp = await E.G('GET', `/lgpd/clientes/${cliente.id}/exportar`);
    assert.equal(exp.s, 200, JSON.stringify(exp.b));
    assert.equal(await prisma.auditoria.count({ where: { empresaId: E.empresa.id, acao: 'EXPORTAR', entidade: 'Cliente', entidadeId: cliente.id } }), 1);

    // D10 — nota rejeitada de venda cancelada some da lista; a de venda válida continua.
    const arroz = await prisma.produto.create({ data: { empresaId: E.empresa.id, nome: 'Arroz', unidade: 'UN', custo: 10, precoVenda: 25, controlaEstoque: false } });
    const ativa = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: arroz.id, quantidade: 1 }] });
    const cancelada = await E.G('POST', '/vendas', { filialId: E.filial.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: arroz.id, quantidade: 1 }] });
    for (const v of [ativa, cancelada]) {
      await prisma.fiscalDocumento.create({ data: { empresaId: E.empresa.id, filialId: E.filial.id, vendaId: v.b.venda.id, modelo: 'NFCE', status: 'REJEITADO', ambiente: 'HOMOLOGACAO', referencia: `ref-${randomUUID()}`, mensagem: 'Rejeição de teste' } as any });
    }
    assert.equal((await E.G('POST', `/vendas/${cancelada.b.venda.id}/cancelar`, { motivo: 'Cancelada para o teste' })).s, 200);
    const { itens } = await listarPendencias(E.empresa.id, null);
    const vendas = itens.map((i: any) => i.vendaId);
    assert.ok(vendas.includes(ativa.b.venda.id), 'a nota da venda válida continua pedindo atenção');
    assert.ok(!vendas.includes(cancelada.b.venda.id), 'a nota da venda cancelada sai da lista');
  } finally {
    await limpar(E.empresa.id);
    await app.close();
  }
});
