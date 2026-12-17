import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { produtosRoutes } from '../src/modules/produtos/produtos.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Fase 6 (desempenho) — as listas ficaram mais leves SEM mudar o que as telas recebem:
//  F6-01: o produto traz do fornecedor só a identificação (antes vinha o cadastro inteiro,
//         inclusive chave PIX, banco e conta, para qualquer cargo que vê produtos).
//  F6-02: GET /clientes aceita `limite` e `resumo=1` (opcionais). Sem eles, a resposta é a mesma:
//         a base inteira, com os números reais de compra de cada cliente.

test('F6-01/F6-02: listas de produtos e clientes mais leves, mesmos dados para as telas', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(comprasRoutes);
  await app.register(produtosRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F6 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F6 Loja ${sufixo}` } });
  const fornecedor = await prisma.fornecedor.create({
    data: { empresaId: empresa.id, nome: `F6 Fornecedor ${sufixo}`, nomeFantasia: 'F6 Fantasia', chavePix: `pix-${randomUUID()}`, banco: 'Banco F6', agencia: '0001', conta: '12345' },
  });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, fornecedorId: fornecedor.id, nome: `F6 Produto ${sufixo}`, sku: `F6-${sufixo}`, custo: 1, precoVenda: 2, unidade: 'UN', status: 'ATIVO' } });
  const nomes = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa'].map((n) => `${n} F6 ${sufixo}`);
  const clientes = [];
  for (const nome of nomes) clientes.push(await prisma.cliente.create({ data: { empresaId: empresa.id, nome, telefone: '11999990000' } }));
  // venda finalizada da Carla: os números reais (total, frequência, ticket) vêm das vendas
  const carla = clientes[2];
  await prisma.venda.create({ data: { empresaId: empresa.id, filialId: filial.id, clienteId: carla.id, subtotal: 30, total: 30, status: 'FINALIZADA', formaPagamento: 'DINHEIRO' } as any });

  const perms = (lista: Array<[string, string]>) => ({ create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) });
  const caixa = await prisma.usuario.create({
    data: { empresaId: empresa.id, filialId: filial.id, nome: 'caixa', email: `f6-caixa-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)', cargo: 'OPERADOR', permissoes: perms([['produtos', 'visualizar'], ['clientes', 'visualizar']]) },
  });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: caixa.id, empresaId: empresa.id, email: caixa.email })}` };
  const get = (url: string) => app.inject({ method: 'GET', url, headers: H });

  try {
    // ---- F6-01: fornecedor do produto só com identificação, nas 3 rotas de produto
    const lista = await get('/produtos');
    assert.equal(lista.statusCode, 200, lista.body);
    const p = lista.json().produtos.find((x: any) => x.id === produto.id);
    assert.deepEqual(Object.keys(p.fornecedor).sort(), ['codigo', 'id', 'nome', 'nomeFantasia', 'status']);
    assert.equal(p.fornecedor.nome, fornecedor.nome);
    const umProduto = await get(`/produtos/${produto.id}`);
    assert.equal(umProduto.statusCode, 200, umProduto.body);
    assert.equal(umProduto.json().fornecedor.nome, fornecedor.nome);
    for (const r of [lista, umProduto]) {
      for (const sensivel of [fornecedor.chavePix!, 'Banco F6', '12345']) assert.ok(!r.body.includes(sensivel), `não pode vazar ${sensivel}`);
    }
    // totais da tela continuam vindo (agora calculados em paralelo com a lista)
    assert.equal(lista.json().contagens.total, 1);
    assert.equal(lista.json().total, 1);

    // ---- F6-02: sem parâmetros novos = mesma resposta de antes (base inteira + números reais)
    const tudo = await get('/clientes');
    assert.equal(tudo.statusCode, 200, tudo.body);
    assert.deepEqual(tudo.json().map((c: any) => c.nome), [...nomes].sort());
    const c = tudo.json().find((x: any) => x.id === carla.id);
    assert.equal(c.valorTotalComprado, 30);
    assert.equal(c.frequencia, 1);
    assert.equal(c.ticketMedio, 30);
    assert.ok(c.ultimaCompra);
    for (const campo of ['id', 'empresaId', 'nome', 'documento', 'telefone', 'email', 'status', 'origem', 'createdAt', 'updatedAt']) assert.ok(campo in c, campo);

    // limite: corta no banco, em ordem de nome, e mantém os números reais
    const dois = await get('/clientes?limite=2');
    assert.deepEqual(dois.json().map((x: any) => x.nome), [...nomes].sort().slice(0, 2));
    const busca = await get(`/clientes?search=Carla&limite=15`);
    assert.equal(busca.json().length, 1);
    assert.equal(busca.json()[0].valorTotalComprado, 30);

    // resumo: só identificação e contato, sem somar vendas
    const resumo = await get('/clientes?resumo=1');
    assert.equal(resumo.statusCode, 200);
    assert.equal(resumo.json().length, 5);
    assert.deepEqual(Object.keys(resumo.json()[0]).sort(), ['documento', 'email', 'id', 'nome', 'status', 'telefone']);
    assert.equal((await get('/clientes?resumo=1&limite=3')).json().length, 3);

    // parâmetros fora da faixa são recusados (não viram "sem limite" em silêncio)
    assert.equal((await get('/clientes?limite=0')).statusCode, 400);
    assert.equal((await get('/clientes?limite=501')).statusCode, 400);
    assert.equal((await get('/clientes?resumo=sim')).statusCode, 400);
  } finally {
    const where = { empresaId: empresa.id };
    for (const apagar of [
      () => prisma.venda.deleteMany({ where }),
      () => prisma.cliente.deleteMany({ where }),
      () => prisma.estoque.deleteMany({ where }),
      () => prisma.produto.deleteMany({ where }),
      () => prisma.fornecedor.deleteMany({ where }),
      () => prisma.permissao.deleteMany({ where: { usuario: where } }),
      () => prisma.usuario.deleteMany({ where }),
      () => prisma.filial.deleteMany({ where }),
      () => prisma.empresa.deleteMany({ where: { id: empresa.id } }),
    ]) {
      await apagar().catch(() => undefined);
    }
    await app.close();
  }
});
