/**
 * Fase 5 com banco: setores de produção e fila de impressão por setor (com o agente de rede
 * simulado por um servidor TCP local que recebe os bytes ESC/POS), painel do garçom e cardápio
 * por QR (página pública sem custo, pedido do cliente que o garçom aceita ou recusa, isolamento).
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
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { alimentacaoRoutes } from '../src/modules/comandas/alimentacao.routes.js';
import { monitorMesaRoutes } from '../src/modules/comandas/monitor-mesa.routes.js';
import { escposDoTexto, textoDoTicket } from '../src/modules/comandas/alimentacao.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('ticket da cozinha: texto na largura da bobina e ESC/POS com corte', () => {
  const t = textoDoTicket({ setor: 'Bar', local: 'MESA 7', garcom: 'Ana', quando: new Date('2026-12-11T22:05:00Z'), colunas: 32, itens: [{ quantidade: 2, nome: 'Caipirinha de limão com bastante gelo e pouco açúcar', escolhas: ['Cachaça'], observacao: 'sem canudo' }] });
  assert.ok(t.split('\n').every((l) => l.length <= 32), t);
  assert.match(t, /MESA 7/); assert.match(t, /19:05/); assert.match(t, /OBS: sem canudo/); assert.doesNotMatch(t, /R\$/);
  const b = escposDoTexto(t);
  assert.deepEqual([...b.subarray(0, 2)], [0x1b, 0x40]); assert.deepEqual([...b.subarray(-4)], [0x1d, 0x56, 0x42, 0x03]);
  assert.ok(![...b].some((x) => x > 0x7e && x !== 0x1b && x !== 0x1d), 'só ASCII (acentos tirados)');
});

test('Fase 5 com banco: setores, impressão, garçom e QR', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [comandasRoutes, alimentacaoRoutes, monitorMesaRoutes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F5 ${suf}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `F5 outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Restaurante' } });
  const todas = MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true })));
  const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Ana Garçom', email: `f5-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f5-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: todas } } });
  const bebidas = await prisma.categoria.create({ data: { empresaId: empresa.id, nome: 'Bebidas' } });
  const pratos = await prisma.categoria.create({ data: { empresaId: empresa.id, nome: 'Pratos' } });
  const prato = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Parmegiana ${suf}`, sku: `f5p-${suf}`, custo: 18, precoVenda: 59.9, unidade: 'UN', status: 'ATIVO', enviaCozinha: true, categoriaId: pratos.id } });
  const drink = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Caipirinha ${suf}`, sku: `f5d-${suf}`, custo: 6, precoVenda: 25, unidade: 'UN', status: 'ATIVO', enviaCozinha: true, categoriaId: bebidas.id } });
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });

  try {
    await prisma.rateLimitJanela.deleteMany({ where: { chave: { startsWith: 'publico:cardapio' } } });
    assert.equal((await app.inject({ method: 'POST', url: '/cozinha/setores', headers: h(gerente), payload: { nome: 'Bar', impressao: 'REDE', categoriaIds: [bebidas.id] } })).statusCode, 422, 'rede sem IP');
    const bar = (await app.inject({ method: 'POST', url: '/cozinha/setores', headers: h(gerente), payload: { nome: 'Bar', impressao: 'REDE', impressoraEndereco: '127.0.0.1:9100', categoriaIds: [bebidas.id] } })).json();
    const cozinha = (await app.inject({ method: 'POST', url: '/cozinha/setores', headers: h(gerente), payload: { nome: 'Cozinha quente', categoriaIds: [pratos.id] } })).json();
    assert.equal((await app.inject({ method: 'POST', url: '/cozinha/setores', headers: h(outroUser), payload: { nome: 'Outro setor', produtoIds: [prato.id] } })).statusCode, 404, 'produto de outra empresa');

    const mesa = (await app.inject({ method: 'POST', url: '/comandas', headers: h(gerente), payload: { filialId: filial.id, tipo: 'MESA', identificacao: '7' } })).json();
    await app.inject({ method: 'POST', url: `/comandas/${mesa.id}/itens`, headers: h(gerente), payload: { produtoId: prato.id, quantidade: 1, observacao: 'bem passado' } });
    await app.inject({ method: 'POST', url: `/comandas/${mesa.id}/itens`, headers: h(gerente), payload: { produtoId: drink.id, quantidade: 2 } });
    const pend = (await app.inject({ method: 'GET', url: `/cozinha/impressao/pendentes?filialId=${filial.id}`, headers: h(gerente) })).json();
    assert.equal(pend.length, 2);
    const tBar = pend.find((t: any) => t.setorProducaoId === bar.id); const tCoz = pend.find((t: any) => t.setorProducaoId === cozinha.id);
    assert.match(tBar.conteudo, /BAR/); assert.match(tBar.conteudo, /2 x Caipirinha/); assert.match(tCoz.conteudo, /OBS: bem passado/);
    // Tela da cozinha por setor.
    const fBar = (await app.inject({ method: 'GET', url: `/cozinha/pedidos?setorId=${bar.id}`, headers: h(gerente) })).json();
    assert.equal(fBar.length, 1); assert.match(fBar[0].nome, /Caipirinha/);
    // Confirmação: impresso não volta; falhou volta; reimprimir cria outro.
    await app.inject({ method: 'POST', url: `/cozinha/impressao/${tCoz.id}/confirmar`, headers: h(gerente), payload: { ok: true } });
    assert.equal((await app.inject({ method: 'POST', url: `/cozinha/impressao/${tCoz.id}/confirmar`, headers: h(gerente), payload: { ok: true } })).statusCode, 409);
    await app.inject({ method: 'POST', url: `/cozinha/impressao/${tBar.id}/confirmar`, headers: h(gerente), payload: { ok: false, motivo: 'sem papel' } });
    const pend2 = (await app.inject({ method: 'GET', url: `/cozinha/impressao/pendentes?filialId=${filial.id}`, headers: h(gerente) })).json();
    assert.deepEqual(pend2.map((t: any) => t.id), [tBar.id]);
    const re = (await app.inject({ method: 'POST', url: `/cozinha/impressao/${tCoz.id}/reimprimir`, headers: h(gerente) })).json();
    assert.match(re.conteudo, /REIMPRESSÃO/);
    assert.equal((await app.inject({ method: 'GET', url: `/cozinha/impressao/pendentes?filialId=${filial.id}`, headers: h(outroUser) })).json().length, 0, 'outra empresa não vê a fila');

    // Painel do garçom: prato pronto aparece para levar.
    const itemPrato = await prisma.comandaItem.findFirstOrThrow({ where: { comandaId: mesa.id, produtoId: prato.id } });
    await prisma.comandaItem.update({ where: { id: itemPrato.id }, data: { statusCozinha: 'PRONTO', prontoEm: new Date() } });
    const painel = (await app.inject({ method: 'GET', url: `/garcom/painel?filialId=${filial.id}`, headers: h(gerente) })).json();
    const m7 = painel.mesas.find((m: any) => m.identificacao === '7');
    assert.equal(m7.prontosParaLevar.length, 1); assert.equal(m7.total, 109.9); assert.equal(m7.emPreparo, 1);

    // QR: só pratos; mesa 9 aceita pedido.
    const qr = (await app.inject({ method: 'POST', url: '/cardapio/qr', headers: h(gerente), payload: { filialId: filial.id, mesa: '9', permitePedido: true, categoriaIds: [pratos.id] } })).json();
    const qrVer = (await app.inject({ method: 'POST', url: '/cardapio/qr', headers: h(gerente), payload: { filialId: filial.id, mesa: null } })).json();
    assert.equal((await app.inject({ method: 'POST', url: '/cardapio/qr', headers: h(gerente), payload: { filialId: filial.id, permitePedido: true } })).statusCode, 422);
    const pub = await app.inject({ method: 'GET', url: `/publico/cardapio/${qr.token}` });
    assert.equal(pub.statusCode, 200, pub.body);
    assert.equal(pub.json().itens.length, 1); assert.equal(pub.json().itens[0].preco, 59.9);
    assert.doesNotMatch(pub.body, /custo|"18"|empresaId/, 'sem custo nem ids internos da empresa');
    assert.equal((await app.inject({ method: 'GET', url: '/publico/cardapio/token-que-nao-existe-123456' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `/publico/cardapio/${qrVer.token}/pedidos`, payload: { itens: [{ produtoId: prato.id, quantidade: 1 }] } })).statusCode, 403, 'QR sem mesa não pede');
    assert.equal((await app.inject({ method: 'POST', url: `/publico/cardapio/${qr.token}/pedidos`, payload: { itens: [{ produtoId: drink.id, quantidade: 1 }] } })).statusCode, 422, 'item fora do cardápio do QR');
    const ped = await app.inject({ method: 'POST', url: `/publico/cardapio/${qr.token}/pedidos`, payload: { itens: [{ produtoId: prato.id, quantidade: 2, observacao: 'sem cebola' }] } });
    assert.equal(ped.statusCode, 201, ped.body);
    // Ainda não entrou na conta: espera o garçom.
    assert.equal(await prisma.comanda.count({ where: { empresaId: empresa.id, identificacao: '9' } }), 0);
    const pqr = (await app.inject({ method: 'GET', url: `/garcom/painel?filialId=${filial.id}`, headers: h(gerente) })).json().pedidosQr;
    assert.equal(pqr.length, 1);
    assert.equal(pqr[0].itens[0].nome, prato.nome, 'garçom vê o nome do prato pedido pelo QR');
    // Imagem do QR para imprimir: link do app + PNG; outra empresa não acessa; endereço inválido recusado.
    const img = await app.inject({ method: 'GET', url: `/cardapio/qr/${qr.id}/imagem?origem=${encodeURIComponent('https://app.nexusos.app.br')}`, headers: h(gerente) });
    assert.equal(img.statusCode, 200, img.body);
    assert.equal(img.json().link, `https://app.nexusos.app.br/cardapio/${qr.token}`);
    assert.match(img.json().imagem, /^data:image\/png;base64,/);
    assert.equal((await app.inject({ method: 'GET', url: `/cardapio/qr/${qr.id}/imagem?origem=${encodeURIComponent('https://app.nexusos.app.br')}`, headers: h(outroUser) })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: `/cardapio/qr/${qr.id}/imagem?origem=${encodeURIComponent('javascript:alert(1)')}`, headers: h(gerente) })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: `/garcom/pedidos-qr/${ped.json().id}/aceitar`, headers: h(outroUser) })).statusCode, 404);
    const aceito = await app.inject({ method: 'POST', url: `/garcom/pedidos-qr/${ped.json().id}/aceitar`, headers: h(gerente) });
    assert.equal(aceito.statusCode, 200, aceito.body);
    const conta9 = await prisma.comanda.findUniqueOrThrow({ where: { id: aceito.json().comandaId }, include: { itens: true } });
    assert.equal(conta9.identificacao, '9'); assert.equal(Number(conta9.itens[0].quantidade), 2); assert.equal(Number(conta9.itens[0].precoUnit), 59.9);
    assert.equal(conta9.itens[0].setorProducaoId, cozinha.id, 'pedido do QR também vai para o setor');
    assert.equal((await app.inject({ method: 'POST', url: `/garcom/pedidos-qr/${ped.json().id}/aceitar`, headers: h(gerente) })).statusCode, 409, 'não aceita duas vezes');
    const visto = (await app.inject({ method: 'GET', url: `/publico/cardapio/${qr.token}/pedidos/${ped.json().id}` })).json();
    assert.equal(visto.status, 'ACEITO');
    assert.equal(visto.itens.length, 1, 'o celular vê só o que ele pediu');
    assert.equal(visto.itens[0].nome, prato.nome); assert.equal(visto.itens[0].quantidade, 2); assert.equal(visto.itens[0].total, 119.8);
    assert.ok(visto.itens[0].cozinha, 'com o andamento da cozinha');
    // Chamar o garçom pelo celular: um aviso só por motivo, e só em QR de mesa.
    const chamarPeloQr = (token: string) => app.inject({ method: 'POST', url: `/publico/cardapio/${token}/chamar`, payload: { motivo: 'MAQUININHA' } });
    assert.equal((await chamarPeloQr(qr.token)).statusCode, 200); await chamarPeloQr(qr.token);
    assert.equal((await chamarPeloQr(qrVer.token)).statusCode, 422, 'cardápio sem mesa não chama');
    const avisos = (await app.inject({ method: 'GET', url: `/garcom/avisos?filialId=${filial.id}`, headers: h(gerente) })).json();
    assert.equal(avisos.ativo, true); assert.deepEqual(avisos.chamados.map((c: { mesa: string; motivo: string }) => [c.mesa, c.motivo]), [['9', 'MAQUININHA']]);
    const ped2 = (await app.inject({ method: 'POST', url: `/publico/cardapio/${qr.token}/pedidos`, payload: { itens: [{ produtoId: prato.id, quantidade: 1 }] } })).json();
    assert.equal((await app.inject({ method: 'POST', url: `/garcom/pedidos-qr/${ped2.id}/recusar`, headers: h(gerente), payload: { motivo: 'Cozinha fechada' } })).statusCode, 200);
    await app.inject({ method: 'POST', url: `/cardapio/qr/${qr.id}/desativar`, headers: h(gerente) });
    assert.equal((await app.inject({ method: 'GET', url: `/publico/cardapio/${qr.token}` })).statusCode, 404, 'QR desativado some');
  } finally {
    await app.close();
    for (const empresaId of empresas) {
      for (const del of [
        () => prisma.chamadoMesa.deleteMany({ where: { empresaId } }), () => prisma.pedidoQr.deleteMany({ where: { empresaId } }), () => prisma.cardapioQr.deleteMany({ where: { empresaId } }),
        () => prisma.impressaoCozinha.deleteMany({ where: { empresaId } }), () => prisma.setorProducao.deleteMany({ where: { empresaId } }),
        () => prisma.comanda.deleteMany({ where: { empresaId } }), () => prisma.produto.deleteMany({ where: { empresaId } }),
        () => prisma.categoria.deleteMany({ where: { empresaId } }), () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
