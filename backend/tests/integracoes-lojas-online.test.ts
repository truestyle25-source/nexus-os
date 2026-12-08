/**
 * TESTE — Shopify, Nuvemshop e Melhor Envio pela credencial do próprio lojista, motivo do
 * erro do Google Maps no card e status real do PIX.
 *
 * Unidade (sem banco): normalização do endereço Shopify, conversão de pedidos, tradução da
 * recusa do Google e os adaptadores com o fetch simulado nas respostas documentadas.
 * Integração (Postgres de teste): salvar Shopify/Nuvemshop pela rota real, importar pedidos para
 * Vendas com baixa de estoque, sem duplicar, e cotar frete no Melhor Envio.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { ErroDeNegocio } from '../src/lib/erros.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { centralIntegracoesRoutes } from '../src/modules/integracoes/central/central.routes.js';
import { normalizarLojaShopify, testarShopify, testarNuvemshop, testarMelhorEnvio, cotarMelhorEnvio } from '../src/modules/integracoes/central/lojas-online.js';
import { pedidoNuvemshopParaWoo, pedidoShopifyParaWoo, paraUtcSemZona } from '../src/modules/integracoes/central/pedidos-lojas.service.js';
import { motivoRecusaGoogle } from '../src/modules/clube/mapas-google.js';
import { statusVendaWoo } from '../src/modules/integracoes/central/woocommerce-pedidos.service.js';
import { estadosDaEmpresa } from '../src/modules/integracoes/central/central.service.js';
import { PROVEDORES } from '../src/modules/integracoes/central/provedores.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);
const SEGREDO = 'segredo-teste-lojas-online-0123456789abcdef';

type Resposta = { status: number; corpo?: unknown };
/** fetch simulado: a função decide a resposta pela URL/método; guarda as chamadas. */
function simularFetch(responder: (url: string, init: RequestInit) => Resposta) {
  const chamadas: { url: string; init: RequestInit }[] = [];
  const m = mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    chamadas.push({ url: String(url), init });
    const r = responder(String(url), init ?? {});
    return new Response(r.corpo === undefined ? '' : JSON.stringify(r.corpo), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  });
  return { chamadas, restaurar: () => m.mock.restore() };
}

test('Shopify: endereço da loja aceita nome, domínio e URL do admin; recusa outros hosts', () => {
  assert.equal(normalizarLojaShopify('MinhaLoja'), 'minhaloja.myshopify.com');
  assert.equal(normalizarLojaShopify('https://minhaloja.myshopify.com/admin'), 'minhaloja.myshopify.com');
  assert.equal(normalizarLojaShopify('https://admin.shopify.com/store/minha-loja/orders'), 'minha-loja.myshopify.com');
  assert.equal(normalizarLojaShopify('evil.com'), null);
  assert.equal(normalizarLojaShopify('minhaloja.myshopify.com.evil.com'), null);
  assert.equal(normalizarLojaShopify('127.0.0.1'), null);
  assert.equal(normalizarLojaShopify(''), null);
});

test('conversão de pedidos Shopify e Nuvemshop para o formato de importação', () => {
  assert.equal(paraUtcSemZona('2026-12-08T10:00:00-03:00'), '2026-12-08T13:00:00');
  assert.equal(paraUtcSemZona('2026-12-08T10:00:00+0000'), '2026-12-08T10:00:00');
  assert.equal(paraUtcSemZona('lixo'), null);
  const s = pedidoShopifyParaWoo({ id: 55, financial_status: 'paid', currency: 'BRL', total_price: '10.00', created_at: '2026-12-08T10:00:00-03:00', payment_gateway_names: ['pix'], line_items: [{ sku: 'A', quantity: 2, price: '5.00', title: 'X' }] });
  assert.equal(statusVendaWoo(s), 'FINALIZADA'); assert.equal(s.line_items![0].sku, 'A'); assert.equal(s.payment_method, 'pix');
  assert.equal(statusVendaWoo(pedidoShopifyParaWoo({ id: 1, financial_status: 'pending' })), 'ABERTA');
  assert.equal(statusVendaWoo(pedidoShopifyParaWoo({ id: 1, financial_status: 'paid', cancelled_at: '2026-12-08T10:00:00Z' })), 'CANCELADA');
  assert.equal(statusVendaWoo(pedidoShopifyParaWoo({ id: 1, financial_status: 'refunded' })), 'CANCELADA');
  const n = pedidoNuvemshopParaWoo({ id: 900, number: 12, payment_status: 'paid', status: 'open', currency: 'BRL', total: '10.00', created_at: '2026-12-08T10:00:00+0000', gateway: 'pagseguro', payment_details: { method: 'pix' }, products: [{ sku: 'A', quantity: '2', price: '5.00', name: { pt: 'Caneca' } }] });
  assert.equal(n.id, 900, 'id interno, não o número exibido'); assert.equal(statusVendaWoo(n), 'FINALIZADA'); assert.equal(n.line_items![0].name, 'Caneca');
  assert.equal(statusVendaWoo(pedidoNuvemshopParaWoo({ id: 1, payment_status: 'abandoned' })), null, 'carrinho abandonado não entra');
  assert.equal(statusVendaWoo(pedidoNuvemshopParaWoo({ id: 1, payment_status: 'paid', status: 'cancelled' })), 'CANCELADA');
  assert.equal(statusVendaWoo(pedidoNuvemshopParaWoo({ id: 1, payment_status: 'pending', status: 'open' })), 'ABERTA');
});

