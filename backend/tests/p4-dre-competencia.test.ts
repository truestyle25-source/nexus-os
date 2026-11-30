import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// P4 — DRE: compra de mercadoria (compraId) não é despesa (vira custo pelo CMV),
// regime de competência (vendas pela data da venda, demais pelo vencimento) e
// categoria de dedução contada uma vez só, com valores em centavos exatos.

test('P4: DRE por competência, sem compras para estoque e sem dupla contagem', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(gestaoRoutes);
  await app.ready();
  const sufixo = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `P4 ${sufixo}`, cnpj: generateRandomValidCnpj() } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'P4', email: `p4-${sufixo}@teste.local`, senhaHash: 'x', permissoes: { create: [{ modulo: 'financeiro', acao: 'visualizar', permitido: true }] } } });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email })}` };

  // Período: março de 2031 (longe de qualquer dado real).
  const D = (s: string) => new Date(`${s}T12:00:00-03:00`);
  const base = { empresaId: empresa.id, origem: 'MANUAL' as const };
  const lanc = (d: Record<string, unknown>) => prisma.financeiro.create({ data: { ...base, status: 'PAGO', descricao: 'P4', ...d } as any });
  try {
    await lanc({ tipo: 'RECEITA', categoria: 'vendas', valor: 1000.10, vendaId: `venda-${sufixo}`, createdAt: D('2031-03-10'), vencimento: D('2031-04-10') }); // cartão D+30: entra pela venda
    await lanc({ tipo: 'RECEITA', categoria: 'servicos', valor: 200.20, createdAt: D('2031-02-20'), vencimento: D('2031-03-05') });               // manual: entra pelo vencimento
    await lanc({ tipo: 'DESPESA', categoria: 'fornecedores', valor: 5000, compraId: `compra-${sufixo}`, status: 'PENDENTE', createdAt: D('2031-03-11'), vencimento: D('2031-03-25') }); // estoque: fora
    await lanc({ tipo: 'DESPESA', categoria: 'aluguel', valor: 3500, status: 'PENDENTE', createdAt: D('2031-03-29'), vencimento: D('2031-04-10') });  // vence em abril: fora
    await lanc({ tipo: 'DESPESA', categoria: 'energia', valor: 300.30, status: 'PENDENTE', createdAt: D('2031-02-25'), vencimento: D('2031-03-15') }); // lançada em fevereiro, vence em março: entra
    await lanc({ tipo: 'DESPESA', categoria: 'Impostos', valor: 50.05, createdAt: D('2031-03-12') });                                                   // dedução (caixa alta), sem vencimento
    await lanc({ tipo: 'DESPESA', categoria: 'Devoluções', valor: 10, createdAt: D('2031-03-12') });                                                     // dedução (acento)
    await lanc({ tipo: 'DESPESA', categoria: 'salarios', valor: 0.1, createdAt: D('2031-03-13') });
    await lanc({ tipo: 'DESPESA', categoria: 'salarios', valor: 0.2, createdAt: D('2031-03-13') });
    await lanc({ tipo: 'DESPESA', categoria: 'salarios', valor: 999, status: 'CANCELADO', createdAt: D('2031-03-13') });                               // cancelado: fora

    const r = await app.inject({ method: 'GET', url: `/dre?periodoInicio=2031-03-01T00:00:00-03:00&periodoFim=2031-03-31T23:59:59-03:00`, headers: H });
    assert.equal(r.statusCode, 200, r.body);
    const d = r.json().detalhes;
    assert.equal(d.receitaBruta, 1200.30, 'venda (pela data da venda) + serviço (pelo vencimento)');
    assert.equal(d.deducoes, 60.05, '"Impostos" e "Devoluções" como dedução');
    assert.equal(d.receitaLiquida, 1140.25);
    assert.equal(d.custos, 0);
    assert.equal(d.despesas, 300.60, 'energia + salários; sem compra, sem aluguel de abril, sem dedução repetida, sem cancelado');
    assert.equal(d.resultadoOperacional, 839.65);
    assert.equal(d.lucroPrejuizo, 839.65);
    assert.equal(r.json().comprasParaEstoque, 5000, 'compra aparece só como informação');

    // Abril: o aluguel entra pelo vencimento; a receita de cartão NÃO (já entrou em março, pela venda).
    const a = (await app.inject({ method: 'GET', url: `/dre?periodoInicio=2031-04-01T00:00:00-03:00&periodoFim=2031-04-30T23:59:59-03:00`, headers: H })).json().detalhes;
    assert.equal(a.despesas, 3500);
    assert.equal(a.receitaBruta, 0);
    // Fevereiro: nada — a energia e o serviço foram lançados lá, mas vencem em março.
    const f = (await app.inject({ method: 'GET', url: `/dre?periodoInicio=2031-02-01T00:00:00-03:00&periodoFim=2031-02-28T23:59:59-03:00`, headers: H })).json().detalhes;
    assert.equal(f.despesas, 0); assert.equal(f.receitaBruta, 0);
  } finally {
    await prisma.financeiro.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.permissao.deleteMany({ where: { usuarioId: u.id } }).catch(() => undefined);
    await prisma.usuario.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.deleteMany({ where: { id: empresa.id } }).catch(() => undefined);
    await app.close();
  }
});
