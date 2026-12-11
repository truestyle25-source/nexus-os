/**
 * Etapa D (alimentação): escolhas do preparo, comanda, cozinha, transferência e fechamento
 * para o caixa (adicionais viram linhas cobradas), além do custo do prato.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comandasRoutes } from '../src/modules/comandas/comandas.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { totaisDaConta, validarEscolhas } from '../src/modules/comandas/comandas.service.js';

test('escolhas do preparo: obrigatória, máximo e preço do adicional', () => {
  const grupos = [
    { grupo: 'Ponto', obrigatorio: true, maximo: 1, opcoes: [{ nome: 'Ao ponto' }, { nome: 'Bem passado' }] },
    { grupo: 'Adicionais', obrigatorio: false, maximo: 2, opcoes: [{ nome: 'Bacon', produtoId: 'p-bacon' }, { nome: 'Ovo', produtoId: 'p-ovo' }, { nome: 'Cheddar', produtoId: 'p-ched' }] },
  ];
  const precos = new Map([['p-bacon', 4], ['p-ovo', 2], ['p-ched', 3]]);
  assert.throws(() => validarEscolhas(grupos, [], precos), /Escolha "Ponto"/);
  assert.throws(() => validarEscolhas(grupos, [{ grupo: 'Ponto', nome: 'Ao ponto' }, { grupo: 'Adicionais', nome: 'Bacon' }, { grupo: 'Adicionais', nome: 'Ovo' }, { grupo: 'Adicionais', nome: 'Cheddar' }], precos), /no máximo 2/);
  assert.throws(() => validarEscolhas(grupos, [{ grupo: 'Ponto', nome: 'Cru' }], precos), /não existe/);
  const r = validarEscolhas(grupos, [{ grupo: 'Ponto', nome: 'Ao ponto' }, { grupo: 'Adicionais', nome: 'Bacon' }], precos);
  assert.deepEqual(r.map((e) => [e.nome, e.preco]), [['Ao ponto', 0], ['Bacon', 4]]);
  assert.deepEqual(totaisDaConta([{ quantidade: 2, precoUnit: 30, canceladoEm: null }, { quantidade: 1, precoUnit: 10, canceladoEm: new Date() }], 10, 2), { subtotal: 60, taxaServico: 6, total: 66, porPessoa: 33, pago: 0, subtotalRestante: 60, taxaRestante: 6, restante: 66, acrescimos: 0, descontoHorario: 0 });
});

test('comanda: lançar, cozinha, transferir, fechar para o caixa e concluir', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(comandasRoutes);
  await app.ready();

  const s = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Lanchonete ${s}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja' } });
  const garcom = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Garçom', email: `garcom-${s}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: garcom.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: garcom.id, empresaId: empresa.id, email: garcom.email, jti: randomUUID(), emitidoEmMs: Date.now() })}` };
  const bacon = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Adicional bacon', unidade: 'UN', custo: 1.5, precoVenda: 4 } });
  const burger = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'X-burger', unidade: 'UN', custo: 9, precoVenda: 25, enviaCozinha: true } });
  const refri = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Refrigerante', unidade: 'UN', custo: 3, precoVenda: 7 } });
  const inj = async (method: string, url: string, payload?: any) => { const r = await app.inject({ method: method as any, url, headers: H, payload }); return { s: r.statusCode, b: r.json() as any }; };
  try {
    const op = await inj('PUT', `/produtos/${burger.id}/opcoes-preparo`, [
      { grupo: 'Ponto', obrigatorio: true, maximo: 1, opcoes: [{ nome: 'Ao ponto' }, { nome: 'Bem passado' }] },
      { grupo: 'Adicionais', obrigatorio: false, maximo: 3, opcoes: [{ nome: 'Bacon', produtoId: bacon.id }] },
    ]);
    assert.equal(op.s, 200, JSON.stringify(op.b));

    const m5 = await inj('POST', '/comandas', { filialId: filial.id, tipo: 'MESA', identificacao: '5', pessoas: 2, taxaServicoPct: 10 });
    assert.equal(m5.s, 201, JSON.stringify(m5.b));
    assert.equal((await inj('POST', '/comandas', { filialId: filial.id, tipo: 'MESA', identificacao: '5' })).s, 409, 'mesa aberta duas vezes');

    assert.equal((await inj('POST', `/comandas/${m5.b.id}/itens`, { produtoId: burger.id })).s, 422, 'ponto da carne é obrigatório');
    const x = await inj('POST', `/comandas/${m5.b.id}/itens`, { produtoId: burger.id, quantidade: 2, escolhas: [{ grupo: 'Ponto', nome: 'Ao ponto' }, { grupo: 'Adicionais', nome: 'Bacon' }], observacao: 'sem cebola' });
    assert.equal(x.s, 201, JSON.stringify(x.b));
    assert.equal(Number(x.b.precoUnit), 29);
    assert.equal(x.b.statusCozinha, 'PENDENTE');
    const r1 = await inj('POST', `/comandas/${m5.b.id}/itens`, { produtoId: refri.id, quantidade: 2 });
    assert.equal(r1.b.statusCozinha, null, 'bebida não vai para a cozinha');

    // Cozinha: vê o lanche com as escolhas e a observação; avança até pronto.
    const fila = await inj('GET', '/cozinha/pedidos');
    assert.equal(fila.b.length, 1);
    assert.deepEqual([fila.b[0].mesa, fila.b[0].escolhas, fila.b[0].observacao], ['Mesa 5', ['Ao ponto', 'Bacon'], 'sem cebola']);
    await inj('POST', `/cozinha/itens/${x.b.id}/avancar`);
    const pronto = await inj('POST', `/cozinha/itens/${x.b.id}/avancar`);
    assert.equal(pronto.b.statusCozinha, 'PRONTO');
    assert.ok(pronto.b.prontoEm);
    const lista = await inj('GET', '/comandas');
    assert.equal(lista.b.find((c: any) => c.id === m5.b.id).prontosParaServir, 1);

    // Troca de mesa: a bebida vai para a mesa 7.
    const m7 = await inj('POST', '/comandas', { filialId: filial.id, identificacao: '7' });
    assert.equal((await inj('POST', `/comandas/${m5.b.id}/transferir`, { paraId: m7.b.id, itemIds: [r1.b.id] })).b.transferidos, 1);

    const conta = await inj('GET', `/comandas/${m5.b.id}`);
    assert.deepEqual(conta.b.totais, { subtotal: 58, taxaServico: 5.8, total: 63.8, porPessoa: 31.9, pago: 0, subtotalRestante: 58, taxaRestante: 5.8, restante: 63.8, acrescimos: 0, descontoHorario: 0 });

    // Fechar: o caixa recebe 2 lanches + 2 bacons como linhas.
    const fechar = await inj('POST', `/comandas/${m5.b.id}/fechar`);
    assert.equal(fechar.s, 200, JSON.stringify(fechar.b));
    assert.deepEqual(fechar.b.itens.sort((a: any, b: any) => a.produtoId.localeCompare(b.produtoId)), [{ produtoId: burger.id, quantidade: 2 }, { produtoId: bacon.id, quantidade: 2 }].sort((a, b) => a.produtoId.localeCompare(b.produtoId)));
    assert.equal((await inj('POST', `/comandas/${m5.b.id}/itens`, { produtoId: refri.id })).s, 409, 'conta fechando não recebe pedido');
    const fim = await inj('POST', `/comandas/${m5.b.id}/concluir`, { vendaId: null, motivo: 'Pago fora do caixa (teste)' });
    assert.equal(fim.b.status, 'PAGA');

    // Custo do prato: só produtos com ficha técnica aparecem (nenhum aqui).
    assert.deepEqual((await inj('GET', '/cardapio/margens')).b, []);
  } finally {
    await prisma.comanda.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.permissao.deleteMany({ where: { usuarioId: garcom.id } });
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