test('Google Maps: recusa da chave vira motivo claro (faturamento, API desligada, restrição)', () => {
  assert.match(motivoRecusaGoogle('You must enable Billing on the Google Cloud Project at https://console.cloud.google.com/project/_/billing/enable', 'Geocoding API'), /faturamento ativo/);
  assert.match(motivoRecusaGoogle('This API project is not authorized to use this API.', 'Geocoding API'), /Geocoding API" não está ativada/);
  assert.match(motivoRecusaGoogle('Routes API has not been used in project 123 before or it is disabled.', 'Routes API'), /Routes API" não está ativada/);
  assert.match(motivoRecusaGoogle('API keys with referer restrictions cannot be used with this API.', 'Geocoding API'), /restrição de site ou de IP/);
  assert.match(motivoRecusaGoogle('The provided API key is invalid.', 'Geocoding API'), /inválida/);
  assert.match(motivoRecusaGoogle('', 'Routes API'), /recusou a chave/);
});

test('catálogo: Shopify, Nuvemshop e Melhor Envio por credencial; Ahgora/Pontotel/Sólides com motivo', () => {
  for (const id of ['shopify', 'nuvemshop', 'melhor-envio']) assert.equal(PROVEDORES.find((p) => p.id === id)?.disponibilidade, 'CREDENCIAIS', id);
  for (const id of ['ahgora', 'pontotel', 'solides', 'correios', 'jadlog', 'open-banking']) {
    const p = PROVEDORES.find((x) => x.id === id);
    assert.equal(p?.disponibilidade, 'BLOQUEIO_EXTERNO', id); assert.ok(p?.pendencia && p.pendencia.length > 20, id);
  }
  assert.equal(new Set(PROVEDORES.map((p) => p.tipo)).size, PROVEDORES.length, 'tipo único por provedor');
});

test('adaptador Shopify: client credentials → token de 24 h em cache, lê loja e pedidos; erros claros', async () => {
  let tokens = 0;
  const f = simularFetch((url, init) => {
    if (url === 'https://loja-a.myshopify.com/admin/oauth/access_token') {
      tokens++;
      const corpo = new URLSearchParams(String(init.body));
      assert.equal(corpo.get('grant_type'), 'client_credentials');
      if (corpo.get('client_secret') !== 'segredo-certo') return { status: 400, corpo: { error: 'invalid_client' } };
      return { status: 200, corpo: { access_token: 'tok-24h', scope: 'read_orders', expires_in: 86399 } };
    }
    assert.equal((init.headers as Record<string, string>)['X-Shopify-Access-Token'], 'tok-24h');
    if (url.endsWith('/shop.json')) return { status: 200, corpo: { shop: { name: 'Loja A' } } };
    if (url.includes('/orders.json')) return { status: 200, corpo: { orders: [] } };
    return { status: 404 };
  });
  try {
    const ok = await testarShopify({ loja: 'loja-a', clientId: 'cid' }, { clientSecret: 'segredo-certo' });
    assert.equal(ok.ok, true, ok.mensagem); assert.equal(ok.conta?.nome, 'Loja A');
    await testarShopify({ loja: 'loja-a', clientId: 'cid' }, { clientSecret: 'segredo-certo' });
    assert.equal(tokens, 1, 'token reaproveitado até expirar');
    const ruim = await testarShopify({ loja: 'loja-a', clientId: 'cid' }, { clientSecret: 'errado' });
    assert.equal(ruim.codigo, 'CREDENCIAL_INVALIDA');
    const semNada = await testarShopify({ loja: 'loja-a' }, {});
    assert.equal(semNada.codigo, 'CONFIGURACAO_INCOMPLETA');
    const host = await testarShopify({ loja: 'evil.com', clientId: 'x' }, { clientSecret: 'y' });
    assert.equal(host.codigo, 'CONFIGURACAO_INCOMPLETA');
    assert.ok(f.chamadas.every((c) => c.url.startsWith('https://loja-a.myshopify.com/')), 'só fala com a loja informada');
    assert.ok(f.chamadas.every((c) => c.init.redirect === 'manual'));
  } finally { f.restaurar(); }
});

test('adaptador Shopify: token legado shpat_ e permissão faltando', async () => {
  const f = simularFetch((url) => (url.endsWith('/shop.json') ? { status: 200, corpo: { shop: { name: 'Loja B' } } } : { status: 403, corpo: { errors: 'access denied' } }));
  try {
    const r = await testarShopify({ loja: 'loja-b.myshopify.com' }, { accessToken: 'shpat_x' });
    assert.equal(r.ok, false); assert.equal(r.codigo, 'PERMISSAO_INSUFICIENTE');
    assert.equal(f.chamadas.some((c) => c.url.includes('/oauth/')), false, 'token legado não pede token novo');
  } finally { f.restaurar(); }
});

test('adaptador Nuvemshop: cabeçalho Authentication bearer, nome da loja, 401 e ID inválido', async () => {
  const f = simularFetch((url, init) => {
    const h = init.headers as Record<string, string>;
    if (h.Authentication !== 'bearer tk-ok') return { status: 401, corpo: { code: 401 } };
    assert.match(h['User-Agent'], /NexusOS/);
    if (url === 'https://api.nuvemshop.com.br/v1/123456/store') return { status: 200, corpo: { id: 123456, name: { pt: 'Loja Nuvem' } } };
    if (url.startsWith('https://api.nuvemshop.com.br/v1/123456/orders')) return { status: 200, corpo: [] };
    return { status: 404 };
  });
  try {
    const ok = await testarNuvemshop({ lojaId: '123456' }, { accessToken: 'tk-ok' });
    assert.equal(ok.ok, true, ok.mensagem); assert.equal(ok.conta?.nome, 'Loja Nuvem');
    assert.equal((await testarNuvemshop({ lojaId: '123456' }, { accessToken: 'tk-ruim' })).codigo, 'CREDENCIAL_INVALIDA');
    assert.equal((await testarNuvemshop({ lojaId: '12/../x' }, { accessToken: 'tk-ok' })).codigo, 'CONFIGURACAO_INCOMPLETA');
  } finally { f.restaurar(); }
});

test('adaptador Melhor Envio: /me por ambiente e cotação ordenada por preço', async () => {
  const f = simularFetch((url, init) => {
    if ((init.headers as Record<string, string>).Authorization !== 'Bearer me-ok') return { status: 401, corpo: { message: 'Unauthenticated.' } };
    if (url === 'https://sandbox.melhorenvio.com.br/api/v2/me') return { status: 200, corpo: { firstname: 'Samuel', lastname: 'Teste' } };
    if (url === 'https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate') {
      const b = JSON.parse(String(init.body));
      assert.equal(b.from.postal_code, '86010000'); assert.equal(b.package.weight, 1);
      return { status: 200, corpo: [
        { id: 2, name: 'SEDEX', price: '30.50', delivery_time: 2, company: { name: 'Correios' } },
        { id: 1, name: 'PAC', price: '20.10', custom_price: '19.90', delivery_time: 6, custom_delivery_time: 7, company: { name: 'Correios' } },
        { id: 3, name: '.Package', error: 'Transportadora não atende este trecho.', company: { name: 'Jadlog' } },
      ] };
    }
    return { status: 404 };
  });
  try {
    const ok = await testarMelhorEnvio({ ambiente: 'SANDBOX' }, { token: 'me-ok' });
    assert.equal(ok.ok, true, ok.mensagem); assert.equal(ok.conta?.nome, 'Samuel Teste');
    assert.equal((await testarMelhorEnvio({ ambiente: 'SANDBOX' }, { token: 'x' })).codigo, 'CREDENCIAL_INVALIDA');
    const op = await cotarMelhorEnvio({ ambiente: 'SANDBOX' }, { token: 'me-ok' }, { cepOrigem: '86010000', cepDestino: '01001000', pesoKg: 1, alturaCm: 10, larguraCm: 15, comprimentoCm: 20 });
    assert.deepEqual(op.map((o) => o.servico), ['PAC', 'SEDEX', '.Package']);
    assert.equal(op[0].preco, 19.9); assert.equal(op[0].prazoDias, 7); assert.match(op[2].erro!, /não atende/);
  } finally { f.restaurar(); }
});

async function montarApp() {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error: any, _req: any, reply: any) => {
    if (error?.name === 'ZodError') return reply.status(400).send({ error: 'Dados inválidos.' });
    if (error instanceof ErroDeNegocio) return reply.status(error.status).send({ error: error.message });
    if (error?.statusCode >= 400 && error?.statusCode < 500) return reply.status(error.statusCode).send({ error: error.message });
    return reply.status(500).send({ error: 'Erro interno.', detalhe: String(error?.message).slice(0, 300) });
  });
  await app.register(jwt, { secret: SEGREDO });
  await registerAuthentication(app);
  await app.register(centralIntegracoesRoutes);
  await app.ready();
  return app;
}

