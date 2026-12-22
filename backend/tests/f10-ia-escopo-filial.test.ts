import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES, permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';
import { filialDoUsuario, GESTAO_RELATORIOS } from '../src/lib/escopo-filial.js';
import { carregarCatalogo } from '../src/modules/nexus-ai/catalogo.js';
import { executarFerramenta, FerramentaNegada, todasFerramentas } from '../src/modules/nexus-ai/ferramentas/registro.js';
import { contexto } from '../src/modules/nexus-ai/motor.js';
import { nexusAiRoutes } from '../src/modules/nexus-ai/gateway.routes.js';
import { iaRoutes } from '../src/modules/ia/ia.routes.js';

// Pós Fase 10 (ponto alto da Fase 4, "Pontos para o dono" 3): a IA NEXUS respondia com dados da
// empresa inteira para o gerente de filial. Agora quem está preso a uma filial só recebe dados da
// filial dele: as ferramentas filtram, pedir outra filial é recusado e o que só existe para a
// empresa inteira (financeiro, alertas da IA, investigações e propostas dos outros) fica de fora.

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);

test('IA NEXUS: gerente de filial só recebe dados da filial dele', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test', timeout: 120_000 }, async (t) => {
  carregarCatalogo();
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(nexusAiRoutes);
  await app.register(iaRoutes);
  await app.ready();

  const empresa = await prisma.empresa.create({ data: { nome: `F10 IA ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const N = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Norte', status: 'ATIVO' } });
  const S = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Sul', status: 'ATIVO' } });
  const usuario = async (nome: string, filialId: string | null, cargo: string, perms: { modulo: string; acao: string }[]) => {
    const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId, cargo, nome, email: `f10ia-${nome}-${SUF}@teste.local`, senhaHash: 'x' } });
    await prisma.permissao.createMany({ data: perms.map((p) => ({ usuarioId: u.id, modulo: p.modulo, acao: p.acao, permitido: true })) });
    return u;
  };
  const todas = MODULOS.flatMap((m) => ACOES.map((a) => ({ modulo: m, acao: a })));
  const gestor = await usuario('gestor', null, 'GESTOR', todas);
  const gerente = await usuario('gerente', N.id, 'GERENTE', permissoesDoCargo('GERENTE'));
  // Usuário da filial Norte com financeiro, mas sem administrar relatórios/vendas/PDV: também preso à filial.
  const financeiroN = await usuario('finN', N.id, 'OPERADOR', [{ modulo: 'ia', acao: 'visualizar' }, { modulo: 'financeiro', acao: 'visualizar' }, { modulo: 'vendas', acao: 'visualizar' }]);

  const prod = await prisma.produto.create({ data: { empresaId: empresa.id, nome: 'Café F10', sku: `CAF${SUF}`, unidade: 'UN', custo: 5, precoVenda: 10, status: 'ATIVO', estoqueMinimo: 1, controlaEstoque: true } as any });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: N.id, produtoId: prod.id, quantidade: 5 } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: S.id, produtoId: prod.id, quantidade: 50 } });
  const venda = (filialId: string, total: number) => prisma.venda.create({ data: { empresaId: empresa.id, filialId, formaPagamento: 'PIX', status: 'FINALIZADA', subtotal: total, desconto: 0, total, itens: { create: [{ produtoId: prod.id, quantidade: total / 10, preco: 10, custoUnitario: 5, desconto: 0, total }] } } as any });
  await venda(N.id, 100); await venda(S.id, 1000);
  const forn = await prisma.fornecedor.create({ data: { empresaId: empresa.id, nome: 'Torrefação F10' } as any });
  await prisma.compra.create({ data: { empresaId: empresa.id, filialId: N.id, fornecedorId: forn.id, status: 'ENVIADA', valorTotal: 10, dataCompra: new Date() } as any });
  await prisma.compra.create({ data: { empresaId: empresa.id, filialId: S.id, fornecedorId: forn.id, status: 'ENVIADA', valorTotal: 500, dataCompra: new Date() } as any });
  await prisma.financeiro.create({ data: { empresaId: empresa.id, tipo: 'DESPESA', categoria: 'aluguel', descricao: 'aluguel', valor: 999, status: 'PENDENTE', vencimento: new Date() } as any });
  const insight = await prisma.aIInsight.create({ data: { empresaId: empresa.id, modulo: 'vendas', tipo: 'ANOMALIA', titulo: 'Queda de vendas na empresa', descricao: 'x', severidade: 'MEDIA' } as any }).catch((e) => { throw new Error(`fixture de insight: ${e.message}`); });

  const ctxDe = async (u: { id: string }) => contexto(empresa.id, u.id, { filialLimite: await filialDoUsuario(u.id, empresa.id, GESTAO_RELATORIOS) });
  const rodar = async (c: Awaited<ReturnType<typeof ctxDe>>, nome: string, args: Record<string, unknown> = {}) => (await executarFerramenta(c, nome, [nome], args)).resultado as any;
  const H = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });

  try {
    const cG = await ctxDe(gerente); const cT = await ctxDe(gestor); const cF = await ctxDe(financeiroN);
    assert.equal(cG.filialLimite, N.id); assert.equal(cT.filialLimite, null); assert.equal(cF.filialLimite, N.id);

    await t.test('vendas, estoque e compras vêm só da filial do gerente', async () => {
      assert.equal((await rodar(cT, 'resumo_vendas', { dias: 30 })).atual.faturamento, 1100);
      assert.equal((await rodar(cG, 'resumo_vendas', { dias: 30 })).atual.faturamento, 100);
      assert.equal((await rodar(cG, 'visao_geral_empresa', { dias: 30 })).faturamento, 100);
      assert.deepEqual((await rodar(cG, 'listar_filiais')).filiais.map((f: any) => f.id), [N.id]);
      assert.equal((await rodar(cG, 'saldo_estoque', { produtoId: prod.id })).saldoTotal, 5);
      const busca = (await rodar(cG, 'buscar_produtos', { termo: 'Café F10' })).produtos[0];
      assert.deepEqual([busca.saldoTotal, busca.saldoNaFilial], [5, 5], 'nem o saldo total soma a filial Sul');
      assert.equal((await rodar(cT, 'saldo_estoque', { produtoId: prod.id })).saldoTotal, 55);
      assert.equal((await rodar(cG, 'resumo_compras', { dias: 30 })).totalComprado, 10);
      assert.equal((await rodar(cG, 'compras_pendentes')).itens.length, 1);
      const vend = await rodar(cG, 'vendas_por_produto', { dias: 30 });
      assert.ok(!JSON.stringify(vend).includes('1000'), 'faturamento da filial Sul não aparece');
    });

    await t.test('pedir outra filial é recusado; o que é da empresa inteira também', async () => {
      await assert.rejects(rodar(cG, 'resumo_vendas', { dias: 30, filialId: S.id }), FerramentaNegada);
      await assert.rejects(rodar(cG, 'saldo_estoque', { produtoId: prod.id, filialId: S.id }), FerramentaNegada);
      await assert.rejects(rodar(cF, 'resumo_financeiro'), /empresa inteira/);
      await assert.rejects(rodar(cF, 'contas_vencidas'), /empresa inteira/);
      // o gestor (todas as filiais) continua com tudo
      assert.ok((await rodar(cT, 'resumo_financeiro')));
    });

    await t.test('toda ferramenta declara como trata a filial (sem declaração = recusada)', async () => {
      const semEscopo = todasFerramentas().filter((f) => !f.escopoFilial).map((f) => f.nome).sort();
      // Estas só sabem responder pela empresa inteira: recusadas para quem vê só uma filial.
      assert.deepEqual(semEscopo, ['contas_vencidas', 'despesas_por_categoria', 'ferias_do_periodo', 'fluxo_caixa_projetado', 'previsao_caixa', 'propor_ajuste_estoque_minimo', 'resultado_periodo', 'resumo_financeiro']);
    });

    await t.test('alertas, investigações e propostas dos outros não aparecem para o gerente', async () => {
      const iG = await app.inject({ method: 'GET', url: '/api/v1/nexus-ai/insights', headers: H(gerente) });
      assert.equal(iG.statusCode, 200, iG.body);
      assert.equal(iG.json().insights.length, 0);
      const iT = await app.inject({ method: 'GET', url: '/api/v1/nexus-ai/insights', headers: H(gestor) });
      assert.ok(iT.json().insights.some((i: any) => i.id === insight.id));
      const ex = await prisma.aIExecucao.create({ data: { empresaId: empresa.id, usuarioId: gestor.id, agente: 'comercial', origem: 'PERGUNTA', entrada: 'faturamento das duas lojas', status: 'CONCLUIDA', etapas: [] } as any });
      assert.equal((await app.inject({ method: 'GET', url: `/api/v1/nexus-ai/execucoes/${ex.id}`, headers: H(gerente) })).statusCode, 404);
      assert.equal((await app.inject({ method: 'GET', url: `/api/v1/nexus-ai/execucoes/${ex.id}`, headers: H(gestor) })).statusCode, 200);
      const inv = await rodar(cG, 'investigacoes_anteriores');
      assert.equal(inv.total, 0, 'investigações anteriores de outros usuários ficam de fora');
      const ap = await prisma.aIAprovacao.create({ data: { empresaId: empresa.id, acao: 'criar_compra_rascunho', titulo: 'Compra Sul', proposta: { filialId: S.id }, status: 'PENDENTE', solicitadoPor: gestor.id, idempotencyKey: `f10-${SUF}`, expiraEm: new Date(Date.now() + 86400_000) } as any });
      const lista = await app.inject({ method: 'GET', url: '/api/v1/nexus-ai/aprovacoes', headers: H(gerente) });
      assert.ok(!lista.json().aprovacoes.some((a: any) => a.id === ap.id));
      assert.equal((await app.inject({ method: 'POST', url: `/api/v1/nexus-ai/aprovacoes/${ap.id}/rejeitar`, headers: H(gerente), payload: {} })).statusCode, 404);
    });

    await t.test('Central de Inteligência (IA antiga): faturamento e estoque só da filial', async () => {
      const r = await app.inject({ method: 'GET', url: '/ia/intelligence-center', headers: H(gerente) });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.json().oQueAconteceu.faturamentoHoje, 100);
      assert.equal(r.json().oQueAconteceu.receitasHoje, 0);
      assert.ok(!r.body.includes('Sul'), 'nenhuma linha da filial Sul');
      const rt = await app.inject({ method: 'GET', url: '/ia/intelligence-center', headers: H(gestor) });
      assert.equal(rt.json().oQueAconteceu.faturamentoHoje, 1100);
    });
  } finally {
    const e = empresa.id;
    await prisma.aIAprovacao.deleteMany({ where: { empresaId: e } });
    await prisma.aIExecucao.deleteMany({ where: { empresaId: e } });
    await prisma.aIInsight.deleteMany({ where: { empresaId: e } });
    await prisma.compra.deleteMany({ where: { empresaId: e } });
    await prisma.vendaItem.deleteMany({ where: { venda: { empresaId: e } } });
    await prisma.venda.deleteMany({ where: { empresaId: e } });
    await prisma.estoque.deleteMany({ where: { empresaId: e } });
    await prisma.financeiro.deleteMany({ where: { empresaId: e } });
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: e } } });
    await prisma.usuario.deleteMany({ where: { empresaId: e } });
    await prisma.fornecedor.deleteMany({ where: { empresaId: e } });
    await prisma.produto.deleteMany({ where: { empresaId: e } });
    await prisma.filial.deleteMany({ where: { empresaId: e } });
    await prisma.empresa.delete({ where: { id: e } }).catch(() => undefined);
    await app.close();
  }
});
