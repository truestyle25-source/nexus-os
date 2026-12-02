/**
 * Próxima fase · item 7 — NF-e (modelo 55) para empresa, pela Focus NFe SIMULADA (nenhuma nota real).
 *  - cadastro incompleto do destinatário → PENDENTE_DADOS dizendo o que falta (nada inventado);
 *  - cliente contribuinte: destinatário completo, CFOP 6xxx em outro estado, consumidor_final 0, rota /v2/nfe;
 *  - não contribuinte de outro estado (DIFAL) não é emitida;
 *  - venda com NFC-e autorizada não recebe NF-e (e vice-versa); NFC-e automática não sai para contribuinte.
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

test('7: NF-e para empresa (Focus simulada) — destinatário, CFOP interestadual, DIFAL e uma nota por venda', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  // "Focus" simulada: guarda as notas por referência. `proxima` decide a resposta do próximo envio.
  const notas = new Map<string, { status: 'autorizado' | 'cancelado'; nota: any }>();
  const envios: Array<{ ref: string; nota: any; modelo?: string }> = [];
  let proxima: 'autoriza' | 'rejeita' | 'timeout_mas_autorizou' = 'autoriza';
  let automatico = false;
  const autorizada = (ref: string): RespostaFiscal => ({ situacao: 'autorizado', numero: '1', serie: '1', chave: `3526${ref.replace(/\D/g, '').padEnd(40, '0').slice(0, 40)}`, protocolo: '135260000000001', urlXml: 'https://homologacao.focusnfe.com.br/x.xml', urlDanfe: 'https://homologacao.focusnfe.com.br/d.html', qrcodeUrl: 'https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=1', urlConsulta: 'https://www.homologacao.nfce.fazenda.sp.gov.br/consulta' });
  const simulado: ProvedorFiscal = {
    ambiente: 'HOMOLOGACAO',
    get emitirAutomatico() { return automatico; },
    async emitir(ref, nota, modelo) {
      envios.push({ ref, nota, modelo } as any);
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
    const empresa = await prisma.empresa.create({ data: { nome: `7 ${nome} ${suf}`, cnpj: generateRandomValidCnpj(), regimeTributario: 'SIMPLES_NACIONAL', estado: 'SP' } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} F1` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `7-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    const caixaOp = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Operador ${nome}`, email: `7-op-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar'].map((acao) => ({ modulo: 'pdv', acao, permitido: true })) } } });
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café ${nome} ${suf}`, sku: `7-${nome}-${suf}`, custo: 1, precoVenda: 10, unidade: 'UN', status: 'ATIVO', ncm: '09012100' } });
    await prisma.produtoFiscal.create({ data: { empresaId: empresa.id, produtoId: produto.id, origemMercadoria: 0, cfopSaida: '5102', csosn: '102', cstPis: '49', cstCofins: '49' } });
    const semNcm = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Sem NCM ${nome} ${suf}`, sku: `7-sn-${nome}-${suf}`, custo: 1, precoVenda: 5, unidade: 'UN', status: 'ATIVO' } });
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
  const vender = async (E: typeof X, clienteId: string | null) => {
    const r = await app.inject({
      method: 'POST', url: '/vendas', headers: { ...h(E.gerente), 'x-idempotency-key': `7-${suf}-${++n}` },
      payload: { filialId: E.filial.id, caixaId: caixas.get(E.empresa.id), ...(clienteId ? { clienteId } : {}), formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: E.produto.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 20 }] },
    });
    assert.equal(r.statusCode, 201, r.body);
    return (r.json().id ?? r.json().venda?.id) as string;
  };
  const nfe = (vendaId: string) => app.inject({ method: 'POST', url: `/fiscal/vendas/${vendaId}/nfe`, headers: h(X.gerente), payload: {} });
  const cliente = (dados: Record<string, unknown>) => prisma.cliente.create({ data: { empresaId: X.empresa.id, nome: `Mercado ${suf}`, documento: generateRandomValidCnpj(), ...dados } });
  const enderecoRJ = { cep: '20040002', logradouro: 'Av. Rio Branco', numeroEndereco: '100', bairro: 'Centro', municipio: 'Rio de Janeiro', uf: 'RJ' };

  try {
    // 1) Cliente com CNPJ e sem endereço: não envia, diz o que falta.
    const incompleto = await cliente({});
    const v1 = await vender(X, incompleto.id);
    const r1 = await nfe(v1);
    assert.equal(r1.statusCode, 200, r1.body);
    assert.equal(r1.json().status, 'PENDENTE_DADOS');
    assert.match(r1.json().mensagem, /UF do cliente/);
    assert.match(r1.json().mensagem, /situação do cliente no ICMS/);
    assert.equal(envios.length, 0);

    // 2) Contribuinte de outro estado: NF-e autorizada, destinatário completo, CFOP 6102, rota de NF-e.
    const contrib = await cliente({ ...enderecoRJ, indicadorIe: 'CONTRIBUINTE', inscricaoEstadual: '12.345.678' });
    const v2 = await vender(X, contrib.id);
    const r2 = await nfe(v2);
    assert.equal(r2.statusCode, 200, r2.body);
    assert.equal(r2.json().status, 'AUTORIZADO');
    assert.equal(r2.json().modelo, 'NFE');
    const enviada = envios.at(-1)!;
    assert.equal(enviada.modelo, 'NFE');
    assert.match(enviada.ref, /^nx-nfe-/);
    assert.equal(enviada.nota.natureza_operacao, 'VENDA DE MERCADORIA');
    assert.equal(enviada.nota.consumidor_final, 0);
    assert.equal(enviada.nota.local_destino, 2);
    assert.equal(enviada.nota.indicador_inscricao_estadual_destinatario, 1);
    assert.equal(enviada.nota.inscricao_estadual_destinatario, '12345678');
    assert.equal(enviada.nota.uf_destinatario, 'RJ');
    assert.equal(enviada.nota.cnpj_destinatario, String(contrib.documento).replace(/\D/g, ''));
    assert.equal(enviada.nota.items[0].cfop, '6102');
    assert.equal(enviada.nota.cpf_destinatario, undefined);
    // Emitir de novo não reenvia; a NFC-e desta venda é recusada (uma nota por venda).
    assert.equal((await nfe(v2)).json().status, 'AUTORIZADO');
    const qtd = envios.length;
    const nfceDepois = await app.inject({ method: 'POST', url: `/fiscal/vendas/${v2}/nfce`, headers: h(X.gerente), payload: {} });
    assert.equal(nfceDepois.statusCode, 409, nfceDepois.body);
    assert.equal(envios.length, qtd);
    assert.equal((await app.inject({ method: 'GET', url: `/fiscal/vendas/${v2}/nfe`, headers: h(Y.gerente) })).statusCode, 404, 'outra empresa');

    // 3) Mesmo estado: CFOP 5102 e operação interna.
    const local = await cliente({ ...enderecoRJ, uf: 'SP', municipio: 'São Paulo', indicadorIe: 'ISENTO' });
    const r3 = await nfe(await vender(X, local.id));
    assert.equal(r3.json().status, 'AUTORIZADO', r3.body);
    assert.equal(envios.at(-1)!.nota.items[0].cfop, '5102');
    assert.equal(envios.at(-1)!.nota.local_destino, 1);
    assert.equal(envios.at(-1)!.nota.consumidor_final, 1);
    assert.equal(envios.at(-1)!.nota.indicador_inscricao_estadual_destinatario, 2);

    // 4) Não contribuinte de outro estado (DIFAL): não monta a nota.
    const difal = await cliente({ ...enderecoRJ, indicadorIe: 'NAO_CONTRIBUINTE' });
    const r4 = await nfe(await vender(X, difal.id));
    assert.equal(r4.json().status, 'PENDENTE_DADOS');
    assert.match(r4.json().mensagem, /DIFAL/);

    // 5) Venda com NFC-e autorizada: NF-e recusada até cancelar a NFC-e.
    const v5 = await vender(X, null);
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/vendas/${v5}/nfce`, headers: h(X.gerente), payload: {} })).json().status, 'AUTORIZADO');
    const r5 = await nfe(v5);
    assert.equal(r5.statusCode, 409, r5.body);
    assert.match(r5.json().error, /cancele a NFC-e/);

    // 6) NFC-e automática não sai para empresa contribuinte (fica para a NF-e); sai para os demais.
    automatico = true;
    const v6 = await vender(X, contrib.id);
    const v7 = await vender(X, null);
    for (let i = 0; i < 50 && !(await prisma.fiscalDocumento.findFirst({ where: { vendaId: v7, modelo: 'NFCE', status: 'AUTORIZADO' } })); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await prisma.fiscalDocumento.findFirst({ where: { vendaId: v7, modelo: 'NFCE', status: 'AUTORIZADO' } }));
    assert.equal(await prisma.fiscalDocumento.count({ where: { vendaId: v6 } }), 0);
    automatico = false;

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
      await prisma.cliente.deleteMany({ where: { empresaId } }).catch(() => undefined);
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
