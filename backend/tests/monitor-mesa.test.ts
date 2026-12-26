/**
 * 26/12 — monitor da mesa: o cliente pede, chama o atendente e paga com PIX (provedor SIMULADO).
 * Cobre: conta inteira, divisão igual, "cada um o seu", preço mudado depois do pedido, travas para a
 * loja não cobrar de novo, cancelamento, PIX que cai depois de cancelar, comprovante por e-mail
 * opcional, isolamento entre empresas e aviso ao caixa.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { alimentacaoRoutes } from '../src/modules/comandas/alimentacao.routes.js';
import { monitorMesaRoutes } from '../src/modules/comandas/monitor-mesa.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { definirProvedorPixDeTeste, type ProvedorPix } from '../src/modules/payments/pix-dinamico.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const pular = !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test';

function provedorSimulado() {
  const cobrancas = new Map<string, { valor: number; ref: string; pago: boolean; copia: string }>();
  let recusar = false;
  const p: ProvedorPix = {
    id: 'asaas',
    async criar(x) {
      if (recusar) throw new (await import('../src/lib/erros.js')).ErroDeNegocio('Asaas recusou o PIX', 502);
      const id = `pay_${randomUUID()}`;
      cobrancas.set(id, { valor: x.valor, ref: `pdvpix:${x.txid}`, pago: false, copia: `SIM${id}` });
      return { idProvedor: id, copiaECola: `SIM${id}`, qrCodeBase64: 'data:image/png;base64,AA' };
    },
    async consultar({ idProvedor }) { const c = cobrancas.get(idProvedor)!; return { pago: c.pago, valor: c.valor, status: c.pago ? 'RECEIVED' : 'PENDING', pagoEm: c.pago ? new Date() : null, referencia: c.ref }; },
  };
  return { p, recusar: (v: boolean) => { recusar = v; }, pagar: (copia: string) => { const c = [...cobrancas.values()].find((x) => x.copia === copia); assert.ok(c, 'PIX existe'); c.pago = true; } };
}

async function montar() {
  const sim = provedorSimulado();
  definirProvedorPixDeTeste(() => sim.p);
  await prisma.rateLimitJanela.deleteMany({ where: { chave: { startsWith: 'publico:monitor' } } });
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, comandasRoutes, alimentacaoRoutes, monitorMesaRoutes]) await app.register(r);
  await app.ready();
  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Bistro ${s}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Centro' } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Caixa', email: `m-${s}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
  const auth = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };
  const chamar = async (method: string, url: string, payload?: any, headers = {}) => { const r = await app.inject({ method: method as any, url, headers, payload }); return { s: r.statusCode, b: r.json() as any }; };
  const G = (method: string, url: string, payload?: any) => chamar(method, url, payload, auth);
  const base = { empresaId: empresa.id, unidade: 'UN', status: 'ATIVO' as const, controlaEstoque: false };
  const bacon = await prisma.produto.create({ data: { ...base, nome: 'Bacon extra', sku: `bac-${s}`, custo: 1, precoVenda: 5 } });
  const burger = await prisma.produto.create({ data: { ...base, nome: 'Burger', sku: `bur-${s}`, custo: 10, precoVenda: 30, enviaCozinha: true, opcoesPreparo: [{ grupo: 'Extras', obrigatorio: false, maximo: 2, opcoes: [{ nome: 'Bacon', produtoId: bacon.id }] }] } });
  const chope = await prisma.produto.create({ data: { ...base, nome: 'Chope', sku: `cho-${s}`, custo: 3, precoVenda: 10, enviaCozinha: true } });
  const criarMesa = async (mesa: string) => {
    const qr = (await G('POST', '/cardapio/qr', { filialId: filial.id, mesa, permitePedido: false })).b;
    const token = (await G('POST', `/cardapio/qr/${qr.id}/monitor`, { ligar: true })).b.tokenMonitor as string;
    const M = (method: string, caminho = '', payload?: any) => chamar(method, `/publico/monitor/${token}${caminho}`, payload);
    return { qr, token, M };
  };
  /** Mesa aberta com 1 burger com bacon (35) e 2 chopes (20) = 55, serviço de 10%. */
  const mesaComConsumo = async (mesa: string, taxaServicoPct = 10) => {
    const x = await criarMesa(mesa);
    const c = (await G('POST', '/comandas', { filialId: filial.id, tipo: 'MESA', identificacao: mesa, taxaServicoPct })).b;
    assert.equal((await G('POST', `/comandas/${c.id}/itens`, { produtoId: burger.id, quantidade: 1, escolhas: [{ grupo: 'Extras', nome: 'Bacon' }] })).s, 201);
    assert.equal((await G('POST', `/comandas/${c.id}/itens`, { produtoId: chope.id, quantidade: 2 })).s, 201);
    return { ...x, comandaId: c.id as string };
  };
  const status = async (id: string) => (await prisma.comanda.findUniqueOrThrow({ where: { id } })).status;
  /** Deixa o servidor consultar o provedor de novo sem esperar o intervalo. */
  const liberar = (id: string) => prisma.pagamentoMesa.update({ where: { id }, data: { verificadoEm: null } });
  const fim = async () => { definirProvedorPixDeTeste(null); await app.close(); };
  return { app, sim, empresa, filial, G, burger, bacon, chope, criarMesa, mesaComConsumo, status, liberar, chamar, fim };
}

