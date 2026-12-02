/**
 * Fase 4, plano 6 — regras SE/ENTÃO rodando sozinhas e notificação por permissão e filial.
 *  - ação desconhecida na regra recebe 400 (antes era salva e nunca fazia nada);
 *  - o ciclo agendado roda as regras ativas sem ninguém clicar em "executar";
 *  - duas instâncias no mesmo instante: só uma roda o ciclo;
 *  - a notificação vai só para quem vê o módulo e é da filial do fato; outra empresa não recebe;
 *  - rodar de novo não duplica alerta nem notificação.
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
import { iaRoutes } from '../src/modules/ia/ia.routes.js';
import { cicloAutomacoes } from '../src/modules/ia/automacoes-agendador.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('6: automações agendadas notificam por permissão e filial', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(iaRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const perm = (mods: string[], acoes: string[] = ['visualizar']) => mods.flatMap((modulo) => acoes.map((acao) => ({ modulo, acao, permitido: true })));
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `6 ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const f1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const f2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F2` } });
    const usuario = (rotulo: string, permissoes: Array<{ modulo: string; acao: string; permitido: boolean }>, filialId?: string) =>
      prisma.usuario.create({ data: { empresaId: empresa.id, filialId, nome: `${rotulo} ${nome}`, email: `6-${rotulo}-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: permissoes } } });
    const gerente = await usuario('gerente', MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))));
    // N4: quem repõe (estoque: criar) recebe mesmo SEM "notificações"; o operador de caixa,
    // que só VÊ o estoque (e tem "notificações"), não recebe mais.
    const estoqueF1 = await usuario('estoque-f1', perm(['estoque'], ['visualizar', 'criar']), f1.id);
    const estoqueF2 = await usuario('estoque-f2', perm(['estoque'], ['visualizar', 'criar']), f2.id);
    const semEstoque = await usuario('financeiro', perm(['financeiro', 'notificacoes']));
    const operador = await usuario('operador', perm(['estoque', 'notificacoes', 'pdv']), f1.id);
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Arroz ${nome} ${suf}`, sku: `6-${nome}-${suf}`, custo: 1, precoVenda: 5, unidade: 'UN', status: 'ATIVO' } });
    // Só a F1 está abaixo do parâmetro da regra (<= 3).
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f1.id, produtoId: produto.id, quantidade: 2, valorTotal: 2 } });
    await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f2.id, produtoId: produto.id, quantidade: 50, valorTotal: 50 } });
    return { empresa, f1, f2, gerente, estoqueF1, estoqueF2, semEstoque, operador, produto };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const regra = (acao: string) => ({ nome: 'Estoque crítico', condicao: JSON.stringify({ se: 'estoque_min', param: 3, severidade: 'ALTA' }), acao });

  try {
    // 1) Ação desconhecida: 400 com a lista das válidas.
    const ruim = await app.inject({ method: 'POST', url: '/automacao/regras', headers: h(X.gerente), payload: regra('["notificar"]') });
    assert.equal(ruim.statusCode, 400, ruim.body);
    assert.match(ruim.body, /notificar_gestor/);
    const boa = await app.inject({ method: 'POST', url: '/automacao/regras', headers: h(X.gerente), payload: regra('["notificar_gestor"]') });
    assert.equal(boa.statusCode, 200, boa.body);
    // A empresa Y tem estoque baixo mas nenhuma regra: nada acontece com ela.

    // 2) Duas instâncias no mesmo tique: só uma roda o ciclo. Ninguém clicou em "executar".
    await prisma.tarefaAgendada.deleteMany({ where: { nome: 'automacoes-regras' } });
    const agora = new Date();
    const [a, b] = await Promise.all([cicloAutomacoes(agora), cicloAutomacoes(agora)]);
    assert.equal([a, b].filter((r) => r.executou).length, 1, 'só uma instância roda o ciclo');

    const alertas = await prisma.alerta.findMany({ where: { empresaId: X.empresa.id, entidadeId: X.produto.id } });
    assert.equal(alertas.length, 1);
    assert.equal(alertas[0].tipo, 'ESTOQUE_BAIXO');

    // 3) Destinatários: gerente (todas as filiais) e o usuário de estoque da F1. Não a F2, não quem não vê estoque.
    const notifs = await prisma.notificacao.findMany({ where: { empresaId: X.empresa.id } });
    assert.deepEqual(new Set(notifs.map((n) => n.usuarioId)), new Set([X.gerente.id, X.estoqueF1.id]));
    assert.equal(notifs.every((n) => n.usuarioId !== null), true, 'nenhuma notificação "para todos"');
    const sininho = async (u: typeof X.gerente) => (await app.inject({ method: 'GET', url: '/notificacoes', headers: h(u) })).json() as any[];
    assert.equal((await sininho(X.estoqueF1)).length, 1);
    assert.equal((await sininho(X.estoqueF2)).length, 0, 'outra filial não vê');
    assert.equal((await sininho(X.semEstoque)).length, 0, 'sem permissão de estoque não vê');
    assert.equal((await sininho(X.operador)).length, 0, 'N4: operador que só vê o estoque não recebe o alerta');
    assert.equal(await prisma.notificacao.count({ where: { empresaId: Y.empresa.id } }), 0, 'outra empresa não recebe');
    assert.equal(await prisma.alerta.count({ where: { empresaId: Y.empresa.id } }), 0);

    // 4) Antes do intervalo, nenhum novo ciclo; depois dele, roda de novo sem duplicar nada.
    assert.equal((await cicloAutomacoes(new Date(agora.getTime() + 60_000))).executou, false);
    const depois = await cicloAutomacoes(new Date(agora.getTime() + 16 * 60_000));
    assert.equal(depois.executou, true);
    assert.equal(await prisma.alerta.count({ where: { empresaId: X.empresa.id, entidadeId: X.produto.id } }), 1);
    assert.equal(await prisma.notificacao.count({ where: { empresaId: X.empresa.id } }), 2);

    // 5) Estoque baixo na F2 depois de uma baixa: o próximo ciclo cria o alerta... mas a dedup é por
    // produto (um alerta ABERTO por produto), então resolvemos o da F1 e baixamos a F2.
    await prisma.alerta.updateMany({ where: { empresaId: X.empresa.id }, data: { status: 'RESOLVIDO' } });
    await prisma.estoque.updateMany({ where: { empresaId: X.empresa.id, filialId: X.f1.id }, data: { quantidade: 40 } });
    await prisma.estoque.updateMany({ where: { empresaId: X.empresa.id, filialId: X.f2.id }, data: { quantidade: 1 } });
    assert.equal((await cicloAutomacoes(new Date(agora.getTime() + 32 * 60_000))).executou, true);
    assert.equal((await sininho(X.estoqueF2)).length, 1, 'agora a F2 recebe');
    assert.equal((await sininho(X.estoqueF1)).length, 1, 'a F1 não recebe o da F2');
  } finally {
    await app.close();
    await prisma.tarefaAgendada.deleteMany({ where: { nome: 'automacoes-regras' } }).catch(() => undefined);
    for (const empresaId of empresas) {
      await prisma.notificacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.alerta.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.regraAutomacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoque.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.produto.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id: empresaId } }).catch(() => undefined);
    }
  }
});
