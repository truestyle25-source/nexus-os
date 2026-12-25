/**
 * Plano da IA (25/12/2026) — Fase 3: nota (XML) ligada ao pedido e preço novo quando o custo sobe.
 *
 * Critério do plano: a soma fecha em centavos, as datas são as da nota, o pedido não vira compra em
 * dobro e nenhum preço muda sem aceite. Desligado o parâmetro, a entrada por XML é a de sempre.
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
import { CHAVE_NOTA_PEDIDO, compararNotaComPedido, resumoDasDiferencas } from '../src/modules/compras/nota-pedido.service.js';
import { precoParaManterMargem } from '../src/modules/compras/preco-margem.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);
const XML = '/api/v1/compras/xml';

type H = Record<string, string>;
type Loja = { empresaId: string; f1: string; f2: string; donoId: string; H: H; fornecedorId: string; cnpj: string };
type ItemXml = { p: string; q: number; un?: string; fator?: number; total: number; desc?: number; lotes?: Array<[string, number, string]> };
let app: FastifyInstance;
const so = (v: string) => v.replace(/\D/g, '');

const usuario = async (empresaId: string, nome: string, cargo: string, filialId: string | null, perms: Array<[string, string]>) => {
  const u = await prisma.usuario.create({ data: { empresaId, filialId, nome, cargo, email: `f3-${nome}-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: perms.map(([modulo, acao]) => ({ usuarioId: u.id, modulo, acao, permitido: true })) });
  return { id: u.id, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } as H };
};
const ligar = (l: Loja, v: boolean) => gravarParametros(l.empresaId, '', { [CHAVE_NOTA_PEDIDO]: v }, { usuarioId: l.donoId } as any);
const novaLoja = async (nome: string, ligado = true): Promise<Loja> => {
  const e = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const f1 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 1', status: 'ATIVO' } })).id;
  const f2 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 2', status: 'ATIVO' } })).id;
  const dono = await usuario(e.id, 'dono', 'ADMIN', null, MODULOS.flatMap((m) => ACOES.map((a) => [m, a] as [string, string])));
  const cnpj = so(generateRandomValidCnpj());
  const f = await prisma.fornecedor.create({ data: { empresaId: e.id, nome: `Atacado ${SUF}`, cnpj, status: 'Ativo' } as any });
  const l = { empresaId: e.id, f1, f2, donoId: dono.id, H: dono.H, fornecedorId: f.id, cnpj };
  if (ligado) await ligar(l, true);
  return l;
};
const produto = async (l: Loja, nome: string, extra: Record<string, unknown> = {}) =>
  (await prisma.produto.create({ data: { empresaId: l.empresaId, nome: `${nome} ${SUF}`, unidade: 'UN', custo: 5, precoVenda: 10, status: 'ATIVO', ...extra } as any })).id;

/** NF-e com os itens pedidos; `p` é o produto do NEXUS que a pessoa liga na conferência. */
const nota = (l: Loja, itens: ItemXml[], extra: { frete?: number; ipi?: number; dups?: Array<[string, number]>; cnpj?: string } = {}) => {
  const chave = `3526${Array.from({ length: 40 }, () => randomInt(10)).join('')}`;
  const prod = itens.reduce((s, i) => s + i.total, 0); const desc = itens.reduce((s, i) => s + (i.desc ?? 0), 0);
  const total = prod - desc + (extra.frete ?? 0) + (extra.ipi ?? 0);
  const xml = `<nfeProc><NFe><infNFe Id="NFe${chave}"><ide><mod>55</mod><serie>1</serie><nNF>${randomInt(1000, 99999)}</nNF><dhEmi>2026-12-20T10:00:00-03:00</dhEmi></ide>
<emit><CNPJ>${extra.cnpj ?? l.cnpj}</CNPJ><xNome>Atacado</xNome></emit>${itens.map((i, n) => `<det nItem="${n + 1}"><prod><cProd>C-${i.p}</cProd><cEAN>SEM GTIN</cEAN><xProd>ITEM ${n + 1}</xProd><uCom>${i.un ?? 'UN'}</uCom><qCom>${i.q}</qCom><vUnCom>${i.total / i.q}</vUnCom><vProd>${i.total.toFixed(2)}</vProd>${i.desc ? `<vDesc>${i.desc.toFixed(2)}</vDesc>` : ''}${(i.lotes ?? []).map(([num, q, val]) => `<rastro><nLote>${num}</nLote><qLote>${q}</qLote><dVal>${val}</dVal></rastro>`).join('')}</prod></det>`).join('')}
<total><ICMSTot><vProd>${prod.toFixed(2)}</vProd><vDesc>${desc.toFixed(2)}</vDesc><vFrete>${(extra.frete ?? 0).toFixed(2)}</vFrete><vNF>${total.toFixed(2)}</vNF></ICMSTot></total>
${extra.dups ? `<cobr>${extra.dups.map(([d, v], n) => `<dup><nDup>00${n + 1}</nDup><dVenc>${d}</dVenc><vDup>${v.toFixed(2)}</vDup></dup>`).join('')}</cobr>` : ''}</infNFe></NFe><protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
  return { xml, chave, total: Math.round(total * 100) / 100, vinculos: itens.map((i, n) => ({ nItem: n + 1, produtoId: i.p, fator: i.fator ?? 1 })) };
};
/** Pedido já enviado ao fornecedor, como a Fase 2 cria: na unidade do estoque. */
let seq = 0;
const pedido = (l: Loja, itens: Array<{ p: string; q: number; v: number; un?: string; fator?: number }>, extra: Record<string, unknown> = {}) => {
  const valor = Math.round(itens.reduce((s, i) => s + i.q * i.v, 0) * 100) / 100;
  return prisma.compra.create({
    data: {
      empresaId: l.empresaId, filialId: l.f1, fornecedorId: l.fornecedorId, numero: 1000 + seq++, status: 'ENVIADA', valorProdutos: valor, valorTotal: valor, condPagamento: 'À vista',
      itens: { create: itens.map((i) => ({ produtoId: i.p, quantidade: i.q, valorUnit: i.v, unidadeCompra: i.un ?? 'UN', fatorAplicado: i.fator ?? 1, quantidadeBase: i.q * (i.fator ?? 1) })) }, ...extra,
    } as any,
  });
};
const pedir = async (method: 'GET' | 'POST', url: string, headers: H, payload?: unknown) => {
  const r = await app.inject({ method, url, headers, ...(payload ? { payload: payload as any } : {}) });
  return { s: r.statusCode, b: r.json() as any };
};
type Nota = ReturnType<typeof nota>;
const importar = (l: Loja, n: Nota, compraId?: string | null, h = l.H, filialId = l.f1) => pedir('POST', `${XML}/importar`, h, { xml: n.xml, vinculos: n.vinculos, filialId, receber: true, ...(compraId ? { compraId } : {}) });
const pedidos = (l: Loja, n: Nota, compraId?: string, h = l.H, filialId = l.f1) => pedir('POST', `${XML}/pedidos`, h, { xml: n.xml, vinculos: n.vinculos, filialId, ...(compraId ? { compraId } : {}) });
const entrou = async (l: Loja, n: Nota, compraId?: string) => { const r = await importar(l, n, compraId); assert.equal(r.s, 201, JSON.stringify(r.b)); return r.b; };
const compra = (id: string) => prisma.compra.findUniqueOrThrow({ where: { id }, include: { itens: { orderBy: { id: 'asc' } }, notasFiscais: true, recebimentos: true } });
const saldo = async (l: Loja, p: string) => Number((await prisma.estoque.findFirst({ where: { produtoId: p, filialId: l.f1 } }))?.quantidade ?? 0);
const contas = async (compraId: string) => (await prisma.financeiro.findMany({ where: { compraId, tipo: 'DESPESA' }, orderBy: [{ vencimento: 'asc' }, { createdAt: 'asc' }] })).map((c) => [c.vencimento.toISOString().slice(0, 10), Number(c.valor)]);
const soma = (c: Array<[string, number] | any[]>) => Math.round(c.reduce((s, x) => s + Number(x[1]), 0) * 100) / 100;
const pendente = (c: Awaited<ReturnType<typeof compra>>) => c.itens.map((i) => (Number(i.quantidade) - Number(i.quantidadeRecebida)) * Number(i.fatorAplicado ?? 1)).filter((q) => q > 0);
const rever = async (l: Loja, compraId: string, h = l.H) => { const r = await pedir('GET', `/api/v1/compras/${compraId}/precos-para-rever`, h); assert.equal(r.s, 200, JSON.stringify(r.b)); return r.b.itens as any[]; };

before(async () => {
  if (!BANCO_DE_TESTE) return;
  app = Fastify({ logger: false });
  app.setErrorHandler((error, _req, reply) => {
    if ((error as any)?.name === 'ZodError') return reply.status(400).send({ error: 'Dados inválidos.' });
    const c = classificarErro(error as Error); return reply.status(c.status).send(c.corpo ?? { error: (error as Error).message });
  });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(compraFichaRoutes); await app.register(compraXmlRoutes);
  await app.ready();
});
after(async () => { if (app) await app.close(); await prisma.$disconnect(); });

test('conta: compara na unidade base e arredondamento não vira preço novo', () => {
  const d = (p: Array<[string, number, number]>, n: Array<[string, number, number]>) =>
    Object.fromEntries(compararNotaComPedido(p.map(([produtoId, quantidade, valor]) => ({ produtoId, quantidade, valor })), n.map(([produtoId, quantidade, valor]) => ({ produtoId, quantidade, valor }))).map((x) => [x.produtoId, x]));
  const r = d([['igual', 24, 120], ['falta', 10, 50], ['sobra', 10, 50], ['nada', 5, 5], ['preco', 10, 50]], [['igual', 12, 60], ['igual', 12, 60.01], ['falta', 4, 20], ['sobra', 11, 55], ['fora', 1, 9], ['preco', 10, 55]]);
  assert.deepEqual(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.situacao, v.diferenca, v.precoMudou]])), {
    igual: ['IGUAL', 0, false], falta: ['FALTOU', -6, false], sobra: ['SOBROU', 1, false], fora: ['FORA_DO_PEDIDO', 1, false], preco: ['IGUAL', 0, true], nada: ['NAO_VEIO', -5, false],
  });
  assert.equal(resumoDasDiferencas([r.igual]), null);
  assert.match(resumoDasDiferencas(Object.values(r))!, /2 com falta, 1 com sobra, 1 fora do pedido, 1 com preço diferente/);
});

test('conta: preço que mantém a margem', () => {
  assert.equal(precoParaManterMargem(10, 5, 6), 12);
  assert.equal(precoParaManterMargem(32, 20, 22), 35.2);
  assert.equal(precoParaManterMargem(9.99, 7, 7.1), 10.14); // 10,1327… sobe para o centavo
  assert.equal(precoParaManterMargem(10, 5, 5), null); assert.equal(precoParaManterMargem(10, 5, 4), null);
  assert.equal(precoParaManterMargem(10, 0, 4), null); assert.equal(precoParaManterMargem(10, 10, 11), null);
  for (let n = 0; n < 3000; n++) {
    const custo = randomInt(1, 90000) / 100; const preco = Math.round(custo * (1 + randomInt(1, 300) / 100) * 100) / 100 + 0.01; const novo = custo * (1 + randomInt(1, 200) / 100);
    const p = precoParaManterMargem(preco, custo, novo)!;
    assert.ok((p - novo) / p >= (preco - custo) / preco - 1e-9, `margem caiu: ${preco}/${custo} → ${p}/${novo}`);
    assert.ok(p - (preco * novo) / custo < 0.0100001);
  }
});

test('nota igual ao pedido: recebe no próprio pedido, sem compra em dobro, com os boletos da nota', opcoes, async () => {
  const l = await novaLoja('Igual');
  const [a, b] = [await produto(l, 'Refri'), await produto(l, 'Suco')];
  const p = await pedido(l, [{ p: a, q: 24, v: 5 }, { p: b, q: 10, v: 3 }]);
  // Pedido em UN; a nota vem em caixa de 12.
  const n = nota(l, [{ p: a, q: 2, un: 'CX', fator: 12, total: 120 }, { p: b, q: 10, total: 30 }], { dups: [['2027-01-17', 50], ['2027-01-24', 50], ['2027-01-31', 50]] });
  const v = await pedidos(l, n, p.id);
  assert.equal(v.s, 200, JSON.stringify(v.b));
  assert.deepEqual([v.b.pedidos.length, v.b.pedidos[0].id, v.b.pedidos[0].sugerido, v.b.pedidos[0].emComum], [1, p.id, true, 2]);
  assert.ok(v.b.comparacao.every((d: any) => d.situacao === 'IGUAL' && !d.precoMudou), JSON.stringify(v.b.comparacao));
  const r = await entrou(l, n, p.id);
  assert.equal(r.compraId, p.id); assert.deepEqual(r.pedido, { completo: true, diferencas: 0 });
  assert.equal(await prisma.compra.count({ where: { empresaId: l.empresaId } }), 1);
  const c = await compra(p.id);
  assert.equal(c.status, 'RECEBIDA'); assert.equal(c.numero, p.numero); assert.equal(Number(c.valorTotal), 150);
  assert.equal(c.notasFiscais[0].status, 'CONFERIDA');
  assert.deepEqual([await saldo(l, a), await saldo(l, b)], [24, 10]);
  assert.deepEqual(await contas(p.id), [['2027-01-17', 50], ['2027-01-24', 50], ['2027-01-31', 50]]);
  // Mesma nota outra vez: não entra, nem no pedido nem fora dele.
  assert.equal((await importar(l, n, p.id)).s, 409); assert.equal((await importar(l, n)).s, 409);
  assert.equal(await saldo(l, a), 24);
});

test('duas notas para um pedido: falta fica pendente, frete e IPI fecham no centavo', opcoes, async () => {
  const l = await novaLoja('Duas');
  const [a, b] = [await produto(l, 'Arroz'), await produto(l, 'Feijao')];
  // Pedido em caixas; a primeira nota traz 17 UN de 36 (o resto não cabe em caixa inteira).
  const p = await pedido(l, [{ p: a, q: 3, v: 60, un: 'CX', fator: 12 }, { p: b, q: 7, v: 3.33 }], { frete: 40, valorTotal: 243.31 });
  const n1 = nota(l, [{ p: a, q: 17, total: 85 }], { frete: 12.34, ipi: 7.77, dups: [['2027-01-10', 105.11]] });
  const r1 = await entrou(l, n1, p.id);
  assert.equal(r1.pedido.completo, false);
  let c = await compra(p.id);
  assert.equal(c.status, 'PARCIAL'); assert.equal(await saldo(l, a), 17);
  assert.deepEqual(pendente(c).sort((x, y) => x - y), [7, 19]);
  assert.deepEqual(await contas(p.id), [['2027-01-10', 105.11]]);
  assert.equal(Number(c.valorTotal), Math.round((105.11 + 19 * 5 + 7 * 3.33) * 100) / 100);
  assert.equal(c.notasFiscais[0].status, 'DIVERGENTE'); assert.match(c.notasFiscais[0].divergencias!, /com falta/);
  // Some de "a caminho" só o que chegou: o pedido continua oferecido para a próxima nota.
  const n2 = nota(l, [{ p: a, q: 19, total: 95 }, { p: b, q: 7, total: 23.31 }], { frete: 5.01, dups: [['2027-02-10', 61.66], ['2027-03-10', 61.66]] });
  assert.equal((await pedidos(l, n2, p.id)).b.comparacao.filter((d: any) => d.situacao !== 'IGUAL').length, 0);
  const r2 = await entrou(l, n2, p.id);
  assert.equal(r2.pedido.completo, true);
  c = await compra(p.id);
  assert.equal(c.status, 'RECEBIDA'); assert.deepEqual(pendente(c), []); assert.deepEqual([await saldo(l, a), await saldo(l, b)], [36, 7]);
  assert.deepEqual(await contas(p.id), [['2027-01-10', 105.11], ['2027-02-10', 61.66], ['2027-03-10', 61.66]]);
  assert.equal(soma(await contas(p.id)), Math.round((n1.total + n2.total) * 100) / 100); assert.equal(Number(c.valorTotal), soma(await contas(p.id)));
  assert.equal(Number(c.frete), 17.35);
  const produtos = c.itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.valorUnit) - Number(i.desconto), 0);
  assert.ok(Math.abs(produtos - Number(c.valorProdutos)) < 0.01);
  assert.ok(Math.abs(Number(c.valorProdutos) + Number(c.frete) + Number(c.outrasDespesas) - Number(c.desconto) - Number(c.valorTotal)) < 0.005);
});

test('sobra, produto fora do pedido, preço e desconto da nota; o resto recebido à mão', opcoes, async () => {
  const l = await novaLoja('Sobra');
  const [a, b, x] = [await produto(l, 'Cafe', { politicaCusto: 'ULTIMO_CUSTO' }), await produto(l, 'Cha'), await produto(l, 'Brinde')];
  const p = await pedido(l, [{ p: a, q: 10, v: 5 }, { p: b, q: 8, v: 2 }]);
  const n = nota(l, [{ p: a, q: 12, total: 72, desc: 6 }, { p: x, q: 3, total: 9 }]);
  const v = Object.fromEntries((await pedidos(l, n, p.id)).b.comparacao.map((d: any) => [d.produtoId, d]));
  assert.deepEqual([v[a].situacao, v[a].diferenca, v[a].precoMudou, v[a].precoNota, v[b].situacao, v[x].situacao, v[x].nome], ['SOBROU', 2, true, 5.5, 'NAO_VEIO', 'FORA_DO_PEDIDO', `Brinde ${SUF}`]);
  await entrou(l, n, p.id);
  let c = await compra(p.id);
  assert.equal(c.status, 'PARCIAL'); assert.deepEqual([await saldo(l, a), await saldo(l, b), await saldo(l, x)], [12, 0, 3]);
  assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: a } })).custo), 5.5);
  assert.equal(soma(await contas(p.id)), 75);
  const original = (c.notasFiscais[0].dadosFiscais as any).pedido;
  assert.deepEqual(original.itens.map((i: any) => [i.produtoId, i.quantidade, i.valorUnit]).sort(), [[a, 10, 5], [b, 8, 2]].sort());
  // O que não veio chega depois sem XML, pela tela de recebimento de sempre: fecha o total.
  const falta = c.itens.find((i) => i.produtoId === b)!;
  const r = await pedir('POST', `/api/v1/compras/${p.id}/recebimentos`, l.H, { idempotencyKey: randomUUID(), itens: [{ compraItemId: falta.id, quantidadeRecebida: 8 }] });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  c = await compra(p.id);
  assert.equal(c.status, 'RECEBIDA'); assert.equal(soma(await contas(p.id)), 91); assert.equal(Number(c.valorTotal), 91);
});

test('pedido já recebido em parte à mão e com avaria: a nota baixa só o que faltava', opcoes, async () => {
  const l = await novaLoja('Parte');
  const [a, b] = [await produto(l, 'Leite'), await produto(l, 'Nata')];
  const p = await pedido(l, [{ p: a, q: 10, v: 4 }, { p: b, q: 5, v: 2 }], { frete: 5, valorTotal: 55 });
  const [ia, ib] = [(await compra(p.id)).itens.find((i) => i.produtoId === a)!, (await compra(p.id)).itens.find((i) => i.produtoId === b)!];
  const m = await pedir('POST', `/api/v1/compras/${p.id}/recebimentos`, l.H, { idempotencyKey: randomUUID(), itens: [{ compraItemId: ia.id, quantidadeRecebida: 4 }, { compraItemId: ib.id, quantidadeRecebida: 5, quantidadeAvariada: 5 }] });
  assert.equal(m.s, 201, JSON.stringify(m.b));
  const antes = soma(await contas(p.id));
  const n = nota(l, [{ p: a, q: 6, total: 24 }, { p: b, q: 5, total: 10 }], { frete: 3 });
  const r = await entrou(l, n, p.id);
  assert.equal(r.pedido.completo, true);
  const c = await compra(p.id);
  assert.equal(c.status, 'RECEBIDA'); assert.deepEqual([await saldo(l, a), await saldo(l, b)], [10, 5]);
  assert.equal(soma(await contas(p.id)), Math.round((antes + 37) * 100) / 100); assert.equal(Number(c.valorTotal), soma(await contas(p.id)));
});

test('proteções: fornecedor, filial, empresa, situação do pedido, desligado e sem permissão', opcoes, async () => {
  const l = await novaLoja('Protege'); const o = await novaLoja('Outra');
  const a = await produto(l, 'Sal'); const z = await produto(l, 'Pimenta'); const ao = await produto(o, 'Sal');
  const p = await pedido(l, [{ p: a, q: 10, v: 5 }]);
  const n = () => nota(l, [{ p: a, q: 10, total: 50 }]);
  const outroForn = await prisma.fornecedor.create({ data: { empresaId: l.empresaId, nome: 'Outro', cnpj: so(generateRandomValidCnpj()), status: 'Ativo' } as any });
  const deOutro = await pedido(l, [{ p: a, q: 10, v: 5 }], { fornecedorId: outroForn.id });
  const daLoja2 = await pedido(l, [{ p: a, q: 10, v: 5 }], { filialId: l.f2 });
  const deFora = await pedido(o, [{ p: ao, q: 10, v: 5 }]);
  const intacto = async () => { assert.equal(await saldo(l, a), 0); assert.equal(await prisma.compraNotaFiscal.count({ where: { empresaId: l.empresaId } }), 0); assert.equal((await compra(p.id)).itens.length, 1); };
  assert.match((await importar(l, n(), deOutro.id)).b.error, /outro fornecedor/);
  assert.match((await importar(l, n(), daLoja2.id)).b.error, /outra filial/);
  assert.equal((await importar(l, n(), deFora.id)).s, 404);
  assert.match((await importar(l, nota(l, [{ p: z, q: 1, total: 1 }]), p.id)).b.error, /Nenhum produto/);
  await intacto();
  // A lista só traz pedido em aberto deste fornecedor e desta filial.
  await pedido(l, [{ p: a, q: 1, v: 5 }], { status: 'RASCUNHO' }); await pedido(l, [{ p: a, q: 1, v: 5 }], { status: 'CANCELADA' });
  const outroProduto = await pedido(l, [{ p: z, q: 1, v: 5 }]);
  assert.deepEqual((await pedidos(l, n())).b.pedidos.map((x: any) => [x.id, x.sugerido]), [[p.id, true], [outroProduto.id, false]]);
  assert.equal((await pedidos(l, n(), daLoja2.id)).s, 404);
  assert.deepEqual((await pedidos(l, nota(l, [{ p: a, q: 1, total: 5 }], { cnpj: so(generateRandomValidCnpj()) }))).b.pedidos, []);
  // Comprador da Loja 2 não enxerga nem usa o pedido da Loja 1.
  const c2 = await usuario(l.empresaId, 'loja2', 'COMPRAS', l.f2, [['compras', 'criar'], ['compras', 'editar'], ['compras', 'visualizar']]);
  assert.equal((await pedidos(l, n(), undefined, c2.H)).s, 403); assert.equal((await importar(l, n(), p.id, c2.H, l.f2)).s, 404);
  const soCria = await usuario(l.empresaId, 'socria', 'COMPRAS', null, [['compras', 'criar']]);
  assert.equal((await importar(l, n(), p.id, soCria.H)).s, 403);
  assert.equal((await pedir('GET', `/api/v1/compras/${p.id}/precos-para-rever`, c2.H)).s, 403);
  // Desligado: nada de pedido, e a nota entra criando a própria compra, como sempre.
  await ligar(l, false);
  assert.deepEqual((await pedidos(l, n())).b, { pedidos: [], comparacao: null });
  assert.equal((await importar(l, n(), p.id)).s, 409); await intacto();
  assert.equal('ligaAoPedido' in (await pedir('POST', `${XML}/analisar`, l.H, { xml: n().xml })).b, false);
  const r = await entrou(l, n());
  assert.notEqual(r.compraId, p.id); assert.equal('pedido' in r, false); assert.equal((await compra(p.id)).status, 'ENVIADA');
  assert.deepEqual(await rever(l, r.compraId), []);
  await ligar(l, true);
  assert.equal((await pedir('POST', `${XML}/analisar`, l.H, { xml: n().xml })).b.ligaAoPedido, true);
});

test('duas pessoas ao mesmo tempo: notas diferentes no mesmo pedido e a mesma nota duas vezes', opcoes, async () => {
  const l = await novaLoja('Junto'); const a = await produto(l, 'Pao');
  const p = await pedido(l, [{ p: a, q: 10, v: 5 }]);
  const [n1, n2] = [nota(l, [{ p: a, q: 6, total: 30 }]), nota(l, [{ p: a, q: 4, total: 20 }])];
  const r = await Promise.all([importar(l, n1, p.id), importar(l, n2, p.id), importar(l, n1, p.id)]);
  assert.deepEqual(r.map((x) => x.s).sort(), [201, 201, 409], JSON.stringify(r.map((x) => x.b)));
  const c = await compra(p.id);
  assert.equal(c.status, 'RECEBIDA'); assert.equal(await saldo(l, a), 10); assert.equal(soma(await contas(p.id)), 50); assert.equal(c.recebimentos.length, 2);
  assert.match((await importar(l, nota(l, [{ p: a, q: 1, total: 5 }]), p.id)).b.error, /não recebe mais/);
});

test('empresa que exige aprovação: nota maior que o pedido aprovado só entra por quem aprova', opcoes, async () => {
  const l = await novaLoja('Aprova'); const a = await produto(l, 'Queijo');
  await prisma.empresa.update({ where: { id: l.empresaId }, data: { comprasExigeAprovacao: true } });
  const comprador = await usuario(l.empresaId, 'comprador', 'COMPRAS', null, [['compras', 'criar'], ['compras', 'editar'], ['compras', 'visualizar']]);
  const p1 = await pedido(l, [{ p: a, q: 10, v: 5 }]); const legado = await pedido(l, [{ p: a, q: 10, v: 5 }], { status: 'SOLICITADA' });
  const caro = nota(l, [{ p: a, q: 10, total: 60 }]);
  assert.deepEqual((await pedidos(l, caro)).b.pedidos.map((x: any) => x.id), [p1.id]);
  assert.equal((await importar(l, caro, legado.id)).s, 409);
  const r = await importar(l, caro, p1.id, comprador.H);
  assert.equal(r.s, 409); assert.match(r.b.error, /passou do pedido aprovado/); assert.equal(await saldo(l, a), 0);
  assert.equal((await importar(l, nota(l, [{ p: a, q: 4, total: 20 }]), p1.id, comprador.H)).s, 201);
  assert.equal((await importar(l, nota(l, [{ p: a, q: 6, total: 36 }]), p1.id)).s, 201);
  assert.equal((await compra(p1.id)).status, 'RECEBIDA');
});

test('lote e validade da nota que esperou aprovação entram no recebimento, uma vez só', opcoes, async () => {
  const l = await novaLoja('Lote', false); const [a, b] = [await produto(l, 'Iogurte'), await produto(l, 'Manteiga')];
  await prisma.empresa.update({ where: { id: l.empresaId }, data: { comprasExigeAprovacao: true } });
  const comprador = await usuario(l.empresaId, 'comprador', 'COMPRAS', null, [['compras', 'criar'], ['compras', 'editar'], ['compras', 'visualizar']]);
  const n = nota(l, [{ p: a, q: 2, un: 'CX', fator: 6, total: 48, lotes: [['L2', 1, '2027-02-20'], ['L1', 1, '2027-02-01']] }, { p: b, q: 3, total: 12, lotes: [['M1', 3, '2027-03-01']] }]);
  const r = await importar(l, n, null, comprador.H);
  assert.equal(r.s, 201); assert.equal(r.b.recebida, false);
  const lotes = async () => (await prisma.estoqueLote.findMany({ where: { empresaId: l.empresaId }, orderBy: [{ validade: 'asc' }, { createdAt: 'asc' }] })).map((x) => [x.numero, Number(x.quantidade), x.validade.toISOString().slice(0, 10), x.origem, x.notaChave === n.chave]);
  assert.deepEqual(await lotes(), []);
  await prisma.compra.update({ where: { id: r.b.compraId }, data: { status: 'APROVADA' } });
  const itens = (await compra(r.b.compraId)).itens; const [ia, ib] = [itens.find((i) => i.produtoId === a)!, itens.find((i) => i.produtoId === b)!];
  const receber = (lista: any[]) => pedir('POST', `/api/v1/compras/${r.b.compraId}/recebimentos`, l.H, { idempotencyKey: randomUUID(), itens: lista });
  // Chega 1 caixa e meia: entra o que vence primeiro; o resto do lote espera.
  assert.equal((await receber([{ compraItemId: ia.id, quantidadeRecebida: 1.5 }])).s, 201);
  assert.deepEqual(await lotes(), [['L1', 6, '2027-02-01', 'XML', true], ['L2', 3, '2027-02-20', 'XML', true]]);
  assert.equal((await receber([{ compraItemId: ia.id, quantidadeRecebida: 0.5 }, { compraItemId: ib.id, quantidadeRecebida: 3 }])).s, 201);
  assert.deepEqual(await lotes(), [['L1', 6, '2027-02-01', 'XML', true], ['L2', 3, '2027-02-20', 'XML', true], ['L2', 3, '2027-02-20', 'XML', true], ['M1', 3, '2027-03-01', 'XML', true]]);
  assert.deepEqual(((await compra(r.b.compraId)).notasFiscais[0].dadosFiscais as any).lotesPendentes, []);
});

test('custo subiu: sugere produto, kit e preço da filial, e só muda o que for aceito', opcoes, async () => {
  const l = await novaLoja('Preco');
  const tipo = async (codigo: string) => (await prisma.tipoProduto.create({ data: { empresaId: l.empresaId, codigo, nome: codigo } as any })).id;
  const [kitTipo, insumo] = [await tipo('KIT'), await tipo('INSUMO')];
  const ult = { politicaCusto: 'ULTIMO_CUSTO' };
  const a = await produto(l, 'Azeite', { ...ult, custo: 20, precoVenda: 32 }); const igual = await produto(l, 'Vinagre', ult);
  const carne = await produto(l, 'Carne', { ...ult, custo: 30, precoVenda: 40, tipoProdutoId: insumo });
  const semMargem = await produto(l, 'Isca', { ...ult, custo: 10, precoVenda: 9 });
  const kit = await produto(l, 'Lanche', { custo: 6, precoVenda: 18, tipoProdutoId: kitTipo });
  await prisma.composicaoKit.create({ data: { empresaId: l.empresaId, kitProdutoId: kit, ingredienteProdutoId: carne, quantidadePorKit: 0.2 } });
  await prisma.produtoFilial.create({ data: { empresaId: l.empresaId, produtoId: a, filialId: l.f2, precoVenda: 34 } });
  const r = await entrou(l, nota(l, [{ p: a, q: 10, total: 220 }, { p: igual, q: 10, total: 50 }, { p: carne, q: 10, total: 360 }, { p: semMargem, q: 1, total: 11 }]));
  const s = await rever(l, r.compraId);
  assert.deepEqual(s.map((x) => [x.produtoId, x.filialId, x.custoAntes, x.custoAgora, x.preco, x.precoSugerido, x.kit]), [
    [a, null, 20, 22, 32, 35.2, false], [a, l.f2, 20, 22, 34, 37.4, false], [semMargem, null, 10, 11, 9, null, false], [kit, null, 6, 7.2, 18, 21.6, true],
  ]);
  assert.deepEqual([s[0].margemAntes, s[0].margemAgora], [37.5, 31.25]);
  const preco = async (id: string) => Number((await prisma.produto.findUniqueOrThrow({ where: { id } })).precoVenda);
  assert.deepEqual([await preco(a), await preco(kit)], [32, 18], 'ver a lista não muda preço');
  const aplicar = (itens: any[], h = l.H) => pedir('POST', `/api/v1/compras/${r.compraId}/precos-para-rever`, h, { itens });
  // Recusas: preço que mudou, abaixo do custo, produto alheio à entrada; uma falha desfaz todas.
  const ok = { produtoId: a, precoAtual: 32, precoNovo: 35.9 };
  assert.equal((await aplicar([ok, { produtoId: kit, precoAtual: 17, precoNovo: 20 }])).s, 409);
  assert.equal((await aplicar([ok, { produtoId: semMargem, precoAtual: 9, precoNovo: 10.5 }])).s, 422);
  assert.equal((await aplicar([ok, { produtoId: igual, precoAtual: 10, precoNovo: 12 }])).s, 409);
  assert.equal((await aplicar([ok, ok])).s, 400);
  const semEditar = await usuario(l.empresaId, 'ver', 'COMPRAS', null, [['compras', 'visualizar'], ['custos', 'visualizar']]);
  assert.equal((await aplicar([ok], semEditar.H)).s, 403);
  assert.deepEqual([await preco(a), await preco(kit)], [32, 18]);
  // Preso à Loja 1: não vê nem muda o preço próprio da Loja 2.
  const loja1 = await usuario(l.empresaId, 'loja1', 'COMPRAS', l.f1, [['compras', 'visualizar'], ['custos', 'visualizar'], ['produtos', 'editar']]);
  assert.ok((await rever(l, r.compraId, loja1.H)).every((x) => x.filialId === null));
  assert.equal((await aplicar([{ produtoId: a, filialId: l.f2, precoAtual: 34, precoNovo: 38 }], loja1.H)).s, 409);
  const feito = await aplicar([ok, { produtoId: a, filialId: l.f2, precoAtual: 34, precoNovo: 37.4 }]);
  assert.deepEqual(feito.b, { alterados: 2 });
  assert.equal(await preco(a), 35.9); assert.equal(await preco(kit), 18, 'o que não foi marcado fica igual');
  const pa = await prisma.produto.findUniqueOrThrow({ where: { id: a } });
  assert.equal(Number(pa.margem), 38.72); assert.equal(Number(pa.custo), 22);
  assert.equal(Number((await prisma.produtoFilial.findFirstOrThrow({ where: { produtoId: a } })).precoVenda), 37.4);
  assert.deepEqual((await prisma.produtoPrecoHistorico.findMany({ where: { produtoId: a, campo: { in: ['PRECO_VENDA', 'PRECO_FILIAL'] } }, orderBy: { campo: 'asc' } })).map((h) => [h.campo, Number(h.valorAnterior), Number(h.valorNovo), h.usuarioId === l.donoId]), [['PRECO_FILIAL', 34, 37.4, true], ['PRECO_VENDA', 32, 35.9, true]]);
  // Revisto sai da lista; repetir o pedido não aumenta de novo.
  assert.deepEqual((await rever(l, r.compraId)).map((x) => x.produtoId), [semMargem, kit]); assert.equal((await aplicar([ok])).s, 409);
});

test('feito em fornada: entra na lista pelo custo da próxima receita; ingrediente que não tinha custo não inventa preço', opcoes, async () => {
  const l = await novaLoja('Fornada');
  const tipo = async (codigo: string) => (await prisma.tipoProduto.create({ data: { empresaId: l.empresaId, codigo, nome: codigo } as any })).id;
  const [kitTipo, insumo, fabricado] = [await tipo('KIT'), await tipo('INSUMO'), await tipo('FABRICADO')];
  const ing = (nome: string, custo: number) => produto(l, nome, { politicaCusto: 'ULTIMO_CUSTO', custo, precoVenda: 0, tipoProdutoId: insumo });
  const [farinha, sal, creme] = [await ing('Farinha', 5), await ing('Sal', 2), await ing('Creme', 0)];
  const feito = async (nome: string, tipoProdutoId: string, extra: Record<string, unknown>, itens: Array<[string, number]>) => {
    const id = await produto(l, nome, { ehKit: tipoProdutoId === fabricado, tipoProdutoId, ...extra });
    await prisma.composicaoKit.createMany({ data: itens.map(([ingredienteProdutoId, quantidadePorKit]) => ({ empresaId: l.empresaId, kitProdutoId: id, ingredienteProdutoId, quantidadePorKit })) }); return id;
  };
  const pao = await feito('Pão', fabricado, { custo: 0.5, precoVenda: 2, rendimentoReceita: 10 }, [[farinha, 0.1]]);
  const chapa = await feito('Pão na chapa', kitTipo, { custo: 0.5, precoVenda: 5 }, [[pao, 1]]);
  await feito('Sonho', fabricado, { custo: 0.5, precoVenda: 6, rendimentoReceita: 10 }, [[farinha, 0.1], [creme, 0.05]]);
  await feito('Copo de creme', kitTipo, { custo: 0, precoVenda: 9 }, [[creme, 0.2], [sal, 0.001]]);
  await feito('Outro', fabricado, { custo: 1, precoVenda: 3 }, [[sal, 0.1]]);
  await prisma.produtoFilial.create({ data: { empresaId: l.empresaId, produtoId: pao, filialId: l.f2, precoVenda: 3 } });
  const r = await entrou(l, nota(l, [{ p: farinha, q: 10, total: 60 }, { p: creme, q: 1, total: 30 }]));
  assert.deepEqual((await rever(l, r.compraId)).map((x) => [x.produtoId, x.filialId, x.custoAntes, x.custoAgora, x.precoSugerido, x.kit, x.fornada]), [
    [pao, null, 0.5, 0.6, 2.4, false, true], [pao, l.f2, 0.5, 0.6, 3.6, false, true], [chapa, null, 0.5, 0.6, 6, true, false],
  ]);
  assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: pao } })).custo), 0.5, 'o custo do cadastro só muda ao produzir');
});