test('monitor: cardápio, pedido confirmado pelo garçom e chamar atendente', { skip: pular }, async () => {
  const T = await montar();
  try {
    const { M, qr, token } = await T.criarMesa('1');
    const c = await M('GET');
    assert.equal(c.s, 200, JSON.stringify(c.b));
    assert.equal(c.b.mesa, '1'); assert.equal(c.b.pix, true); assert.equal(c.b.tema, 'ESCURO');
    const item = c.b.itens.find((i: any) => i.nome === 'Burger');
    assert.deepEqual(item.opcoes[0].opcoes, [{ nome: 'Bacon', preco: 5 }]);
    assert.ok(!JSON.stringify(c.b).includes('custo'), 'sem custo na tela pública');
    // O token do QR impresso não abre o monitor, e o do monitor não abre o cardápio do QR.
    assert.equal((await T.chamar('GET', `/publico/monitor/${qr.token}`)).s, 404);
    assert.equal((await T.chamar('GET', `/publico/cardapio/${token}`)).s, 404);

    const ped = await M('POST', '/pedidos', { itens: [{ produtoId: T.burger.id, quantidade: 1, escolhas: [{ grupo: 'Extras', nome: 'Bacon' }] }] });
    assert.equal(ped.s, 201, JSON.stringify(ped.b));
    assert.equal((await M('GET', '/mesa')).b.pedidos[0].status, 'AGUARDANDO');
    assert.equal((await T.G('POST', `/garcom/pedidos-qr/${ped.b.id}/aceitar`)).s, 200);
    const mesa = (await M('GET', '/mesa')).b;
    assert.equal(mesa.pedidos.length, 0); assert.equal(mesa.itens[0].cozinha, 'PENDENTE'); assert.equal(mesa.conta.total, 35);

    // Chamar duas vezes deixa um chamado só.
    await M('POST', '/chamar', { motivo: 'MAQUININHA' }); await M('POST', '/chamar', { motivo: 'MAQUININHA' });
    const av = (await T.G('GET', '/garcom/avisos')).b;
    assert.equal(av.ativo, true); assert.equal(av.chamados.length, 1); assert.equal(av.chamados[0].motivo, 'MAQUININHA');
    await T.G('POST', `/garcom/chamados/${av.chamados[0].id}/atender`);
    assert.deepEqual((await M('GET', '/mesa')).b.chamados, []);

    // Cor e PIX valem para a loja; mesa nova herda. Desligar derruba o endereço.
    await T.G('PUT', '/cardapio/monitor/config', { filialId: T.filial.id, tema: 'CLARO', pix: false });
    const nova = await T.criarMesa('99');
    const cfg = (await nova.M('GET')).b; assert.equal(cfg.tema, 'CLARO'); assert.equal(cfg.pix, false);
    assert.equal((await M('POST', '/pagamentos', { tipo: 'TUDO' })).s, 409);
    await T.G('POST', `/cardapio/qr/${qr.id}/monitor`, { ligar: false });
    assert.equal((await M('GET')).s, 404);
  } finally { await T.fim(); }
});

