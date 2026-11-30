import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { kitsRoutes } from '../src/modules/produtos/kits.routes.js';
import { produtosRoutes } from '../src/modules/produtos/produtos.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P16 — Produzir exige só estoque:criar. O custo do acabado é calculado pelo
// servidor e continua oculto para quem não tem custos:visualizar.

test('P16: perfil de produção produz sem custos.editar e continua sem editar custo à mão', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(produtosRoutes);
  await app.register(kitsRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P16 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P16 F1', status: 'ATIVO' } });
  const perms = (lista: Array<[string, string]>) => ({ create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) });
  const producao = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Produção', email: `p16-prod-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perms([['estoque', 'criar'], ['estoque', 'visualizar'], ['produtos', 'visualizar'], ['produtos', 'editar']]) } });
  const semEstoque = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Sem estoque', email: `p16-sem-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perms([['produtos', 'visualizar']]) } });
  const h = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });

  const farinha = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Farinha ${sufixo}`, sku: `P16F-${sufixo}`, custo: 4, precoVenda: 6, unidade: 'KG', status: 'ATIVO' } });
  const ovo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Ovo ${sufixo}`, sku: `P16O-${sufixo}`, custo: 0.5, precoVenda: 1, unidade: 'UN', status: 'ATIVO' } });
  const bolo = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Bolo ${sufixo}`, sku: `P16B-${sufixo}`, custo: 0, precoVenda: 30, unidade: 'UN', status: 'ATIVO', ehKit: true } });
  await prisma.composicaoKit.createMany({ data: [
    { empresaId: empresa.id, kitProdutoId: bolo.id, ingredienteProdutoId: farinha.id, quantidadePorKit: 0.5 },
    { empresaId: empresa.id, kitProdutoId: bolo.id, ingredienteProdutoId: ovo.id, quantidadePorKit: 3 },
  ] });
  await prisma.estoque.createMany({ data: [
    { empresaId: empresa.id, filialId: filial.id, produtoId: farinha.id, quantidade: 10, valorTotal: 40 },
    { empresaId: empresa.id, filialId: filial.id, produtoId: ovo.id, quantidade: 30, valorTotal: 15 },
  ] });
  const produzir = (u: { id: string; email: string }, chave: string) => app.inject({ method: 'POST', url: `/produtos/${bolo.id}/kit/produzir`, headers: h(u), payload: { filialId: filial.id, quantidade: 2, idempotencyKey: `p16-${chave}-${sufixo}` } });

  try {
    // Sem estoque:criar continua recusado
    assert.equal((await produzir(semEstoque, 'sem')).statusCode, 403);

    // Só com estoque:criar: produz
    const r = await produzir(producao, 'ok');
    assert.equal(r.statusCode, 201, r.body);
    const p = r.json().producao;
    assert.equal(r.body.includes('custo'), false, `nenhum custo na resposta sem custos.visualizar: ${r.body}`);
    assert.equal(p.quantidadeProduzida, '2');
    // Repetir a mesma chave devolve a produção, também sem custo
    const rep = await produzir(producao, 'ok');
    assert.equal(rep.json().duplicada, true);
    assert.equal(rep.body.includes('custo'), false, rep.body);

    const est = async (produtoId: string) => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId: filial.id, produtoId } } }))?.quantidade ?? 0);
    assert.equal(await est(farinha.id), 9, '2 bolos × 0,5 kg');
    assert.equal(await est(ovo.id), 24, '2 bolos × 3 ovos');
    assert.equal(await est(bolo.id), 2, 'acabado lançado');
    // Custo calculado: 0,5 × 4 + 3 × 0,5 = 3,50
    assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: bolo.id } })).custo), 3.5);

    // Editar custo à mão continua exigindo custos.editar
    const manual = await app.inject({ method: 'PUT', url: `/produtos/${farinha.id}`, headers: h(producao), payload: { custo: 1 } });
    assert.equal(manual.statusCode, 403, manual.body);
    assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: farinha.id } })).custo), 4);
  } finally {
    await prisma.producaoKit.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.estoque.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.composicaoKit.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.historicoPreco?.deleteMany?.({ where: { produto: { empresaId: empresa.id } } } as any).catch(() => undefined);
    await prisma.produto.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
