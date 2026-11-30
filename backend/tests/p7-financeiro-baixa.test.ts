import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { fluxoCaixaRoutes } from '../src/modules/fluxo-caixa/fluxo-caixa.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P7 — Financeiro: baixa, estorno de baixa e cancelamento de títulos, com
// auditoria; criação só PENDENTE/PAGO; Fluxo de Caixa pelo dia do pagamento.

test('P7: baixa, estorno e cancelamento de títulos do financeiro', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(gestaoRoutes);
  await app.register(fluxoCaixaRoutes);
  await app.ready();

  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P7 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `P7 outra ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const perm = (acoes: string[]) => ({ create: acoes.map((acao) => ({ modulo: 'financeiro', acao, permitido: true })) });
  const fin = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Fin', email: `p7-fin-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'criar', 'editar', 'cancelar']) } });
  const leitor = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Leitor', email: `p7-ler-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar']) } });
  const fOutra = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outra', email: `p7-out-${sufixo}@teste.local`, senhaHash: 'x', permissoes: perm(['visualizar', 'editar', 'cancelar']) } });
  const h = (u: { id: string; empresaId: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const H = h(fin);
  const post = (url: string, payload: unknown, headers = H) => app.inject({ method: 'POST', url, headers, payload: payload as any });
  const titulo = (d: Record<string, unknown>) => prisma.financeiro.create({ data: { empresaId: empresa.id, tipo: 'DESPESA', categoria: 'fornecedores', descricao: 'P7', valor: 100, status: 'PENDENTE', origem: 'MANUAL', ...d } as any });

  try {
    // ── Criação: só PENDENTE ou PAGO; PAGO grava a data do pagamento ──────
    assert.equal((await post('/financeiro', { tipo: 'DESPESA', categoria: 'aluguel', descricao: 'x', valor: 10, status: 'CANCELADO' })).statusCode, 400);
    assert.equal((await post('/financeiro', { tipo: 'DESPESA', categoria: 'aluguel', descricao: 'x', valor: 10, status: 'VENCIDO' })).statusCode, 400);
    const pagoNaCriacao = await post('/financeiro', { tipo: 'DESPESA', categoria: 'aluguel', descricao: 'já pago', valor: 10, status: 'PAGO' });
    assert.equal(pagoNaCriacao.statusCode, 200, pagoNaCriacao.body);
    assert.ok(pagoNaCriacao.json().pagoEm, 'PAGO na criação grava pagoEm');

    // ── Baixa ──────────────────────────────────────────────────────────────
    const vencido = await titulo({ valor: 250.5, vencimento: new Date('2025-01-10T12:00:00Z'), createdAt: new Date('2025-01-02T12:00:00Z') });
    assert.equal((await post(`/financeiro/${vencido.id}/baixa`, { dataPagamento: '2999-01-01' })).statusCode, 400, 'data futura');
    assert.equal((await post(`/financeiro/${vencido.id}/baixa`, { dataPagamento: '15/01/2030' })).statusCode, 400, 'formato inválido');
    assert.equal((await post(`/financeiro/${vencido.id}/baixa`, {}, h(leitor))).statusCode, 403, 'sem financeiro:editar');
    assert.equal((await post(`/financeiro/${vencido.id}/baixa`, {}, h(fOutra))).statusCode, 404, 'outra empresa');
    const baixa = await post(`/financeiro/${vencido.id}/baixa`, { dataPagamento: '2025-02-05' });
    assert.equal(baixa.statusCode, 200, baixa.body);
    assert.equal(baixa.json().status, 'PAGO');
    assert.equal(new Date(baixa.json().pagoEm).toISOString(), '2025-02-05T15:00:00.000Z', 'meio-dia de São Paulo do dia informado');
    assert.equal((await post(`/financeiro/${vencido.id}/baixa`, {})).statusCode, 409, 'já pago');
    const aud = await prisma.auditoria.findFirst({ where: { empresaId: empresa.id, entidadeId: vencido.id }, orderBy: { createdAt: 'desc' } });
    assert.equal((aud?.valorNovo as any)?.acao, 'BAIXA');

    // Fluxo de Caixa: a saída aparece no dia do pagamento (fevereiro), não no da criação (janeiro)
    const fluxo = async (ini: string, fim: string) => (await app.inject({ method: 'GET', url: `/fluxo-caixa?periodoInicio=${ini}T00:00:00-03:00&periodoFim=${fim}T23:59:59-03:00`, headers: H })).json();
    const fev = await fluxo('2025-02-01', '2025-02-28');
    assert.equal(fev.resumo.totalSaidas, 250.5);
    assert.deepEqual(fev.serie.map((d: any) => d.dia), ['2025-02-05']);
    assert.equal((await fluxo('2025-01-01', '2025-01-31')).resumo.totalSaidas, 0);

    // Conciliação bancária passa a aceitar o título pago
    const conta = await prisma.contaBancaria.create({ data: { empresaId: empresa.id, nome: 'Conta P7' } });
    const imp = await prisma.extratoImportacao.create({ data: { empresaId: empresa.id, contaId: conta.id, arquivoNome: 'p7.csv', formato: 'CSV', linhasNovas: 1, linhasRepetidas: 0, importadoPorId: fin.id } });
    const linha = await prisma.extratoLinha.create({ data: { empresaId: empresa.id, contaId: conta.id, importacaoId: imp.id, data: new Date('2025-02-05T12:00:00Z'), descricao: 'Pagto fornecedor', valor: -250.5, hash: `p7-${sufixo}` } });
    const conc = await post('/fluxo/conciliacoes', { extratoLinhaId: linha.id, financeiroId: vencido.id });
    assert.ok([200, 201].includes(conc.statusCode), conc.body);

    // ── Estorno de baixa ───────────────────────────────────────────────────
    assert.equal((await post(`/financeiro/${vencido.id}/estornar-baixa`, { motivo: 'pago em duplicidade' })).statusCode, 409, 'conciliado: desfazer antes');
    const manual = await titulo({ valor: 40 });
    await post(`/financeiro/${manual.id}/baixa`, {});
    assert.equal((await post(`/financeiro/${manual.id}/estornar-baixa`, { motivo: 'curto' })).statusCode, 400, 'motivo curto');
    const est = await post(`/financeiro/${manual.id}/estornar-baixa`, { motivo: 'baixa feita no título errado' });
    assert.equal(est.statusCode, 200, est.body);
    assert.equal(est.json().status, 'PENDENTE');
    assert.equal(est.json().pagoEm, null);
    const venda = await titulo({ tipo: 'RECEITA', categoria: 'vendas', status: 'PAGO', vendaId: `venda-${sufixo}` });
    assert.equal((await post(`/financeiro/${venda.id}/estornar-baixa`, { motivo: 'tentativa indevida aqui' })).statusCode, 409, 'receita de venda');
    const provedor = await titulo({ tipo: 'RECEITA', status: 'PAGO', pagamentoExternoId: 'pay_1', cobrancaId: 'c1', cobrancaStatus: 'RECEIVED' });
    assert.equal((await post(`/financeiro/${provedor.id}/estornar-baixa`, { motivo: 'tentativa indevida aqui' })).statusCode, 409, 'pago pelo provedor');

    // ── Cancelamento ───────────────────────────────────────────────────────
    const aluguel = await titulo({ categoria: 'aluguel', valor: 3500 });
    assert.equal((await post(`/financeiro/${aluguel.id}/cancelar`, {})).statusCode, 400, 'sem motivo');
    assert.equal((await post(`/financeiro/${aluguel.id}/cancelar`, { motivo: 'contrato encerrado em novembro' }, h(leitor))).statusCode, 403, 'sem financeiro:cancelar');
    const canc = await post(`/financeiro/${aluguel.id}/cancelar`, { motivo: 'contrato encerrado em novembro' });
    assert.equal(canc.statusCode, 200, canc.body);
    assert.equal(canc.json().status, 'CANCELADO');
    const audC = await prisma.auditoria.findFirst({ where: { empresaId: empresa.id, entidadeId: aluguel.id } });
    assert.equal((audC?.valorNovo as any)?.motivo, 'contrato encerrado em novembro');
    assert.equal((await post(`/financeiro/${aluguel.id}/baixa`, {})).statusCode, 409, 'cancelado não recebe baixa');
    assert.equal((await post(`/financeiro/${aluguel.id}/cancelar`, { motivo: 'contrato encerrado em novembro' })).statusCode, 409, 'já cancelado');
    const vendaAberta = await titulo({ tipo: 'RECEITA', categoria: 'vendas', vendaId: `venda2-${sufixo}` });
    assert.equal((await post(`/financeiro/${vendaAberta.id}/cancelar`, { motivo: 'tentativa indevida aqui' })).statusCode, 409, 'receita de venda');
    const comCobranca = await titulo({ tipo: 'RECEITA', cobrancaId: 'c2', cobrancaStatus: 'PENDING' });
    assert.equal((await post(`/financeiro/${comCobranca.id}/baixa`, {})).statusCode, 409, 'cobrança em andamento');
    assert.equal((await post(`/financeiro/${comCobranca.id}/cancelar`, { motivo: 'cliente desistiu da compra' })).statusCode, 409, 'cobrança em andamento');

    // Contas a pagar em aberto só com o que segue PENDENTE
    const lista = (await app.inject({ method: 'GET', url: '/financeiro', headers: H })).json();
    assert.equal(lista.fluxo.contasAPagar, 40, 'só o título estornado segue em aberto');

    // Duas baixas simultâneas: só uma passa
    const duplo = await titulo({ valor: 1 });
    const [a, b] = await Promise.all([post(`/financeiro/${duplo.id}/baixa`, {}), post(`/financeiro/${duplo.id}/baixa`, {})]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
  } finally {
    for (const id of [empresa.id, outra.id]) {
      await prisma.conciliacaoBancaria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.extratoLinha.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.extratoImportacao.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.contaBancaria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.financeiro.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.auditoria.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});