test('monitor: conta inteira com PIX, caixa avisado, trava e venda pelo valor pago', { skip: pular }, async () => {
  const T = await montar();
  try {
    const { M, comandaId } = await T.mesaComConsumo('2');
    assert.equal((await M('GET', '/mesa')).b.conta.total, 60.5);
    const pg = await M('POST', '/pagamentos', { tipo: 'TUDO' });
    assert.equal(pg.s, 201, JSON.stringify(pg.b));
    assert.equal(pg.b.total, 60.5); assert.equal(await T.status(comandaId), 'FECHANDO');
    // Enquanto o cliente paga, a loja não cobra, cancela nem reabre por outro caminho.
    assert.equal((await T.G('POST', `/comandas/${comandaId}/fechar`, {})).s, 409);
    assert.equal((await T.G('POST', `/comandas/${comandaId}/reabrir`)).s, 409);
    assert.equal((await T.G('POST', `/comandas/${comandaId}/cancelar`, { motivo: 'teste' })).s, 409);
    assert.equal((await M('POST', '/pagamentos', { tipo: 'TUDO' })).s, 409, 'um pagamento por vez');
    assert.equal((await T.G('POST', `/garcom/pagamentos-mesa/${pg.b.id}/registrar-venda`, {})).s, 409, 'sem PIX confirmado não vende');

    T.sim.pagar(pg.b.partes[0].pix.copiaECola);
    await T.liberar(pg.b.id);
    const av = (await T.G('GET', '/garcom/avisos')).b.pagamentos[0];
    assert.equal(av.status, 'PAGO'); assert.equal(av.mesa, '2'); assert.equal(av.pago, 60.5);
    assert.equal((await M('GET', `/pagamentos/${pg.b.id}`)).b.status, 'PAGO');
    assert.equal((await M('POST', `/pagamentos/${pg.b.id}/cancelar`)).s, 409, 'pago não cancela');
    // Quem sentar depois não vê a conta de quem já pagou.
    const depois = (await M('GET', '/mesa')).b; assert.deepEqual(depois.itens, []); assert.equal(depois.conta.total, 0);

    // O preço do cadastro mudou depois do pedido: a venda sai pelo valor que o cliente pagou.
    await prisma.produto.update({ where: { id: T.burger.id }, data: { precoVenda: 99 } });
    // Venda comum tentando cobrar os mesmos itens: recusada.
    const direta = await T.G('POST', '/vendas', { filialId: T.filial.id, comandaId, formaPagamento: 'DINHEIRO', itens: [{ produtoId: T.burger.id, quantidade: 1 }, { produtoId: T.bacon.id, quantidade: 1 }, { produtoId: T.chope.id, quantidade: 2 }] });
    assert.equal(direta.s, 409, JSON.stringify(direta.b));
    const [v1, v2] = await Promise.all([1, 2].map(() => T.G('POST', `/garcom/pagamentos-mesa/${pg.b.id}/registrar-venda`, {})));
    assert.deepEqual([v1.s, v2.s].filter((x) => x === 201).length, 1, JSON.stringify([v1, v2]));
    const vendas = await prisma.venda.findMany({ where: { empresaId: T.empresa.id }, include: { itens: true } });
    assert.equal(vendas.length, 1); assert.equal(Number(vendas[0].total), 60.5);
    assert.equal(await T.status(comandaId), 'PAGA');
    assert.equal((await T.G('GET', '/garcom/avisos')).b.pagamentos.length, 0);
    assert.equal((await T.G('POST', `/garcom/pagamentos-mesa/${pg.b.id}/registrar-venda`, {})).b.jaRegistrada, true);
  } finally { await T.fim(); }
});

