/**
 * 04/12/2026 — NEXUS Admin, licença por ramo e cobrança por loja.
 *
 *  1. Preços: os exemplos do relatório aprovado pelo dono, faixas do Rede, extras, anual.
 *  2. Brechas fechadas: ramo travado depois de contratar; telas de Gôndola, Moda e Clube
 *     barradas no servidor; GET /empresa/balanca livre (o PDV usa).
 *  3. Crescimento: loja a mais pede confirmação e sobe a mensalidade (e o Asaas); depósito não
 *     cobra; acima do máximo do plano, recusa; usuário extra pede confirmação.
 *  4. Admin: ficha, bloqueio à mão (vale sem ASSINATURA_BLOQUEIO), ramo extra, tabela de preços,
 *     avisos, anotações, cobranças, histórico, reiniciar duas etapas; cliente comum não entra.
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
import { empresaRoutes } from '../src/modules/empresa/empresa.routes.js';
import { usuariosRoutes } from '../src/modules/usuarios/usuarios.routes.js';
import { assinaturaRoutes } from '../src/modules/assinatura/assinatura.routes.js';
import { plataformaRoutes } from '../src/modules/assinatura/plataforma.routes.js';
import { esquecerAcesso } from '../src/modules/assinatura/acesso.service.js';
import { esquecerTabela } from '../src/modules/assinatura/licenca.service.js';
import { esquecerAvisos } from '../src/modules/assinatura/avisos.service.js';
import { definirChamadorAsaasPlataforma } from '../src/modules/assinatura/cobranca-plataforma.service.js';
import { moduloDaRota, modulosDoPlano, nivelDeAcesso, requisicaoPermitida } from '../src/modules/assinatura/planos.js';
import { calcularMensalidade, custoLojasExtras, normalizarTabela, tabelaPadrao } from '../src/modules/assinatura/precos.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

const total = (plano: string, lojas: number, extra: Record<string, unknown> = {}) => calcularMensalidade({ plano, lojas, ...extra }, tabelaPadrao({} as any))!.total;

test('preços: tabela de 10/12 (1 loja incluída em todos os planos)', () => {
  assert.equal(total('ESSENCIAL', 1), 149.9, 'mercado, 1 loja');
  assert.equal(total('COMPLETO', 2), 449.8, 'restaurante, 2 lojas');
  assert.equal(total('ESSENCIAL', 2, { ramosExtras: ['MERCADO'] }), 379.7, 'lanchonete + mercadinho (complemento 99,90)');
  assert.equal(total('REDE', 5), 1249.5, 'rede de 5 lojas');
  assert.equal(total('REDE', 10), 2249, 'rede de 10 lojas: ~R$ 225 por loja');
  assert.equal(total('REDE', 20), 4048, 'rede de 20 lojas');
  assert.equal(total('REDE', 50), 9045, 'rede de 50 lojas: ~R$ 181 por loja');
  assert.equal(total('REDE', 100), 17040, 'rede de 100 lojas');
  assert.equal(total('REDE', 1), 449.9, 'Rede inclui só 1 loja');
  assert.equal(total('REDE', 3), 849.7, 'a 2ª e a 3ª loja do Rede pagam');
  assert.equal(total('ESSENCIAL', 0), 149.9, 'empresa só com depósito paga o plano');

  const faixas = custoLojasExtras(12, tabelaPadrao({} as any).planos.REDE);
  assert.deepEqual(faixas.map((f) => [f.de, f.ate, f.preco]), [[2, 10, 199.9], [11, 12, 179.9]]);

  const m = calcularMensalidade({ plano: 'ESSENCIAL', lojas: 1, usuariosExtras: 2, adicionais: ['ia', 'xx'], descontoPercentual: 10, ciclo: 'ANUAL' }, tabelaPadrao({} as any))!;
  assert.equal(m.subtotal, 219.6); // 149,90 + 2×9,90 + IA 49,90
  assert.equal(m.desconto, 21.96);
  assert.equal(m.total, 197.64);
  assert.equal(m.valorCobranca, 1976.4, 'anual: paga 10 meses');
  assert.equal(m.limiteUsuarios, 7);
  assert.equal(calcularMensalidade({ plano: 'COMPLETO', lojas: 1, adicionais: ['ia'] }, tabelaPadrao({} as any))!.total, 249.9, 'adicional só cobra no Essencial');
  assert.equal(calcularMensalidade({ plano: null, lojas: 3 }, tabelaPadrao({} as any)), null);

  // Tabela gravada pela metade ou com lixo não quebra o cálculo.
  const t = normalizarTabela({ planos: { ESSENCIAL: { preco: 99, lojaExtra: [{ ate: 2, preco: 10 }, { ate: 5, preco: 20 }] } }, ramoExtra: -5, usuarioExtra: 'abc', anualMesesPagos: 40 }, {} as any);
  assert.equal(t.planos.ESSENCIAL.preco, 99);
  assert.equal(t.planos.ESSENCIAL.lojaExtra[1].ate, null, 'a última faixa vai até o fim');
  assert.equal(t.planos.COMPLETO.preco, 249.9);
  assert.equal(t.ramoExtra, 99.9);
  assert.equal(t.usuarioExtra, 9.9);
  assert.equal(t.anualMesesPagos, 12);
});

test('brechas: telas de ramo no servidor, extras e bloqueio à mão', () => {
  assert.equal(moduloDaRota('/estoque/validade?dias=7'), 'validade');
  assert.equal(moduloDaRota('/estoque/lotes/abc/descartar', 'POST'), 'validade');
  assert.equal(moduloDaRota('/mercado/perdas'), 'validade');
  assert.equal(moduloDaRota('/mercado/metas-perda', 'PUT'), 'validade');
  assert.equal(moduloDaRota('/mercado/promocoes'), 'varejo');
  assert.equal(moduloDaRota('/compras/sugestao'), 'varejo');
  assert.equal(moduloDaRota('/produtos/etiquetas-alteradas'), 'varejo');
  assert.equal(moduloDaRota('/produtos/carga-balanca'), 'gondola');
  assert.equal(moduloDaRota('/empresa/balanca', 'GET'), null, 'o PDV lê o formato da balança');
  assert.equal(moduloDaRota('/empresa/balanca', 'PUT'), 'gondola');
  assert.equal(moduloDaRota('/produtos/p1/grade'), 'moda');
  // 17/12 (C-01): devolução por item e vale-troca liberados para todos os ramos.
  assert.equal(moduloDaRota('/vales-troca/VT-1'), null, 'vale-troca em todos os ramos');
  assert.equal(moduloDaRota('/vendas/v1/devolucao', 'POST'), null, 'devolução em todos os ramos');
  assert.equal(moduloDaRota('/vendas/v1/devolvivel'), null);
  assert.equal(moduloDaRota('/relatorios/comissao?mes=2026-12'), 'moda');
  assert.equal(moduloDaRota('/pdv/vendedores'), 'moda');
  assert.equal(moduloDaRota('/vendas/v1/cancelar', 'POST'), null, 'cancelar venda vale para todos');
  assert.equal(moduloDaRota('/clientes/clube/config'), 'clube');
  assert.equal(moduloDaRota('/clientes'), null);

  const roupas = modulosDoPlano('ESSENCIAL', 'ROUPAS')!;
  assert.ok(roupas.includes('moda') && !roupas.includes('gondola') && !roupas.includes('validade') && !roupas.includes('clube') && !roupas.includes('mesas'));
  const roupasMaisFood = modulosDoPlano('ESSENCIAL', 'ROUPAS', { ramosExtras: ['ALIMENTACAO'] })!;
  assert.ok(roupasMaisFood.includes('mesas') && roupasMaisFood.includes('moda') && roupasMaisFood.includes('gondola') && !roupasMaisFood.includes('varejo'));
  // 10/12: cada ramo leva só o que é dele.
  const mercado = modulosDoPlano('ESSENCIAL', 'MERCADO')!;
  assert.ok(mercado.includes('gondola') && mercado.includes('varejo') && mercado.includes('validade') && !mercado.includes('moda') && !mercado.includes('mesas'));
  const food = modulosDoPlano('ESSENCIAL', 'ALIMENTACAO')!;
  assert.ok(food.includes('mesas') && food.includes('gondola') && food.includes('validade') && !food.includes('varejo') && !food.includes('moda'), 'alimentação: balança, validade e perdas da Gôndola');
  const outro = modulosDoPlano('COMPLETO', 'OUTRO')!;
  assert.ok(outro.includes('varejo') && !outro.includes('moda') && !outro.includes('mesas'), 'outro = varejo');
  const comAdicionais = modulosDoPlano('ESSENCIAL', 'MERCADO', { adicionais: ['ia', 'clube'] })!;
  assert.ok(comAdicionais.includes('ia') && comAdicionais.includes('clube') && !comAdicionais.includes('central-integracoes'));
  assert.ok(modulosDoPlano('COMPLETO', 'MERCADO')!.includes('clube'));
  assert.equal(modulosDoPlano(null, null), null, 'empresa antiga continua vendo tudo');

  const agora = new Date();
  const b = nivelDeAcesso({ status: 'ATIVA', trialFim: agora, isenta: true, bloqueioManual: 'BLOQUEADO', bloqueioMensagem: 'Cheque devolvido' }, agora);
  assert.equal(b.nivel, 'BLOQUEADO');
  assert.equal(b.manual, true);
  assert.equal(b.motivo, 'Cheque devolvido');
  assert.equal(nivelDeAcesso({ status: 'ATIVA', trialFim: agora, bloqueioManual: 'SOMENTE_LEITURA' }, agora).nivel, 'SOMENTE_LEITURA');
  assert.equal(requisicaoPermitida('BLOQUEADO', 'GET', '/assinatura'), true, 'pagar continua aberto');
});

test('integração: ramo travado, loja e usuário a mais, depósito e NEXUS Admin', async () => {
  const envAntes = { ...process.env };
  process.env.ASAAS_PLATAFORMA_CHAVE = 'chave-falsa-de-teste';
  process.env.ASAAS_PLATAFORMA_AMBIENTE = 'SANDBOX';
  delete process.env.ASSINATURA_BLOQUEIO;
  const sufixo = randomUUID().slice(0, 8);
  const emailAdmin = `dono-admin-${sufixo}@teste.local`;
  process.env.PLATAFORMA_ADMIN_EMAILS = emailAdmin;
  esquecerTabela();

  const chamadas: Array<{ metodo: string; url: string; corpo?: any }> = [];
  definirChamadorAsaasPlataforma(async (url, init) => {
    const metodo = init.method ?? 'GET';
    chamadas.push({ metodo, url, corpo: init.body });
    if (url.includes('/customers?')) return { ok: true, status: 200, json: { data: [] } };
    if (url.endsWith('/customers') && metodo === 'POST') return { ok: true, status: 200, json: { id: 'cus_x' } };
    if (url.endsWith('/subscriptions') && metodo === 'POST') return { ok: true, status: 200, json: { id: `sub_${sufixo}`, nextDueDate: (init.body as any).nextDueDate } };
    if (url.includes('/payments')) return { ok: true, status: 200, json: { data: [{ id: `pay_${sufixo}`, status: 'PENDING', value: 149.9, dueDate: '2027-01-10', invoiceUrl: 'https://sandbox.asaas.com/i/x' }] } };
    if (url.includes(`/subscriptions/sub_${sufixo}`) && metodo === 'PUT') return { ok: true, status: 200, json: { id: `sub_${sufixo}` } };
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
  await app.register(empresaRoutes);
  await app.register(usuariosRoutes);
  await app.register(assinaturaRoutes);
  await app.register(plataformaRoutes);
  // Rotas de mentira com o endereço real das telas de ramo (mede só a trava do plano).
  const auth = { preHandler: [(app as any).authenticate] };
  app.get('/estoque/validade', auth, async () => ({ ok: true }));
  app.get('/produtos/:id/grade', auth, async () => ({ ok: true }));
  app.get('/clientes/clube/config', auth, async () => ({ ok: true }));
  app.get('/teste-leitura', auth, async () => ({ ok: true }));
  await app.ready();

  const empresasCriadas: string[] = [];
  try {
    const reg = await app.inject({
      method: 'POST', url: '/auth/register-company', remoteAddress: '198.51.100.233',
      payload: { nomeEmpresa: `Boutique ${sufixo}`, cnpj: generateRandomValidCnpj(), nome: 'Lia', email: `lia-${sufixo}@teste.local`, senha: 'senha-forte-123', ramo: 'ROUPAS', plano: 'ESSENCIAL' },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const empresaId = reg.json().usuario.empresaId as string;
    empresasCriadas.push(empresaId);
    const H = { authorization: `Bearer ${reg.json().token}` };
    const C = { ...H, 'x-confirmar-valor-extra': '1' };

    // Telas de ramo no servidor: roupas usa a grade, não usa a gôndola nem o Clube (Essencial).
    assert.equal((await app.inject({ method: 'GET', url: '/produtos/p1/grade', headers: H })).statusCode, 200);
    const gondola = await app.inject({ method: 'GET', url: '/estoque/validade', headers: H });
    assert.equal(gondola.statusCode, 403, gondola.body);
    assert.equal(gondola.json().codigo, 'FORA_DO_PLANO');
    assert.equal((await app.inject({ method: 'GET', url: '/clientes/clube/config', headers: H })).statusCode, 403);

    // No teste grátis o ramo troca; depois de contratar, trava.
    assert.equal((await app.inject({ method: 'PATCH', url: '/empresa/guia', headers: H, payload: { ramo: 'MERCADO' } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'PATCH', url: '/empresa/guia', headers: H, payload: { ramo: 'ROUPAS' } })).statusCode, 200);
    const ct = await app.inject({ method: 'POST', url: '/assinatura/contratar', headers: H, payload: { plano: 'ESSENCIAL', forma: 'PIX' } });
    assert.equal(ct.statusCode, 200, ct.body);
    assert.equal(chamadas.find((x) => x.metodo === 'POST' && x.url.endsWith('/subscriptions'))!.corpo.value, 149.9);
    const trava = await app.inject({ method: 'PATCH', url: '/empresa/guia', headers: H, payload: { ramo: 'ALIMENTACAO' } });
    assert.equal(trava.statusCode, 403, trava.body);
    assert.equal(trava.json().codigo, 'RAMO_TRAVADO');

    // Loja a mais: pergunta o valor; confirmada, cria e sobe a mensalidade (e o Asaas).
    const nova = { empresaId, nome: 'Filial Centro', cidade: 'Franca', estado: 'SP' };
    const semConfirmar = await app.inject({ method: 'POST', url: '/filiais', headers: H, payload: nova });
    assert.equal(semConfirmar.statusCode, 409, semConfirmar.body);
    assert.equal(semConfirmar.json().codigo, 'CONFIRMAR_VALOR_EXTRA');
    assert.equal(semConfirmar.json().valorExtra, 129.9);
    assert.equal(semConfirmar.json().novoTotal, 279.8);
    assert.match(semConfirmar.json().error, /R\$\s?129,90/);
    assert.equal(await prisma.filial.count({ where: { empresaId } }), 1, 'nada foi criado sem confirmar');
    const f2 = await app.inject({ method: 'POST', url: '/filiais', headers: C, payload: nova });
    assert.equal(f2.statusCode, 200, f2.body);
    assert.equal(Number((await prisma.assinatura.findUnique({ where: { empresaId } }))!.valorMensal), 279.8);
    const put = chamadas.filter((x) => x.metodo === 'PUT').at(-1)!;
    assert.equal(put.corpo.value, 279.8);
    assert.equal(put.corpo.updatePendingPayments, true);

    // Depósito não cobra nem precisa de confirmação; não conta no máximo de lojas.
    const dep = await app.inject({ method: 'POST', url: '/filiais', headers: H, payload: { empresaId, nome: 'Depósito', deposito: true } });
    assert.equal(dep.statusCode, 200, dep.body);
    assert.equal(Number((await prisma.assinatura.findUnique({ where: { empresaId } }))!.valorMensal), 279.8);
    assert.equal((await app.inject({ method: 'POST', url: '/filiais', headers: C, payload: { empresaId, nome: 'Filial 3' } })).statusCode, 200);
    const quarta = await app.inject({ method: 'POST', url: '/filiais', headers: C, payload: { empresaId, nome: 'Filial 4' } });
    assert.equal(quarta.statusCode, 403, 'Essencial: no máximo 3 lojas que vendem');
    assert.equal(quarta.json().codigo, 'LIMITE_DO_PLANO');
    // Transformar o depósito em loja também é abrir uma loja: barra no máximo.
    assert.equal((await app.inject({ method: 'PUT', url: `/filiais/${dep.json().id}`, headers: C, payload: { deposito: false } })).statusCode, 403);
    // Fechar uma loja baixa a mensalidade.
    assert.equal((await app.inject({ method: 'PUT', url: `/filiais/${f2.json().id}`, headers: H, payload: { status: 'INATIVO' } })).statusCode, 200);
    assert.equal(Number((await prisma.assinatura.findUnique({ where: { empresaId } }))!.valorMensal), 279.8, '2 lojas que vendem');
    // Reativar pede a confirmação de novo.
    assert.equal((await app.inject({ method: 'PUT', url: `/filiais/${f2.json().id}`, headers: H, payload: { status: 'ATIVO' } })).statusCode, 409);

    // Usuário além dos 5 do Essencial: confirma R$ 9,90.
    for (let i = 0; i < 4; i++) {
      const u = await app.inject({ method: 'POST', url: '/usuarios', headers: H, payload: { nome: `Vendedora ${i}`, email: `v${i}-${sufixo}@teste.local`, senha: 'senha-forte-123', cargo: 'OPERADOR' } });
      assert.equal(u.statusCode, 200, u.body);
    }
    const sexto = await app.inject({ method: 'POST', url: '/usuarios', headers: H, payload: { nome: 'Sexta', email: `v6-${sufixo}@teste.local`, senha: 'senha-forte-123', cargo: 'OPERADOR' } });
    assert.equal(sexto.statusCode, 409, sexto.body);
    assert.equal(sexto.json().valorExtra, 9.9);
    assert.equal((await app.inject({ method: 'POST', url: '/usuarios', headers: C, payload: { nome: 'Sexta', email: `v6-${sufixo}@teste.local`, senha: 'senha-forte-123', cargo: 'OPERADOR' } })).statusCode, 200);
    const a1 = await prisma.assinatura.findUnique({ where: { empresaId } });
    assert.equal(a1!.usuariosExtras, 1);
    assert.equal(Number(a1!.valorMensal), 289.7);

    // A tela Assinatura mostra item por item.
    const tela = (await app.inject({ method: 'GET', url: '/assinatura', headers: H })).json();
    assert.equal(tela.mensalidade.total, 289.7);
    assert.deepEqual(tela.mensalidade.itens.map((i: any) => i.descricao), ['Plano Essencial (inclui 1 loja e 1 ramo)', 'Lojas extras', 'Usuários extras']);
    assert.equal(tela.ramoTravado, true);
    assert.equal(tela.lojas, 2);
    assert.equal(tela.depositos, 1);
    assert.equal(tela.bloqueioMotivo, undefined, 'motivo interno do bloqueio não vai para o cliente');

    // ---- NEXUS Admin ----
    assert.equal((await app.inject({ method: 'GET', url: `/plataforma/empresas/${empresaId}`, headers: H })).statusCode, 403, 'cliente não abre o Admin');
    const empAdmin = await prisma.empresa.create({ data: { nome: `Plataforma ${sufixo}`, cnpj: generateRandomValidCnpj() } });
    empresasCriadas.push(empAdmin.id);
    await prisma.assinatura.create({ data: { empresaId: empAdmin.id, status: 'ATIVA', trialInicio: new Date(), trialFim: new Date() } });
    const admin = await prisma.usuario.create({ data: { empresaId: empAdmin.id, nome: 'Samuel', email: emailAdmin, senhaHash: 'x', cargo: 'GESTOR' } });
    const HA = { authorization: `Bearer ${app.jwt.sign({ id: admin.id, empresaId: empAdmin.id, email: emailAdmin, jti: randomUUID(), emitidoEmMs: Date.now() })}` };

    const resumo = (await app.inject({ method: 'GET', url: '/plataforma/resumo', headers: HA })).json();
    const linha = resumo.empresas.find((e: any) => e.id === empresaId);
    assert.equal(linha.lojas, 2);
    assert.equal(linha.depositos, 1);
    assert.equal(linha.lojasExtras, 1);
    assert.equal(linha.mensalidadeCalculada, 289.7);
    assert.ok(resumo.indicadores.lojasAtivas >= 2);

    const ficha = await app.inject({ method: 'GET', url: `/plataforma/empresas/${empresaId}`, headers: HA });
    assert.equal(ficha.statusCode, 200, ficha.body);
    assert.equal(ficha.json().filiais.length, 4);
    assert.equal(ficha.json().usuarios.length, 6);
    assert.equal(ficha.json().mensalidade.total, 289.7);
    assert.equal(ficha.json().assinatura.cobrancaClienteId, undefined);

    // Ramo extra: libera as telas e soma R$ 99,90.
    const rx = await app.inject({ method: 'PATCH', url: `/plataforma/empresas/${empresaId}/assinatura`, headers: HA, payload: { ramosExtras: ['ALIMENTACAO', 'ROUPAS'], motivo: 'loja com café' } });
    assert.equal(rx.statusCode, 200, rx.body);
    assert.equal(rx.json().mensalidade, 389.6);
    const ac = (await app.inject({ method: 'GET', url: '/assinatura/acesso', headers: H })).json();
    assert.ok(ac.modulos.includes('mesas'));
    assert.deepEqual((await prisma.assinatura.findUnique({ where: { empresaId } }))!.ramosExtras, ['ALIMENTACAO'], 'o ramo principal não vira extra');

    // Bloqueio à mão vale mesmo sem ASSINATURA_BLOQUEIO.
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/empresas/${empresaId}/bloqueio`, headers: HA, payload: { nivel: 'BLOQUEADO' } })).statusCode, 400, 'sem motivo');
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/empresas/${empresaId}/bloqueio`, headers: HA, payload: { nivel: 'BLOQUEADO', motivo: 'cheque devolvido', mensagem: 'Fale com o financeiro do NEXUS.' } })).statusCode, 200);
    const bloq = await app.inject({ method: 'GET', url: '/teste-leitura', headers: H });
    assert.equal(bloq.statusCode, 402);
    assert.equal(bloq.json().error, 'Fale com o financeiro do NEXUS.');
    assert.equal((await app.inject({ method: 'GET', url: '/assinatura', headers: H })).statusCode, 200, 'a tela de pagar continua aberta');
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/empresas/${empresaId}/bloqueio`, headers: HA, payload: { nivel: 'LIBERADO', motivo: 'pagou' } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/teste-leitura', headers: H })).statusCode, 200);
    const proprio = await app.inject({ method: 'POST', url: `/plataforma/empresas/${empAdmin.id}/bloqueio`, headers: HA, payload: { nivel: 'BLOQUEADO', motivo: 'teste' } });
    assert.equal(proprio.statusCode, 409, 'não bloqueia a empresa do dono');

    // Tabela de preços editável, com histórico, e recálculo dos clientes.
    const precos = (await app.inject({ method: 'GET', url: '/plataforma/precos', headers: HA })).json();
    const tabela = structuredClone(precos.tabela);
    tabela.planos.ESSENCIAL.lojaExtra = [{ ate: null, preco: 109.9 }];
    const salvar = await app.inject({ method: 'PUT', url: '/plataforma/precos', headers: HA, payload: { tabela, motivo: 'reajuste', recalcularClientes: true } });
    assert.equal(salvar.statusCode, 200, salvar.body);
    assert.equal(Number((await prisma.assinatura.findUnique({ where: { empresaId } }))!.valorMensal), 369.6);
    const precos2 = (await app.inject({ method: 'GET', url: '/plataforma/precos', headers: HA })).json();
    assert.equal(precos2.tabela.planos.ESSENCIAL.lojaExtra[0].preco, 109.9);
    assert.equal(precos2.historico[0].motivo, 'reajuste');

    // Avisos aos clientes.
    const av = await app.inject({ method: 'POST', url: '/plataforma/avisos', headers: HA, payload: { titulo: 'Manutenção domingo', texto: 'O sistema fica fora das 2h às 3h.', nivel: 'ALERTA' } });
    assert.equal(av.statusCode, 200, av.body);
    const doCliente = (await app.inject({ method: 'GET', url: '/assinatura/avisos', headers: H })).json();
    assert.ok(doCliente.some((x: any) => x.titulo === 'Manutenção domingo'));
    assert.equal(doCliente[0].criadoPor, undefined);
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/avisos/${av.json().id}/encerrar`, headers: HA })).statusCode, 200);
    assert.ok(!(await app.inject({ method: 'GET', url: '/assinatura/avisos', headers: H })).json().some((x: any) => x.id === av.json().id));

    // Anotação, 2ª via, cobranças e duas etapas.
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/empresas/${empresaId}/notas`, headers: HA, payload: { texto: 'Ligar dia 10 para oferecer o Completo.' } })).statusCode, 200);
    const ficha2 = (await app.inject({ method: 'GET', url: `/plataforma/empresas/${empresaId}`, headers: HA })).json();
    assert.equal(ficha2.notas[0].texto, 'Ligar dia 10 para oferecer o Completo.');
    assert.ok(ficha2.historico.some((h: any) => /loja com café/.test(h.contexto)));
    assert.equal(ficha2.pagamentos.length, 1);
    const cob = (await app.inject({ method: 'GET', url: '/plataforma/cobrancas', headers: HA })).json();
    assert.ok(cob.some((c: any) => c.empresaId === empresaId));
    const dona = ficha2.usuarios[0];
    await prisma.usuario.update({ where: { id: dona.id }, data: { doisFatoresAtivoEm: new Date(), doisFatoresSegredo: 'cifrado' } });
    assert.equal((await app.inject({ method: 'POST', url: `/plataforma/empresas/${empresaId}/usuarios/${dona.id}/reiniciar-duas-etapas`, headers: HA, payload: { motivo: 'perdeu o celular' } })).statusCode, 200);
    assert.equal((await prisma.usuario.findUnique({ where: { id: dona.id } }))!.doisFatoresAtivoEm, null);
    const hist = (await app.inject({ method: 'GET', url: '/plataforma/historico', headers: HA })).json();
    assert.ok(hist.some((h: any) => /perdeu o celular/.test(h.oQue)));
  } finally {
    process.env = envAntes;
    definirChamadorAsaasPlataforma(null);
    esquecerAcesso();
    esquecerTabela();
    esquecerAvisos();
    await prisma.configPlataforma.deleteMany({ where: { chave: 'precos' } });
    await prisma.configPlataformaHistorico.deleteMany({ where: { chave: 'precos' } });
    await prisma.avisoPlataforma.deleteMany({ where: { titulo: 'Manutenção domingo' } });
    for (const id of empresasCriadas) {
      await prisma.auditoria.deleteMany({ where: { empresaId: id } });
      await prisma.notaPlataforma.deleteMany({ where: { empresaClienteId: id } });
      const a = await prisma.assinatura.findUnique({ where: { empresaId: id } });
      if (a) await prisma.pagamento.deleteMany({ where: { assinaturaId: a.id } });
      await prisma.assinatura.deleteMany({ where: { empresaId: id } });
      await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } });
      await prisma.sessaoLogin.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.usuario.deleteMany({ where: { empresaId: id } });
      await prisma.categoria.deleteMany({ where: { empresaId: id } });
      await prisma.estoque.deleteMany({ where: { empresaId: id } }).catch(() => undefined);
      await prisma.filial.deleteMany({ where: { empresaId: id } });
      await prisma.empresa.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await prisma.auditoria.deleteMany({ where: { entidade: 'ConfigPlataforma', contexto: { contains: 'reajuste' } } });
    await app.close();
  }
});
