/**
 * Um dia de padaria com as funções da IA encadeadas: nota por foto → receita por foto → produção → venda →
 * reposição → pedido → nova nota dentro do pedido → resumo do dia. Cada fase tem o seu teste; este confere se
 * uma entrega à outra os mesmos números. A IA é trocada por respostas prontas no `fetch`.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import sharp from 'sharp';
import { prisma } from '../src/lib/prisma.js';
import { dataNoFuso } from '../src/lib/fuso.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { ACOES, MODULOS } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { gravarParametros } from '../src/modules/parametros/parametros.service.js';
import { garantirCatalogoPadrao } from '../src/modules/produtos/catalogo-produtos.service.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { compraXmlRoutes } from '../src/modules/compras/compra-xml.routes.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { notaFotoRoutes } from '../src/modules/compras/nota-foto.routes.js';
import { calcularReposicao } from '../src/modules/compras/reposicao.service.js';
import { resumoCurto } from '../src/modules/gestao/resumo-dia.service.js';
import { pdvRoutes } from '../src/modules/pdv/pdv.routes.js';
import { kitsRoutes } from '../src/modules/produtos/kits.routes.js';
import { receitaFotoRoutes } from '../src/modules/produtos/receita-foto.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SP = 'America/Sao_Paulo';
const fetchReal = globalThis.fetch; const chaveReal = process.env.GEMINI_API_KEY;
let app: FastifyInstance; let resposta: unknown;

before(async () => {
  if (!BANCO_DE_TESTE) return;
  process.env.GEMINI_API_KEY = randomUUID(); delete process.env.GEMINI_URL_LOCAL;
  globalThis.fetch = (async (url: any, init: any) => (String(url).includes('generativelanguage')
    ? Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(resposta) }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }) : fetchReal(url, init))) as any;
  app = Fastify({ logger: false });
  app.setErrorHandler((e: any, _req: any, reply: any) => { const r = classificarErro(e) as any; return reply.status(r.status).send(r.corpo ?? r.body ?? { error: e.message }); });
  await app.register(jwt, { secret: randomUUID() }); await registerAuthentication(app);
  for (const r of [comprasRoutes, compraFichaRoutes, compraXmlRoutes, notaFotoRoutes, receitaFotoRoutes, kitsRoutes, vendasRoutes, pdvRoutes]) await app.register(r as any);
  await app.ready();
});
after(async () => { globalThis.fetch = fetchReal; if (chaveReal) process.env.GEMINI_API_KEY = chaveReal; else delete process.env.GEMINI_API_KEY; await app?.close(); await prisma.$disconnect(); });

function novaChave(doc: string, numero: number, anoMes: string) {
  const c = `35${anoMes}${doc}55001${String(numero).padStart(9, '0')}1${String(randomInt(1e8)).padStart(8, '0')}`;
  let peso = 2; let s = 0;
  for (let i = 42; i >= 0; i--) { s += Number(c[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const dv = 11 - (s % 11); return c + (dv >= 10 ? 0 : dv);
}
const br = (n: number, casas = 2) => n.toFixed(casas).replace('.', ',');
const igual = (a: number, b: number, msg: string, folga = 1e-6) => assert.ok(Math.abs(a - b) <= folga, `${msg}: ${a} ≠ ${b}`);

test('padaria: nota → receita → produção → venda → pedido → nota no pedido → resumo, com os números batendo', opcoes, async () => {
  const e = await prisma.empresa.create({ data: { nome: `Padaria ${randomUUID().slice(0, 8)}`, cnpj: generateRandomValidCnpj(), ramo: 'ALIMENTACAO' } });
  const f = await prisma.filial.create({ data: { empresaId: e.id, nome: 'Matriz', status: 'ATIVO' } });
  const u = await prisma.usuario.create({ data: { empresaId: e.id, nome: 'dono', cargo: 'ADMIN', email: `fx-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ usuarioId: u.id, modulo, acao, permitido: true }))) });
  await garantirCatalogoPadrao(e.id);
  await gravarParametros(e.id, '', { 'estoque.reposicaoInteligente': true, 'estoque.notaLigadaAoPedido': true, 'estoque.entradaPorFoto': true, 'ia.receitaPorFoto': true, 'ia.resumoCurtoWhatsapp': true }, { usuarioId: u.id });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: e.id, email: u.email, jti: randomUUID(), emitidoEmMs: Date.now() } as any)}` };
  const chama = async (method: 'GET' | 'POST', url: string, payload?: unknown, esperado = [200, 201], extra = {}) => {
    const r = await app.inject({ method, url, headers: { ...H, ...extra }, payload: payload as any });
    assert.ok(esperado.includes(r.statusCode), `${url}: ${r.statusCode} ${r.body.slice(0, 500)}`); return r.json() as any;
  };
  const fotos = [(await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#eee' } }).jpeg().toBuffer()).toString('base64')];
  const novo = (nome: string, unidade: string, precoVenda = 0) => prisma.produto.create({ data: { empresaId: e.id, nome, sku: randomUUID().slice(0, 10), unidade, precoVenda, custo: 0 } as any });
  const [farinha, fermento, acucar, manteiga, pao, chapa] = [await novo('Farinha de trigo', 'KG'), await novo('Fermento biológico', 'KG'), await novo('Açúcar', 'KG'), await novo('Manteiga', 'KG'), await novo('Pão francês', 'UN', 1), await novo('Pão na chapa', 'UN', 6)];
  const saldo = async (id: string) => Number((await prisma.estoque.findFirst({ where: { empresaId: e.id, produtoId: id } }))?.quantidade ?? 0);
  const custo = async (id: string) => Number((await prisma.produto.findUniqueOrThrow({ where: { id } })).custo);

  const hoje = dataNoFuso(new Date(), SP); const [a, m, d] = hoje.split('-');
  const doc = generateRandomValidCnpj().replace(/\D/g, '');
  const entrada = async (numero: number, linhas: Array<[{ id: string; nome: string }, number, number]>, compraId?: string) => {
    const total = linhas.reduce((s, [, q, v]) => s + q * v, 0);
    resposta = {
      documento: 'DANFE', notasDiferentes: false, chave: novaChave(doc, numero, `${a.slice(2)}${m}`), numero: String(numero), serie: '1', dataEmissao: `${d}/${m}/${a}`, emitenteDocumento: doc, emitenteNome: 'Moinho Teste', emitenteIe: null, destinatarioDocumento: null,
      itens: linhas.map(([p, q, v]) => ({ codigo: p.nome.slice(0, 5), ean: null, descricao: p.nome, ncm: null, unidade: 'KG', quantidade: br(q, 4), valorUnit: br(v, 4), valorTotal: br(q * v), desconto: null, ipi: null })),
      produtos: br(total), desconto: null, frete: null, seguro: null, outras: null, ipi: null, st: null, total: br(total), duplicatas: [{ numero: '1', vencimento: `${d}/${m}/${a}`, valor: br(total) }], duvidas: [],
    };
    const l = await chama('POST', '/api/v1/compras/foto/ler', { fotos });
    const vinculos = linhas.map(([p], i) => ({ nItem: i + 1, produtoId: p.id, fator: 1 }));
    return chama('POST', '/api/v1/compras/foto/importar', { leituraId: l.leituraId, nota: l.nota, confirmados: l.duvidas.map((x: any) => x.id), filialId: f.id, vinculos, compraId });
  };
  const receita = async (produto: { id: string }, modo: string, rendimento: number, itens: Array<[string, string, string | null]>) => {
    resposta = { documento: 'RECEITA', variasReceitas: false, titulo: 'x', rendimento: null, itens: itens.map(([nome, quantidade, unidade]) => ({ nome, quantidade, unidade })), duvidas: [] };
    const l = await chama('POST', '/receita/foto/ler', { fotos, produtoId: produto.id });
    const corpo = { leituraId: l.leituraId, receita: { produtoId: produto.id, modo, rendimento, trocar: false }, itens: l.itens };
    const { conferencia: c } = await chama('POST', '/receita/foto/conferir', corpo);
    await chama('POST', '/receita/foto/gravar', { ...corpo, confirmados: [c.receita.id, ...c.itens.map((x: any) => x.id)] });
    return c;
  };

  // 1. A nota entra pela foto: estoque, custo e conta a pagar de hoje.
  await entrada(101, [[farinha, 20, 5], [fermento, 1, 40], [acucar, 5, 4], [manteiga, 2, 50]]);
  assert.deepEqual(await Promise.all([farinha, fermento, acucar, manteiga].map((p) => saldo(p.id))), [20, 1, 5, 2]);
  assert.equal(await custo(farinha.id), 5);

  // 2. A receita usa esses custos. 1/2 xícara de açúcar = 100 g.
  const c = await receita(pao, 'FORNADA', 30, [['Farinha de trigo', '1', 'kg'], ['Fermento biológico', '10', 'g'], ['Açúcar', '1/2', 'xícara']]);
  assert.equal(c.receita.custoTotal, 5.8); assert.deepEqual(c.receita.pesoPorUnidade, { gramas: 37, semPeso: [] });
  await chama('POST', `/produtos/${pao.id}/kit/produzir`, { filialId: f.id, quantidade: 300, idempotencyKey: randomUUID() });
  assert.deepEqual(await Promise.all([farinha, fermento, acucar, pao].map((p) => saldo(p.id))), [10, 0.9, 4, 300]);
  assert.equal(await custo(pao.id), 0.1933);

  // 3. O pão pronto entra na receita do pão na chapa, feito na hora. 2 colheres de chá de manteiga = 9 g.
  const k = await receita(chapa, 'NA_HORA', 1, [['Pão francês', '1', null], ['Manteiga', '2', 'colheres de chá']]);
  assert.equal(k.itens[1].porUnidade, '9 g');
  await chama('POST', '/pdv/caixa/abrir', { filialId: f.id, fundoTroco: 100 });
  const vender = (id: string, quantidade: number, valor: number) => chama('POST', '/vendas', { filialId: f.id, formaPagamento: 'DINHEIRO', itens: [{ produtoId: id, quantidade, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor }] });
  await vender(pao.id, 200, 200); await vender(chapa.id, 10, 60);
  assert.deepEqual(await Promise.all([pao, manteiga, farinha].map((p) => saldo(p.id))), [90, 1.91, 10]);

  // 4. A reposição vê o consumo da produção como venda da farinha; o pão é para produzir, não comprar.
  const rep = new Map((await calcularReposicao(e.id, { dias: 30, coberturaDias: 15, filialId: f.id })).map((x) => [x.produtoId, x]));
  assert.equal(rep.get(farinha.id)!.demanda, 10); assert.equal(rep.get(pao.id)!.demanda, 210); assert.equal(rep.get(pao.id)!.acao, 'PRODUZIR'); assert.equal(rep.has(chapa.id), false);
  const s = await chama('GET', `/api/v1/compras/sugestao-pedidos?filialId=${f.id}`);
  const linha = s.itens.find((x: any) => x.produtoId === farinha.id);
  assert.ok(!s.itens.some((x: any) => [pao.id, chapa.id].includes(x.produtoId)));
  assert.equal(linha.quantidade, rep.get(farinha.id)!.repor); assert.ok(linha.fornecedorId, 'o fornecedor veio da nota');
  const pedido = { filialId: f.id, pedidos: [{ fornecedorId: linha.fornecedorId, itens: [{ produtoId: farinha.id, quantidade: linha.quantidade, emPedidos: linha.emPedidos }] }] };
  const chave = randomUUID();
  const p1 = await chama('POST', '/api/v1/compras/pedidos-automaticos', pedido, [201], { 'x-idempotency-key': chave });
  await chama('POST', '/api/v1/compras/pedidos-automaticos', pedido, [200, 201], { 'x-idempotency-key': chave });
  const compraId = p1.compras[0].id; assert.equal(await prisma.compra.count({ where: { empresaId: e.id, status: 'RASCUNHO' } }), 1);
  assert.ok(!(await chama('GET', `/api/v1/compras/sugestao-pedidos?filialId=${f.id}`)).itens.some((x: any) => x.produtoId === farinha.id), 'já pedida não é sugerida de novo');
  await chama('POST', `/api/v1/compras/${compraId}/acao`, { acao: 'APROVAR' });

  // 5. A segunda nota, mais cara, entra dentro do pedido.
  const q = linha.quantidade;
  const r2 = await entrada(102, [[farinha, q, 6]], compraId);
  assert.equal(r2.compraId, compraId); assert.equal(await prisma.compra.count({ where: { empresaId: e.id } }), 2);
  assert.equal((await prisma.compra.findUniqueOrThrow({ where: { id: compraId } })).status, 'RECEBIDA');
  igual(await saldo(farinha.id), 10 + q, 'saldo da farinha'); igual(await custo(farinha.id), (10 * 5 + q * 6) / (10 + q), 'custo médio', 0.0051);

  // A farinha subiu: o pão e o pão na chapa entram na revisão de preço com o custo da próxima fornada.
  const rever = async () => (await chama('GET', `/api/v1/compras/${compraId}/precos-para-rever`)).itens as any[];
  const f2 = await custo(farinha.id); const paoAgora = Math.round((f2 / 30 + 0.8 / 30) * 1e4) / 1e4;
  const lista = new Map((await rever()).map((x) => [x.produtoId, x]));
  assert.deepEqual([...lista.keys()].sort(), [pao.id, chapa.id].sort());
  assert.equal(lista.get(pao.id).fornada, true); assert.equal(lista.get(pao.id).custoAntes, 0.1933); igual(lista.get(pao.id).custoAgora, paoAgora, 'custo da próxima fornada', 1e-4);
  assert.equal(lista.get(chapa.id).kit, true); igual(lista.get(chapa.id).custoAgora - lista.get(chapa.id).custoAntes, paoAgora - 0.1933, 'o pão na chapa sobe o que o pão subiu', 2e-4);
  assert.equal(await custo(pao.id), 0.1933, 'ver a lista não muda o custo');
  await chama('POST', `/api/v1/compras/${compraId}/precos-para-rever`, { itens: [{ produtoId: pao.id, precoAtual: 1, precoNovo: 0.2 }] }, [422]);
  await chama('POST', `/api/v1/compras/${compraId}/precos-para-rever`, { itens: [{ produtoId: pao.id, precoAtual: 1, precoNovo: lista.get(pao.id).precoSugerido }] });
  assert.deepEqual((await rever()).map((x) => x.produtoId), [chapa.id], 'o que já foi revisto sai da lista');
  await chama('POST', `/produtos/${pao.id}/kit/produzir`, { filialId: f.id, quantidade: 30, idempotencyKey: randomUUID() });
  igual(await custo(pao.id), paoAgora, 'a fornada seguinte grava o custo que a lista mostrou', 1e-4);

  // 6. Cada saldo é a soma das suas movimentações, e o dinheiro fecha.
  for (const x of await prisma.estoque.findMany({ where: { empresaId: e.id } })) {
    const movs = await prisma.estoqueMovimentacao.findMany({ where: { empresaId: e.id, produtoId: x.produtoId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (movs.length) igual(movs.reduce((t, y) => t + Number(y.saldoPosterior) - Number(y.saldoAnterior), 0), Number(x.quantidade), `movimentações de ${x.produtoId}`);
  }
  const fin = await prisma.financeiro.groupBy({ by: ['tipo'], where: { empresaId: e.id }, _sum: { valor: true } });
  const notas = 260 + q * 6;
  igual(Number(fin.find((x) => x.tipo === 'DESPESA')!._sum.valor), notas, 'contas a pagar = as duas notas', 0.005);
  igual(Number(fin.find((x) => x.tipo === 'RECEITA')!._sum.valor), 260, 'receitas = as vendas', 0.005);

  // 7. O resumo diz os mesmos números.
  const { texto } = await resumoCurto(e.id, { hora: '20:00', filialId: f.id, fuso: SP });
  assert.match(texto, /R\$ 260,00 em 2 vendas/); assert.ok(texto.replace(/\./g, '').includes(`hoje R$ ${br(notas)} (2 contas)`), texto);
});
