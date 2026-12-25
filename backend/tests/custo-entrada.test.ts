/**
 * Frete, IPI e ST no custo de entrada, por escolha de cada empresa (25/12/2026).
 * Critério: desligado, nada muda; ligado, a soma do custo que entra no estoque é a mercadoria mais o
 * que a empresa escolheu, sem sobrar nem contar duas vezes, e a conta a pagar é sempre a da nota.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { ACOES, MODULOS } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { gravarParametros } from '../src/modules/parametros/parametros.service.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { compraXmlRoutes } from '../src/modules/compras/compra-xml.routes.js';
import { lerNotaEntrada } from '../src/modules/compras/xml-entrada.service.js';
import { CHAVE_NOTA_PEDIDO } from '../src/modules/compras/nota-pedido.service.js';
import { acrescimoPorUnidade, CHAVE_CUSTO_FRETE as FRETE, CHAVE_CUSTO_IPI as IPI, CHAVE_CUSTO_ST as ST, CHAVE_FRETE_POR_QUANTIDADE as POR_QTD } from '../src/modules/compras/custo-entrada.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);
type Loja = { id: string; f1: string; dono: string; H: Record<string, string>; fornecedorId: string; cnpj: string };
type Linha = { p: string; q: number; total: number; fator?: number; desc?: number; ipi?: number; st?: number; fcp?: number; retido?: number };
let app: FastifyInstance;

const novaLoja = async (ligar: string[] = []): Promise<Loja> => {
  const e = await prisma.empresa.create({ data: { nome: `Custo ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const f1 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 1', status: 'ATIVO' } })).id;
  const u = await prisma.usuario.create({ data: { empresaId: e.id, nome: 'dono', cargo: 'ADMIN', email: `custo-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ usuarioId: u.id, modulo, acao, permitido: true }))) });
  const cnpj = generateRandomValidCnpj().replace(/\D/g, '');
  const f = await prisma.fornecedor.create({ data: { empresaId: e.id, nome: 'Atacado', cnpj, status: 'Ativo' } as any });
  const l = { id: e.id, f1, dono: u.id, fornecedorId: f.id, cnpj, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: e.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } };
  if (ligar.length) await escolher(l, Object.fromEntries(ligar.map((c) => [c, true])));
  return l;
};
const escolher = (l: Loja, v: Record<string, boolean>) => gravarParametros(l.id, '', v, { usuarioId: l.dono });
const produto = async (l: Loja, nome: string, politicaCusto = 'ULTIMO_CUSTO', extra: Record<string, unknown> = {}) =>
  (await prisma.produto.create({ data: { empresaId: l.id, nome, unidade: 'UN', custo: 1, precoVenda: 100, status: 'ATIVO', politicaCusto, ...extra } as any })).id;
const nota = (l: Loja, itens: Linha[], frete = 0) => {
  const chave = `3526${Array.from({ length: 40 }, () => randomInt(10)).join('')}`;
  const s = (f: (i: Linha) => number | undefined) => Math.round(itens.reduce((t, i) => t + (f(i) ?? 0), 0) * 100) / 100;
  const total = s((i) => i.total) - s((i) => i.desc) + frete + s((i) => i.ipi) + s((i) => i.st) + s((i) => i.fcp);
  const xml = `<nfeProc><NFe><infNFe Id="NFe${chave}"><ide><mod>55</mod><serie>1</serie><nNF>${randomInt(1000, 99999)}</nNF><dhEmi>2026-12-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${l.cnpj}</CNPJ><xNome>Atacado</xNome></emit>${itens.map((i, n) => `<det nItem="${n + 1}"><prod><cProd>C${n}-${i.p}</cProd><cEAN>SEM GTIN</cEAN><xProd>ITEM ${n + 1}</xProd><uCom>UN</uCom><qCom>${i.q}</qCom><vUnCom>${i.total / i.q}</vUnCom><vProd>${i.total.toFixed(2)}</vProd>${i.desc ? `<vDesc>${i.desc.toFixed(2)}</vDesc>` : ''}</prod><imposto><ICMS>${i.retido ? `<ICMS60><orig>0</orig><CST>60</CST><vICMSSTRet>${i.retido}</vICMSSTRet><vFCPSTRet>1.00</vFCPSTRet></ICMS60>` : `<ICMS10><orig>0</orig><CST>10</CST><vBC>1</vBC><pICMS>18</pICMS><vICMS>0.18</vICMS><vICMSST>${(i.st ?? 0).toFixed(2)}</vICMSST><vFCPST>${(i.fcp ?? 0).toFixed(2)}</vFCPST></ICMS10>`}</ICMS><IPI><IPITrib><CST>50</CST><vIPI>${(i.ipi ?? 0).toFixed(2)}</vIPI></IPITrib></IPI></imposto></det>`).join('')}<total><ICMSTot><vProd>${s((i) => i.total).toFixed(2)}</vProd><vDesc>${s((i) => i.desc).toFixed(2)}</vDesc><vFrete>${frete.toFixed(2)}</vFrete><vNF>${total.toFixed(2)}</vNF></ICMSTot></total></infNFe></NFe><protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
  return { xml, total: Math.round(total * 100) / 100, vinculos: itens.map((i, n) => ({ nItem: n + 1, produtoId: i.p, fator: i.fator ?? 1 })) };
};
const pedir = async (method: 'GET' | 'POST', url: string, l: Loja, payload?: unknown) => { const r = await app.inject({ method, url, headers: l.H, ...(payload ? { payload: payload as any } : {}) }); return { s: r.statusCode, b: r.json() as any }; };
const entrar = async (l: Loja, n: ReturnType<typeof nota>, extra: Record<string, unknown> = {}) => { const r = await pedir('POST', '/api/v1/compras/xml/importar', l, { xml: n.xml, vinculos: n.vinculos, filialId: l.f1, receber: true, ...extra }); assert.equal(r.s, 201, JSON.stringify(r.b)); return r.b.compraId as string; };
const receber = async (l: Loja, compraId: string, partes: Record<string, number>, extra: Record<string, number> = {}, notaFiscalId?: string) => {
  const itens = await prisma.compraItem.findMany({ where: { compraId } });
  const r = await pedir('POST', `/api/v1/compras/${compraId}/recebimentos`, l, { idempotencyKey: randomUUID(), ...(notaFiscalId ? { notaFiscalId } : {}), itens: itens.filter((i) => partes[i.produtoId] && Number(i.quantidade) > Number(i.quantidadeRecebida)).map((i) => ({ compraItemId: i.id, quantidadeRecebida: partes[i.produtoId], quantidadeAvariada: extra[i.produtoId] ?? 0 })) });
  assert.equal(r.s, 201, JSON.stringify(r.b));
};
const custo = async (p: string) => Number((await prisma.produto.findUniqueOrThrow({ where: { id: p } })).custo);
const perto = (a: number, b: number, m?: string) => assert.ok(Math.abs(a - b) < 0.00001, `${m ?? ''} ${a} ≠ ${b}`);
/** Valor que entrou no estoque por esta compra (quantidade × custo de cada movimento). */
const entrou = async (compraId: string) => (await prisma.estoqueMovimentacao.findMany({ where: { documento: compraId } })).reduce((s, m) => s + Number(m.quantidade) * Number(m.custoUnitario), 0);
const aPagar = async (compraId: string) => Number((await prisma.financeiro.aggregate({ where: { compraId, tipo: 'DESPESA' }, _sum: { valor: true } }))._sum.valor);

