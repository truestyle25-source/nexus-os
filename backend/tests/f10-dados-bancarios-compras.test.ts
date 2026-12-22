import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { importacaoRoutes } from '../src/modules/importacao/importacao.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Pós Fase 10 (ponto alto da Fase 6, item H): as rotas de Compras devolviam o cadastro inteiro do
// fornecedor, com PIX, banco, agência, conta e titular, para quem tinha só compras.visualizar.
// A regra da ficha do fornecedor é: dados bancários só com fornecedores.administrar.
// A busca rápida do topo também devolvia o fornecedor inteiro (e o funcionário inteiro) para
// qualquer um com pesquisa.visualizar.

const BANCARIO = { chavePix: 'pix-segredo-7731@banco.test', banco: 'Banco Segredo 7731', codigoBanco: 'B773Z', agencia: 'AG7731Z', conta: 'CT9977311Z', contaDigito: 'DGZ', titular: 'Titular Segredo 7731', titularDocumento: '77311122233' };
const VALORES = Object.values(BANCARIO);

test('Compras e busca do topo não devolvem dados bancários do fornecedor sem fornecedores.administrar', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(comprasRoutes);
  await app.register(importacaoRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `F10 Banco ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `F10 Loja ${sufixo}` } });
  const fornecedor = await prisma.fornecedor.create({ data: { empresaId: empresa.id, nome: `F10 Fornecedor Banco ${sufixo}`, email: `forn-${sufixo}@teste.local`, ...BANCARIO } });
  const funcionario = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: `F10 Fornecedor Banco Func ${sufixo}`, matricula: `F10-${sufixo}`, salario: 7731, dataAdmissao: new Date(), status: 'ATIVO', origem: 'MANUAL' } });
  await prisma.compra.create({ data: { empresaId: empresa.id, filialId: filial.id, fornecedorId: fornecedor.id, valorTotal: 10, status: 'RASCUNHO' } as any });
  const perms = (lista: Array<[string, string]>) => ({ create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) });
  const criar = (nome: string, lista: Array<[string, string]>) => prisma.usuario.create({
    data: { empresaId: empresa.id, nome, email: `f10b-${nome}-${sufixo}@teste.local`, senhaHash: 'não usado (JWT de teste)', permissoes: perms(lista) },
  });
  const comprador = await criar('comprador', [['compras', 'visualizar'], ['fornecedores', 'visualizar'], ['fornecedores', 'editar'], ['pesquisa', 'visualizar']]);
  const dono = await criar('dono', [['compras', 'visualizar'], ['fornecedores', 'visualizar'], ['fornecedores', 'administrar'], ['pesquisa', 'visualizar'], ['rh', 'visualizar']]);
  const req = (u: { id: string; email: string }, method: 'GET' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` }, ...(payload ? { payload: payload as any } : {}) });
  const semBancario = (url: string, corpo: string) => {
    for (const v of VALORES) assert.ok(!corpo.includes(v), `${url} não pode devolver "${v}"`);
  };

  try {
    for (const url of ['/compras', `/fornecedores`, `/fornecedores/${fornecedor.id}`, `/pesquisa-global?q=${encodeURIComponent('F10 Fornecedor Banco')}`]) {
      const r = await req(comprador, 'GET', url);
      assert.equal(r.statusCode, 200, `${url}: ${r.body}`);
      semBancario(url, r.body);
    }
    const lista = await req(comprador, 'GET', '/compras');
    const compraId = lista.json().compras[0].id as string;
    assert.equal(lista.json().compras[0].fornecedor.nome, fornecedor.nome, 'a lista continua mostrando o nome do fornecedor');
    const det = await req(comprador, 'GET', `/compras/${compraId}`);
    assert.equal(det.statusCode, 200, det.body);
    semBancario('/compras/:id', det.body);
    assert.equal(det.json().fornecedor.email, fornecedor.email, 'o detalhe continua com o contato do fornecedor');

    // editar pela rota antiga também não devolve os dados bancários
    const ed = await req(comprador, 'PUT', `/fornecedores/${fornecedor.id}`, { contato: 'Fulano' });
    assert.equal(ed.statusCode, 200, ed.body);
    semBancario('PUT /fornecedores/:id', ed.body);

    // busca do topo: só id e nome; funcionário só para quem tem RH
    const busca = (await req(comprador, 'GET', `/pesquisa-global?q=${encodeURIComponent('F10 Fornecedor Banco')}`)).json();
    assert.deepEqual(Object.keys(busca.fornecedores[0]).sort(), ['id', 'nome']);
    assert.equal(busca.funcionarios.length, 0, 'sem permissão de RH, a busca não lista funcionários');
    const buscaDono = await req(dono, 'GET', `/pesquisa-global?q=${encodeURIComponent('F10 Fornecedor Banco')}`);
    assert.equal(buscaDono.json().funcionarios[0].id, funcionario.id);
    assert.ok(!buscaDono.body.includes('7731'), 'a busca não devolve salário nem dados bancários');

    // quem administra fornecedores continua vendo os dados bancários
    const fichaDono = await req(dono, 'GET', `/fornecedores/${fornecedor.id}`);
    assert.equal(fichaDono.json().chavePix, BANCARIO.chavePix);
    assert.equal(fichaDono.json().conta, BANCARIO.conta);
  } finally {
    await prisma.compra.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } });
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.funcionario.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.fornecedor.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
