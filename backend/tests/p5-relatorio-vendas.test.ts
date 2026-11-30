import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { importacaoRoutes } from '../src/modules/importacao/importacao.routes.js';
import { relatoriosRoutes } from '../src/modules/relatorios/relatorios.routes.js';
import { montarGrafico } from '../src/modules/relatorios/iaRelatorios.service.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { instanteDoDiaLocal } from '../src/lib/periodo-relatorio.js';

// P5 — Relatório de vendas: data sem hora = dia operacional inteiro (inclusive
// 23:30 de São Paulo, que já é o dia seguinte em UTC), só vendas FINALIZADAS no
// faturamento (canceladas à parte), totais do período inteiro (não a fatia de
// 500) e centavos exatos. Vale para a API, o export da tela e os gráficos da IA.

test('P5: conversão de dia local para instante', () => {
  assert.equal(instanteDoDiaLocal('2031-05-10', 'America/Sao_Paulo').toISOString(), '2031-05-10T03:00:00.000Z');
  assert.equal(instanteDoDiaLocal('2031-05-10', 'America/Sao_Paulo', true).toISOString(), '2031-05-11T02:59:59.999Z');
  assert.equal(instanteDoDiaLocal('2031-05-10', 'Fuso/Invalido').toISOString(), '2031-05-10T03:00:00.000Z');
});