before(async () => {
  if (!BANCO_DE_TESTE) return;
  app = Fastify();
  app.setErrorHandler((e, _r, reply) => { const c = classificarErro(e as Error); return reply.status(c.status).send(c.corpo ?? { error: (e as Error).message }); });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(compraFichaRoutes); await app.register(compraXmlRoutes); await app.ready();
});
after(async () => { if (app) await app.close(); await prisma.$disconnect(); });

test('conta: a soma do que cada item leva é sempre o total, por valor ou por quantidade', () => {
  for (let n = 0; n < 2000; n++) {
    const itens = Array.from({ length: randomInt(1, 8) }, (_, i) => ({ id: `i${i}`, produtoId: `p${randomInt(4)}`, valor: randomInt(0, 90000) / 100, quantidadeBase: randomInt(1, 5000) / 1000 }));
    const mapa = () => new Map([...new Set(itens.map((i) => i.produtoId))].map((p) => [p, randomInt(0, 9000) / 100]));
    const a = { frete: randomInt(0, 50000) / 100, ipi: mapa(), st: mapa(), fretePorQuantidade: n % 2 === 0 };
    const r = acrescimoPorUnidade(itens, a);
    const total = a.frete + [...a.ipi.values(), ...a.st.values()].reduce((s, v) => s + v, 0);
    perto(itens.reduce((s, i) => s + r.get(i.id)! * i.quantidadeBase, 0), total);
    assert.ok([...r.values()].every((v) => v >= 0 && Number.isFinite(v)));
  }
  const brinde = [{ id: 'a', produtoId: 'a', valor: 0, quantidadeBase: 1 }, { id: 'b', produtoId: 'b', valor: 0, quantidadeBase: 3 }];
  assert.deepEqual([...acrescimoPorUnidade(brinde, { frete: 8, ipi: new Map(), st: new Map(), fretePorQuantidade: false }).values()], [2, 2], 'nota só de brindes divide pela quantidade');
});