test('monitor: dividir igual, resto em dinheiro no caixa', { skip: pular }, async () => {
  const T = await montar();
  try {
    const { M, comandaId } = await T.mesaComConsumo('3', 0);
    const pg = (await M('POST', '/pagamentos', { tipo: 'IGUAL', pessoas: 3 })).b;
    assert.deepEqual(pg.partes.map((p: any) => p.valor), [18.33, 18.33, 18.34]);
    T.sim.pagar(pg.partes[0].pix.copiaECola); await T.liberar(pg.id);
    let x = (await M('GET', `/pagamentos/${pg.id}`)).b;
    assert.equal(x.status, 'AGUARDANDO'); assert.equal(x.partes[0].paga, true);
    assert.equal((await M('POST', `/pagamentos/${pg.id}/cancelar`)).s, 409, 'uma parte já foi paga');
    x = (await M('POST', `/pagamentos/${pg.id}/partes/${pg.partes[1].id}/pix`)).b;
    const copia = x.partes[1].pix.copiaECola;
    assert.equal((await M('POST', `/pagamentos/${pg.id}/partes/${pg.partes[1].id}/pix`)).b.partes[1].pix.copiaECola, copia, 'mesmo PIX, sem gerar outro');
    T.sim.pagar(copia); await T.liberar(pg.id);
    const reg = (d: any) => T.G('POST', `/garcom/pagamentos-mesa/${pg.id}/registrar-venda`, d);
    assert.equal((await reg({})).s, 409, 'falta uma parte');
    assert.equal((await reg({ completarEmDinheiro: true })).s, 409, 'sem caixa aberto não recebe dinheiro');
    assert.equal((await T.G('POST', '/pdv/caixa/abrir', { filialId: T.filial.id, fundoTroco: 50 })).s, 200);
    const v = await reg({ completarEmDinheiro: true });
    assert.equal(v.s, 201, JSON.stringify(v.b));
    const pags = await prisma.vendaPagamento.findMany({ where: { empresaId: T.empresa.id }, orderBy: { ordem: 'asc' } });
    assert.deepEqual(pags.map((p) => [p.forma, Number(p.valor)]), [['PIX', 18.33], ['PIX', 18.33], ['DINHEIRO', 18.34]]);
    assert.equal(await T.status(comandaId), 'PAGA');
  } finally { await T.fim(); }
});

test('monitor: cada um o seu, com couvert no fim', { skip: pular }, async () => {
  const T = await montar();
  try {
    await prisma.operacaoRestaurante.create({ data: { empresaId: T.empresa.id, filialId: T.filial.id, couvertValor: 8, couvertDias: [0, 1, 2, 3, 4, 5, 6] } });
    const { M, comandaId } = await T.mesaComConsumo('4');
    await prisma.comanda.update({ where: { id: comandaId }, data: { pessoas: 2 } });
    const conta = (await M('GET', '/mesa')).b;
    assert.equal(conta.conta.total, 76.5, 'mostra o couvert (2 x 8) antes de pagar');
    const chope = conta.itens.find((i: any) => i.nome === 'Chope');
    const p1 = (await M('POST', '/pagamentos', { tipo: 'ITENS', itens: [{ itemId: chope.id, quantidade: 1 }], cobrarTaxa: false })).b;
    assert.equal(p1.total, 10); assert.equal(await T.status(comandaId), 'ABERTA');
    T.sim.pagar(p1.partes[0].pix.copiaECola); await T.liberar(p1.id);
    assert.equal((await M('GET', `/pagamentos/${p1.id}`)).b.status, 'PAGO');
    // Item pago não pode ser cancelado nem mudar de mesa; o resto da conta segue.
    const pago = await prisma.pagamentoMesa.findUniqueOrThrow({ where: { id: p1.id } });
    assert.equal((await T.G('POST', `/comandas/itens/${pago.itemIds[0]}/cancelar`, { motivo: 'teste' })).s, 409);
    const p2 = (await M('POST', '/pagamentos', { tipo: 'TUDO' })).b;
    assert.equal(p2.total, 65.5, '(35 + 10) + 10% + couvert 16');
    T.sim.pagar(p2.partes[0].pix.copiaECola); await T.liberar(p2.id);
    for (const p of [p2, p1]) { const v = await T.G('POST', `/garcom/pagamentos-mesa/${p.id}/registrar-venda`, {}); assert.equal(v.s, 201, JSON.stringify(v.b)); }
    assert.equal(await T.status(comandaId), 'PAGA');
    const totais = (await prisma.venda.findMany({ where: { empresaId: T.empresa.id } })).map((v) => Number(v.total)).sort((a, b) => a - b);
    assert.deepEqual(totais, [10, 65.5]);
  } finally { await T.fim(); }
});