test('rotas reais: Shopify e Nuvemshop salvam, importam pedidos sem duplicar; Melhor Envio cota; Google mostra o motivo', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async (t) => {
  const app = await montarApp();
  const empresa = await prisma.empresa.create({ data: { nome: `Lojas ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial.id, nome: 'admin', email: `admin-lojas-${SUF}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` };
  const call = async (method: string, url: string, payload?: any) => {
    const r = await app.inject({ method: method as any, url, headers: H, payload });
    let b: any; try { b = r.json(); } catch { b = r.body; }
    return { s: r.statusCode, b, raw: r.body };
  };
  const SKU = `LOJ${SUF}`.toUpperCase();
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Caneca ${SUF}`, sku: SKU, custo: 10, precoVenda: 25 } as any });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, quantidade: 10 } });
  const saldo = async () => Number((await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: filial.id, produtoId: produto.id } } })).quantidade);
  const agora = new Date(Date.now() + 60_000).toISOString(); // pedido feito depois da conexão

  const f = simularFetch((url, init) => {
    if (url.endsWith('/admin/oauth/access_token')) return { status: 200, corpo: { access_token: 'tok', expires_in: 86399 } };
    if (url.endsWith('/shop.json')) return { status: 200, corpo: { shop: { name: 'Loja Shopify' } } };
    if (url.includes('myshopify.com') && url.includes('/orders.json')) return { status: 200, corpo: { orders: [
      { id: 7001, financial_status: 'paid', currency: 'BRL', total_price: '50.00', created_at: agora, payment_gateway_names: ['pix'], line_items: [{ sku: SKU, quantity: 2, price: '25.00', title: 'Caneca' }] },
      { id: 7002, financial_status: 'paid', currency: 'BRL', total_price: '9.00', created_at: agora, line_items: [{ sku: 'NAO-EXISTE', quantity: 1, price: '9.00', title: 'X' }] },
    ] } };
    if (url.endsWith('/v1/555/store')) return { status: 200, corpo: { name: { pt: 'Loja Nuvem' } } };
    if (url.includes('/v1/555/orders')) return { status: 200, corpo: [
      { id: 8001, number: 1, payment_status: 'paid', status: 'open', currency: 'BRL', total: '25.00', created_at: agora, products: [{ sku: SKU, quantity: '1', price: '25.00', name: 'Caneca' }] },
      { id: 8002, number: 2, payment_status: 'abandoned', status: 'open', currency: 'BRL', total: '25.00', created_at: agora, products: [{ sku: SKU, quantity: '1', price: '25.00', name: 'Caneca' }] },
    ] };
    if (url.endsWith('/api/v2/me')) return { status: 200, corpo: { firstname: 'Conta', lastname: 'ME' } };
    if (url.endsWith('/me/shipment/calculate')) { assert.equal(JSON.parse(String(init.body)).from.postal_code, '86010000'); return { status: 200, corpo: [{ id: 1, name: 'PAC', price: '20.00', delivery_time: 5, company: { name: 'Correios' } }] }; }
    if (url.includes('maps.googleapis.com')) return { status: 200, corpo: { status: 'REQUEST_DENIED', error_message: 'You must enable Billing on the Google Cloud Project' } };
    return { status: 404 };
  });

  try {
    await t.test('Shopify: salvar conecta e importar vira venda com baixa; reimportar não duplica', async () => {
      const s = await call('PUT', '/integracoes/central/shopify', { loja: 'minha-loja', clientId: 'cid', clientSecret: 'sec' });
      assert.equal(s.s, 200, s.raw); assert.equal(s.b.status, 'CONECTADO'); assert.equal(s.b.conta.nome, 'Loja Shopify');
      assert.equal(JSON.stringify((await call('GET', '/integracoes/central/shopify')).b).includes('sec'), false, 'segredo nunca volta');
      const r = await call('POST', '/integracoes/central/shopify/pedidos/importar', { filialId: filial.id, limite: 10 });
      assert.equal(r.s, 200, r.raw);
      assert.equal(r.b.resumo.importados, 1); assert.equal(r.b.resumo.semVinculo, 1);
      assert.equal(await saldo(), 8);
      const v = await prisma.venda.findFirstOrThrow({ where: { empresaId: empresa.id, idempotencyKey: 'shopify:order:minha-loja.myshopify.com:7001' }, include: { pagamentos: true } });
      assert.equal(v.status, 'FINALIZADA'); assert.equal(v.formaPagamento, 'PIX'); assert.match(v.pagamentos[0].referencia ?? '', /Shopify 7001/);
      const de_novo = await call('POST', '/integracoes/central/shopify/pedidos/importar', { filialId: filial.id, limite: 10 });
      assert.equal(de_novo.b.resumo.importados, 0); assert.equal(de_novo.b.resumo.duplicados, 1);
      assert.equal(await saldo(), 8, 'sem segunda baixa');
    });

    await t.test('Nuvemshop: importa o pago, ignora carrinho abandonado', async () => {
      const s = await call('PUT', '/integracoes/central/nuvemshop', { lojaId: '555', accessToken: 'tk' });
      assert.equal(s.s, 200, s.raw); assert.equal(s.b.status, 'CONECTADO');
      const r = await call('POST', '/integracoes/central/nuvemshop/pedidos/importar', { filialId: filial.id });
      assert.equal(r.s, 200, r.raw); assert.equal(r.b.resumo.importados, 1); assert.equal(r.b.resumo.ignorados, 1);
      assert.equal(await saldo(), 7);
      assert.equal(await prisma.venda.count({ where: { empresaId: empresa.id, idempotencyKey: 'nuvemshop:order:loja-555:8001' } }), 1);
    });

    await t.test('importação automática liga para Shopify e recusa canal desconhecido', async () => {
      const r = await call('PUT', '/integracoes/central/shopify/automatico', { ativo: true, filialId: filial.id });
      assert.equal(r.s, 200, r.raw); assert.equal(r.b.importarAutomatico, 'SIM');
      assert.equal((await call('PUT', '/integracoes/central/asaas/automatico', { ativo: true, filialId: filial.id })).s, 400);
    });

    await t.test('Melhor Envio: sem conexão 409; conectado cota com o CEP padrão', async () => {
      assert.equal((await call('POST', '/integracoes/central/melhor-envio/cotar', { cepDestino: '01001-000', pesoKg: 1, alturaCm: 10, larguraCm: 10, comprimentoCm: 10 })).s, 409);
      const s = await call('PUT', '/integracoes/central/melhor-envio', { ambiente: 'SANDBOX', token: 'me', cepOrigem: '86010-000' });
      assert.equal(s.s, 200, s.raw); assert.equal(s.b.status, 'CONECTADO');
      const c = await call('POST', '/integracoes/central/melhor-envio/cotar', { cepDestino: '01001-000', pesoKg: 1, alturaCm: 10, larguraCm: 10, comprimentoCm: 10 });
      assert.equal(c.s, 200, c.raw); assert.equal(c.b.opcoes[0].preco, 20);
    });

    await t.test('Google Maps recusado: o card recebe o motivo (faturamento)', async () => {
      const s = await call('PUT', '/integracoes/central/google-maps', { apiKey: 'AIza-teste' });
      assert.equal(s.s, 200, s.raw); assert.equal(s.b.status, 'ERRO');
      const est = (await estadosDaEmpresa(empresa.id)).find((e) => e.provedor === 'google-maps')!;
      assert.match(est.erro ?? '', /faturamento ativo/);
      assert.equal((est.erro ?? '').includes('AIza'), false);
      const ahgora = (await estadosDaEmpresa(empresa.id)).find((e) => e.provedor === 'ahgora')!;
      assert.equal(ahgora.status, 'INDISPONIVEL');
    });
  } finally {
    f.restaurar();
    await app.close();
  }
});