test('leitura do XML: ST cobrada na nota conta; a retida antes, não', () => {
  const l = { cnpj: '11222333000181' } as Loja;
  const n = lerNotaEntrada(nota(l, [{ p: 'x', q: 1, total: 10, st: 2.5, fcp: 0.3, ipi: 1 }, { p: 'y', q: 1, total: 10, retido: 9 }]).xml);
  assert.deepEqual(n.itens.map((i) => [i.impostos!.st, i.impostos!.ipi]), [[2.8, 1], [0, 0]]);
});

test('cada escolha soma só o que promete; desligado é o de sempre; a conta a pagar não muda', opcoes, async () => {
  // A: 10 un, R$ 300, IPI 30, ST 15 + FCP 3. B: 2 CX de 15 un, R$ 110 − 10, sem imposto. Frete 40.
  const casos: Array<[string[], number, number]> = [
    [[], 30, 100 / 30],
    [[POR_QTD], 30, 100 / 30],
    [[FRETE], 33, 110 / 30], // 40 × 300/400 = 30 e 40 × 100/400 = 10
    [[FRETE, POR_QTD], 31, 130 / 30], // R$ 1 por unidade
    [[IPI], 33, 100 / 30],
    [[ST], 31.8, 100 / 30],
    [[FRETE, IPI, ST], 37.8, 110 / 30],
  ];
  for (const [ligar, a, b] of casos) {
    const l = await novaLoja(ligar); const [A, B] = [await produto(l, 'A'), await produto(l, 'B')];
    const n = nota(l, [{ p: A, q: 10, total: 300, ipi: 30, st: 15, fcp: 3 }, { p: B, q: 2, fator: 15, total: 110, desc: 10 }], 40);
    const id = await entrar(l, n);
    const nome = ligar.join('+') || 'desligado';
    perto(await custo(A), a, `${nome} A`); assert.ok(Math.abs((await custo(B)) - b) < 0.00001, `${nome} B`);
    assert.equal(await aPagar(id), n.total, `${nome}: conta a pagar`); assert.equal(n.total, 488);
    const fp = await prisma.fornecedorProduto.findFirstOrThrow({ where: { produtoId: A } });
    if (fp.ultimoPrecoCompra != null) perto(Number(fp.ultimoPrecoCompra), 30, 'preço do fornecedor é sem acréscimo');
    perto(Number((await prisma.produto.findUniqueOrThrow({ where: { id: A } })).precoCompra), 30);
    const esperado = 400 + (ligar.includes(FRETE) ? 40 : 0) + (ligar.includes(IPI) ? 30 : 0) + (ligar.includes(ST) ? 18 : 0);
    assert.ok(Math.abs((await entrou(id)) - esperado) < 0.001, `${nome}: valor no estoque`);
  }
});

