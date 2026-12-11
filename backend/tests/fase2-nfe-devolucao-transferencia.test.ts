/**
 * Fase 2 (11/12/2026) — NF-e de devolução e de transferência, pela Focus SIMULADA (nenhuma nota real).
 *  - devolução de venda com NFC-e autorizada → NF-e de entrada (tipo 0, finalidade 4), chave referenciada, CFOP 1202;
 *  - sem nota original: "Faltam dados" (não inventa); emitir de novo não reenvia; outra empresa não enxerga;
 *  - transferência entre lojas com CNPJ próprio: NF-e automática CFOP 5152 pelo custo; mesma loja/sem CNPJ: nada.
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
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { estoqueRoutes } from '../src/modules/estoque/estoque.routes.js';
import { definirProvedorFiscalDeTeste, type ProvedorFiscal, type RespostaFiscal } from '../src/modules/fiscal/nfce.service.js';
import { cfopDevolucao } from '../src/modules/fiscal/notas-avulsas.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('CFOP de devolução segue a tabela (5102→1202, 6102→2202, 5405→1411, desconhecido → null)', () => {
  assert.equal(cfopDevolucao('5102'), '1202');
  assert.equal(cfopDevolucao('6102'), '2202');
  assert.equal(cfopDevolucao('5101'), '1201');
  assert.equal(cfopDevolucao('5405'), '1411');
  assert.equal(cfopDevolucao('5949'), null);
  assert.equal(cfopDevolucao(''), null);
});

test('NF-e de devolução e de transferência (Focus simulada)', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const envios: Array<{ ref: string; nota: any; modelo?: string }> = [];
  let automatico = false;
  const autorizada = (ref: string): RespostaFiscal => ({ situacao: 'autorizado', numero: String(envios.length), serie: '1', chave: `4126${ref.replace(/\W/g, '').padEnd(40, '0').slice(0, 40)}`, protocolo: '141260000000001' });
  const simulado = {
    ambiente: 'HOMOLOGACAO',
    get emitirAutomatico() { return automatico; },
    async emitir(ref: string, nota: any, modelo?: string) { envios.push({ ref, nota, modelo }); return autorizada(ref); },
    async consultar(ref: string) { return envios.some((e) => e.ref === ref) ? autorizada(ref) : { situacao: 'nao_encontrado' }; },
    async cancelar(ref: string) { return { ...autorizada(ref), situacao: 'cancelado' }; },
  } as unknown as ProvedorFiscal;
  const comFocus = new Set<string>();
  definirProvedorFiscalDeTeste((empresaId) => (comFocus.has(empresaId) ? simulado : null));

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fiscalRoutes);
  await app.register(vendasRoutes);
  await app.register(pdvRoutes);
  await app.register(estoqueRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `F2 ${nome} ${suf}`, razaoSocial: `F2 ${nome} LTDA`, cnpj: generateRandomValidCnpj(), regimeTributario: 'SIMPLES_NACIONAL', estado: 'PR', cidade: 'Londrina', endereco: 'Rua A, 1', cep: '86010000' } });
    empresas.push(empresa.id);
    const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} Centro`, cnpj: generateRandomValidCnpj(), estado: 'PR', cidade: 'Londrina', endereco: 'Rua A, 1' } });
    const filial2 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} Norte`, cnpj: generateRandomValidCnpj(), estado: 'PR', cidade: 'Londrina', endereco: 'Av. B, 200', cep: '86020000' } });
    const filial3 = await prisma.filial.create({ data: { empresaId: empresa.id, nome: `${nome} Sem CNPJ` } });
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `f2-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ modulo, acao, permitido: true }))) } } });
    const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Camisa ${nome} ${suf}`, sku: `f2-${nome}-${suf}`, custo: 20, precoVenda: 50, unidade: 'UN', status: 'ATIVO', ncm: '61051000' } });
    await prisma.produtoFiscal.create({ data: { empresaId: empresa.id, produtoId: produto.id, origemMercadoria: 0, cfopSaida: '5102', csosn: '102', cstPis: '49', cstCofins: '49' } });
    for (const f of [filial, filial2, filial3]) await prisma.estoque.create({ data: { empresaId: empresa.id, filialId: f.id, produtoId: produto.id, quantidade: 100, valorTotal: 2000 } });
    return { empresa, filial, filial2, filial3, gerente, produto };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  comFocus.add(X.empresa.id);
  const h = (u: { id: string; email: string; empresaId: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email })}` });

  try {
    const cx = await app.inject({ method: 'POST', url: '/pdv/caixa/abrir', headers: h(X.gerente), payload: { filialId: X.filial.id, fundoTroco: 0 } });
    assert.equal(cx.statusCode, 200, cx.body);
    let n = 0;
    const vender = async () => {
      const r = await app.inject({
        method: 'POST', url: '/vendas', headers: { ...h(X.gerente), 'x-idempotency-key': `f2-${suf}-${++n}` },
        payload: { filialId: X.filial.id, caixaId: cx.json().id, formaPagamento: 'DINHEIRO', origem: 'PDV', itens: [{ produtoId: X.produto.id, quantidade: 2, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 100 }] },
      });
      assert.equal(r.statusCode, 201, r.body);
      return (r.json().id ?? r.json().venda?.id) as string;
    };

    // 1) Venda com NFC-e autorizada; a cópia do que foi enviado fica guardada (base do SPED).
    const v1 = await vender();
    const nfce = await app.inject({ method: 'POST', url: `/fiscal/vendas/${v1}/nfce`, headers: h(X.gerente), payload: {} });
    assert.equal(nfce.json().status, 'AUTORIZADO', nfce.body);
    const docVenda = await prisma.fiscalDocumento.findFirstOrThrow({ where: { vendaId: v1 } });
    assert.ok(docVenda.dadosNota, 'dadosNota gravado');
    assert.equal(Number(docVenda.valorTotal), 100);

    // 2) Devolução de 1 camisa → NF-e de entrada referenciando a NFC-e.
    const dev = await prisma.devolucaoVenda.create({ data: { empresaId: X.empresa.id, vendaId: v1, itens: [{ produtoId: X.produto.id, nome: X.produto.nome, quantidade: 1, valor: 50 }], valor: 50, motivo: 'Tamanho errado', usuarioId: X.gerente.id } });
    const r2 = await app.inject({ method: 'POST', url: `/fiscal/devolucoes/${dev.id}/nfe`, headers: h(X.gerente), payload: {} });
    assert.equal(r2.statusCode, 200, r2.body);
    assert.equal(r2.json().status, 'AUTORIZADO');
    assert.equal(r2.json().origem, 'DEVOLUCAO');
    const ev = envios.at(-1)!;
    assert.equal(ev.modelo, 'NFE');
    assert.match(ev.ref, /^nx-dev-/);
    assert.equal(ev.nota.tipo_documento, 0);
    assert.equal(ev.nota.finalidade_emissao, 4);
    assert.deepEqual(ev.nota.notas_referenciadas, [{ chave_nfe: docVenda.chave }]);
    assert.equal(ev.nota.items[0].cfop, '1202');
    assert.equal(ev.nota.items[0].valor_bruto, 50);
    assert.equal(ev.nota.items[0].icms_situacao_tributaria, '900');
    // De novo: não reenvia. Outra empresa: 404.
    const qtd = envios.length;
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/devolucoes/${dev.id}/nfe`, headers: h(X.gerente), payload: {} })).json().status, 'AUTORIZADO');
    assert.equal(envios.length, qtd);
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/devolucoes/${dev.id}/nfe`, headers: h(Y.gerente), payload: {} })).statusCode, 404);

    // 3) Devolução de venda sem nota: fica "faltam dados", nada enviado.
    const v2 = await vender();
    const dev2 = await prisma.devolucaoVenda.create({ data: { empresaId: X.empresa.id, vendaId: v2, itens: [{ produtoId: X.produto.id, quantidade: 1, valor: 50 }], valor: 50, motivo: 'Defeito', usuarioId: X.gerente.id } });
    const r3 = await app.inject({ method: 'POST', url: `/fiscal/devolucoes/${dev2.id}/nfe`, headers: h(X.gerente), payload: {} });
    assert.equal(r3.json().status, 'PENDENTE_DADOS', r3.body);
    assert.match(r3.json().mensagem, /nota fiscal autorizada da venda original/);
    assert.equal(envios.length, qtd);

    // 4) Transferência entre lojas com CNPJ: emissão automática → NF-e 5152 pelo custo.
    automatico = true;
    const t1 = await app.inject({ method: 'POST', url: '/estoque/transferir', headers: h(X.gerente), payload: { produtoId: X.produto.id, filialOrigemId: X.filial.id, filialDestinoId: X.filial2.id, quantidade: 3, motivo: 'Reposição' } });
    assert.equal(t1.statusCode, 200, t1.body);
    const tId = t1.json().transferencia.id as string;
    const docT = await prisma.fiscalDocumento.findFirst({ where: { empresaId: X.empresa.id, transferenciaId: tId } });
    assert.equal(docT?.status, 'AUTORIZADO');
    assert.equal(docT?.filialId, X.filial.id);
    const et = envios.at(-1)!;
    assert.match(et.ref, /^nx-transf-/);
    assert.equal(et.nota.items[0].cfop, '5152');
    assert.equal(et.nota.items[0].valor_bruto, 60);
    assert.equal(et.nota.cnpj_emitente, X.filial.cnpj!.replace(/\D/g, ''));
    assert.equal(et.nota.cnpj_destinatario, X.filial2.cnpj!.replace(/\D/g, ''));

    // 5) Para loja sem CNPJ próprio: não pede nota.
    const antes = envios.length;
    const t2 = await app.inject({ method: 'POST', url: '/estoque/transferir', headers: h(X.gerente), payload: { produtoId: X.produto.id, filialOrigemId: X.filial.id, filialDestinoId: X.filial3.id, quantidade: 1, motivo: 'Reposição' } });
    assert.equal(t2.statusCode, 200, t2.body);
    assert.equal(envios.length, antes);
    assert.equal(await prisma.fiscalDocumento.count({ where: { transferenciaId: t2.json().transferencia.id } }), 0);

    // 6) Lista da tela Fiscal: devoluções e transferências com a situação da nota; só da própria empresa.
    const av = await app.inject({ method: 'GET', url: '/fiscal/avulsas?dias=30', headers: h(X.gerente) });
    assert.equal(av.statusCode, 200, av.body);
    const devA = av.json().devolucoes.find((d: any) => d.id === dev.id);
    assert.equal(devA.nota.status, 'AUTORIZADO'); assert.equal(devA.vendaTemNota, true);
    const devB = av.json().devolucoes.find((d: any) => d.id === dev2.id);
    assert.equal(devB.vendaTemNota, false);
    const trA = av.json().transferencias.find((t: any) => t.id === tId);
    assert.equal(trA.pedeNota, true); assert.equal(trA.nota.status, 'AUTORIZADO');
    assert.equal(av.json().transferencias.find((t: any) => t.id === t2.json().transferencia.id).pedeNota, false);
    const avY = (await app.inject({ method: 'GET', url: '/fiscal/avulsas', headers: h(Y.gerente) })).json();
    assert.equal(avY.devolucoes.some((d: any) => d.id === dev.id), false, 'outra empresa não vê');

    // 6) Lista de documentos mostra a origem.
    const lista = await app.inject({ method: 'GET', url: '/fiscal/documentos', headers: h(X.gerente) });
    assert.equal(lista.statusCode, 200, lista.body);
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
      await prisma.devolucaoVenda.deleteMany({ where: { empresaId } }).catch(() => undefined);
      await prisma.transferenciaEstoque.deleteMany({ where: { empresaId } }).catch(() => undefined);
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