test('monitor: happy hour, PIX recusado, cancelar, vencer e PIX que cai depois', { skip: pular }, async () => {
  const T = await montar();
  try {
    await prisma.horarioEspecial.create({ data: { empresaId: T.empresa.id, nome: 'HH', diasSemana: [0, 1, 2, 3, 4, 5, 6], inicio: '00:00', fim: '23:59', tipo: 'PERCENTUAL', valor: 50, produtoIds: [T.chope.id], categoriaIds: [] } });
    const { M, comandaId } = await T.mesaComConsumo('5', 0);
    assert.equal((await M('GET')).b.itens.find((i: any) => i.nome === 'Chope').preco, 5);
    // Provedor recusa: a conta volta como estava.
    T.sim.recusar(true);
    assert.equal((await M('POST', '/pagamentos', { tipo: 'TUDO' })).s, 502);
    assert.equal(await T.status(comandaId), 'ABERTA');
    T.sim.recusar(false);
    // Cancelar reabre a conta; o PIX que cai depois volta a valer.
    const p1 = (await M('POST', '/pagamentos', { tipo: 'TUDO' })).b;
    assert.equal(p1.total, 45);
    assert.equal((await M('POST', `/pagamentos/${p1.id}/cancelar`)).b.status, 'CANCELADO');
    assert.equal(await T.status(comandaId), 'ABERTA');
    T.sim.pagar(p1.partes[0].pix.copiaECola); await T.liberar(p1.id);
    assert.equal((await T.G('GET', '/garcom/avisos')).b.pagamentos[0].status, 'PAGO');
    const v = await T.G('POST', `/garcom/pagamentos-mesa/${p1.id}/registrar-venda`, {});
    assert.equal(v.s, 201, JSON.stringify(v.b));
    assert.equal(Number((await prisma.venda.findFirstOrThrow({ where: { empresaId: T.empresa.id } })).total), 45);

    // PIX vencido sem pagar solta a conta sozinho; se cair depois de o caixa já ter recebido, pede devolução.
    const b = await T.mesaComConsumo('6', 0);
    const p2 = (await b.M('POST', '/pagamentos', { tipo: 'TUDO' })).b;
    await prisma.pixCobranca.updateMany({ where: { empresaId: T.empresa.id, status: 'PENDENTE' }, data: { expiraEm: new Date(Date.now() - 1000) } });
    await T.liberar(p2.id);
    assert.equal((await b.M('GET', `/pagamentos/${p2.id}`)).b.status, 'CANCELADO');
    assert.equal(await T.status(b.comandaId), 'ABERTA');
    const conta = await T.G('POST', `/comandas/${b.comandaId}/fechar`, {});
    assert.equal(conta.s, 200, JSON.stringify(conta.b));
    assert.equal((await b.M('GET', '/mesa')).b.comCaixa, true);
    assert.equal((await b.M('POST', '/pagamentos', { tipo: 'TUDO' })).s, 409, 'conta com o caixa');
    assert.equal((await T.G('POST', '/vendas', { filialId: T.filial.id, comandaId: b.comandaId, formaPagamento: 'DINHEIRO', itens: conta.b.itens })).s, 201);
    T.sim.pagar(p2.partes[0].pix.copiaECola); await T.liberar(p2.id);
    assert.equal((await T.G('GET', '/garcom/avisos')).b.pagamentos[0].status, 'DEVOLVER');
    assert.equal((await T.G('POST', `/garcom/pagamentos-mesa/${p2.id}/devolvido`)).s, 200);
    assert.equal((await T.G('GET', '/garcom/avisos')).b.pagamentos.length, 0);
  } finally { await T.fim(); }
});

