/**
 * Fase 7: delivery próprio (pedido, taxa por bairro, status, entregador, acompanhamento público,
 * receber no caixa com a taxa de entrega), iFood com servidor dublê (polling, importação pelo
 * externalCode, ack só do que foi tratado, evento repetido, aviso de status, cancelamento),
 * couvert, consumação mínima, happy hour na venda da mesa e alerta de falta de ingredientes,
 * com baixa da ficha técnica uma vez só.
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
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { deliveryRoutes } from '../src/modules/comandas/delivery.routes.js';
import { acrescimosDaConta, dentroDaJanela, horaLocal, precoEspecial } from '../src/modules/comandas/operacao-restaurante.service.js';
import { transicaoValida } from '../src/modules/comandas/delivery.service.js';
import { moduloDaRota } from '../src/modules/assinatura/planos.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('Fase 7: janelas de horário, happy hour, acréscimos e status do delivery', () => {
  // 11/12/2026 21:30 UTC = sexta 18:30 em São Paulo.
  assert.deepEqual(horaLocal(new Date('2026-12-11T21:30:00Z')), { dia: 5, hhmm: '18:30' });
  assert.equal(dentroDaJanela(5, '18:30', [5], '17:00', '20:00'), true);
  assert.equal(dentroDaJanela(5, '20:00', [5], '17:00', '20:00'), false, 'fim não incluso');
  assert.equal(dentroDaJanela(6, '01:00', [5], '22:00', '02:00'), true, 'sexta 22h–2h vale na madrugada de sábado');
  assert.equal(dentroDaJanela(5, '01:00', [5], '22:00', '02:00'), false);
  const regras = [
    { id: 'pct', filialId: null, diasSemana: [5], inicio: '17:00', fim: '20:00', tipo: 'PERCENTUAL', valor: 30, produtoIds: [], categoriaIds: ['cerveja'] },
    { id: 'fixo', filialId: null, diasSemana: [5], inicio: '17:00', fim: '20:00', tipo: 'PRECO', valor: 6, produtoIds: ['chopp'], categoriaIds: [] },
  ];
  assert.deepEqual(precoEspecial(regras, { id: 'chopp', categoriaId: 'cerveja' }, 10, 5, '18:00'), { preco: 6, regraId: 'fixo' }, 'fica o menor');
  assert.deepEqual(precoEspecial(regras, { id: 'long', categoriaId: 'cerveja' }, 10, 5, '18:00'), { preco: 7, regraId: 'pct' });
  assert.equal(precoEspecial(regras, { id: 'long', categoriaId: 'cerveja' }, 10, 5, '21:00'), null);
  assert.equal(precoEspecial(regras, { id: 'agua', categoriaId: 'bebida' }, 5, 5, '18:00'), null);

  const regra = { couvertValor: 15, couvertDias: [5, 6], couvertInicio: '19:00', couvertFim: '23:59', consumacaoMinima: 50 };
  assert.deepEqual(acrescimosDaConta({ tipo: 'MESA', consumo: 60, pessoas: 2, regra, abertura: { dia: 5, hhmm: '20:00' } }).map((a) => [a.tipo, a.quantidade, a.precoUnit]), [['COUVERT', 2, 15], ['CONSUMACAO', 1, 40]]);
  assert.deepEqual(acrescimosDaConta({ tipo: 'MESA', consumo: 120, pessoas: 2, regra, abertura: { dia: 3, hhmm: '20:00' } }), [], 'quarta sem couvert; consumo acima do mínimo');
  assert.deepEqual(acrescimosDaConta({ tipo: 'ENTREGA', consumo: 10, pessoas: null, regra, abertura: { dia: 5, hhmm: '20:00' }, taxaEntrega: 7 }).map((a) => a.tipo), ['ENTREGA']);
  assert.equal(transicaoValida('PRONTO', 'SAIU', 'RETIRADA'), false);
  assert.equal(transicaoValida('PRONTO', 'ENTREGUE', 'ENTREGA'), false, 'entrega passa por SAIU');
  assert.equal(transicaoValida('SAIU', 'CANCELADO', 'ENTREGA'), false);
  assert.equal(moduloDaRota('/delivery/pedidos'), 'mesas'); assert.equal(moduloDaRota('/ifood/sincronizar'), 'mesas'); assert.equal(moduloDaRota('/restaurante/operacao'), 'mesas');
});

test('Fase 7 com banco: delivery, iFood, couvert, happy hour e ficha técnica', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [vendasRoutes, pdvRoutes, comandasRoutes, deliveryRoutes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F7 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F7 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const fetchOriginal = globalThis.fetch;
  const urlOriginal = process.env.IFOOD_API_URL;
  try {
    const loja = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Restaurante' } });
    const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `f7-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f7-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
    const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
    const inj = (method: any, url: string, payload?: any, u: any = gerente) => app.inject({ method, url, headers: h(u), payload });

    const tipoKit = await prisma.tipoProduto.upsert({ where: { empresaId_codigo: { empresaId: empresa.id, codigo: 'KIT' } }, update: {}, create: { empresaId: empresa.id, nome: 'Kit', codigo: 'KIT' } });
    const cervejas = await prisma.categoria.create({ data: { empresaId: empresa.id, nome: `Cervejas ${suf}` } });
    const pao = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Pão ${suf}`, sku: `F7P${suf}`, custo: 1, precoVenda: 2, unidade: 'UN', status: 'ATIVO', disponivelPdv: false } });
    const carne = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Carne ${suf}`, sku: `F7C${suf}`, custo: 5, precoVenda: 10, unidade: 'UN', status: 'ATIVO', disponivelPdv: false } });
    const burger = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Burger ${suf}`, sku: `F7B${suf}`, custo: 0, precoVenda: 30, unidade: 'UN', status: 'ATIVO', enviaCozinha: true, ehKit: true, controlaEstoque: false, tipoProdutoId: tipoKit.id } });
    await prisma.composicaoKit.create({ data: { empresaId: empresa.id, kitProdutoId: burger.id, ingredienteProdutoId: pao.id, quantidadePorKit: 1, ordem: 1 } });
    await prisma.composicaoKit.create({ data: { empresaId: empresa.id, kitProdutoId: burger.id, ingredienteProdutoId: carne.id, quantidadePorKit: 1, ordem: 2 } });
    const chopp = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Chopp ${suf}`, sku: `F7H${suf}`, custo: 3, precoVenda: 12, unidade: 'UN', status: 'ATIVO', categoriaId: cervejas.id } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: loja.id, produtoId: pao.id, quantidade: 10, valorTotal: 0 } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: loja.id, produtoId: carne.id, quantidade: 3, valorTotal: 0 } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: loja.id, produtoId: chopp.id, quantidade: 100, valorTotal: 0 } });
    const saldo = async (produtoId: string) => Number((await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: loja.id, produtoId } } })).quantidade);
    const cx = (await inj('POST', '/pdv/caixa/abrir', { filialId: loja.id, fundoTroco: 0 })).json();
    assert.ok(cx.id, 'caixa aberto');

    // ---------- Operação: couvert + consumação + happy hour (janela de agora) ----------
    const agora = horaLocal(new Date());
    const [hh, mm] = agora.hhmm.split(':').map(Number);
    const inicio = `${String((hh + 23) % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; const fim = `${String((hh + 1) % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    assert.equal((await inj('PUT', '/restaurante/operacao', { filialId: loja.id, couvertValor: 15, couvertDias: [], consumacaoMinima: 60 })).statusCode, 200);
    const hr = await inj('POST', '/restaurante/horarios-especiais', { nome: 'Happy hour', diasSemana: [], inicio, fim, tipo: 'PERCENTUAL', valor: 50, categoriaIds: [cervejas.id] });
    assert.equal(hr.statusCode, 201, hr.body);
    assert.equal((await inj('POST', '/restaurante/horarios-especiais', { nome: 'Errado', inicio: '25:00', fim: '10:00', tipo: 'PERCENTUAL', valor: 10 })).statusCode, 422);
    assert.equal((await inj('POST', '/restaurante/horarios-especiais', { nome: 'Alheia', inicio: '10:00', fim: '11:00', tipo: 'PERCENTUAL', valor: 10, categoriaIds: [cervejas.id] }, outroUser)).statusCode, 404);

    const mesa = (await inj('POST', '/comandas', { filialId: loja.id, tipo: 'MESA', identificacao: '9', pessoas: 2, taxaServicoPct: 10 })).json();
    const ic = await inj('POST', `/comandas/${mesa.id}/itens`, { produtoId: chopp.id, quantidade: 2 });
    assert.equal(ic.statusCode, 201, ic.body);
    assert.deepEqual([Number(ic.json().precoUnit), Number(ic.json().descontoUnit)], [6, 6], 'chopp pela metade no happy hour');
    const ib = await inj('POST', `/comandas/${mesa.id}/itens`, { produtoId: burger.id, quantidade: 2 });
    assert.deepEqual(ib.json().alertasEstoque, [], 'tem 3 carnes para 2 burgers');
    const ib2 = await inj('POST', `/comandas/${mesa.id}/itens`, { produtoId: burger.id, quantidade: 2 });
    assert.equal(ib2.json().alertasEstoque.length, 1, 'quarto burger: falta carne (aviso, não bloqueia)');
    assert.match(ib2.json().alertasEstoque[0], /Falta Carne/);
    assert.equal((await inj('GET', `/cozinha/faltas?filialId=${loja.id}`)).json()[0].falta, 1);
    await inj('POST', `/comandas/itens/${ib2.json().id}/cancelar`, { motivo: 'sem carne' });
    const sku = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Couvert', sku: 'NXC-COUVERT', custo: 0, precoVenda: 0, unidade: 'UN', status: 'ATIVO', controlaEstoque: false } });
    assert.equal((await inj('POST', `/comandas/${mesa.id}/itens`, { produtoId: sku.id })).statusCode, 422, 'couvert não é lançado à mão');

    // Fechar: consumo 12 + 60 = 72 ≥ 2×60 = 120? não → complemento 48; couvert 2×15 = 30; taxa 10% sobre 72 = 7,20.
    const f = await inj('POST', `/comandas/${mesa.id}/fechar`);
    assert.equal(f.statusCode, 200, f.body);
    const conta = f.json();
    assert.deepEqual(conta.acrescimos.map((a: any) => [a.tipo, a.valor]).sort(), [['CONSUMACAO', 48], ['COUVERT', 30]]);
    assert.deepEqual([conta.totais.subtotal, conta.totais.taxaServico, conta.totais.acrescimos, conta.totais.descontoHorario, conta.totais.total], [150, 7.2, 78, 12, 157.2]);
    assert.ok(!conta.itens.some((i: any) => i.produtoId === sku.id), 'acréscimo não vai como item do carrinho');
    const f2 = await inj('POST', `/comandas/${mesa.id}/fechar`);
    assert.equal(f2.json().acrescimos.length, 2, 'fechar de novo não duplica couvert');

    // Venda da mesa (como o PDV manda: itens da conta, sem acréscimos) cobra 157,20.
    const vMesa = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f7-mesa-${suf}` }, payload: {
      filialId: loja.id, caixaId: cx.id, origem: 'PDV', comandaId: mesa.id, cobrarTaxaServico: true, formaPagamento: 'DINHEIRO',
      pagamentos: [{ forma: 'DINHEIRO', valor: 157.2 }], itens: conta.itens.map((i: any) => ({ produtoId: i.produtoId, quantidade: i.quantidade, desconto: 0 })),
    } });
    assert.equal(vMesa.statusCode, 201, vMesa.body + JSON.stringify(conta));
    const vendaMesa = await prisma.venda.findFirstOrThrow({ where: { empresaId: empresa.id, id: vMesa.json().id ?? vMesa.json().venda?.id } });
    assert.equal(Number(vendaMesa.total), 157.2);
    assert.deepEqual([await saldo(pao.id), await saldo(carne.id)], [8, 1], 'ficha técnica baixou 2 pães e 2 carnes');
    const repetida = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f7-mesa-${suf}` }, payload: {
      filialId: loja.id, caixaId: cx.id, origem: 'PDV', comandaId: mesa.id, cobrarTaxaServico: true, formaPagamento: 'DINHEIRO',
      pagamentos: [{ forma: 'DINHEIRO', valor: 157.2 }], itens: conta.itens.map((i: any) => ({ produtoId: i.produtoId, quantidade: i.quantidade, desconto: 0 })),
    } });
    assert.ok(repetida.statusCode < 300, 'repetição devolve a mesma venda');
    assert.deepEqual([await saldo(pao.id), await saldo(carne.id)], [8, 1], 'sem baixa duplicada');
    assert.equal((await prisma.comanda.findUniqueOrThrow({ where: { id: mesa.id } })).status, 'PAGA');

    // ---------- Delivery próprio ----------
    await prisma.clubeTaxaEntrega.create({ data: { empresaId: empresa.id, bairro: 'Centro', bairroNorm: 'centro', taxa: 7 } });
    assert.equal((await inj('POST', '/delivery/pedidos', { filialId: loja.id, clienteNome: 'Ana', endereco: { logradouro: 'Rua A', numero: '1', bairro: 'Longe' }, itens: [{ produtoId: chopp.id, quantidade: 1 }] })).statusCode, 422, 'bairro sem taxa pede a taxa');
    const dp = await inj('POST', '/delivery/pedidos', { filialId: loja.id, clienteNome: 'Ana', telefone: '(43) 99999-0000', endereco: { logradouro: 'Rua A', numero: '1', bairro: 'Centro' }, pagamentoPrevisto: 'DINHEIRO', trocoPara: 50, itens: [{ produtoId: burger.id, quantidade: 1 }] });
    assert.equal(dp.statusCode, 201, dp.body);
    const ped = dp.json();
    assert.deepEqual([ped.numero, Number(ped.taxaEntrega), ped.status], [1, 7, 'RECEBIDO']);
    const ent = (await inj('POST', '/delivery/entregadores', { nome: 'Beto', telefone: '43988887777', veiculo: 'Moto' })).json();
    assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: 'ENTREGUE' })).statusCode, 409);
    for (const st of ['CONFIRMADO', 'PREPARANDO', 'PRONTO']) assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: st })).statusCode, 200);
    assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: 'SAIU' })).statusCode, 422, 'precisa do entregador');
    assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: 'SAIU', entregadorId: ent.id })).statusCode, 200);
    const pub = await app.inject({ method: 'GET', url: `/publico/delivery/${ped.tokenAcompanhamento}` });
    assert.equal(pub.statusCode, 200, pub.body);
    assert.equal(pub.json().status, 'SAIU'); assert.equal(pub.json().etapas.length, 5);
    assert.ok(!JSON.stringify(pub.json()).includes('Rua A') && !JSON.stringify(pub.json()).includes('99999'), 'sem endereço nem telefone no link público');
    assert.equal((await app.inject({ method: 'GET', url: '/publico/delivery/token-que-nao-existe' })).statusCode, 404);
    // A lista da loja traz o token para a tela copiar o link de acompanhamento ao cliente.
    const lista = (await inj('GET', `/delivery/pedidos?filialId=${loja.id}`)).json();
    assert.equal(lista.find((x: any) => x.id === ped.id).tokenAcompanhamento, ped.tokenAcompanhamento);
    // Ficha técnica sem baixa: prato da cozinha com composição mas sem tipo KIT aparece; o burger (KIT) não.
    const prato = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Prato sem tipo ${suf}`, sku: `F7FSB${suf}`, custo: 0, precoVenda: 20, unidade: 'UN', status: 'ATIVO', enviaCozinha: true, controlaEstoque: false } });
    await prisma.composicaoKit.create({ data: { empresaId: empresa.id, kitProdutoId: prato.id, ingredienteProdutoId: pao.id, quantidadePorKit: 1, ordem: 1 } });
    const fichas = await inj('GET', '/cozinha/fichas-sem-baixa');
    assert.equal(fichas.statusCode, 200, fichas.body);
    assert.deepEqual(fichas.json().map((f: any) => f.nome), [`Prato sem tipo ${suf}`]);
    assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: 'ENTREGUE' }, outroUser)).statusCode, 404, 'outra empresa');
    const rec = await inj('POST', `/delivery/pedidos/${ped.id}/receber`, { caixaId: cx.id, chave: `rec-${suf}`, pagamentos: [{ forma: 'DINHEIRO', valor: 37 }] });
    assert.equal(rec.statusCode, 201, rec.body);
    assert.equal(Number((await prisma.venda.findFirstOrThrow({ where: { id: rec.json().id ?? rec.json().venda?.id } })).total), 37, 'burger 30 + entrega 7');
    assert.equal((await inj('POST', `/delivery/pedidos/${ped.id}/status`, { status: 'ENTREGUE' })).statusCode, 200);
    const acerto = await inj('GET', `/delivery/acerto-entregadores?de=${new Date(Date.now() - 3600_000).toISOString()}&ate=${new Date(Date.now() + 3600_000).toISOString()}`);
    assert.deepEqual(acerto.json().map((a: any) => [a.nome, a.entregas, a.taxas]), [['Beto', 1, 7]]);

    // ---------- iFood (servidor dublê) ----------
    process.env.IFOOD_API_URL = 'https://ifood.teste.local';
    const chamadas: Array<{ metodo: string; caminho: string; corpo: any }> = [];
    let eventos: any[] = [
      { id: 'ev1', code: 'PLC', orderId: 'ord-1', merchantId: 'm-1' },
      { id: 'ev2', code: 'PLC', orderId: 'ord-2', merchantId: 'm-1' },
    ];
    const ordens: Record<string, any> = {
      'ord-1': { id: 'ord-1', displayId: '4321', orderType: 'DELIVERY', customer: { name: 'Cliente iFood', phone: { number: '0800' } }, delivery: { deliveryAddress: { streetName: 'Rua B', streetNumber: '2', neighborhood: 'Centro', city: 'Londrina' } }, items: [{ name: 'Chopp', externalCode: chopp.sku, quantity: 2, options: [{ name: 'Gelado', quantity: 1 }] }], total: { deliveryFee: 5 }, payments: { prepaid: 29, methods: [{ method: 'CREDIT', type: 'ONLINE' }] } },
      'ord-2': { id: 'ord-2', displayId: '4322', orderType: 'TAKEOUT', customer: { name: 'Sem código' }, items: [{ name: 'Item sem código', externalCode: 'NAO-EXISTE', quantity: 1 }], total: {}, payments: { prepaid: 10 } },
    };
    globalThis.fetch = (async (url: any, init: any) => {
      const u = new URL(String(url));
      if (u.host !== 'ifood.teste.local') return fetchOriginal(url, init);
      const metodo = init?.method ?? 'GET'; const corpo = init?.body && metodo === 'POST' && !String(init.body).includes('grantType') ? JSON.parse(init.body) : null;
      chamadas.push({ metodo, caminho: u.pathname, corpo });
      const json = (o: unknown, s = 200) => new Response(o === null ? null : JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
      if (u.pathname === '/authentication/v1.0/oauth/token') return json({ accessToken: 'tk', expiresIn: 21600 });
      if (u.pathname.startsWith('/merchant/v1.0/merchants/')) return json({ name: 'Restaurante Teste' });
      if (u.pathname === '/events/v1.0/events:polling') return eventos.length ? json(eventos) : new Response(null, { status: 204 });
      if (u.pathname === '/events/v1.0/events/acknowledgment') { const ids = new Set(corpo.map((x: any) => x.id)); eventos = eventos.filter((e) => !ids.has(e.id)); return new Response(null, { status: 202 }); }
      const m = u.pathname.match(/^\/order\/v1\.0\/orders\/([^/]+)(?:\/(\w+))?$/);
      if (m && !m[2]) return ordens[m[1]] ? json(ordens[m[1]]) : json({}, 404);
      if (m && m[2] === 'cancellationReasons') return json([{ cancelCodeId: '501', description: 'Problemas de sistema' }]);
      if (m && m[2]) return new Response(null, { status: 202 });
      return json({}, 404);
    }) as any;
    const { salvar } = await import('../src/modules/integracoes/central/central.service.js');
    const sv = await salvar(empresa.id, gerente.id, 'ifood', { clientId: 'cli', clientSecret: 'segredo-de-teste', merchantId: '0f8a4c2e-1111-2222-3333-444455556666', filialPedidos: loja.id, confirmarAutomatico: 'SIM' });
    assert.equal(sv.ok, true, sv.mensagem);
    const s1 = await inj('POST', '/ifood/sincronizar');
    assert.equal(s1.statusCode, 200, s1.body);
    assert.deepEqual([s1.json().importados, s1.json().erros], [1, 1]);
    const pIfood = await prisma.pedidoDelivery.findFirstOrThrow({ where: { empresaId: empresa.id, origem: 'IFOOD', externoId: 'ord-1' } });
    assert.deepEqual([pIfood.status, Number(pIfood.taxaEntrega), pIfood.prePago, pIfood.externoNumero], ['CONFIRMADO', 5, true, '4321'], 'confirmado automaticamente');
    assert.ok(chamadas.some((c) => c.caminho === '/order/v1.0/orders/ord-1/confirm'));
    const ack1 = chamadas.find((c) => c.caminho === '/events/v1.0/events/acknowledgment')!.corpo.map((x: any) => x.id);
    assert.deepEqual(ack1, ['ev1'], 'evento com erro não recebe ack (volta no próximo polling)');
    const itemIfood = await prisma.comandaItem.findFirstOrThrow({ where: { comandaId: pIfood.comandaId } });
    assert.match(itemIfood.observacao ?? '', /Gelado/);
    // O mesmo PLC chegando de novo não duplica.
    eventos.push({ id: 'ev1', code: 'PLC', orderId: 'ord-1' });
    await inj('POST', '/ifood/sincronizar');
    assert.equal(await prisma.pedidoDelivery.count({ where: { empresaId: empresa.id, origem: 'IFOOD' } }), 1);
    assert.equal((await inj('GET', '/ifood/eventos-com-erro')).json().length, 1);
    // Status no NEXUS avisa o iFood; cancelamento exige o motivo do iFood.
    assert.equal((await inj('POST', `/delivery/pedidos/${pIfood.id}/status`, { status: 'PREPARANDO' })).statusCode, 200);
    assert.ok(chamadas.some((c) => c.caminho === '/order/v1.0/orders/ord-1/startPreparation'));
    assert.deepEqual((await inj('GET', `/delivery/pedidos/${pIfood.id}/motivos-cancelamento`)).json(), [{ codigo: '501', descricao: 'Problemas de sistema' }]);
    assert.equal((await inj('POST', `/delivery/pedidos/${pIfood.id}/status`, { status: 'CANCELADO', motivo: 'Acabou o chopp' })).statusCode, 422, 'sem código do iFood');
    // iFood cancela pelo app → cancela aqui.
    eventos.push({ id: 'ev3', code: 'CAN', orderId: 'ord-1' });
    await inj('POST', '/ifood/sincronizar');
    const cancelado = await prisma.pedidoDelivery.findUniqueOrThrow({ where: { id: pIfood.id } });
    assert.equal(cancelado.status, 'CANCELADO');
    assert.equal((await prisma.comanda.findUniqueOrThrow({ where: { id: pIfood.comandaId } })).status, 'CANCELADA');
  } finally {
    globalThis.fetch = fetchOriginal;
    if (urlOriginal === undefined) delete process.env.IFOOD_API_URL; else process.env.IFOOD_API_URL = urlOriginal;
    await app.close();
    for (const empresaId of empresas) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      for (const del of [
        () => prisma.ifoodEvento.deleteMany({ where: { empresaId } }), () => prisma.pedidoDelivery.deleteMany({ where: { empresaId } }), () => prisma.entregador.deleteMany({ where: { empresaId } }),
        () => prisma.horarioEspecial.deleteMany({ where: { empresaId } }), () => prisma.operacaoRestaurante.deleteMany({ where: { empresaId } }), () => prisma.clubeTaxaEntrega.deleteMany({ where: { empresaId } }),
        () => prisma.impressaoCozinha.deleteMany({ where: { empresaId } }), () => prisma.comandaItem.deleteMany({ where: { empresaId } }), () => prisma.comanda.deleteMany({ where: { empresaId } }),
        () => prisma.integracaoEvento.deleteMany({ where: { empresaId } }), () => prisma.integracaoExterno.deleteMany({ where: { empresaId } }),
        () => prisma.financeiroMovimento.deleteMany({ where: { empresaId } }), () => prisma.financeiro.deleteMany({ where: { empresaId } }),
        () => prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }), () => prisma.divergenciaCaixa.deleteMany({ where: { empresaId } }),
        () => prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.idempotencyKey.deleteMany({ where: { empresaId } }),
        () => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }), () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }),
        () => prisma.venda.deleteMany({ where: { empresaId } }), () => prisma.indicadorDiario.deleteMany({ where: { empresaId } }),
        () => prisma.caixa.deleteMany({ where: { empresaId } }), () => prisma.estoque.deleteMany({ where: { empresaId } }),
        () => prisma.composicaoKit.deleteMany({ where: { empresaId } }), () => prisma.produto.deleteMany({ where: { empresaId } }),
        () => prisma.tipoProduto.deleteMany({ where: { empresaId } }), () => prisma.categoria.deleteMany({ where: { empresaId } }), () => prisma.rateLimitJanela.deleteMany({ where: { chave: { startsWith: 'publico:delivery' } } }),
        () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