test('P5: relatório de vendas por dia operacional, só finalizadas, período inteiro', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(importacaoRoutes);
  await app.register(relatoriosRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P5 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `P5 outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P5 F1' } });
  const filialOutra = await prisma.filial.create({ data: { empresaId: outra.id, nome: 'P5 F2' } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'P5', email: `p5-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: [{ modulo: 'relatorios', acao: 'visualizar', permitido: true }] } } });
  const semPerm = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'P5 sem', email: `p5s-${sufixo}@teste.local`, senhaHash: 'x' } });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };
  const HSem = { authorization: `Bearer ${app.jwt.sign({ id: semPerm.id, empresaId: empresa.id, email: semPerm.email })}` };
  const prodA = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `P5 A ${sufixo}`, precoVenda: 1, custo: 0 } });
  const prodB = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `P5 B ${sufixo}`, precoVenda: 1, custo: 0 } });

  const dia = (s: string) => new Date(`${s}T00:00:00Z`);
  const venda = (d: { total: number; status: string; createdAt: string; dataOperacional: string | null; forma?: string; produtoId?: string; empresaId?: string; filialId?: string }) =>
    prisma.venda.create({
      data: {
        empresaId: d.empresaId ?? empresa.id,
        filialId: d.filialId ?? filial.id,
        subtotal: d.total, desconto: 0, total: d.total,
        formaPagamento: (d.forma ?? 'PIX') as any,
        status: d.status as any,
        createdAt: new Date(d.createdAt),
        dataOperacional: d.dataOperacional ? dia(d.dataOperacional) : null,
        ...(d.produtoId ? { itens: { create: [{ produtoId: d.produtoId, quantidade: 1, preco: d.total, custoUnitario: 0, desconto: 0, total: d.total }] } } : {}),
      },
    });

  try {
    // Dia 10/05 (São Paulo)
    await venda({ total: 100.10, status: 'FINALIZADA', createdAt: '2031-05-10T12:00:00-03:00', dataOperacional: '2031-05-10', forma: 'PIX', produtoId: prodA.id });
    await venda({ total: 200.20, status: 'FINALIZADA', createdAt: '2031-05-10T23:30:00-03:00', dataOperacional: '2031-05-10', forma: 'CARTAO_CREDITO', produtoId: prodB.id }); // 02:30 UTC do dia 11
    await venda({ total: 999, status: 'CANCELADA', createdAt: '2031-05-10T15:00:00-03:00', dataOperacional: '2031-05-10', forma: 'PIX', produtoId: prodA.id });
    await venda({ total: 50, status: 'ESTORNADA', createdAt: '2031-05-10T16:00:00-03:00', dataOperacional: '2031-05-10', forma: 'PIX' });
    await venda({ total: 7, status: 'ABERTA', createdAt: '2031-05-10T17:00:00-03:00', dataOperacional: '2031-05-10' });
    // Dia 11/05: vendas antigas sem dia operacional, às 22:00 (01:00 UTC do dia 12)
    await venda({ total: 0.10, status: 'FINALIZADA', createdAt: '2031-05-11T22:00:00-03:00', dataOperacional: null });
    await venda({ total: 0.20, status: 'FINALIZADA', createdAt: '2031-05-11T22:00:00-03:00', dataOperacional: null });
    // Dia 12/05
    await venda({ total: 10, status: 'FINALIZADA', createdAt: '2031-05-12T10:00:00-03:00', dataOperacional: '2031-05-12' });
    // Dia 13/05: 510 vendas (mais que o teto de 500 da lista)
    await prisma.venda.createMany({
      data: Array.from({ length: 510 }, (_, i) => ({
        empresaId: empresa.id, filialId: filial.id, subtotal: 1, desconto: 0, total: 1,
        formaPagamento: 'DINHEIRO' as any, status: 'FINALIZADA' as any,
        createdAt: new Date(`2031-05-13T10:00:00-03:00`), dataOperacional: dia('2031-05-13'),
        idempotencyKey: `p5-${sufixo}-${i}`,
      })),
    });
    // Outra empresa, mesmo dia: não pode aparecer
    await venda({ total: 5000, status: 'FINALIZADA', createdAt: '2031-05-10T12:00:00-03:00', dataOperacional: '2031-05-10', empresaId: outra.id, filialId: filialOutra.id });

    const get = async (q: string, h = H) => app.inject({ method: 'GET', url: `/relatorios/vendas${q}`, headers: h });

    // 10/05 a 10/05: inclui a venda das 23:30; canceladas e estornadas à parte; ABERTA fora do faturamento
    let r = await get('?dataInicio=2031-05-10&dataFim=2031-05-10');
    assert.equal(r.statusCode, 200, r.body);
    let d = r.json();
    assert.equal(d.faturamento, 300.30);
    assert.equal(d.quantidadeFinalizadas, 2);
    assert.equal(d.ticketMedio, 150.15);
    assert.deepEqual(d.canceladas, { quantidade: 2, valor: 1049 });
    assert.equal(d.totalNoPeriodo, 5, 'a lista mostra todas as vendas do dia, com o status');
    assert.ok(d.vendas.every((v: any) => v.empresaId === empresa.id), 'isolamento por empresa');

    // 11/05: vendas sem dia operacional caem no dia local; centavos exatos
    d = (await get('?dataInicio=2031-05-11&dataFim=2031-05-11')).json();
    assert.equal(d.faturamento, 0.30);
    assert.equal(d.quantidadeFinalizadas, 2);

    // Só dataInicio funciona (antes era ignorado)
    d = (await get('?dataInicio=2031-05-12')).json();
    assert.equal(d.faturamento, 520);
    assert.equal(d.quantidadeFinalizadas, 511);

    // Mais de 500 vendas: a lista corta, o faturamento não
    d = (await get('?dataInicio=2031-05-13&dataFim=2031-05-13')).json();
    assert.equal(d.total, 500);
    assert.equal(d.totalNoPeriodo, 510);
    assert.equal(d.truncado, true);
    assert.equal(d.faturamento, 510);

    // Período inteiro
    d = (await get('?dataInicio=2031-05-10&dataFim=2031-05-13')).json();
    assert.equal(d.faturamento, 820.60);
    assert.equal(d.quantidadeFinalizadas, 515);

    // Data com hora é usada como veio: só a venda das 12:00
    d = (await get('?dataInicio=2031-05-10T14:00:00Z&dataFim=2031-05-10T16:00:00Z')).json();
    assert.equal(d.faturamento, 100.10);

    // Data inválida → 400; sem permissão → 403
    assert.equal((await get('?dataInicio=2031-02-31')).statusCode, 400);
    assert.equal((await get('?dataFim=abc')).statusCode, 400);
    assert.equal((await get('?dataInicio=2031-05-10&dataFim=2031-05-10', HSem)).statusCode, 403);

    // Export da tela (CSV): mesmos números
    const ex = await app.inject({ method: 'POST', url: '/relatorios/export', headers: H, payload: { formato: 'csv', fonte: 'vendas', de: '2031-05-10', ate: '2031-05-10' } });
    assert.equal(ex.statusCode, 200, ex.body);
    const csv = Buffer.from(ex.json().base64, 'base64').toString('utf8');
    assert.match(csv, /Faturamento,R\$ 300\.30,2 vendas finalizadas/);
    assert.match(csv, /2 canceladas\/estornadas fora \(R\$ 1049\.00\)/);
    const exRuim = await app.inject({ method: 'POST', url: '/relatorios/export', headers: H, payload: { formato: 'csv', fonte: 'vendas', de: '10/05/2031' } });
    assert.equal(exRuim.statusCode, 400);

    // Gráficos da IA: só finalizadas, período inteiro
    const args = { empresaId: empresa.id, de: '2031-05-10', ate: '2031-05-10' };
    const forma = await montarGrafico({ fonte: 'vendas', agrupamento: 'porForma', tipoGrafico: 'doughnut', metricas: [] }, args);
    assert.deepEqual(Object.fromEntries(forma.labels.map((l, i) => [l, forma.values[i]])), { CARTAO_CREDITO: 200.20, PIX: 100.10 });
    const prod = await montarGrafico({ fonte: 'vendas', agrupamento: 'porProduto', tipoGrafico: 'bar', metricas: [] }, args);
    assert.deepEqual(prod.values, [200.20, 100.10]);
    const porDia = await montarGrafico({ fonte: 'vendas', agrupamento: 'porDia', tipoGrafico: 'line', metricas: [] }, { empresaId: empresa.id, de: '2031-05-10', ate: '2031-05-13' });
    assert.deepEqual(porDia.labels, ['10/05', '11/05', '12/05', '13/05']);
    assert.deepEqual(porDia.values, [300.30, 0.30, 10, 510]);
  } finally {
    for (const id of [empresa.id, outra.id]) {
      await prisma.vendaItem.deleteMany({ where: { venda: { empresaId: id } } }).catch(() => undefined);
      await prisma.venda.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.produto.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});