test('monitor: comprovante por e-mail só se o cliente quiser; uma mesa não vê a outra', { skip: pular }, async () => {
  const T = await montar();
  const fetchReal = globalThis.fetch;
  const chaveReal = process.env.RESEND_API_KEY;
  const enviados: any[] = [];
  let status = 200;
  process.env.RESEND_API_KEY = 'chave-de-teste';
  globalThis.fetch = (async (_u: any, init: any) => { if (status === 200) enviados.push(JSON.parse(init.body)); return new Response('{"id":"x"}', { status }); }) as typeof fetch;
  try {
    const { M } = await T.mesaComConsumo('7');
    const outra = await T.criarMesa('8');
    const pg = (await M('POST', '/pagamentos', { tipo: 'TUDO' })).b;
    const parte = pg.partes[0];
    const url = `/pagamentos/${pg.id}/partes/${parte.id}/comprovante`;
    assert.equal((await M('POST', url, { email: 'cliente@teste.local' })).s, 409, 'antes de pagar não manda');
    T.sim.pagar(parte.pix.copiaECola); await T.liberar(pg.id);
    await M('GET', `/pagamentos/${pg.id}`);
    assert.equal(enviados.length, 0, 'sem pedir, nada é enviado');
    assert.equal((await outra.M('GET', `/pagamentos/${pg.id}`)).s, 404);
    assert.equal((await outra.M('POST', url, { email: 'cliente@teste.local' })).s, 404);
    assert.equal((await M('POST', url, { email: 'errado' })).s, 400);
    status = 500; assert.equal((await M('POST', url, { email: 'cliente@teste.local' })).s, 502); status = 200;
    assert.equal((await M('POST', url, { email: 'cliente@teste.local' })).s, 200);
    assert.deepEqual(enviados[0].to, ['cliente@teste.local']);
    assert.match(enviados[0].text, /Burger/); assert.match(enviados[0].text, /60,50/); assert.match(enviados[0].text, /não substitui a nota fiscal/);
    assert.match(enviados[0].from, new RegExp(T.empresa.nome));
  } finally {
    globalThis.fetch = fetchReal;
    if (chaveReal === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = chaveReal;
    await T.fim();
  }
});

test('monitor: baixa no estoque uma vez só, na venda (produto simples, ficha técnica e adicional)', { skip: pular }, async () => {
  const T = await montar();
  try {
    const novo = (nome: string, extra = {}) => prisma.produto.create({ data: { empresaId: T.empresa.id, unidade: 'UN', status: 'ATIVO', nome, sku: randomUUID(), custo: 2, precoVenda: 10, controlaEstoque: true, ...extra } });
    const [pao, carne, queijo, lata] = await Promise.all([novo('Pão'), novo('Carne'), novo('Queijo extra', { precoVenda: 4 }), novo('Lata', { enviaCozinha: true })]);
    // Prato com ficha técnica (tipo KIT): sem estoque próprio, a venda baixa os ingredientes.
    const kit = await prisma.tipoProduto.upsert({ where: { empresaId_codigo: { empresaId: T.empresa.id, codigo: 'KIT' } }, update: {}, create: { empresaId: T.empresa.id, nome: 'Kit', codigo: 'KIT' } });
    const lanche = await novo('Lanche', { ehKit: true, tipoProdutoId: kit.id, precoVenda: 25, enviaCozinha: true, controlaEstoque: false, opcoesPreparo: [{ grupo: 'Extras', obrigatorio: false, maximo: 1, opcoes: [{ nome: 'Queijo', produtoId: queijo.id }] }] });
    await prisma.composicaoKit.createMany({ data: [{ empresaId: T.empresa.id, kitProdutoId: lanche.id, ingredienteProdutoId: pao.id, quantidadePorKit: 1, ordem: 1 }, { empresaId: T.empresa.id, kitProdutoId: lanche.id, ingredienteProdutoId: carne.id, quantidadePorKit: 2, ordem: 2 }] });
    await prisma.estoque.createMany({ data: [pao, carne, queijo, lata].map((p) => ({ empresaId: T.empresa.id, filialId: T.filial.id, produtoId: p.id, quantidade: 20 })) });
    const saldo = async () => Object.fromEntries(await Promise.all(([['pao', pao], ['carne', carne], ['queijo', queijo], ['lata', lata]] as const).map(async ([k, p]) => [k, Number((await prisma.estoque.findFirstOrThrow({ where: { produtoId: p.id, filialId: T.filial.id } })).quantidade)])));
    const cheio = { pao: 20, carne: 20, queijo: 20, lata: 20 };

    // Pedido feito pelo cliente no monitor e confirmado pelo garçom.
    const { M } = await T.criarMesa('9');
    const ped = await M('POST', '/pedidos', { itens: [{ produtoId: lanche.id, quantidade: 2, escolhas: [{ grupo: 'Extras', nome: 'Queijo' }] }, { produtoId: lata.id, quantidade: 3 }] });
    assert.equal((await T.G('POST', `/garcom/pedidos-qr/${ped.b.id}/aceitar`)).s, 200);
    assert.deepEqual(await saldo(), cheio, 'pedido ainda não é venda');

    // Uma pessoa paga 1 das 3 latas; o resto da mesa paga depois.
    const latas = (await M('GET', '/mesa')).b.itens.find((i: any) => i.nome === 'Lata');
    const p1 = (await M('POST', '/pagamentos', { tipo: 'ITENS', itens: [{ itemId: latas.id, quantidade: 1 }] })).b;
    T.sim.pagar(p1.partes[0].pix.copiaECola); await T.liberar(p1.id);
    assert.equal((await T.G('POST', `/garcom/pagamentos-mesa/${p1.id}/registrar-venda`, {})).s, 201);
    assert.deepEqual(await saldo(), { ...cheio, lata: 19 });

    const p2 = (await M('POST', '/pagamentos', { tipo: 'TUDO' })).b;
    assert.equal(p2.total, 78, '2 x (25 + 4) + 2 x 10');
    T.sim.pagar(p2.partes[0].pix.copiaECola); await T.liberar(p2.id);
    assert.equal((await T.G('POST', '/pdv/caixa/abrir', { filialId: T.filial.id, fundoTroco: 0 })).s, 200);
    assert.deepEqual((await T.G('GET', '/garcom/avisos')).b.meuCaixaEm, [T.filial.id]);
    // Dois caixas abertos registrando ao mesmo tempo: baixa uma vez só.
    await Promise.all([1, 2].map(() => T.G('POST', `/garcom/pagamentos-mesa/${p2.id}/registrar-venda`, {})));
    await T.G('POST', `/garcom/pagamentos-mesa/${p2.id}/registrar-venda`, {});
    assert.deepEqual(await saldo(), { pao: 18, carne: 16, queijo: 18, lata: 17 });
    assert.equal(await prisma.venda.count({ where: { empresaId: T.empresa.id } }), 2);
  } finally { await T.fim(); }
});