test('políticas de custo, kit e mesmo produto em duas linhas', opcoes, async () => {
  const l = await novaLoja([FRETE, IPI]);
  const [medio, padrao, repetido] = [await produto(l, 'Medio', 'MEDIO_PONDERADO'), await produto(l, 'Padrao', 'PADRAO', { custo: 7 }), await produto(l, 'Repetido')];
  await prisma.estoque.create({ data: { empresaId: l.id, filialId: l.f1, produtoId: medio, quantidade: 10, valorTotal: 100 } });
  const id = await entrar(l, nota(l, [{ p: medio, q: 10, total: 200, ipi: 10 }, { p: padrao, q: 10, total: 100 }, { p: repetido, q: 4, total: 40, ipi: 6 }, { p: repetido, q: 6, total: 60, ipi: 4 }], 40));
  perto(await custo(medio), (100 + 200 + 10 + 20) / 20, 'custo médio');
  assert.equal(await custo(padrao), 7, 'custo padrão não muda');
  perto(await custo(repetido), 12, 'IPI 10 e frete 10 em 10 unidades');
  assert.ok(Math.abs((await entrou(id)) - 460) < 0.001);
});

test('entrega em partes, avaria e escolha mudada no meio: nada conta duas vezes', opcoes, async () => {
  const l = await novaLoja([FRETE, IPI, ST]); const A = await produto(l, 'A'); const B = await produto(l, 'B');
  const id = await entrar(l, nota(l, [{ p: A, q: 10, total: 100, ipi: 10, st: 5 }, { p: B, q: 10, total: 300 }], 40), { receber: false });
  await prisma.compra.update({ where: { id }, data: { status: 'APROVADA' } });
  await receber(l, id, { [A]: 4 }); perto(await custo(A), 12.5);
  await receber(l, id, { [A]: 6, [B]: 10 }, { [A]: 2 }); perto(await custo(A), 12.5); perto(await custo(B), 33);
  await escolher(l, { [FRETE]: false, [IPI]: false, [ST]: false });
  await receber(l, id, { [A]: 2 }); perto(await custo(A), 10, 'vale a escolha do dia da entrada');
  assert.equal(await aPagar(id), 455);
});

test('compra digitada, sem nota: só o frete digitado entra', opcoes, async () => {
  const l = await novaLoja([FRETE, IPI, ST]); const A = await produto(l, 'A');
  const c = await prisma.compra.create({ data: { empresaId: l.id, filialId: l.f1, fornecedorId: l.fornecedorId, numero: 1, status: 'ENVIADA', valorProdutos: 100, frete: 20, outrasDespesas: 7, valorTotal: 127, itens: { create: [{ produtoId: A, quantidade: 10, valorUnit: 10 }] } } });
  await receber(l, c.id, { [A]: 10 });
  perto(await custo(A), 12); assert.equal(await aPagar(c.id), 127);
});

test('nota dentro do pedido: o acréscimo é só dela; o que falta chegar não leva de novo', opcoes, async () => {
  const l = await novaLoja([FRETE, IPI, CHAVE_NOTA_PEDIDO]); const A = await produto(l, 'A'); const B = await produto(l, 'B');
  const c = await prisma.compra.create({ data: { empresaId: l.id, filialId: l.f1, fornecedorId: l.fornecedorId, numero: 1, status: 'ENVIADA', valorProdutos: 300, frete: 99, valorTotal: 399, itens: { create: [{ produtoId: A, quantidade: 20, valorUnit: 10 }, { produtoId: B, quantidade: 10, valorUnit: 10 }] } } });
  await entrar(l, nota(l, [{ p: A, q: 10, total: 100, ipi: 10 }], 20), { compraId: c.id }); perto(await custo(A), 13, 'primeira nota');
  await entrar(l, nota(l, [{ p: A, q: 5, total: 50, ipi: 0 }], 10), { compraId: c.id }); perto(await custo(A), 12, 'segunda nota');
  const usada = (await prisma.compraNotaFiscal.findFirstOrThrow({ where: { compraId: c.id } })).id;
  await receber(l, c.id, { [A]: 5, [B]: 10 }, {}, usada);
  perto(await custo(A), 10, 'resto sem nota nova'); perto(await custo(B), 10);
  assert.ok(Math.abs((await entrou(c.id)) - (300 + 30 + 10)) < 0.001);
});

test('a escolha de uma empresa não vale para outra', opcoes, async () => {
  const a = await novaLoja([FRETE]); const b = await novaLoja();
  const [pa, pb] = [await produto(a, 'P'), await produto(b, 'P')];
  await entrar(a, nota(a, [{ p: pa, q: 10, total: 100 }], 20)); await entrar(b, nota(b, [{ p: pb, q: 10, total: 100 }], 20));
  perto(await custo(pa), 12); perto(await custo(pb), 10);
});
