/**
 * Loja do NEXUS CLUB — taxa de entrega por distância PELA RUA (valor fixo + R$ por km, raio máximo),
 * com a tabela de bairros como modo alternativo e como reserva quando o mapa está fora do ar.
 * O Google Maps é simulado (nenhuma chamada real); a parte HTTP do Google é testada com fetch simulado.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { hashSenha } from '../src/lib/auth.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { generateRandomValidCpf } from '../src/domain/cpf.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { consumidorAuthRoutes } from '../src/modules/clube/consumidor-auth.routes.js';
import { areaClienteRoutes } from '../src/modules/clube/area-cliente.routes.js';
import { lojaClubeRoutes } from '../src/modules/clube/loja-clube.routes.js';
import { hashCpf } from '../src/modules/clube/clube-config.js';
import { TERMOS_OBRIGATORIOS_CADASTRO, termosVigentes } from '../src/modules/clube/consentimento.service.js';
import {
  calcularTaxaEntrega, definirProvedorMapasDeTeste, enderecoParaMapa, kmDaRota, taxaPorDistancia, type ConfigTaxa, type ProvedorMapas,
} from '../src/modules/clube/taxa-entrega.js';
import { distanciaPelaRuaGoogle, ErroMapas, geocodificarGoogle } from '../src/modules/clube/mapas-google.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const SUF = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const ip = () => `10.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`;

// Mapa simulado: cada endereço conhecido tem um ponto; a "rota" é a distância em metros gravada por destino.
function mapaSimulado(rotas: Record<string, number>, opcoes: { foraDoAr?: () => boolean } = {}) {
  const chamadas = { geo: 0, rota: 0 };
  const pontos = new Map<string, { lat: number; lng: number }>();
  const provedor: ProvedorMapas = {
    async geocodificar(endereco) {
      chamadas.geo++;
      if (opcoes.foraDoAr?.()) throw new ErroMapas('O Google Maps está indisponível no momento.', 'INDISPONIVEL');
      const chave = Object.keys(rotas).find((k) => endereco.toLowerCase().includes(k.toLowerCase()));
      if (!chave && !/loja/i.test(endereco)) throw new ErroMapas('Não achamos esse endereço no mapa. Confira rua, número, bairro e cidade.', 'NAO_ENCONTRADO');
      const nome = chave ?? 'loja';
      if (!pontos.has(nome)) pontos.set(nome, { lat: -23 - pontos.size / 100, lng: -46 });
      return { ...pontos.get(nome)!, enderecoFormatado: `${nome} formatado` };
    },
    async distancia(_o, d) {
      chamadas.rota++;
      if (opcoes.foraDoAr?.()) throw new ErroMapas('O Google Maps está indisponível no momento.', 'INDISPONIVEL');
      const nome = [...pontos].find(([, p]) => p.lat === d.lat && p.lng === d.lng)?.[0];
      return nome && nome in rotas ? rotas[nome] : 0;
    },
  };
  return { provedor, chamadas };
}

test('km: arredonda para cima em 0,1 km e taxa = fixa + R$/km × km', () => {
  assert.equal(kmDaRota(0), 0);
  assert.equal(kmDaRota(3400), 3.4);
  assert.equal(kmDaRota(3401), 3.5);
  assert.equal(kmDaRota(3449.9), 3.5);
  assert.equal(taxaPorDistancia(3.4, 3, 1.5), 8.1);
  assert.equal(taxaPorDistancia(0, 3, 1.5), 3);
  assert.equal(enderecoParaMapa({ logradouro: ' Rua A ', numero: '10', bairro: 'Centro' }, { cidade: 'Campinas', estado: 'SP' }), 'Rua A, 10, Centro, Campinas - SP, Brasil');
  assert.equal(enderecoParaMapa({ logradouro: 'Rua A', numero: '10', bairro: 'Centro', cidade: 'Valinhos' }, { cidade: 'Campinas', estado: 'SP' }), 'Rua A, 10, Centro, Valinhos - SP, Brasil');
});

test('regra: distância, raio, endereço não achado, mapa fora do ar e reserva por bairro', async () => {
  let fora = false;
  const { provedor, chamadas } = mapaSimulado({ 'Rua Perto': 3400, 'Rua Longe': 12_050 }, { foraDoAr: () => fora });
  definirProvedorMapasDeTeste(() => provedor);
  try {
    const cfg: ConfigTaxa = { modo: 'DISTANCIA', fixa: 3, porKm: 1.5, raioMax: 10, origem: { lat: -23.5, lng: -46.6 }, bairros: [{ bairro: 'Centro', taxa: 7 }], taxaPadrao: null };
    const filial = { cidade: 'Campinas', estado: 'SP' };
    const perto = await calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Perto', numero: '1', bairro: 'Centro' }, filial);
    assert.deepEqual(perto, { taxa: 8.1, distanciaKm: 3.4, modo: 'DISTANCIA' });
    // Mesmo endereço de novo: vem do cache, sem nova consulta ao mapa.
    await calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Perto', numero: '1', bairro: 'Centro' }, filial);
    assert.deepEqual(chamadas, { geo: 1, rota: 1 });
    await assert.rejects(calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Longe', numero: '1', bairro: 'Centro' }, filial), /12,1 km .*até 10 km/);
    // Sem raio: entrega qualquer distância.
    assert.equal((await calcularTaxaEntrega('emp-x', { ...cfg, raioMax: null }, { logradouro: 'Rua Longe', numero: '1', bairro: 'Centro' }, filial)).taxa, 21.15);
    // Endereço que o mapa não acha: o cliente corrige (não cai na tabela de bairros).
    await assert.rejects(calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Inexistente', numero: '1', bairro: 'Centro' }, filial), (e: any) => e.status === 422 && /Não achamos/.test(e.message));
    // Mapa fora do ar: usa a tabela de bairros se o bairro está nela; se não, recusa com 503.
    fora = true;
    const reserva = await calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Nova', numero: '5', bairro: 'centro' }, filial);
    assert.equal(reserva.taxa, 7);
    assert.equal(reserva.modo, 'BAIRRO');
    assert.match(reserva.aviso!, /tabela de bairros/);
    await assert.rejects(calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Nova', numero: '5', bairro: 'Outro' }, filial), (e: any) => e.status === 503);
    // Sem o Google Maps conectado: mesma reserva.
    definirProvedorMapasDeTeste(() => null);
    assert.equal((await calcularTaxaEntrega('emp-x', cfg, { logradouro: 'Rua Perto', numero: '1', bairro: 'Centro' }, filial)).taxa, 7);
    // Modo bairro continua igual.
    assert.equal((await calcularTaxaEntrega('emp-x', { ...cfg, modo: 'BAIRRO' }, { logradouro: 'X', numero: '1', bairro: 'Centro' }, filial)).taxa, 7);
    await assert.rejects(calcularTaxaEntrega('emp-x', { ...cfg, modo: 'BAIRRO' }, { logradouro: 'X', numero: '1', bairro: 'Longe' }, filial), /não entrega no bairro Longe/);
  } finally {
    definirProvedorMapasDeTeste(null);
  }
});

test('Google: leitura das respostas, sem expor a chave nas mensagens', async () => {
  const original = globalThis.fetch;
  const CHAVE = 'AIzaChaveSecretaDeTeste123';
  let resposta: { status: number; json: unknown } = { status: 200, json: {} };
  let ultima: { url: string; init: RequestInit } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    ultima = { url: String(url), init };
    return new Response(JSON.stringify(resposta.json), { status: resposta.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const semChave = (e: unknown) => { assert.ok(e instanceof ErroMapas); assert.ok(!String(e.message).includes(CHAVE)); return true; };
  try {
    resposta = { status: 200, json: { status: 'OK', results: [{ formatted_address: 'Rua A, 10 - Centro, Campinas - SP', types: ['street_address'], geometry: { location: { lat: -22.9, lng: -47.06 }, location_type: 'ROOFTOP' } }] } };
    const p = await geocodificarGoogle(CHAVE, 'Rua A, 10, Centro, Campinas - SP, Brasil');
    assert.deepEqual(p, { lat: -22.9, lng: -47.06, enderecoFormatado: 'Rua A, 10 - Centro, Campinas - SP' });
    assert.match(ultima!.url, /^https:\/\/maps\.googleapis\.com\/maps\/api\/geocode\/json\?/);
    assert.match(ultima!.url, /components=country%3ABR/);
    // Só achou a cidade/bairro: recusado.
    resposta = { status: 200, json: { status: 'OK', results: [{ formatted_address: 'Campinas - SP', types: ['locality', 'political'], geometry: { location: { lat: -22.9, lng: -47.06 }, location_type: 'APPROXIMATE' } }] } };
    await assert.rejects(geocodificarGoogle(CHAVE, 'x'), (e: any) => semChave(e) && e.tipo === 'NAO_ENCONTRADO');
    resposta = { status: 200, json: { status: 'ZERO_RESULTS', results: [] } };
    await assert.rejects(geocodificarGoogle(CHAVE, 'x'), (e: any) => semChave(e) && e.tipo === 'NAO_ENCONTRADO');
    resposta = { status: 200, json: { status: 'REQUEST_DENIED', error_message: `The provided API key is invalid ${CHAVE}` } };
    await assert.rejects(geocodificarGoogle(CHAVE, 'x'), (e: any) => semChave(e) && e.tipo === 'CHAVE');
    resposta = { status: 200, json: { status: 'OVER_QUERY_LIMIT' } };
    await assert.rejects(geocodificarGoogle(CHAVE, 'x'), (e: any) => semChave(e) && e.tipo === 'INDISPONIVEL');

    // Rotas: chave no cabeçalho, carro, sem trânsito; só a distância é pedida.
    resposta = { status: 200, json: { routes: [{ distanceMeters: 3412 }] } };
    assert.equal(await distanciaPelaRuaGoogle(CHAVE, { lat: 1, lng: 2 }, { lat: 3, lng: 4 }), 3412);
    assert.equal(ultima!.url, 'https://routes.googleapis.com/directions/v2:computeRoutes');
    const cab = ultima!.init.headers as Record<string, string>;
    assert.equal(cab['X-Goog-Api-Key'], CHAVE);
    assert.equal(cab['X-Goog-FieldMask'], 'routes.distanceMeters');
    const corpo = JSON.parse(String(ultima!.init.body));
    assert.equal(corpo.travelMode, 'DRIVE');
    assert.equal(corpo.routingPreference, 'TRAFFIC_UNAWARE');
    resposta = { status: 200, json: { routes: [{}] } };
    assert.equal(await distanciaPelaRuaGoogle(CHAVE, { lat: 1, lng: 2 }, { lat: 1, lng: 2 }), 0, 'mesmo ponto');
    resposta = { status: 200, json: {} };
    await assert.rejects(distanciaPelaRuaGoogle(CHAVE, { lat: 1, lng: 2 }, { lat: 3, lng: 4 }), (e: any) => semChave(e) && e.tipo === 'SEM_ROTA');
    resposta = { status: 403, json: { error: { message: `API key ${CHAVE} not valid` } } };
    await assert.rejects(distanciaPelaRuaGoogle(CHAVE, { lat: 1, lng: 2 }, { lat: 3, lng: 4 }), (e: any) => semChave(e) && e.tipo === 'CHAVE');
    // Rede fora: erro de indisponível, sem a URL (que tem a chave) na mensagem.
    globalThis.fetch = (async (url: string) => { throw new TypeError(`fetch failed ${url}`); }) as typeof fetch;
    await assert.rejects(geocodificarGoogle(CHAVE, 'x'), (e: any) => semChave(e) && e.tipo === 'INDISPONIVEL');
  } finally {
    globalThis.fetch = original;
  }
});

test('loja do Clube: configuração por km, cotação no app e pedido com a distância gravada', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const chaves = ['NEXUS_CLUB_HABILITADO', 'NEXUS_CLUB_JWT_SECRET', 'NEXUS_CLUB_CPF_CHAVE'];
  const antes = Object.fromEntries(chaves.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { NEXUS_CLUB_HABILITADO: 'true', NEXUS_CLUB_JWT_SECRET: randomBytes(24).toString('hex'), NEXUS_CLUB_CPF_CHAVE: randomBytes(24).toString('hex') });
  let mapasLigado = false;
  const { provedor, chamadas } = mapaSimulado({ 'Rua Perto': 3400, 'Rua Longe': 12_050 });
  definirProvedorMapasDeTeste(() => (mapasLigado ? provedor : null));

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(consumidorAuthRoutes);
  await app.register(areaClienteRoutes);
  await app.register(lojaClubeRoutes);
  await app.ready();

  const empresas: string[] = [];
  const contas: string[] = [];
  try {
    const empresa = await prisma.empresa.create({ data: { nome: `LojaKm ${SUF}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja Km', cidade: 'Campinas', estado: 'SP', status: 'ATIVO' } });
    const todas = { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) };
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente Km', email: `km-g-${SUF}@teste.local`, senhaHash: 'x', permissoes: todas } });
    const loja = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: gerente.id, empresaId: empresa.id, email: gerente.email })}` }, ...(payload ? { payload: payload as any } : {}) });
    const cafe = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café Km ${SUF}`, sku: `KM-${SUF}`, custo: 4, precoVenda: 10, unidade: 'UN', status: 'ATIVO', mostrarNoClube: true } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: cafe.id, quantidade: 50, valorTotal: 200 } });
    const clube = await prisma.clubeConfig.create({ data: { empresaId: empresa.id, nome: `Clube Km ${SUF}`, ativo: true, publico: true } });

    const base = { lojaAtiva: true, retiradaAtiva: true, entregaAtiva: true, taxaEntregaPadrao: null, filialEntregaId: filial.id, reservaHoras: 24, bairros: [{ bairro: 'Centro', taxa: 7 }] };
    const porKm = { ...base, taxaEntregaModo: 'DISTANCIA', taxaKmFixa: 3, taxaKmValor: 1.5, taxaKmRaioMax: 10, entregaOrigemEndereco: 'Loja Km, Rua da Loja 100, Centro, Campinas - SP' };
    // Configuração antiga (sem os campos novos) continua valendo: modo bairro.
    const antigo = await loja('PUT', '/clientes/clube/loja', base);
    assert.equal(antigo.statusCode, 200, antigo.body);
    assert.equal(antigo.json().taxaEntregaModo, 'BAIRRO');
    assert.equal(antigo.json().mapasConectado, false);
    // Por km sem o Google Maps conectado: recusado com o caminho da Central.
    const semMapa = await loja('PUT', '/clientes/clube/loja', porKm);
    assert.equal(semMapa.statusCode, 503, semMapa.body);
    assert.match(semMapa.json().error, /Central de Integrações/);
    mapasLigado = true;
    // Campos obrigatórios do modo por km.
    assert.equal((await loja('PUT', '/clientes/clube/loja', { ...porKm, taxaKmValor: null })).statusCode, 422);
    assert.equal((await loja('PUT', '/clientes/clube/loja', { ...porKm, taxaKmRaioMax: null })).statusCode, 422);
    assert.equal((await loja('PUT', '/clientes/clube/loja', { ...porKm, entregaOrigemEndereco: '' })).statusCode, 422);
    const salvo = await loja('PUT', '/clientes/clube/loja', porKm);
    assert.equal(salvo.statusCode, 200, salvo.body);
    assert.equal(salvo.json().taxaEntregaModo, 'DISTANCIA');
    assert.equal(salvo.json().entregaOrigemLocalizada, true);
    assert.deepEqual([salvo.json().taxaKmFixa, salvo.json().taxaKmValor, salvo.json().taxaKmRaioMax], [3, 1.5, 10]);
    assert.equal(salvo.json().mapasConectado, true);
    // Salvar de novo sem mudar o endereço de saída não consulta o mapa outra vez.
    const geoAntes = chamadas.geo;
    assert.equal((await loja('PUT', '/clientes/clube/loja', porKm)).statusCode, 200);
    assert.equal(chamadas.geo, geoAntes);
    // Simulação na tela da loja.
    const sim = await loja('POST', '/clientes/clube/loja/simular-taxa', { endereco: { logradouro: 'Rua Perto', numero: '1', bairro: 'Jardim' } });
    assert.equal(sim.statusCode, 200, sim.body);
    assert.deepEqual(sim.json(), { taxa: 8.1, distanciaKm: 3.4, modo: 'DISTANCIA', aviso: null });

    // ── cliente ──
    for (const tipo of TERMOS_OBRIGATORIOS_CADASTRO) {
      const max = (await prisma.termoVersao.findFirst({ where: { tipo, empresaId: null }, orderBy: { versao: 'desc' } }))?.versao ?? 0;
      await prisma.termoVersao.create({ data: { tipo, versao: max + 1, texto: `Texto Km ${tipo} ${SUF}` } });
    }
    const vigentes = await termosVigentes(TERMOS_OBRIGATORIOS_CADASTRO);
    const cpf = generateRandomValidCpf();
    const email = `km-ana-${SUF}@teste.local`;
    const conta = await prisma.contaConsumidor.create({ data: { nome: 'Ana', email, cpfHash: hashCpf(cpf), cpfCifrado: encryptSecret(cpf), senhaHash: await hashSenha('Senha12345'), status: 'ATIVA', emailVerificadoEm: new Date() } });
    contas.push(conta.id);
    await prisma.termoAceite.createMany({ data: vigentes.map((v) => ({ consumidorId: conta.id, termoVersaoId: v.id })) });
    const login = await app.inject({ method: 'POST', url: '/club/auth/login', remoteAddress: ip(), payload: { login: email, senha: 'Senha12345' } });
    assert.equal(login.statusCode, 200, login.body);
    const clienteId = (await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `Ana Km ${SUF}` } })).id;
    await prisma.membroClube.create({ data: { empresaId: empresa.id, consumidorId: conta.id, clienteId, status: 'ATIVO' } });
    const ana = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
      app.inject({ method, url: `/club/clubes/${clube.id}${url}`, remoteAddress: ip(), headers: { authorization: `Bearer ${login.json().token}` }, ...(payload ? { payload: payload as any } : {}) });

    // O app sabe que é por distância, vê a regra e a cidade da loja; a tabela de bairros não aparece.
    const info = (await ana('GET', '/loja')).json();
    assert.equal(info.entrega.modo, 'DISTANCIA');
    assert.deepEqual(info.entrega.distancia, { fixa: 3, porKm: 1.5, raioMaxKm: 10 });
    assert.equal(info.entrega.cidade, 'Campinas');
    assert.deepEqual(info.entrega.bairros, []);

    const cot = await ana('POST', '/entrega/taxa', { endereco: { logradouro: 'Rua Perto', numero: '1', bairro: 'Jardim' } });
    assert.equal(cot.statusCode, 200, cot.body);
    assert.deepEqual(cot.json(), { taxa: 8.1, distanciaKm: 3.4, modo: 'DISTANCIA', aviso: null });
    const longe = await ana('POST', '/entrega/taxa', { endereco: { logradouro: 'Rua Longe', numero: '1', bairro: 'Jardim' } });
    assert.equal(longe.statusCode, 422);
    assert.match(longe.json().error, /entrega até 10 km/);

    // Pedido: a taxa é recalculada no servidor e a distância fica gravada.
    const pedidoLonge = await ana('POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', telefone: '11 99999-0000', endereco: { logradouro: 'Rua Longe', numero: '1', bairro: 'Jardim' }, itens: [{ produtoId: cafe.id, quantidade: 1 }] });
    assert.equal(pedidoLonge.statusCode, 422, pedidoLonge.body);
    const ped = await ana('POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', telefone: '11 99999-0000', endereco: { logradouro: 'Rua Perto', numero: '1', bairro: 'Jardim' }, itens: [{ produtoId: cafe.id, quantidade: 2 }] });
    assert.equal(ped.statusCode, 201, ped.body);
    assert.equal(ped.json().pedido.taxaEntrega, 8.1);
    assert.equal(ped.json().pedido.distanciaKm, 3.4);
    assert.equal(ped.json().pedido.total, 28.1);
    const lista = (await loja('GET', '/clientes/clube/pedidos')).json().pedidos;
    assert.equal(lista[0].distanciaKm, 3.4);

    // Volta para bairro: a tabela vale de novo.
    assert.equal((await loja('PUT', '/clientes/clube/loja', { ...porKm, taxaEntregaModo: 'BAIRRO' })).statusCode, 200);
    const porBairro = await ana('POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', telefone: '11 99999-0000', endereco: { logradouro: 'Rua Perto', numero: '1', bairro: 'Centro' }, itens: [{ produtoId: cafe.id, quantidade: 1 }] });
    assert.equal(porBairro.statusCode, 201, porBairro.body);
    assert.equal(porBairro.json().pedido.taxaEntrega, 7);
    assert.equal(porBairro.json().pedido.distanciaKm, null);
  } finally {
    definirProvedorMapasDeTeste(null);
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    for (const empresaId of empresas) {
      await prisma.pedidoClube.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.clubeTaxaEntrega.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.membroClube.deleteMany({ where: { empresaId } }).catch(() => undefined);
    }
    await prisma.termoAceite.deleteMany({ where: { consumidorId: { in: contas } } }).catch(() => undefined);
  }
});
