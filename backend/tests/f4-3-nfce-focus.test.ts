/**
 * Fase 4, plano 3 — NFC-e pela Focus NFe, com o provedor SIMULADO (nenhuma nota real).
 *  - nota autorizada (com chave, DANFE e QR Code) e idempotente: emitir de novo não reenvia;
 *  - nota rejeitada pode ser reenviada com a mesma referência depois de corrigir;
 *  - timeout vira "desconhecido" e é CONSULTADO antes de qualquer reenvio;
 *  - dado fiscal faltando não é inventado (PENDENTE_DADOS diz o que falta);
 *  - cancelamento com justificativa; outra empresa não vê; sem provedor = 503; permissão;
 *  - emissão automática depois da venda do PDV, sem a venda esperar pela nota.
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
import { fiscalRoutes } from '../src/modules/fiscal/fiscal.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { definirProvedorFiscalDeTeste, type ProvedorFiscal, type RespostaFiscal } from '../src/modules/fiscal/nfce.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('3: NFC-e pela Focus NFe (simulada) — autoriza, rejeita, consulta antes de reenviar, cancela', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  // "Focus" simulada: guarda as notas por referência. `proxima` decide a resposta do próximo envio.
  const notas = new Map<string, { status: 'autorizado' | 'cancelado'; nota: any }>();
  const envios: Array<{ ref: string; nota: any }> = [];
  let proxima: 'autoriza' | 'rejeita' | 'timeout_mas_autorizou' = 'autoriza';
  let automatico = false;
  const autorizada = (ref: string): RespostaFiscal => ({ situacao: 'autorizado', numero: '1', serie: '1', chave: `3526${ref.replace(/\D/g, '').padEnd(40, '0').slice(0, 40)}`, protocolo: '135260000000001', urlXml: 'https://homologacao.focusnfe.com.br/x.xml', urlDanfe: 'https://homologacao.focusnfe.com.br/d.html', qrcodeUrl: 'https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=1', urlConsulta: 'https://www.homologacao.nfce.fazenda.sp.gov.br/consulta' });
  const simulado: ProvedorFiscal = {
    ambiente: 'HOMOLOGACAO',
    get emitirAutomatico() { return automatico; },
    async emitir(ref, nota) {
      envios.push({ ref, nota });
      if (proxima === 'rejeita') return { situacao: 'rejeitado', mensagem: 'Rejeição 778: Informado NCM inexistente' };
      notas.set(ref, { status: 'autorizado', nota });
      if (proxima === 'timeout_mas_autorizou') return { situacao: 'desconhecido', mensagem: 'timeout' };
      return autorizada(ref);
    },
    async consultar(ref) {
      const n = notas.get(ref);
      if (!n) return { situacao: 'nao_encontrado' };
      return n.status === 'cancelado' ? { ...autorizada(ref), situacao: 'cancelado' } : autorizada(ref);
    },
    async cancelar(ref) {
      const n = notas.get(ref);
      if (!n) return { situacao: 'rejeitado', mensagem: 'nota não encontrada' };
      n.status = 'cancelado';
      return { ...autorizada(ref), situacao: 'cancelado' };
    },
  } as ProvedorFiscal;
  const comFocus = new Set<string>();
  definirProvedorFiscalDeTeste((empresaId) => (comFocus.has(empresaId) ? simulado : null));

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fiscalRoutes);
  await app.register(pdvRoutes);
  await app.register(vendasRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `3 ${nome} ${suf}`, cnpj: generateRandomValidCnpj(), regimeTributario: 'SIMPLES_NACIONAL' } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `3-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    const caixaOp = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Operador ${nome}`, email: `3-op-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café ${nome} ${suf}`, sku: `3-${nome}-${suf}`, custo: 1, precoVenda: 10, unidade: 'UN', status: 'ATIVO', ncm: '09012100' } });
    await prisma.produtoFiscal.create({ data: { empresaId: empresa.id, produtoId: produto.id, origemMercadoria: 0, cfopSaida: '5102', csosn: '102', cstPis: '49', cstCofins: '49' } });
    const semNcm = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Sem NCM ${nome} ${suf}`, sku: `3-sn-${nome}-${suf}`, custo: 1, precoVenda: 5, unidade: 'UN', status: 'ATIVO' } });
    for (const p of [produto, semNcm]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: filial.id, produtoId: p.id, quantidade: 100, valorTotal: 100 } });
    return { empresa, filial, gerente, caixaOp, produto, semNcm };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  comFocus.add(X.empresa.id);
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });
  const caixas = new Map<string, string>();
  for (const E of [X, Y]) {
    const r = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(E.gerente), payload: { filialId: E.filial.id, fundoTroco: 0 } });
    assert.equal(r.statusCode, 200, r.body);
    caixas.set(E.empresa.id, r.json().id);
  }
  let n = 0;
  const vender = async (E: typeof X, itens: Array<[string, number]>, total: number, desconto = 0) => {
    const r = await app.inject({
      method: 'POST', url: '/vendas', headers: { ...h(E.gerente), 'x-idempotency-key': `3-${suf}-${++n}` },
      payload: { filialId: E.filial.id, caixaId: caixas.get(E.empresa.id), formaPagamento: 'DINHEIRO', origem: 'PDV', desconto, itens: itens.map(([produtoId, quantidade]) => ({ produtoId, quantidade, desconto: 0 })), pagamentos: [{ forma: 'DINHEIRO', valor: total, valorRecebido: total + 5 }] },
    });
    assert.equal(r.statusCode, 201, r.body);
    return (r.json().id ?? r.json().venda?.id) as string;
  };
  const emitir = (u: any, vendaId: string) => app.inject({ method: 'POST', url: `/fiscal/vendas/${vendaId}/nfce`, headers: h(u), payload: {} });

  try {
    // 1) Autorizada: chave, DANFE e QR Code gravados; a nota fecha com o total (desconto rateado) e o troco.
    const v1 = await vender(X, [[X.produto.id, 3]], 28, 2);
    const e1 = await emitir(X.gerente, v1);
    assert.equal(e1.statusCode, 200, e1.body);
    assert.equal(e1.json().status, 'AUTORIZADO');
    assert.ok(e1.json().chave && e1.json().urlDanfe && e1.json().qrcodeUrl);
    const nota = envios[0].nota;
    const liquido = nota.items.reduce((s: number, i: any) => s + i.valor_bruto - (i.valor_desconto ?? 0), 0);
    assert.equal(Math.round(liquido * 100), 2800);
    assert.equal(nota.items[0].codigo_ncm, '09012100');
    assert.equal(nota.items[0].icms_situacao_tributaria, '102');
    assert.deepEqual(nota.formas_pagamento, [{ forma_pagamento: '01', valor_pagamento: 33 }]);
    assert.equal(nota.valor_troco, 5);
    // Emitir de novo não reenvia.
    assert.equal((await emitir(X.gerente, v1)).json().status, 'AUTORIZADO');
    assert.equal(envios.length, 1);
    // Próxima fase · item 6 — o PDV busca a nota para o cupom: chave, protocolo e QR (imagem) da URL da SEFAZ.
    const cupomNota = await app.inject({ method: 'GET', url: `/pdv/vendas/${v1}/nfce-cupom`, headers: h(X.gerente) });
    assert.equal(cupomNota.statusCode, 200, cupomNota.body);
    assert.equal(cupomNota.json().status, 'AUTORIZADO');
    assert.equal(cupomNota.json().chave, e1.json().chave);
    assert.equal(cupomNota.json().protocolo, '135260000000001');
    assert.match(cupomNota.json().qrcode, /^data:image\/png;base64,/);
    assert.equal((await app.inject({ method: 'GET', url: `/pdv/vendas/${v1}/nfce-cupom`, headers: h(Y.gerente) })).statusCode, 404, 'outra empresa');

    // 2) Rejeitada: fica REJEITADO com o motivo; reenviar (mesma referência) autoriza.
    proxima = 'rejeita';
    const v2 = await vender(X, [[X.produto.id, 1]], 10);
    const e2 = (await emitir(X.gerente, v2)).json();
    assert.equal(e2.status, 'REJEITADO');
    assert.match(e2.mensagem, /778/);
    proxima = 'autoriza';
    assert.equal((await emitir(X.gerente, v2)).json().status, 'AUTORIZADO');
    assert.equal(envios.at(-1)!.ref, envios.at(-2)!.ref, 'mesma referência no reenvio');

    // 3) Timeout: fica DESCONHECIDO; a próxima ação CONSULTA e acha a nota, sem reenviar.
    proxima = 'timeout_mas_autorizou';
    const v3 = await vender(X, [[X.produto.id, 1]], 10);
    assert.equal((await emitir(X.gerente, v3)).json().status, 'DESCONHECIDO');
    const antes = envios.length;
    proxima = 'autoriza';
    assert.equal((await emitir(X.gerente, v3)).json().status, 'AUTORIZADO');
    assert.equal(envios.length, antes, 'não reenviou: consultou');

    // 4) Dado fiscal faltando: não inventa, diz o que falta.
    const v4 = await vender(X, [[X.semNcm.id, 1]], 5);
    const e4 = (await emitir(X.gerente, v4)).json();
    assert.equal(e4.status, 'PENDENTE_DADOS');
    assert.match(e4.mensagem, /NCM/);
    assert.match(e4.mensagem, /CFOP/);

    // 5) Cancelamento: justificativa curta é recusada; com justificativa, CANCELADO.
    const doc1 = e1.json().id;
    const curta = await app.inject({ method: 'POST', url: `/fiscal/documentos/${doc1}/cancelar`, headers: h(X.gerente), payload: { justificativa: 'erro' } });
    assert.equal(curta.statusCode, 422);
    const canc = await app.inject({ method: 'POST', url: `/fiscal/documentos/${doc1}/cancelar`, headers: h(X.gerente), payload: { justificativa: 'Venda digitada em duplicidade no caixa' } });
    assert.equal(canc.statusCode, 200, canc.body);
    assert.equal(canc.json().status, 'CANCELADO');

    // 6) Isolamento, permissão e empresa sem provedor.
    assert.equal((await app.inject({ method: 'GET', url: `/fiscal/vendas/${v1}/nfce`, headers: h(Y.gerente) })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/documentos/${doc1}/consultar`, headers: h(Y.gerente) })).statusCode, 404);
    assert.equal((await emitir(Y.gerente, v1)).statusCode, 404, 'venda de outra empresa');
    const vy = await vender(Y, [[Y.produto.id, 1]], 10);
    assert.equal((await emitir(Y.gerente, vy)).statusCode, 503);
    assert.equal((await emitir(X.caixaOp, v2)).statusCode, 403, 'operador sem permissão fiscal');
    const lista = (await app.inject({ method: 'GET', url: '/fiscal/documentos', headers: h(X.gerente) })).json();
    assert.equal(lista.length, 4);
    assert.equal((await app.inject({ method: 'GET', url: '/fiscal/documentos', headers: h(Y.gerente) })).json().length, 0);

    // 7) Emissão automática depois da venda do PDV (a venda responde sem esperar a nota).
    automatico = true;
    const v5 = await vender(X, [[X.produto.id, 1]], 10);
    let auto: any = null;
    for (let i = 0; i < 50 && auto?.status !== 'AUTORIZADO'; i++) {
      auto = await prisma.fiscalDocumento.findFirst({ where: { empresaId: X.empresa.id, vendaId: v5 } });
      if (auto?.status !== 'AUTORIZADO') await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(auto?.status, 'AUTORIZADO');
  } finally {
    automatico = false;
    definirProvedorFiscalDeTeste(null);
    await app.close();
    for (const empresaId of empresas) {
      const vendas = await prisma.venda.findMany({ where: { empresaId }, select: { id: true } });
      const ids = vendas.map((v) => v.id);
      const cx = await prisma.caixa.findMany({ where: { empresaId }, select: { id: true } });
      await prisma.fiscalEvento.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.fiscalDocumento.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.produtoFiscal.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.movimentacaoCaixa.deleteMany({ where: { caixaId: { in: cx.map((c) => c.id) } } }).catch(() => undefined);
      await prisma.vendaPagamento.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.idempotencyKey.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.financeiro.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.estoqueMovimentacao.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }).catch(() => undefined);
      await prisma.venda.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.indicadorDiario.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.caixa.deleteMany({ where: { empresaId } }).catch(() => undefined);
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