test('P5 + P3: relatórios respeitam a filial do usuário limitado', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(importacaoRoutes);
  await app.register(relatoriosRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P5F ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const f1 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P5F F1' } });
  const f2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'P5F F2' } });
  const ver = [{ modulo: 'relatorios', acao: 'visualizar', permitido: true }];
  const sup = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: f1.id, nome: 'Sup F1', email: `p5f-sup-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: ver } } });
  const ger = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `p5f-ger-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: ver } } });
  const adm = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: f1.id, nome: 'Adm F1', email: `p5f-adm-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: [...ver, { modulo: 'vendas', acao: 'administrar', permitido: true }] } } });
  const h = (u: { id: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` });
  const venda = (filialId: string, total: number) => prisma.venda.create({ data: { empresaId: empresa.id, filialId, subtotal: total, desconto: 0, total, status: 'FINALIZADA', createdAt: new Date('2031-06-10T12:00:00-03:00'), dataOperacional: new Date('2031-06-10T00:00:00Z') } });
  const q = '?dataInicio=2031-06-10&dataFim=2031-06-10';

  try {
    await venda(f1.id, 100);
    await venda(f2.id, 900);
    await prisma.financeiro.create({ data: { empresaId: empresa.id, filialId: f2.id, tipo: 'RECEITA', categoria: 'vendas', valor: 900, status: 'PAGO', descricao: 'P5F', origem: 'MANUAL', createdAt: new Date('2031-06-10T12:00:00-03:00') } as any });

    // Supervisor limitado: só a F1; pedir a F2 → 403
    let d = (await app.inject({ method: 'GET', url: `/relatorios/vendas${q}`, headers: h(sup) })).json();
    assert.equal(d.faturamento, 100);
    assert.ok(d.vendas.every((v: any) => v.filialId === f1.id));
    assert.equal((await app.inject({ method: 'GET', url: `/relatorios/vendas${q}&filialId=${f2.id}`, headers: h(sup) })).statusCode, 403);

    // Sem filial definida ou com "administrar": empresa inteira, e pode escolher a filial
    assert.equal((await app.inject({ method: 'GET', url: `/relatorios/vendas${q}`, headers: h(ger) })).json().faturamento, 1000);
    assert.equal((await app.inject({ method: 'GET', url: `/relatorios/vendas${q}`, headers: h(adm) })).json().faturamento, 1000);
    assert.equal((await app.inject({ method: 'GET', url: `/relatorios/vendas${q}&filialId=${f2.id}`, headers: h(ger) })).json().faturamento, 900);

    // Export da tela
    const csv = async (u: any, fonte: string) => Buffer.from((await app.inject({ method: 'POST', url: '/relatorios/export', headers: h(u), payload: { formato: 'csv', fonte, de: '2031-06-10', ate: '2031-06-10' } })).json().base64, 'base64').toString('utf8');
    assert.match(await csv(sup, 'vendas'), /Faturamento,R\$ 100\.00/);
    assert.match(await csv(ger, 'vendas'), /Faturamento,R\$ 1000\.00/);
    assert.match(await csv(sup, 'financeiro'), /Receitas,R\$ 0\.00/);

    // Relatório da IA: limitado à F1; o histórico do supervisor não mostra o da empresa inteira
    const criar = (u: any) => app.inject({ method: 'POST', url: '/relatorios/ia/criar', headers: h(u), payload: { pergunta: 'faturamento de vendas por dia', de: '2031-06-10', ate: '2031-06-10' } });
    const rSup = await criar(sup);
    assert.equal(rSup.statusCode, 200, rSup.body);
    assert.equal(rSup.json().dados.filialId, f1.id);
    assert.match(JSON.stringify(rSup.json().dados.kpis), /100\.00/);
    const rGer = await criar(ger);
    assert.match(JSON.stringify(rGer.json().dados.kpis), /1000\.00/);
    const histSup = (await app.inject({ method: 'GET', url: '/relatorios/ia/historico', headers: h(sup) })).json();
    assert.deepEqual(histSup.map((r: any) => r.id), [rSup.json().id]);
    const histGer = (await app.inject({ method: 'GET', url: '/relatorios/ia/historico', headers: h(ger) })).json();
    assert.equal(histGer.length, 2);
    // Exportar o relatório da empresa inteira pelo id → 404 para o supervisor
    assert.equal((await app.inject({ method: 'POST', url: '/relatorios/export', headers: h(sup), payload: { formato: 'csv', relatorioId: rGer.json().id } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/relatorios/export', headers: h(sup), payload: { formato: 'csv', relatorioId: rSup.json().id } })).statusCode, 200);
  } finally {
    await prisma.relatorioGerado.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.auditoria.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.financeiro.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.venda.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: empresa.id } } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.filial.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
