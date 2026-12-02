/**
 * Fase 4 · plano 4 — loja do NEXUS CLUB: catálogo, pedido com o preço do dia, retirada, entrega da
 * própria loja com taxa por bairro, PIX antes de sair (ou dinheiro), reserva de estoque e venda no caixa.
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
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { hashCpf } from '../src/modules/clube/clube-config.js';
import { TERMOS_OBRIGATORIOS_CADASTRO, termosVigentes } from '../src/modules/clube/consentimento.service.js';
import { definirProvedorPixDeTeste, type ProvedorPix } from '../src/modules/payments/pix-dinamico.js';
import { definirProvedorCartaoDeTeste, type ProvedorCartao } from '../src/modules/payments/pagamento-cartao.js';
import { cartaoRoutes } from '../src/modules/payments/cartao.routes.js';
import { normalizarBairro, taxaDoBairro } from '../src/modules/clube/loja-clube.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const SUF = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const ip = () => `10.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`;

test('4: bairro normalizado e taxa', () => {
  assert.equal(normalizarBairro('  São   João-Batista '), 'sao joao batista');
  const lista = [{ bairro: 'Centro', taxa: 5 }, { bairro: 'Jardim América', taxa: 8 }];
  assert.equal(taxaDoBairro('jardim america', lista, null), 8);
  assert.equal(taxaDoBairro('Longe', lista, null), null, 'sem taxa padrão a loja não entrega fora da lista');
  assert.equal(taxaDoBairro('Longe', lista, 12), 12);
});

test('4: loja do Clube — pedido, pagamento, entrega e venda no caixa', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const chaves = ['NEXUS_CLUB_HABILITADO', 'NEXUS_CLUB_JWT_SECRET', 'NEXUS_CLUB_CPF_CHAVE'];
  const antes = Object.fromEntries(chaves.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { NEXUS_CLUB_HABILITADO: 'true', NEXUS_CLUB_JWT_SECRET: randomBytes(24).toString('hex'), NEXUS_CLUB_CPF_CHAVE: randomBytes(24).toString('hex') });

  // Provedor PIX simulado (em memória): o teste decide quando "o cliente pagou".
  const cobrancas = new Map<string, { valor: number; ref: string; pago: number | null }>();
  let seq = 0;
  let pixLigado = false;
  const simulado: ProvedorPix = {
    id: 'asaas',
    async criar(p) {
      const id = `pay_loja_${++seq}`;
      cobrancas.set(id, { valor: p.valor, ref: `pdvpix:${p.txid}`, pago: null });
      return { idProvedor: id, copiaECola: `00020126SIMULADO${id}`, qrCodeBase64: 'data:image/png;base64,AAAA' };
    },
    async consultar({ idProvedor }) {
      const c = cobrancas.get(idProvedor)!;
      return { pago: c.pago != null, valor: c.pago ?? c.valor, status: c.pago != null ? 'RECEIVED' : 'PENDING', pagoEm: c.pago != null ? new Date() : null, referencia: c.ref };
    },
  };
  definirProvedorPixDeTeste(() => (pixLigado ? simulado : null));
  const pagarPix = (txid: string) => { for (const c of cobrancas.values()) if (c.ref === `pdvpix:${txid}`) c.pago = c.valor; };

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(consumidorAuthRoutes);
  await app.register(areaClienteRoutes);
  await app.register(lojaClubeRoutes);
  await app.register(pdvRoutes);
  await app.register(vendasRoutes);
  await app.register(cartaoRoutes);
  await app.ready();

  const empresas: string[] = [];
  const contas: string[] = [];
  try {
    // ── loja ──
    const empresa = await prisma.empresa.create({ data: { nome: `Loja4 ${SUF}`, cnpj: generateRandomValidCnpj() } });
    const outra = await prisma.empresa.create({ data: { nome: `Loja4 outra ${SUF}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id, outra.id);
    const fA = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja Centro', status: 'ATIVO' } });
    const fB = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'CD Entregas', status: 'ATIVO' } });
    const todas = { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) };
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente 4', email: `4-g-${SUF}@teste.local`, senhaHash: 'x', permissoes: todas } });
    const caixaDoA = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Caixa A 4', email: `4-a-${SUF}@teste.local`, senhaHash: 'x', permissoes: todas } });
    const estranho = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro 4', email: `4-o-${SUF}@teste.local`, senhaHash: 'x', permissoes: todas } });
    const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
    const loja = (u: any, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: h(u), ...(payload ? { payload: payload as any } : {}) });

    const cafe = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café 4 ${SUF}`, sku: `4C-${SUF}`, custo: 4, precoVenda: 10, unidade: 'UN', status: 'ATIVO', mostrarNoClube: true } });
    const oculto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Interno 4 ${SUF}`, sku: `4I-${SUF}`, custo: 1, precoVenda: 3, unidade: 'UN', status: 'ATIVO' } });
    for (const f of [fA, fB]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f.id, produtoId: cafe.id, quantidade: 5, valorTotal: 20 } });
    const saldo = async (filialId: string) => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId, produtoId: cafe.id } } }))!.quantidade);

    // Sem clube: não abre loja.
    assert.equal((await loja(gerente, 'PUT', '/clientes/clube/loja', { lojaAtiva: true, retiradaAtiva: true, entregaAtiva: false, taxaEntregaPadrao: null, filialEntregaId: null, reservaHoras: 24, bairros: [] })).statusCode, 409);
    const clube = await prisma.clubeConfig.create({ data: { empresaId: empresa.id, nome: `Clube 4 ${SUF}`, ativo: true, publico: true, beneficioPercentual: 10 } });
    // Entrega ligada sem filial: recusado. Bairro repetido: recusado.
    assert.equal((await loja(gerente, 'PUT', '/clientes/clube/loja', { lojaAtiva: true, retiradaAtiva: true, entregaAtiva: true, taxaEntregaPadrao: null, filialEntregaId: null, reservaHoras: 24, bairros: [{ bairro: 'Centro', taxa: 5 }] })).statusCode, 422);
    assert.equal((await loja(gerente, 'PUT', '/clientes/clube/loja', { lojaAtiva: true, retiradaAtiva: true, entregaAtiva: true, taxaEntregaPadrao: null, filialEntregaId: fB.id, reservaHoras: 24, bairros: [{ bairro: 'Centro', taxa: 5 }, { bairro: 'centro', taxa: 6 }] })).statusCode, 422);
    const cfg = await loja(gerente, 'PUT', '/clientes/clube/loja', { lojaAtiva: true, retiradaAtiva: true, entregaAtiva: true, taxaEntregaPadrao: null, filialEntregaId: fB.id, reservaHoras: 24, bairros: [{ bairro: 'Centro', taxa: 5 }, { bairro: 'Jardim América', taxa: 8 }] });
    assert.equal(cfg.statusCode, 200, cfg.body);
    assert.equal(cfg.json().bairros.length, 2);
    assert.equal(cfg.json().produtosNaLoja, 1);

    // ── cliente ──
    for (const tipo of TERMOS_OBRIGATORIOS_CADASTRO) {
      const max = (await prisma.termoVersao.findFirst({ where: { tipo, empresaId: null }, orderBy: { versao: 'desc' } }))?.versao ?? 0;
      await prisma.termoVersao.create({ data: { tipo, versao: max + 1, texto: `Texto 4 ${tipo} ${SUF}` } });
    }
    const vigentes = await termosVigentes(TERMOS_OBRIGATORIOS_CADASTRO);
    const pessoa = async (nome: string, membro = true) => {
      const cpf = generateRandomValidCpf();
      const email = `4-${nome.toLowerCase()}-${SUF}@teste.local`;
      const c = await prisma.contaConsumidor.create({ data: { nome, email, cpfHash: hashCpf(cpf), cpfCifrado: encryptSecret(cpf), senhaHash: await hashSenha('Senha12345'), status: 'ATIVA', emailVerificadoEm: new Date() } });
      contas.push(c.id);
      await prisma.termoAceite.createMany({ data: vigentes.map((v) => ({ consumidorId: c.id, termoVersaoId: v.id })) });
      const r = await app.inject({ method: 'POST', url: '/club/auth/login', remoteAddress: ip(), payload: { login: email, senha: 'Senha12345' } });
      assert.equal(r.statusCode, 200, r.body);
      let clienteId: string | null = null;
      if (membro) {
        clienteId = (await prisma.cliente.create({ data: { empresaId: empresa.id, nome: `${nome} 4 ${SUF}` } })).id;
        await prisma.membroClube.create({ data: { empresaId: empresa.id, consumidorId: c.id, clienteId, status: 'ATIVO' } });
      }
      return { id: c.id, token: r.json().token as string, clienteId };
    };
    const ana = await pessoa('Ana');
    const bia = await pessoa('Bia');
    const app_ = (p: { token: string }, method: 'GET' | 'POST', url: string, payload?: unknown) =>
      app.inject({ method, url: `/club/clubes/${clube.id}${url}`, remoteAddress: ip(), headers: { authorization: `Bearer ${p.token}` }, ...(payload ? { payload: payload as any } : {}) });

    const info = (await app_(ana, 'GET', '/loja')).json();
    assert.equal(info.ativa, true);
    assert.deepEqual(info.retirada.lojas.map((f: any) => f.nome).sort(), ['CD Entregas', 'Loja Centro']);
    assert.equal(info.entrega.ativa, true);
    assert.equal(info.pix, false);

    // Catálogo: só os produtos marcados, com o preço do membro (10% de desconto geral), sem custo nem saldo.
    const cat = await app_(ana, 'GET', `/catalogo?filialId=${fA.id}`);
    assert.equal(cat.statusCode, 200, cat.body);
    assert.deepEqual(cat.json().produtos.map((p: any) => p.id), [cafe.id]);
    const item = cat.json().produtos[0];
    assert.equal(item.preco, 10);
    assert.equal(item.precoFinal, 9);
    assert.equal(item.disponivel, true);
    assert.equal('custo' in item || 'quantidade' in item, false, 'cliente não vê custo nem estoque');

    // Retirada em dinheiro: o preço vem do servidor; estoque fica reservado, não baixa.
    const p1 = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 3 }] });
    assert.equal(p1.statusCode, 201, p1.body);
    const ped1 = p1.json().pedido;
    assert.equal(ped1.status, 'RECEBIDO');
    assert.equal(ped1.total, 27);
    assert.equal(ped1.desconto, 3);
    assert.equal(await saldo(fA.id), 5, 'pedido não baixa estoque');
    // Reserva: sobram 2 na loja A.
    const p1b = await app_(bia, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 3 }] });
    assert.equal(p1b.statusCode, 409, p1b.body);
    assert.match(p1b.json().error, /só 2 disponível/);
    // Produto fora da loja e quantidade quebrada: recusados.
    assert.equal((await app_(bia, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: oculto.id, quantidade: 1 }] })).statusCode, 422);
    assert.equal((await app_(bia, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1.5 }] })).statusCode, 422);

    // Entrega: taxa pelo bairro (sem acento/maiúscula), sai da filial das entregas; bairro fora da lista não.
    assert.equal((await app_(bia, 'POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', telefone: '11 99999-0000', endereco: { logradouro: 'Rua A', numero: '1', bairro: 'Longe' }, itens: [{ produtoId: cafe.id, quantidade: 1 }] })).statusCode, 422);
    assert.equal((await app_(bia, 'POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', endereco: { logradouro: 'Rua A', numero: '1', bairro: 'Centro' }, itens: [{ produtoId: cafe.id, quantidade: 1 }] })).statusCode, 422, 'sem telefone');
    const p2 = await app_(bia, 'POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'DINHEIRO', trocoPara: 50, telefone: '11 99999-0000', endereco: { logradouro: 'Rua A', numero: '1', bairro: 'jardim america' }, itens: [{ produtoId: cafe.id, quantidade: 1 }] });
    assert.equal(p2.statusCode, 201, p2.body);
    assert.equal(p2.json().pedido.taxaEntrega, 8);
    assert.equal(p2.json().pedido.total, 17);

    // PIX sem provedor na loja: 503 e nenhum pedido criado.
    const antesPix = await prisma.pedidoClube.count({ where: { empresaId: empresa.id } });
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'PIX', telefone: '11 99999-0000', endereco: { logradouro: 'Rua B', numero: '2', bairro: 'Centro' }, itens: [{ produtoId: cafe.id, quantidade: 2 }] })).statusCode, 503);
    assert.equal(await prisma.pedidoClube.count({ where: { empresaId: empresa.id } }), antesPix);

    // PIX pelo app: o pedido espera o pagamento; a loja não consegue separar nem mandar sair.
    pixLigado = true;
    const p3 = await app_(ana, 'POST', '/pedidos', { modalidade: 'ENTREGA', pagamento: 'PIX', telefone: '11 99999-0000', endereco: { logradouro: 'Rua B', numero: '2', bairro: 'Centro' }, itens: [{ produtoId: cafe.id, quantidade: 2 }] });
    assert.equal(p3.statusCode, 201, p3.body);
    const ped3 = p3.json().pedido;
    assert.equal(ped3.status, 'AGUARDANDO_PAGAMENTO');
    assert.equal(ped3.total, 23);
    assert.ok(p3.json().pix.copiaECola);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'SEPARANDO' })).statusCode, 409);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'SAIU_PARA_ENTREGA' })).statusCode, 409);
    const consulta1 = (await app_(ana, 'POST', `/pedidos/${ped3.id}/pix`, {})).json();
    assert.equal(consulta1.pedido.status, 'AGUARDANDO_PAGAMENTO');
    assert.ok(consulta1.pix, 'continua mostrando o PIX enquanto não vence');
    const txid3 = (await prisma.pedidoClube.findUniqueOrThrow({ where: { id: ped3.id } })).pixTxid!;
    pagarPix(txid3);
    const consulta2 = (await app_(ana, 'POST', `/pedidos/${ped3.id}/pix`, {})).json();
    assert.equal(consulta2.pedido.status, 'RECEBIDO');
    assert.equal(consulta2.pedido.pago, true);

    // Bia não vê o pedido da Ana; outra empresa não vê nenhum.
    assert.equal((await app_(bia, 'GET', `/pedidos/${ped3.id}`)).statusCode, 404);
    assert.equal((await loja(estranho, 'GET', '/clientes/clube/pedidos')).json().pedidos.length, 0);
    assert.equal((await loja(estranho, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'SEPARANDO' })).statusCode, 404);

    // Andamento: entrega não vira "pronto para retirar"; depois de pago, separa e sai.
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'PRONTO' })).statusCode, 422);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'SEPARANDO' })).statusCode, 200);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/status`, { para: 'SAIU_PARA_ENTREGA' })).statusCode, 200);
    assert.equal((await app_(ana, 'POST', `/pedidos/${ped3.id}/cancelar`, {})).statusCode, 409, 'pago e saiu: cliente não cancela');

    // Lista da loja: pedidos abertos, com quem e se já pode virar venda.
    const lista = (await loja(gerente, 'GET', '/clientes/clube/pedidos')).json().pedidos;
    assert.equal(lista.length, 3);
    assert.equal(lista.find((p: any) => p.id === ped3.id).podeVender, true);

    // Venda no caixa: preço do dia do pedido + taxa; estoque baixa agora; não vende duas vezes.
    const caixaB = (await loja(gerente, 'POST', '/pdv/caixa/abrir', { filialId: fB.id, fundoTroco: 0 })).json().id;
    // O preço do produto subiu depois do pedido: vale o do dia do pedido.
    await prisma.produto.update({ where: { id: cafe.id }, data: { precoVenda: 12 } });
    const v3 = await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/concluir`, { caixaId: caixaB });
    assert.equal(v3.statusCode, 201, v3.body);
    const venda3 = await prisma.venda.findUniqueOrThrow({ where: { id: v3.json().venda.id }, include: { itens: true, pagamentos: true } });
    assert.equal(Number(venda3.total), 23);
    assert.equal(venda3.clienteId, ana.clienteId);
    assert.equal(venda3.itens.length, 2, 'café + taxa de entrega');
    assert.equal(venda3.pagamentos[0].forma, 'PIX');
    assert.equal(venda3.pagamentos[0].referencia, txid3);
    assert.equal(await saldo(fB.id), 3);
    const salvo3 = await prisma.pedidoClube.findUniqueOrThrow({ where: { id: ped3.id } });
    assert.equal(salvo3.status, 'CONCLUIDO');
    assert.equal(salvo3.vendaId, venda3.id);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped3.id}/concluir`, { caixaId: caixaB })).statusCode, 409);

    // Retirada em dinheiro no balcão.
    const caixaA = (await loja(caixaDoA, 'POST', '/pdv/caixa/abrir', { filialId: fA.id, fundoTroco: 0 })).json().id;
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped1.id}/status`, { para: 'SAIU_PARA_ENTREGA' })).statusCode, 422);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped1.id}/status`, { para: 'PRONTO' })).statusCode, 200);
    const menor = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${ped1.id}/concluir`, { caixaId: caixaA, valorRecebido: 20 });
    assert.equal(menor.statusCode, 422, menor.body);
    const v1 = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${ped1.id}/concluir`, { caixaId: caixaA, valorRecebido: 30 });
    assert.equal(v1.statusCode, 201, v1.body);
    assert.equal(Number(v1.json().venda.total), 27);
    assert.equal(await saldo(fA.id), 2);

    // A venda direta não aceita itens diferentes do pedido nem desconto extra.
    const ped2 = p2.json().pedido;
    const caixa = await prisma.caixa.findUniqueOrThrow({ where: { id: caixaB } });
    const direta = (itens: unknown[]) => app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `4-${SUF}-${Math.random()}` }, payload: { filialId: fB.id, clienteId: bia.clienteId, caixaId: caixa.id, origem: 'PDV', pedidoClubeId: ped2.id, formaPagamento: 'DINHEIRO', itens, pagamentos: [{ forma: 'DINHEIRO', valor: 17 }] } });
    assert.equal((await direta([{ produtoId: cafe.id, quantidade: 1, desconto: 0 }])).statusCode, 422, 'faltou a taxa');
    assert.equal((await direta([{ produtoId: cafe.id, quantidade: 2, desconto: 0 }])).statusCode, 422);

    // Cliente cancela antes de a loja começar.
    assert.equal((await app_(bia, 'POST', `/pedidos/${ped2.id}/cancelar`, {})).statusCode, 200);
    assert.equal((await app_(bia, 'POST', `/pedidos/${ped2.id}/cancelar`, {})).statusCode, 409);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${ped2.id}/concluir`, { caixaId: caixaB })).statusCode, 409);

    // PIX não pago dentro da reserva: expira e libera o estoque.
    const p4 = await app_(bia, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'PIX', itens: [{ produtoId: cafe.id, quantidade: 2 }] });
    assert.equal(p4.statusCode, 201, p4.body);
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1 }] })).statusCode, 409, 'reservado pelo PIX');
    await prisma.pedidoClube.update({ where: { id: p4.json().pedido.id }, data: { reservaAte: new Date(Date.now() - 60_000) } });
    const meus = (await app_(bia, 'GET', '/pedidos')).json().pedidos;
    assert.equal(meus.find((p: any) => p.id === p4.json().pedido.id).status, 'EXPIRADO');
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1 }] })).statusCode, 201);

    // Loja cancela com motivo obrigatório.
    const aberto = (await loja(gerente, 'GET', '/clientes/clube/pedidos')).json().pedidos[0];
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${aberto.id}/status`, { para: 'CANCELADO' })).statusCode, 422);
    assert.equal((await loja(gerente, 'POST', `/clientes/clube/pedidos/${aberto.id}/status`, { para: 'CANCELADO', motivo: 'Produto avariado' })).statusCode, 200);

    // Próxima fase · item 2 — o balcão do PDV não vende o que está reservado para pedidos do app.
    await prisma.pedidoClube.updateMany({ where: { empresaId: empresa.id, status: { in: ['RECEBIDO', 'AGUARDANDO_PAGAMENTO', 'SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA'] } }, data: { status: 'CANCELADO', canceladoMotivo: 'limpeza do teste' } });
    await prisma.estoque.update({ where: { filialId_produtoId: { filialId: fA.id, produtoId: cafe.id } }, data: { quantidade: 3 } });
    const precoBalcao = Number((await prisma.produto.findUniqueOrThrow({ where: { id: cafe.id } })).precoVenda);
    const balcao = (q: number) => app.inject({ method: 'POST', url: '/vendas', headers: { ...h(caixaDoA), 'x-idempotency-key': `4r-${SUF}-${Math.random()}` }, payload: { filialId: fA.id, caixaId: caixaA, origem: 'PDV', formaPagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: q, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: precoBalcao * q }] } });
    const reserva = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 2 }] });
    assert.equal(reserva.statusCode, 201, reserva.body);
    const bloqueada = await balcao(2);
    assert.equal(bloqueada.statusCode, 422, bloqueada.body);
    assert.match(bloqueada.json().error, /2 está reservado para pedidos do Clube/);
    const livre1 = await balcao(1);
    assert.equal(livre1.statusCode, 201, livre1.body);
    assert.equal(await saldo(fA.id), 2);
    // O próprio pedido continua vendável: a reserva dele é o que baixa.
    const doPedido = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${reserva.json().pedido.id}/concluir`, { caixaId: caixaA, valorRecebido: 100 });
    assert.equal(doPedido.statusCode, 201, doPedido.body);
    assert.equal(await saldo(fA.id), 0);
    // PIX vencido não segura mais o estoque no balcão, mesmo antes de ser marcado EXPIRADO.
    await prisma.estoque.update({ where: { filialId_produtoId: { filialId: fA.id, produtoId: cafe.id } }, data: { quantidade: 1 } });
    const vencido = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1 }] });
    assert.equal(vencido.statusCode, 201, vencido.body);
    await prisma.pedidoClube.update({ where: { id: vencido.json().pedido.id }, data: { status: 'AGUARDANDO_PAGAMENTO', pagamento: 'PIX', reservaAte: new Date(Date.now() + 60_000) } });
    assert.equal((await balcao(1)).statusCode, 422, 'PIX ainda dentro da reserva');
    await prisma.pedidoClube.update({ where: { id: vencido.json().pedido.id }, data: { reservaAte: new Date(Date.now() - 60_000) } });
    const aposVencer = await balcao(1);
    assert.equal(aposVencer.statusCode, 201, aposVencer.body);
    assert.equal(await saldo(fA.id), 0);

    // Próxima fase · item 3 — kit na loja do Clube: disponível só se os componentes livres montam o kit.
    const tipoKit = await prisma.tipoProduto.upsert({ where: { empresaId_codigo: { empresaId: empresa.id, codigo: 'KIT' } }, update: {}, create: { empresaId: empresa.id, nome: 'Kit', codigo: 'KIT' } });
    const acucar = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Açúcar 4 ${SUF}`, sku: `4A-${SUF}`, custo: 2, precoVenda: 4, unidade: 'UN', status: 'ATIVO' } });
    const cesta = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Cesta 4 ${SUF}`, sku: `4K-${SUF}`, custo: 0, precoVenda: 30, unidade: 'UN', status: 'ATIVO', mostrarNoClube: true, ehKit: true, controlaEstoque: false, tipoProdutoId: tipoKit.id } });
    await prisma.composicaoKit.create({ data: { empresaId: empresa.id, kitProdutoId: cesta.id, ingredienteProdutoId: cafe.id, quantidadePorKit: 1, ordem: 1 } });
    await prisma.composicaoKit.create({ data: { empresaId: empresa.id, kitProdutoId: cesta.id, ingredienteProdutoId: acucar.id, quantidadePorKit: 2, ordem: 2 } });
    await prisma.estoque.update({ where: { filialId_produtoId: { filialId: fA.id, produtoId: cafe.id } }, data: { quantidade: 3 } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: fA.id, produtoId: acucar.id, quantidade: 5, valorTotal: 10 } });
    const cestaNoCatalogo = async () => (await app_(ana, 'GET', `/catalogo?filialId=${fA.id}`)).json().produtos.find((p: any) => p.id === cesta.id);
    assert.equal((await cestaNoCatalogo()).disponivel, true);
    const demais = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cesta.id, quantidade: 3 }] });
    assert.equal(demais.statusCode, 409, demais.body); assert.match(demais.json().error, /componentes suficientes/);
    // Kit + o próprio componente no mesmo pedido: a soma precisa caber (2 cestas = 2 cafés, + 2 cafés avulsos > 3).
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cesta.id, quantidade: 2 }, { produtoId: cafe.id, quantidade: 2 }] })).statusCode, 409);
    const pedKit = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cesta.id, quantidade: 2 }] });
    assert.equal(pedKit.statusCode, 201, pedKit.body);
    // Os componentes ficam reservados: o catálogo mostra o kit indisponível e o balcão não vende o reservado.
    assert.equal((await cestaNoCatalogo()).disponivel, false);
    const balcaoAcucar = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(caixaDoA), 'x-idempotency-key': `4k-${SUF}-${Math.random()}` }, payload: { filialId: fA.id, caixaId: caixaA, origem: 'PDV', formaPagamento: 'DINHEIRO', itens: [{ produtoId: acucar.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 8 }] } });
    assert.equal(balcaoAcucar.statusCode, 422, balcaoAcucar.body); assert.match(balcaoAcucar.json().error, /4 está reservado/);
    assert.equal((await balcao(2)).statusCode, 422, 'café reservado pelo kit');
    // O pedido do kit vira venda e baixa os componentes.
    const vendaKit = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${pedKit.json().pedido.id}/concluir`, { caixaId: caixaA, valorRecebido: 1000 });
    assert.equal(vendaKit.statusCode, 201, vendaKit.body);
    assert.equal(await saldo(fA.id), 1);
    assert.equal(Number((await prisma.estoque.findUniqueOrThrow({ where: { filialId_produtoId: { filialId: fA.id, produtoId: acucar.id } } })).quantidade), 1);
    // Kit sem composição não é vendido pelo app.
    await prisma.composicaoKit.deleteMany({ where: { kitProdutoId: cesta.id } });
    assert.equal((await cestaNoCatalogo()).disponivel, false);
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cesta.id, quantidade: 1 }] })).statusCode, 409);

    // Próxima fase · item 4 — pedido "pagar na loja" recebido no cartão (maquininha simulada).
    const intencoes = new Map<string, { ref: string; valor: number; aprovado: boolean }>();
    const maquininha: ProvedorCartao = {
      deviceId: 'PAX_SIM_4',
      async criar(c) { const idI = `pi4-${intencoes.size + 1}`; intencoes.set(idI, { ref: c.referencia, valor: c.valor, aprovado: false }); return { idIntencao: idI }; },
      async consultar({ idIntencao }) { const i = intencoes.get(idIntencao)!; return i.aprovado ? { terminada: true, aprovado: true, valor: i.valor, status: 'FINISHED/approved', idPagamento: '4001', referencia: i.ref } : { terminada: false, aprovado: false, valor: 0, status: 'ON_TERMINAL', idPagamento: null, referencia: null }; },
      async cancelar() { return true; },
    };
    definirProvedorCartaoDeTeste((emp) => (emp === empresa.id ? maquininha : null));
    await prisma.estoque.update({ where: { filialId_produtoId: { filialId: fA.id, produtoId: cafe.id } }, data: { quantidade: 2 } });
    const pedCartao = await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1 }] });
    assert.equal(pedCartao.statusCode, 201, pedCartao.body);
    const idPC = pedCartao.json().pedido.id; const totalPC = Number(pedCartao.json().pedido.total);
    assert.equal((await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${idPC}/concluir`, { caixaId: caixaA, forma: 'CARTAO_DEBITO' })).statusCode, 422, 'sem passar o cartão');
    const cob = await loja(caixaDoA, 'POST', '/api/v1/pdv/cartao/cobrar', { amount: totalPC, tipo: 'DEBITO' });
    assert.equal(cob.statusCode, 200, cob.body);
    const naoAprovado = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${idPC}/concluir`, { caixaId: caixaA, forma: 'CARTAO_DEBITO', referenciaCartao: cob.json().id });
    assert.equal(naoAprovado.statusCode, 422, naoAprovado.body);
    for (const i of intencoes.values()) i.aprovado = true;
    assert.equal((await loja(caixaDoA, 'POST', `/api/v1/pdv/cartao/${cob.json().id}/status`, {})).json().status, 'APROVADO');
    assert.equal((await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${idPC}/concluir`, { caixaId: caixaA, forma: 'CARTAO_CREDITO', referenciaCartao: cob.json().id })).statusCode, 422, 'débito aprovado não vira crédito');
    const vendaCartao = await loja(caixaDoA, 'POST', `/clientes/clube/pedidos/${idPC}/concluir`, { caixaId: caixaA, forma: 'CARTAO_DEBITO', referenciaCartao: cob.json().id });
    assert.equal(vendaCartao.statusCode, 201, vendaCartao.body);
    assert.deepEqual((await prisma.vendaPagamento.findMany({ where: { vendaId: vendaCartao.json().venda.id } })).map((x) => x.forma), ['CARTAO_DEBITO']);
    assert.equal((await prisma.pedidoClube.findUniqueOrThrow({ where: { id: idPC } })).status, 'CONCLUIDO');
    assert.equal(await saldo(fA.id), 1);
    definirProvedorCartaoDeTeste(null);

    // Loja desligada: o app não recebe pedido.
    await prisma.clubeConfig.update({ where: { id: clube.id }, data: { lojaAtiva: false } });
    assert.equal((await app_(ana, 'POST', '/pedidos', { modalidade: 'RETIRADA', filialId: fA.id, pagamento: 'DINHEIRO', itens: [{ produtoId: cafe.id, quantidade: 1 }] })).statusCode, 409);
  } finally {
    definirProvedorPixDeTeste(null);
    definirProvedorCartaoDeTeste(null);
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    for (const empresaId of empresas) {
      const vendas = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      const cx = (await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } })).map((c) => c.id);
      await prisma.pedidoClube.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.composicaoKit.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.clubeTaxaEntrega.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.pixCobranca.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.cartaoCobranca.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx } } }).catch(() => undefined);
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: vendas } } }).catch(() => undefined);
      await prisma.idempotencyKey.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.financeiro.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: vendas } } }).catch(() => undefined);
      await prisma.venda.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.membroClube.deleteMany({ where: { empresaId } }).catch(() => undefined);
    }
    await prisma.termoAceite.deleteMany({ where: { consumidorId: { in: contas } } }).catch(() => undefined);
  }
});
