/**
 * Fase 2 com banco: SPED e apuração a partir de uma NFC-e real do NEXUS (Focus simulada), cadastro do
 * certificado A1 na revenda Focus (servidor local que responde como a Focus; o certificado não é
 * gravado), e o Financeiro (baixa/estorno idempotentes, pagamento duplicado, valor divergente,
 * recorrência e cartão × extrato).
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { fiscalRoutes } from '../src/modules/fiscal/fiscal.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { financeiroAvancadoRoutes } from '../src/modules/financeiro/financeiro-avancado.routes.js';
import { definirProvedorFiscalDeTeste, type ProvedorFiscal, type RespostaFiscal } from '../src/modules/fiscal/nfce.service.js';
import { aplicarPagamento } from '../src/modules/integracoes/central/cobrancas.service.js';
import { gerarRecorrencias } from '../src/modules/financeiro/financeiro-avancado.service.js';
import { conferirArquivo } from '../src/modules/fiscal/sped/formato.js';
import { LEIAUTE_EFD_ICMS_IPI } from '../src/modules/fiscal/sped/efd-icms-ipi.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('Fase 2 com banco: SPED, revenda Focus e Financeiro', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  process.env.SPED_SEM_CONSULTA_CEP = '1';
  const enviados: any[] = [];
  const autorizada = (ref: string): RespostaFiscal => ({ situacao: 'autorizado', numero: String(enviados.length), serie: '1', chave: `4126${String(enviados.length).padStart(40, '0')}`, protocolo: '1' });
  const simulado = { ambiente: 'HOMOLOGACAO', emitirAutomatico: false,
    async emitir(ref: string, nota: any) { enviados.push(nota); return autorizada(ref); },
    async consultar(ref: string) { return autorizada(ref); }, async cancelar(ref: string) { return { ...autorizada(ref), situacao: 'cancelado' }; } } as unknown as ProvedorFiscal;
  const comFocus = new Set<string>();
  definirProvedorFiscalDeTeste((id) => (comFocus.has(id) ? simulado : null));

  // "Focus" de revenda local: registra o que chegou; recusa senha "errada".
  const recebidos: any[] = [];
  const focus = http.createServer((req, res) => {
    let corpo = ''; req.on('data', (c) => (corpo += c));
    req.on('end', () => {
      const j = JSON.parse(corpo || '{}');
      recebidos.push({ metodo: req.method, url: req.url, auth: req.headers.authorization, corpo: j });
      res.setHeader('Content-Type', 'application/json');
      if (j.senha_certificado === 'errada') { res.statusCode = 422; return res.end(JSON.stringify({ mensagem: 'Certificado inválido ou senha incorreta' })); }
      res.end(JSON.stringify({ id: 777, token_producao: 'tok-prod-xyz', token_homologacao: 'tok-hom-xyz', certificado_valido_ate: '2027-10-01T00:00:00-03:00', certificado_cnpj: j.cnpj }));
    });
  });
  await new Promise<void>((r) => focus.listen(0, '127.0.0.1', () => r()));
  const porta = (focus.address() as any).port;
  process.env.FOCUS_REVENDA_URL = `http://127.0.0.1:${porta}`;
  process.env.FOCUS_REVENDA_TOKEN = 'revenda-teste';

  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of [fiscalRoutes, vendasRoutes, pdvRoutes, financeiroAvancadoRoutes]) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const cnpj = generateRandomValidCnpj();
  const empresa = await prisma.empresa.create({ data: { nome: `F2S ${suf}`, razaoSocial: `F2S ${suf} LTDA`, cnpj, regimeTributario: 'REGIME_NORMAL', estado: 'PR', cidade: 'Londrina', endereco: 'Rua A, 1', cep: '86010000', inscricaoEstadual: '9012345678', codigoMunicipio: '4113700' } });
  const outra = await prisma.empresa.create({ data: { nome: `F2S outra ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresas = [empresa.id, outra.id];
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Centro', estado: 'PR', cidade: 'Londrina' } });
  const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: 'Gerente', email: `f2s-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
  const outroUser = await prisma.usuario.create({ data: { empresaId: outra.id, nome: 'Outro', email: `f2s-o-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Arroz ${suf}`, sku: `f2s-${suf}`, custo: 10, precoVenda: 50, unidade: 'UN', status: 'ATIVO', ncm: '10063021' } });
  await prisma.produtoFiscal.create({ data: { empresaId: empresa.id, produtoId: produto.id, origemMercadoria: 0, cfopSaida: '5102', cstIcms: '00', aliquotaIcms: 18, cstPis: '01', aliquotaPis: 0.65, cstCofins: '01', aliquotaCofins: 3 } });
  await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: produto.id, quantidade: 100, valorTotal: 1000 } });
  comFocus.add(empresa.id);
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });

  try {
    // ---------- SPED: venda com NFC-e (regime normal: ICMS 18%, PIS 0,65%, COFINS 3% destacados)
    const cx = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(gerente), payload: { filialId: filial.id, fundoTroco: 0 } });
    const v = await app.inject({ method: 'POST', url: '/vendas', headers: { ...h(gerente), 'x-idempotency-key': `f2s-${suf}` }, payload: { filialId: filial.id, caixaId: cx.json().id, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: produto.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 100 }] } });
    assert.equal(v.statusCode, 201, v.body);
    const vendaId = v.json().id ?? v.json().venda?.id;
    const nf = await app.inject({ method: 'POST', url: `/fiscal/vendas/${vendaId}/nfce`, headers: h(gerente), payload: {} });
    assert.equal(nf.json().status, 'AUTORIZADO', nf.body);
    const item = enviados.at(-1).items[0];
    assert.equal(item.icms_base_calculo, 100);
    assert.equal(item.icms_valor, 18);
    assert.equal(item.pis_valor, 0.65);
    assert.equal(item.cofins_valor, 3);

    const agora = new Date(Date.now() - 3 * 3600_000);
    const mes = `${agora.getUTCFullYear()}-${String(agora.getUTCMonth() + 1).padStart(2, '0')}`;
    const ap = await app.inject({ method: 'GET', url: `/fiscal/apuracao/${mes}`, headers: h(gerente) });
    assert.equal(ap.statusCode, 200, ap.body);
    assert.equal(ap.json().icms.debitos, 18);
    assert.equal(ap.json().pisCofins.cofins, 3);
    assert.equal(ap.json().porCfop[0].cfop, '5102');

    // Sem contador: 422 com a lista do que falta; com "forcar" baixa assim mesmo para conferir no PVA.
    const sem = await app.inject({ method: 'GET', url: `/fiscal/sped/icms-ipi/${mes}?filialId=${filial.id}`, headers: h(gerente) });
    assert.equal(sem.statusCode, 422, sem.body);
    assert.ok(sem.json().erros.some((e: string) => /contador/.test(e)));
    const cfg = await app.inject({ method: 'PUT', url: '/fiscal/configuracao-sped', headers: h(gerente), payload: { spedPerfil: 'A', contador: { nome: 'Contadora Teste', cpf: '123.456.789-09', crc: 'PR-012345', codigoMunicipio: '4113700' } } });
    assert.equal(cfg.statusCode, 200, cfg.body);
    // Ainda falta o código de receita do ICMS (há ICMS a recolher): baixa com "forcar".
    const falta = await app.inject({ method: 'GET', url: `/fiscal/sped/icms-ipi/${mes}?filialId=${filial.id}`, headers: h(gerente) });
    assert.deepEqual(falta.json().erros, ['Código de receita do ICMS (Central › Focus NFe › avançadas) para o registro E116.']);
    const arq = await app.inject({ method: 'GET', url: `/fiscal/sped/icms-ipi/${mes}?filialId=${filial.id}&forcar=1`, headers: h(gerente) });
    assert.equal(arq.statusCode, 200, arq.body);
    assert.equal(arq.headers['x-pendencias'], '1');
    assert.deepEqual(conferirArquivo(arq.body, LEIAUTE_EFD_ICMS_IPI), []);
    assert.match(arq.body, /\|C100\|1\|0\|\|65\|00\|1\|/);
    assert.match(arq.body, /\|C190\|000\|5102\|18,00\|100,00\|100,00\|18,00\|/);
    assert.match(arq.body, /\|E110\|18,00\|/);
    const hist = await app.inject({ method: 'GET', url: '/fiscal/apuracoes?tipo=EFD_ICMS_IPI', headers: h(gerente) });
    assert.equal(hist.json().length, 3, 'toda geração fica no histórico (rastreabilidade)');
    const contrib = await app.inject({ method: 'GET', url: `/fiscal/sped/contribuicoes/${mes}`, headers: h(gerente) });
    assert.equal(contrib.statusCode, 200, contrib.body);
    assert.match(contrib.body, /\|M210\|51\|100,00\|100,00\|/);
    assert.equal((await app.inject({ method: 'GET', url: '/fiscal/apuracoes', headers: h(outroUser) })).json().length, 0, 'outra empresa não vê');

    // ---------- Revenda Focus: certificado vai para a Focus e NÃO fica no banco
    const pfx = Buffer.concat([Buffer.from([0x30, 0x82]), randomBytes(1200)]).toString('base64');
    const ruim = await app.inject({ method: 'POST', url: '/fiscal/certificado', headers: h(gerente), payload: { certificadoBase64: pfx, senha: 'errada' } });
    assert.equal(ruim.statusCode, 422, ruim.body);
    const ok = await app.inject({ method: 'POST', url: '/fiscal/certificado', headers: h(gerente), payload: { certificadoBase64: pfx, senha: 'senha-do-a1' } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().focusEmpresaId, '777');
    assert.equal(recebidos.at(-1).metodo, 'POST');
    assert.equal(recebidos.at(-1).corpo.cnpj, cnpj.replace(/\D/g, ''));
    assert.equal(recebidos.at(-1).corpo.arquivo_certificado_base64, pfx);
    assert.match(String(recebidos.at(-1).auth), /^Basic /);
    const reg = await prisma.integracaoExterno.findFirst({ where: { empresaId: empresa.id, tipo: 'FOCUS_NFE' } });
    const tudo = JSON.stringify(reg) + JSON.stringify(await prisma.auditoria.findMany({ where: { empresaId: empresa.id } })) + JSON.stringify(await prisma.integracaoEvento.findMany({ where: { empresaId: empresa.id } }));
    assert.ok(!tudo.includes(pfx.slice(0, 60)), 'certificado não gravado');
    assert.ok(!tudo.includes('senha-do-a1'), 'senha não gravada');
    assert.ok(!tudo.includes('tok-hom-xyz'), 'token só cifrado');
    assert.equal((reg!.config as any).certificadoValidoAte, '2027-10-01T00:00:00-03:00');
    const ren = await app.inject({ method: 'POST', url: '/fiscal/certificado', headers: h(gerente), payload: { certificadoBase64: pfx, senha: 'senha-do-a1' } });
    assert.equal(ren.json().renovado, true);
    assert.equal(recebidos.at(-1).metodo, 'PUT');
    assert.equal(recebidos.at(-1).url, '/v2/empresas/777');
    const sit = await app.inject({ method: 'GET', url: '/fiscal/certificado', headers: h(gerente) });
    assert.equal(sit.json().situacao, 'OK');

    // ---------- Financeiro: baixa idempotente, duplicado, divergente, estorno
    const titulo = await prisma.financeiro.create({ data: { empresaId: empresa.id, tipo: 'RECEITA', categoria: 'vendas', descricao: 'Boleto cliente', valor: 150, status: 'PENDENTE', cobrancaProvedor: 'ASAAS', cobrancaId: 'pay_1' } });
    const pg = { provedor: 'ASAAS' as const, pago: true, valor: 150, statusProvedor: 'RECEIVED' };
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_1' })).resultado, 'BAIXADO');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_1' })).resultado, 'JA_BAIXADO', 'aviso repetido');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_2' })).resultado, 'PAGAMENTO_DUPLICADO');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_2' })).resultado, 'PAGAMENTO_DUPLICADO');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_3', valor: 140 })).resultado, 'VALOR_DIVERGENTE');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_2', estornado: true, statusProvedor: 'REFUNDED' })).resultado, 'ESTORNO_SEM_BAIXA', 'estorno do pagamento duplicado não reabre o título');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_1', estornado: true, statusProvedor: 'REFUNDED' })).resultado, 'ESTORNADO');
    assert.equal((await aplicarPagamento(empresa.id, titulo.id, { ...pg, idPagamento: 'pay_1', estornado: true, statusProvedor: 'REFUNDED' })).resultado, 'ESTORNO_SEM_BAIXA');
    assert.equal((await prisma.financeiro.findUnique({ where: { id: titulo.id } }))!.status, 'PENDENTE');
    const h1 = await app.inject({ method: 'GET', url: `/financeiro/${titulo.id}/historico`, headers: h(gerente) });
    assert.deepEqual(h1.json().map((x: any) => x.tipo), ['BAIXA', 'DUPLICADO', 'VALOR_DIVERGENTE', 'ESTORNO']);
    assert.equal((await app.inject({ method: 'GET', url: `/financeiro/${titulo.id}/historico`, headers: h(outroUser) })).statusCode, 404);

    // ---------- Recorrência: gera até o mês seguinte, uma vez por competência
    const ini = new Date(); ini.setUTCMonth(ini.getUTCMonth() - 2);
    const inicio = `${ini.getUTCFullYear()}-${String(ini.getUTCMonth() + 1).padStart(2, '0')}`;
    const rec = await app.inject({ method: 'POST', url: '/financeiro/recorrencias', headers: h(gerente), payload: { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'Aluguel loja', valor: 2500, diaVencimento: 10, inicio } });
    assert.equal(rec.statusCode, 201, rec.body);
    assert.equal(rec.json().lancamentosGerados, 4, 'dois meses atrás, mês passado, este e o próximo');
    await gerarRecorrencias(empresa.id);
    await gerarRecorrencias(empresa.id);
    assert.equal(await prisma.financeiro.count({ where: { empresaId: empresa.id, recorrenciaId: rec.json().id } }), 4);

    // ---------- Cartão × extrato: venda de R$ 100 no débito, taxa 2% → R$ 98 em D+1
    await prisma.adquirente.create({ data: { empresaId: empresa.id, nome: 'Adquirente X', taxaDebito: 2, taxaCredito: 4, prazoDebitoDias: 1, prazoCreditoDias: 30, padrao: true } });
    const conta = await prisma.contaBancaria.create({ data: { empresaId: empresa.id, nome: 'Banco' } });
    const imp = await prisma.extratoImportacao.create({ data: { empresaId: empresa.id, contaId: conta.id, arquivoNome: 'x.ofx', formato: 'OFX', linhasNovas: 1, linhasRepetidas: 0, importadoPorId: gerente.id } });
    // A maquininha não existe no teste: o pagamento da venda passa a ser de cartão de débito (dado de teste).
    await prisma.vendaPagamento.updateMany({ where: { vendaId }, data: { forma: 'CARTAO_DEBITO' } });
    const venda = await prisma.venda.findUniqueOrThrow({ where: { id: vendaId } });
    await prisma.extratoLinha.create({ data: { empresaId: empresa.id, contaId: conta.id, importacaoId: imp.id, data: new Date(venda.createdAt.getTime() + 86_400_000), descricao: 'CRED ADQUIRENTE X', valor: 98, hash: `h-${suf}` } });
    const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const amanha = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const cc = await app.inject({ method: 'GET', url: `/financeiro/conciliacao-cartao?de=${hoje}&ate=${amanha}`, headers: h(gerente) });
    assert.equal(cc.statusCode, 200, cc.body);
    assert.equal(cc.json().dias[0].esperado, 98);
    assert.equal(cc.json().dias[0].status, 'CONCILIADO');
    const div = await app.inject({ method: 'GET', url: `/financeiro/divergencias?de=${hoje}&ate=${amanha}`, headers: h(gerente) });
    assert.equal(div.json().totais.duplicados, 1);
    assert.equal(div.json().totais.valorDivergente, 1);
  } finally {
    definirProvedorFiscalDeTeste(null);
    delete process.env.FOCUS_REVENDA_URL; delete process.env.FOCUS_REVENDA_TOKEN;
    focus.close();
    await app.close();
    for (const empresaId of empresas) {
      const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      for (const del of [
        () => prisma.apuracaoFiscal.deleteMany({ where: { empresaId } }), () => prisma.financeiroMovimento.deleteMany({ where: { empresaId } }),
        () => prisma.financeiro.deleteMany({ where: { empresaId } }), () => prisma.financeiroRecorrencia.deleteMany({ where: { empresaId } }),
        () => prisma.extratoLinha.deleteMany({ where: { empresaId } }), () => prisma.extratoImportacao.deleteMany({ where: { empresaId } }),
        () => prisma.contaBancaria.deleteMany({ where: { empresaId } }), () => prisma.adquirente.deleteMany({ where: { empresaId } }),
        () => prisma.integracaoEvento.deleteMany({ where: { empresaId } }), () => prisma.integracaoExterno.deleteMany({ where: { empresaId } }),
        () => prisma.fiscalEvento.deleteMany({ where: { empresaId } }), () => prisma.fiscalDocumento.deleteMany({ where: { empresaId } }),
        () => prisma.produtoFiscal.deleteMany({ where: { empresaId } }), () => prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }),
        () => prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.idempotencyKey.deleteMany({ where: { empresaId } }),
        () => prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }), () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }),
        () => prisma.venda.deleteMany({ where: { empresaId } }), () => prisma.indicadorDiario.deleteMany({ where: { empresaId } }),
        () => prisma.caixa.deleteMany({ where: { empresaId } }), () => prisma.estoque.deleteMany({ where: { empresaId } }),
        () => prisma.produto.deleteMany({ where: { empresaId } }), () => prisma.auditoria.deleteMany({ where: { empresaId } }),
        () => prisma.permissao.deleteMany({ where: { usuario: { empresaId } } }), () => prisma.usuario.deleteMany({ where: { empresaId } }),
        () => prisma.filial.deleteMany({ where: { empresaId } }), () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
      ]) await del().catch(() => undefined);
    }
  }
});
