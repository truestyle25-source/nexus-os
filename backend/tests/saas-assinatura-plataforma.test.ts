/**
 * Etapa B (SaaS): planos, bloqueio gradual, cobrança automática (Asaas simulado),
 * painel da plataforma e primeiro acesso guiado por ramo.
 */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { authRoutes } from '../src/modules/auth/auth.routes.js';
import { assinaturaRoutes } from '../src/modules/assinatura/assinatura.routes.js';
import { plataformaRoutes } from '../src/modules/assinatura/plataforma.routes.js';
import { suporteRoutes } from '../src/modules/suporte/suporte.routes.js';
import { esquecerAcesso } from '../src/modules/assinatura/acesso.service.js';
import { definirChamadorAsaasPlataforma } from '../src/modules/assinatura/cobranca-plataforma.service.js';
import { nivelDeAcesso, requisicaoPermitida, modulosDoPlano, precoDoPlano } from '../src/modules/assinatura/planos.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

const DIA = 86_400_000;

test('planos: bloqueio gradual e módulos', () => {
  const agora = new Date('2027-01-20T12:00:00Z');
  const fimFuturo = new Date(agora.getTime() + 10 * DIA);
  assert.equal(nivelDeAcesso({ status: 'TRIAL', trialFim: fimFuturo }, agora).nivel, 'LIVRE');
  assert.equal(nivelDeAcesso({ status: 'TRIAL', trialFim: new Date(agora.getTime() + 2 * DIA) }, agora).nivel, 'AVISO');
  assert.equal(nivelDeAcesso({ status: 'TRIAL', trialFim: new Date(agora.getTime() - DIA) }, agora).nivel, 'SOMENTE_LEITURA');
  const atraso = (d: number) => nivelDeAcesso({ status: 'ATRASADA', trialFim: agora, atrasadaDesde: new Date(agora.getTime() - d * DIA) }, agora).nivel;
  assert.equal(atraso(1), 'AVISO');
  assert.equal(atraso(3), 'AVISO');
  assert.equal(atraso(4), 'BLOQUEADO');
  assert.match(nivelDeAcesso({ status: 'ATRASADA', trialFim: agora, atrasadaDesde: new Date(agora.getTime() - 2 * DIA) }, agora).motivo, /para não ter o acesso bloqueado \(faltam 2 dia/);
  assert.equal(nivelDeAcesso({ status: 'ATRASADA', trialFim: agora, atrasadaDesde: new Date(agora.getTime() - 40 * DIA), isenta: true }, agora).nivel, 'LIVRE');

  assert.equal(requisicaoPermitida('SOMENTE_LEITURA', 'GET', '/produtos'), true);
  assert.equal(requisicaoPermitida('SOMENTE_LEITURA', 'POST', '/vendas'), false);
  assert.equal(requisicaoPermitida('SOMENTE_LEITURA', 'POST', '/assinatura/contratar'), true);
  assert.equal(requisicaoPermitida('BLOQUEADO', 'GET', '/produtos'), false);
  assert.equal(requisicaoPermitida('BLOQUEADO', 'GET', '/assinatura'), true);
  assert.equal(requisicaoPermitida('BLOQUEADO', 'GET', '/lgpd/exportar?x=1'), true);
  assert.equal(requisicaoPermitida('BLOQUEADO', 'GET', '/assinaturaX'), false);

  assert.equal(modulosDoPlano(null), null, 'empresa antiga (sem plano) vê tudo');
  assert.ok(!modulosDoPlano('ESSENCIAL')!.includes('ia'));
  assert.ok(modulosDoPlano('COMPLETO')!.includes('ia'));
  assert.equal(precoDoPlano('ESSENCIAL', { PLANO_ESSENCIAL_PRECO: '99,90' } as any), 99.9);
  assert.equal(precoDoPlano('ESSENCIAL', {} as any), 149.9);
});

test('SaaS: cadastro por ramo, contratar, aviso do Asaas, bloqueio e painel da plataforma', async () => {
  const envAntes = { ...process.env };
  process.env.ASAAS_PLATAFORMA_CHAVE = 'chave-falsa-de-teste';
  process.env.ASAAS_PLATAFORMA_AMBIENTE = 'SANDBOX';
  process.env.ASAAS_PLATAFORMA_WEBHOOK_TOKEN = 'token-webhook-de-teste-com-32-caracteres!!';
  const sufixo = randomUUID().slice(0, 8);
  const emailAdmin = `dono-plataforma-${sufixo}@teste.local`;
  process.env.PLATAFORMA_ADMIN_EMAILS = emailAdmin;

  // Asaas simulado: guarda o que foi pedido e responde como a API.
  const chamadas: Array<{ metodo: string; url: string; corpo?: any }> = [];
  const pagamentos: Record<string, any> = {};
  definirChamadorAsaasPlataforma(async (url, init) => {
    const metodo = init.method ?? 'GET';
    chamadas.push({ metodo, url, corpo: init.body });
    assert.equal(init.headers.access_token, 'chave-falsa-de-teste');
    if (url.includes('/customers?')) return { ok: true, status: 200, json: { data: [] } };
    if (url.endsWith('/customers') && metodo === 'POST') return { ok: true, status: 200, json: { id: 'cus_1' } };
    if (url.endsWith('/subscriptions') && metodo === 'POST') {
      pagamentos.pay_1 = { id: 'pay_1', subscription: 'sub_1', status: 'PENDING', value: init.body && (init.body as any).value, dueDate: (init.body as any).nextDueDate, invoiceUrl: 'https://sandbox.asaas.com/i/pay_1' };
      return { ok: true, status: 200, json: { id: 'sub_1', nextDueDate: (init.body as any).nextDueDate } };
    }
    if (url.includes('/subscriptions/sub_1/payments')) return { ok: true, status: 200, json: { data: Object.values(pagamentos) } };
    if (url.includes('/subscriptions/sub_1') && metodo === 'PUT') { pagamentos.pay_1.value = (init.body as any).value; return { ok: true, status: 200, json: { id: 'sub_1' } }; }
    const m = url.match(/\/payments\/([\w-]+)$/);
    if (m && pagamentos[m[1]]) return { ok: true, status: 200, json: pagamentos[m[1]] };
    return { ok: false, status: 404, json: {} };
  });

  const app = Fastify();
  app.setErrorHandler((error, request, reply) => {
    const r = classificarErro(error, request.id);
    return reply.status(r.status).send(r.corpo);
  });
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres' });
  await registerAuthentication(app);
  await app.register(authRoutes);
  await app.register(assinaturaRoutes);
  await app.register(plataformaRoutes);
  await app.register(suporteRoutes);
  // Rotas de mentira para medir o bloqueio.
  app.get('/teste-leitura', { preHandler: [(app as any).authenticate] }, async () => ({ ok: true }));
  app.post('/teste-escrita', { preHandler: [(app as any).authenticate] }, async () => ({ ok: true }));
  await app.ready();

  const empresasCriadas: string[] = [];
  try {
    // 1. Cadastro com ramo e plano: categorias do ramo e preço do plano.
    const reg = await app.inject({
      method: 'POST', url: '/auth/register-company', remoteAddress: '198.51.100.231',
      payload: { nomeEmpresa: `Mercado ${sufixo}`, cnpj: generateRandomValidCnpj(), nome: 'Dona', email: `dona-${sufixo}@teste.local`, senha: 'senha-forte-123', ramo: 'MERCADO', plano: 'ESSENCIAL' },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const empresaId = reg.json().usuario.empresaId as string;
    empresasCriadas.push(empresaId);
    const H = { authorization: `Bearer ${reg.json().token}` };
    const cats = await prisma.categoria.findMany({ where: { empresaId }, select: { nome: true } });
    assert.ok(cats.some((c) => c.nome === 'Hortifruti'), 'categorias de mercado criadas');
    const a0 = (await app.inject({ method: 'GET', url: '/assinatura', headers: H })).json();
    assert.equal(a0.plano, 'ESSENCIAL');
    assert.equal(Number(a0.valorMensal), 149.9);
    assert.ok(Array.isArray(a0.modulos) && !a0.modulos.includes('ia'));
    assert.equal(a0.cobrancaClienteId, undefined, 'ids do Asaas não vão para a tela');

    // 2. Guia do primeiro acesso.
    const guia = (await app.inject({ method: 'GET', url: '/empresa/guia', headers: H })).json();
    assert.equal(guia.ramo, 'MERCADO');
    assert.ok(guia.passos.find((p: any) => p.id === 'produto' && p.concluido === false));
    assert.ok(guia.passos.find((p: any) => p.id === 'xml'), 'dica do ramo mercado');
    const guia2 = (await app.inject({ method: 'PATCH', url: '/empresa/guia', headers: H, payload: { concluir: 'xml' } })).json();
    assert.ok(guia2.passos.find((p: any) => p.id === 'xml' && p.concluido));

    // 3. Contratar: cria cliente + assinatura recorrente no Asaas e devolve o link.
    const c = await app.inject({ method: 'POST', url: '/assinatura/contratar', headers: H, payload: { plano: 'COMPLETO', forma: 'PIX' } });
    assert.equal(c.statusCode, 200, c.body);
    assert.equal(c.json().linkPagamento, 'https://sandbox.asaas.com/i/pay_1');
    const criou = chamadas.find((x) => x.metodo === 'POST' && x.url.endsWith('/subscriptions'))!;
    assert.equal(criou.corpo.cycle, 'MONTHLY');
    assert.equal(criou.corpo.value, 249.9);
    assert.equal(criou.corpo.billingType, 'PIX');

    // 4. Aviso falso (sem token) é recusado; aviso com token só vale depois da consulta.
    assert.equal((await app.inject({ method: 'POST', url: '/webhooks/assinatura/asaas', payload: { payment: { id: 'pay_1', status: 'RECEIVED' } } })).statusCode, 401);
    const W = { 'asaas-access-token': process.env.ASAAS_PLATAFORMA_WEBHOOK_TOKEN! };
    // O corpo diz "pago", mas no Asaas ainda está pendente: nada muda.
    await app.inject({ method: 'POST', url: '/webhooks/assinatura/asaas', headers: W, payload: { event: 'PAYMENT_RECEIVED', payment: { id: 'pay_1', status: 'RECEIVED' } } });
    assert.equal((await prisma.assinatura.findUnique({ where: { empresaId } }))!.status, 'TRIAL');
    // Vence sem pagar → ATRASADA desde o vencimento.
    pagamentos.pay_1.status = 'OVERDUE';
    pagamentos.pay_1.dueDate = new Date(Date.now() - 8 * DIA).toISOString().slice(0, 10);
    await app.inject({ method: 'POST', url: '/webhooks/assinatura/asaas', headers: W, payload: { payment: { id: 'pay_1' } } });
    const atrasada = (await prisma.assinatura.findUnique({ where: { empresaId } }))!;
    assert.equal(atrasada.status, 'ATRASADA');

    // 5. Bloqueio (8 dias de atraso = bloqueado; regra: mais de 3 dias), apenas com ASSINATURA_BLOQUEIO=1.
    esquecerAcesso(empresaId);
    assert.equal((await app.inject({ method: 'POST', url: '/teste-escrita', headers: H })).statusCode, 200, 'sem a chave ligada, nada é bloqueado');
    process.env.ASSINATURA_BLOQUEIO = '1';
    esquecerAcesso(empresaId);
    assert.equal((await app.inject({ method: 'GET', url: '/teste-leitura', headers: H })).statusCode, 402, 'bloqueado não consulta');
    const recusa = await app.inject({ method: 'POST', url: '/teste-escrita', headers: H });
    assert.equal(recusa.statusCode, 402);
    assert.equal(recusa.json().codigo, 'ASSINATURA_BLOQUEADO');
    assert.equal((await app.inject({ method: 'GET', url: '/assinatura', headers: H })).statusCode, 200, 'a tela de assinatura continua aberta');

    // 6. Pago no Asaas → ATIVA e libera na hora.
    pagamentos.pay_1.status = 'RECEIVED';
    pagamentos.pay_1.paymentDate = new Date().toISOString().slice(0, 10);
    await app.inject({ method: 'POST', url: '/webhooks/assinatura/asaas', headers: W, payload: { payment: { id: 'pay_1' } } });
    const paga = (await prisma.assinatura.findUnique({ where: { empresaId } }))!;
    assert.equal(paga.status, 'ATIVA');
    assert.equal(paga.atrasadaDesde, null);
    assert.equal((await app.inject({ method: 'POST', url: '/teste-escrita', headers: H })).statusCode, 200);
    const pag = await prisma.pagamento.findFirst({ where: { assinaturaId: paga.id, externalId: 'pay_1' } });
    assert.equal(pag?.status, 'PAGO');
    // Aviso repetido não duplica.
    await app.inject({ method: 'POST', url: '/webhooks/assinatura/asaas', headers: W, payload: { payment: { id: 'pay_1' } } });
    assert.equal(await prisma.pagamento.count({ where: { assinaturaId: paga.id, externalId: 'pay_1' } }), 1);

    // 7. Chamado de suporte do cliente.
    const ch = await app.inject({ method: 'POST', url: '/suporte/chamados', headers: H, payload: { categoria: 'FISCAL', assunto: 'Nota recusada', mensagem: 'A NFC-e voltou com rejeição 539.', tela: '/fiscal' } });
    assert.equal(ch.statusCode, 201, ch.body);
    assert.ok(new Date(ch.json().prazo).getTime() - Date.now() <= 8 * 3_600_000 + 5_000, 'fiscal: prazo de 8 horas');
    assert.equal((await app.inject({ method: 'GET', url: '/suporte/chamados', headers: H })).json().length, 1);
    assert.equal((await app.inject({ method: 'GET', url: '/plataforma/chamados', headers: H })).statusCode, 403, 'cliente não vê chamados de outros');

    // 8. Painel da plataforma: cliente comum não entra; o dono entra e vê os números.
    assert.equal((await app.inject({ method: 'GET', url: '/plataforma/resumo', headers: H })).statusCode, 403);
    const empAdmin = await prisma.empresa.create({ data: { nome: `Plataforma ${sufixo}`, cnpj: generateRandomValidCnpj() } });
    empresasCriadas.push(empAdmin.id);
    const admin = await prisma.usuario.create({ data: { empresaId: empAdmin.id, nome: 'Dono', email: emailAdmin, senhaHash: 'x', cargo: 'GESTOR' } });
    const HA = { authorization: `Bearer ${app.jwt.sign({ id: admin.id, empresaId: empAdmin.id, email: emailAdmin, jti: randomUUID(), emitidoEmMs: Date.now() })}` };
    const resumo = await app.inject({ method: 'GET', url: '/plataforma/resumo', headers: HA });
    assert.equal(resumo.statusCode, 200, resumo.body);
    const linha = resumo.json().empresas.find((e: any) => e.id === empresaId);
    assert.equal(linha.status, 'ATIVA');
    assert.equal(linha.plano, 'COMPLETO');
    assert.ok(resumo.json().indicadores.mrr >= 249.9);
    assert.equal(linha.cobrancaAutomatica, true);
    assert.equal(linha.chamadosAbertos, 1);
    assert.equal(typeof linha.custoIaMes, 'number');
    const lista = (await app.inject({ method: 'GET', url: '/plataforma/chamados', headers: HA })).json();
    const meu = lista.find((x: any) => x.id === ch.json().id);
    assert.ok(meu && meu.empresaNome.startsWith('Mercado'));
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/chamados/${meu.id}/responder`, headers: HA, payload: { resposta: 'Ajustei o NCM; reenvie a nota.' } })).statusCode, 200);
    const respondido = (await app.inject({ method: 'GET', url: '/suporte/chamados', headers: H })).json()[0];
    assert.equal(respondido.status, 'RESPONDIDO');
    assert.equal(respondido.resposta, 'Ajustei o NCM; reenvie a nota.');
    // Ajuste exige motivo e fica na auditoria.
    assert.equal((await app.inject({ method: 'PATCH', url: `/plataforma/empresas/${empresaId}/assinatura`, headers: HA, payload: { isenta: true } })).statusCode, 400);
    const aj = await app.inject({ method: 'PATCH', url: `/plataforma/empresas/${empresaId}/assinatura`, headers: HA, payload: { isenta: true, motivo: 'cliente piloto' } });
    assert.equal(aj.statusCode, 200, aj.body);
    assert.equal((await prisma.assinatura.findUnique({ where: { empresaId } }))!.isenta, true);
    assert.ok(await prisma.auditoria.findFirst({ where: { empresaId, entidade: 'Assinatura', contexto: { contains: 'cliente piloto' } } }));
    // Em produção o dono precisa do login em duas etapas.
    process.env.NODE_ENV = 'production';
    assert.equal((await app.inject({ method: 'GET', url: '/plataforma/resumo', headers: HA })).statusCode, 403);
  } finally {
    process.env = envAntes;
    definirChamadorAsaasPlataforma(null);
    esquecerAcesso();
    for (const id of empresasCriadas) {
      await prisma.auditoria.deleteMany({ where: { empresaId: id } });
      await prisma.chamadoSuporte.deleteMany({ where: { empresaId: id } });
      await prisma.assinatura.deleteMany({ where: { empresaId: id } });
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } });
      await prisma.usuario.deleteMany({ where: { empresaId: id } });
      await prisma.categoria.deleteMany({ where: { empresaId: id } });
      await prisma.filial.deleteMany({ where: { empresaId: id } });
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await app.close();
  }
});

test('módulos por ramo: mesas só para alimentação, gôndola fora de roupas, empresa antiga vê tudo', () => {
  assert.equal(modulosDoPlano(null, null), null);
  const roupas = modulosDoPlano(null, 'ROUPAS')!;
  assert.ok(!roupas.includes('mesas') && !roupas.includes('gondola') && roupas.includes('ia'));
  const food = modulosDoPlano('ESSENCIAL', 'ALIMENTACAO')!;
  assert.ok(food.includes('mesas') && food.includes('cozinha') && food.includes('gondola') && !food.includes('ia'));
  const mercado = modulosDoPlano('COMPLETO', 'MERCADO')!;
  assert.ok(mercado.includes('gondola') && !mercado.includes('mesas'));
});
