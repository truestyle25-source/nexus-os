/**
 * Plano da IA (25/12/2026) — Fase 7: foto da receita vira a ficha técnica.
 *
 * Critério do plano: sem rendimento não salva, e a baixa de 30 unidades é igual à receita inteira. A IA é
 * trocada por um servidor de mentira no `fetch`; banco, rotas, produção e venda são o código da produção.
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import sharp from 'sharp';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { ACOES, MODULOS } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { gravarParametros, limparCacheParametros } from '../src/modules/parametros/parametros.service.js';
import { garantirCatalogoPadrao } from '../src/modules/produtos/catalogo-produtos.service.js';
import { kitsRoutes } from '../src/modules/produtos/kits.routes.js';
import { expandirKitParaVenda, validarMudancaDeTipo } from '../src/modules/produtos/kit.service.js';
import { quantidadeLivre } from '../src/modules/clube/loja-clube.service.js';
import { faltasDeIngredientes, fichasSemBaixa } from '../src/modules/comandas/operacao-restaurante.service.js';
import { CHAVE_RECEITA, receitaFotoRoutes } from '../src/modules/produtos/receita-foto.routes.js';
import { medidaPadrao, pesoEmGramas } from '../src/modules/produtos/medida-caseira.js';
import { gravarReceita, interpretarReceita, parecidos, quantidadeEscrita } from '../src/modules/produtos/receita-foto.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };

const linha = (nome: string | null, quantidade: string | null, unidade: string | null = null) => ({ nome, quantidade, unidade });
const PAO = {
  documento: 'RECEITA', variasReceitas: false, titulo: 'Pão francês', rendimento: '30 pães',
  itens: [linha('Farinha de trigo', '1', 'kg'), linha('Fermento biológico seco', '10', 'g'), linha('Sal', '20', 'g'), linha('Água', '600', 'ml')],
  duvidas: [] as unknown[],
};
const com = (x: Record<string, unknown>) => ({ ...PAO, ...x });

// ---------------------------------------------------------------- leitura
test('quantidades escritas: fração, vírgula e número; faixa e duas leituras ficam vazias', () => {
  for (const [s, n] of [['300', 300], ['1,5', 1.5], ['1/2', 0.5], ['½', 0.5], ['1 ½', 1.5], ['1½', 1.5], ['2 1/4', 2.25], ['1/3', 0.333333], ['1.500,5', 1500.5]] as const) assert.equal(quantidadeEscrita(s), n, s);
  for (const s of ['', 'duas', '2 a 3', '1.500', '1/0', '0', '-1', 'a gosto', '3-4']) assert.equal(quantidadeEscrita(s), null, s);
});

test('medida exata entra; caseira, "a gosto" e o que não deu para ler ficam sem quantidade', () => {
  const l = interpretarReceita(com({ itens: [linha('Farinha', '300g'), linha('Leite', '1/2', 'Litro'), linha('Ovos', '3'), linha('Açúcar', '2', 'xícaras'), linha('Sal', null, 'a gosto'), linha('Óleo', '2 a 3', 'ml'), linha('Queijo', null), linha('Leite condensado', '1', 'lata')] }));
  assert.deepEqual(l.itens.map((i) => [i.quantidade, i.unidade, i.medida]), [
    [300, 'g', '300 g'], [0.5, 'L', '1/2 Litro'], [3, 'UN', '3'], [null, null, '2 xícaras'], [null, null, 'a gosto'], [null, 'mL', '2 a 3 ml'], [null, null, ''], [null, null, '1 lata'],
  ]);
  assert.equal(l.rendimentoLido, '30 pães', 'o rendimento impresso é só lembrete');
  assert.ok(l.itens.every((i) => i.destino === null && i.produtoId === null));
});

test('respostas estranhas são recusadas; dúvidas chegam na linha certa', () => {
  assert.throws(() => interpretarReceita(com({ documento: 'OUTRO' })), /não parece ser uma receita/);
  assert.throws(() => interpretarReceita(com({ variasReceitas: true })), /mais de uma receita/);
  for (const lixo of [null, [], 'texto', 5, {}, { itens: 'x' }, { itens: [null, 3] }]) assert.throws(() => interpretarReceita(lixo), /Não achei ingredientes/);
  assert.throws(() => interpretarReceita(com({ itens: Array(101).fill(linha('A', '1', 'g')) })), /mais de 100/);
  const l = interpretarReceita(com({ duvidas: [{ campo: 'quantidade', linha: 2, motivo: 'rasurado' }, { campo: 'geral', linha: null, motivo: 'canto cortado' }] }));
  assert.deepEqual(l.geral, ['canto cortado']); assert.deepEqual(l.avisos, [{ nItem: 2, campo: 'quantidade', valor: '10', motivo: 'Leitura incerta: rasurado' }]);
});

test('ingrediente encontra o produto do estoque sem confundir', () => {
  const p = ['Farinha de Trigo Especial 5kg', 'Farinha de rosca', 'Leite integral 1L', 'Leite condensado', 'Ovo branco', 'SAL'].map((nome) => ({ id: nome, nome }));
  assert.equal(parecidos('farinha de trigo', p)[0].id, 'Farinha de Trigo Especial 5kg');
  assert.equal(parecidos('ovos', p)[0].id, 'Ovo branco'); assert.deepEqual(parecidos('sal', p), [{ id: 'SAL', nome: 'SAL', igual: true }]);
  assert.ok(parecidos('trigo', p).every((x) => !x.igual), 'só sugestão'); assert.deepEqual(parecidos('manteiga', p), []);
});

test('medida padrão: xícara 240 mL, e gramas conforme o ingrediente ou o estoque', () => {
  const kg = ['kg', 'g']; const L = ['L', 'mL'];
  const casos: Array<[number, string, string, string[] | null, string | null]> = [
    [1, 'xícara', 'Leite', null, '240 mL'], [1, 'xícara', 'Leite integral', kg, '240 g'], [0.5, 'xícara (chá)', 'Açúcar', null, '100 g'], [2, 'xícaras de chá', 'Farinha de trigo', kg, '240 g'], [1, 'copo', 'Água morna', null, '200 mL'],
    [1, 'colher de sopa', 'Manteiga sem sal', null, '14 g'], [1, 'colher (chá)', 'Sal', kg, '6 g'], [3, 'colheres de sopa', 'Óleo de soja', L, '45 mL'], [1, 'xícara de café', 'Água', null, '50 mL'], [1, 'xícara', 'Leite em pó', null, '120 g'],
    [1, 'xícara', 'Calda especial', L, '240 mL'], [200, 'ml', 'Óleo', kg, '183 g'], [220, 'g', 'Óleo', L, '240 mL'],
    // Sem peso seguro, continua pedindo para pesar.
    [1, 'xícara', 'Farinha de amêndoas', kg, null], [1, 'xícara', 'Leite ninho', null, null], [1, 'xícara', 'Arroz cozido', kg, null], [1, 'colher', 'Sal', null, null], [2, 'colheres de sopa cheias', 'Cacau', null, null], [1, 'pitada', 'Sal', null, null], [1, 'xícara', 'Leite', ['UN'], null],
    // O que já está numa unidade que serve não é tocado.
    [300, 'g', 'Farinha de trigo', kg, null], [200, 'ml', 'Leite', null, null],
  ];
  for (const [n, u, nome, aceitas, esperado] of casos) { const m = medidaPadrao(n, u, nome, aceitas); assert.equal(m && `${m.quantidade} ${m.unidade}`, esperado, `${n} ${u} de ${nome}`); }
});

test('faixa e número sobrando não viram medida; "1 e 1/2" vira', () => {
  const le = (quantidade: string, unidade: string) => { const [i] = interpretarReceita(com({ itens: [linha('Leite', quantidade, unidade)] })).itens; return i.medida; };
  const converte = (medida: string) => { const [, n, u] = medida.match(/^([\d.,/ ½¼¾⅓⅔⅛]+)\s*(.*)$/)!; return medidaPadrao(quantidadeEscrita(n), u, 'Leite', null); };
  for (const [q, u] of [['1-2', 'xícaras'], ['1-2', 'litros'], ['1 a 2', 'xícaras'], ['1', 'xícara 1/2'], ['1', 'xícara ½'], ['1+1/2', 'xícara'], ['2 e 3', 'xícaras']]) assert.equal(converte(le(q, u)), null, `${q} ${u}`);
  for (const [q, u] of [['1 e 1/2', 'xícara'], ['1e1/2', 'xícara'], ['1 e ½', 'xícara'], ['1 e 1/2 xícara', '']]) assert.deepEqual(converte(le(q, u)), { quantidade: 360, unidade: 'mL' }, `${q} ${u}`);
  assert.equal(interpretarReceita(com({ itens: [linha('Farinha', '1 e 1/2', 'kg')] })).itens[0].quantidade, 1.5);
});

// ---------------------------------------------------------------- rotas e banco
let app: FastifyInstance;
let ia: () => Response | Promise<Response>;
const pedidosIa: any[] = [];
const fetchReal = globalThis.fetch; const chaveReal = process.env.GEMINI_API_KEY;
const responde = (dados: unknown) => () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(dados) }] } }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 400 } });

type Loja = { id: string; filial: string; usuario: string; H: Record<string, string> };
async function novaLoja(p: { ligada?: boolean; semPermissao?: string; plano?: string; ramo?: 'ALIMENTACAO' | 'MERCADO' } = {}): Promise<Loja> {
  const e = await prisma.empresa.create({ data: { nome: `Receita ${randomUUID().slice(0, 8)}`, cnpj: generateRandomValidCnpj(), ramo: p.ramo ?? 'ALIMENTACAO' } });
  if (p.plano) await prisma.assinatura.create({ data: { empresaId: e.id, plano: p.plano, trialInicio: new Date(), trialFim: new Date(Date.now() + 864e5) } });
  const f = await prisma.filial.create({ data: { empresaId: e.id, nome: 'Matriz', status: 'ATIVO' } });
  const email = `f7-${randomUUID().slice(0, 8)}@teste.local`;
  const u = await prisma.usuario.create({ data: { empresaId: e.id, nome: 'dono', cargo: 'ADMIN', email, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ usuarioId: u.id, modulo, acao, permitido: `${modulo}.${acao}` !== p.semPermissao }))) });
  if (p.ligada !== false) await gravarParametros(e.id, '', { [CHAVE_RECEITA]: true }, { usuarioId: u.id });
  await garantirCatalogoPadrao(e.id);
  return { id: e.id, filial: f.id, usuario: u.id, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: e.id, email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } };
}
const req = async (l: Loja, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => { const r = await app.inject({ method, url, headers: l.H, payload: payload as any }); return { status: r.statusCode, json: r.json() as any }; };
const pede = (l: Loja, rota: string, payload: unknown) => req(l, 'POST', `/receita/foto/${rota}`, payload);
const foto = sharp({ create: { width: 900, height: 1200, channels: 3, background: '#eee' } }).jpeg().toBuffer();
const ler = async (l: Loja, produtoId?: string) => pede(l, 'ler', { fotos: [(await foto).toString('base64')], produtoId });
async function produto(l: Loja, nome: string, d: Record<string, unknown> = {}, saldo?: number) {
  const p = await prisma.produto.create({ data: { empresaId: l.id, nome, custo: 0, precoVenda: 0, unidade: 'UN', ...d } as any });
  if (saldo != null) await prisma.estoque.create({ data: { empresaId: l.id, filialId: l.filial, produtoId: p.id, quantidade: saldo, valorTotal: 0 } });
  return p;
}
const saldoDe = async (l: Loja, id: string) => Number((await prisma.estoque.findFirst({ where: { empresaId: l.id, produtoId: id } }))?.quantidade ?? 0);
const ids = (c: any) => [c.receita.id, ...c.itens.map((x: any) => x.id)];
/** Ingredientes do pão no estoque, e a leitura já ligada a eles. "KG" é como o cadastro antigo grava. */
async function padaria(l: Loja) {
  const pao = await produto(l, 'Pão francês', { precoVenda: 1 });
  const farinha = await produto(l, 'Farinha de trigo', { unidade: 'KG', custo: 5 }, 100);
  const fermento = await produto(l, 'Fermento biológico seco', { unidade: 'KG', custo: 40 }, 1);
  const sal = await produto(l, 'Sal', { unidade: 'kg', custo: 2 }, 10);
  const agua = await produto(l, 'Água', { unidade: 'L', custo: 0.01, controlaEstoque: false });
  const r = (await ler(l, pao.id)).json;
  return { pao, farinha, fermento, sal, agua, r, receita: { produtoId: pao.id, modo: 'FORNADA', rendimento: 30, trocar: false } as any };
}
const conferir = async (l: Loja, leituraId: string, receita: any, itens: any[]) => { const r = await pede(l, 'conferir', { leituraId, receita, itens }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.conferencia; };
const salvar = async (l: Loja, leituraId: string, receita: any, itens: any[]) => pede(l, 'gravar', { leituraId, receita, itens, confirmados: ids(await conferir(l, leituraId, receita, itens)) });
const produzir = (l: Loja, id: string, quantidade: number) => req(l, 'POST', `/produtos/${id}/kit/produzir`, { filialId: l.filial, quantidade, idempotencyKey: randomUUID() });

before(async () => {
  if (!BANCO_DE_TESTE) return;
  process.env.GEMINI_API_KEY = randomUUID(); delete process.env.GEMINI_URL_LOCAL;
  globalThis.fetch = (async (url: any, init: any) => { if (!String(url).includes('generativelanguage')) return fetchReal(url, init); pedidosIa.push(JSON.parse(init.body)); return ia(); }) as any;
  app = Fastify({ logger: false });
  app.setErrorHandler((e: any, _req: any, reply: any) => { const r = classificarErro(e) as any; return reply.status(r.status).send(r.corpo ?? r.body ?? { error: e.message }); });
  await app.register(jwt, { secret: randomUUID() }); await registerAuthentication(app); await app.register(receitaFotoRoutes); await app.register(kitsRoutes); await app.ready();
});
after(async () => { globalThis.fetch = fetchReal; if (chaveReal) process.env.GEMINI_API_KEY = chaveReal; else delete process.env.GEMINI_API_KEY; await app?.close(); await prisma.$disconnect(); });
beforeEach(() => { pedidosIa.length = 0; limparCacheParametros(); ia = responde(PAO); });

test('fornada: 10 g de fermento em 30 pães; produzir 30 baixa exatamente a receita inteira', opcoes, async () => {
  const l = await novaLoja(); const { pao, farinha, fermento, sal, r, receita } = await padaria(l);
  assert.ok(!pedidosIa[0].tools, 'a IA não tem ferramenta nenhuma'); assert.equal(r.rendimentoLido, '30 pães');
  assert.ok(r.itens.every((i: any) => i.destino === 'EXISTENTE'), 'nome igual já vem ligado');

  // Sem rendimento, nada feito, mesmo com tudo marcado e o rendimento impresso na foto.
  for (const rendimento of [null, 0]) { const x = await salvar(l, r.leituraId, { ...receita, rendimento }, r.itens); assert.equal(x.status, 422); assert.match(x.json.error, /Quanto rende/); }
  assert.match((await salvar(l, r.leituraId, { ...receita, modo: null }, r.itens)).json.error, /na hora ou em fornada/);
  assert.match((await salvar(l, r.leituraId, { ...receita, rendimento: 30.5 }, r.itens)).json.error, /número inteiro/);
  assert.equal(await prisma.composicaoKit.count({ where: { empresaId: l.id } }), 0);

  const c = await conferir(l, r.leituraId, receita, r.itens);
  assert.deepEqual(c.itens.map((i: any) => i.travas), [[], [], [], []], JSON.stringify(c));
  assert.deepEqual(c.receita.pesoPorUnidade, { gramas: 54.3, semPeso: [] }, '1000 + 10 + 20 + 600 de água, em 30 pães'); assert.equal((await conferir(l, r.leituraId, { ...receita, rendimento: null }, r.itens)).receita.pesoPorUnidade, null);
  assert.equal(c.receita.custoTotal, 5.45); assert.equal(c.receita.custoPorUnidade, 0.1815); // 5 + 0,40 + 0,04 + 0,006
  assert.equal((await pede(l, 'gravar', { leituraId: r.leituraId, receita, itens: r.itens, confirmados: ids(c).slice(0, 4) })).status, 422, 'falta conferir um');
  const ok = await pede(l, 'gravar', { leituraId: r.leituraId, receita, itens: r.itens, confirmados: ids(c) });
  assert.equal(ok.status, 201, JSON.stringify(ok.json)); assert.equal(ok.json.ingredientes, 4);

  const p = await prisma.produto.findUniqueOrThrow({ where: { id: pao.id }, include: { tipoProduto: true, composicaoComoKit: true } });
  assert.equal(p.tipoProduto!.codigo, 'FABRICADO'); assert.equal(Number(p.rendimentoReceita), 30); assert.equal(p.ehKit, true); assert.equal(Number(p.precoVenda), 1, 'preço não muda'); assert.equal(Number(p.custo), 0.1815);
  const f = p.composicaoComoKit.find((x) => x.ingredienteProdutoId === fermento.id)!; assert.equal(Number(f.quantidadePorKit), 0.000333333); assert.equal(Number(f.quantidade), 10);

  // A prova do plano: 30 unidades = a receita inteira.
  const antes = await Promise.all([farinha, fermento, sal].map((x) => saldoDe(l, x.id)));
  assert.deepEqual((await produzir(l, pao.id, 30)).json.error, undefined);
  const depois = await Promise.all([farinha, fermento, sal].map((x) => saldoDe(l, x.id)));
  assert.deepEqual(antes.map((a, i) => Math.round((a - depois[i]) * 1000) / 1000), [1, 0.01, 0.02]); assert.equal(await saldoDe(l, pao.id), 30);
  assert.equal(await prisma.estoque.count({ where: { empresaId: l.id, produto: { nome: 'Água' } } }), 0, 'água não controla estoque: não trava nem baixa');
  assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: pao.id } })).custo), 0.1815, 'produzir não perde os centavos quebrados');
  assert.equal((await produzir(l, pao.id, 2970)).status, 201); assert.deepEqual(await Promise.all([farinha, fermento].map((x) => saldoDe(l, x.id))), [0, 0]);
  // Farinha acabou, mas há 3000 pães prontos: o app do Clube, a mesa e o aviso da cozinha olham para o pão, não para a farinha.
  assert.equal((await prisma.$transaction((tx) => quantidadeLivre(tx, l.id, l.filial, [pao.id]))).get(pao.id), 3000);
  assert.deepEqual(await faltasDeIngredientes(l.id, l.filial, { produtoId: pao.id, quantidade: 10 }), []); assert.deepEqual(await fichasSemBaixa(l.id), []);
  // Um pão só: 0,33 g de fermento viraria zero. Recusa em vez de baixar errado.
  const um = await produzir(l, pao.id, 1); assert.equal(um.status, 409); assert.match(um.json.error, /pequena demais.*Fermento/);

  // A ficha abre com as quantidades da receita e o rendimento.
  const ficha = (await req(l, 'GET', `/produtos/${pao.id}/kit`)).json;
  assert.equal(ficha.kit.rendimentoReceita, 30); assert.deepEqual(ficha.componentes.map((x: any) => [x.quantidade, x.unidade]), [[1, 'kg'], [10, 'g'], [20, 'g'], [600, 'mL']]);
  assert.equal((await pede(l, 'gravar', { leituraId: r.leituraId, receita, itens: r.itens, confirmados: ids(c) })).status, 409, 'a leitura vale uma vez');
});

test('na hora: a venda de 1 baixa a parte de 1; o que não cabe nas 3 casas trava', opcoes, async () => {
  const l = await novaLoja(); const burger = await produto(l, 'X-Burger', { precoVenda: 25, controlaEstoque: false });
  const carne = await produto(l, 'Carne moída', { unidade: 'KG', custo: 30 }, 5); const pao = await produto(l, 'Pão de hambúrguer', { custo: 1 }, 50); const oregano = await produto(l, 'Orégano', { unidade: 'KG', custo: 50 }, 1);
  ia = responde(com({ titulo: 'Burger', itens: [linha('Carne moída', '500', 'g'), linha('Pão de hambúrguer', '3'), linha('Orégano', '1', 'g')] }));
  const r = (await ler(l, burger.id)).json; const receita = { produtoId: burger.id, modo: 'NA_HORA', rendimento: 3, trocar: false };
  const c = await conferir(l, r.leituraId, receita, r.itens);
  assert.match(c.itens[0].avisos.join(), /arredondada para 167 g/); assert.deepEqual(c.itens[1].travas, []); assert.match(c.itens[2].travas.join(), /pouco para baixar a cada venda/);
  assert.equal((await salvar(l, r.leituraId, receita, r.itens)).status, 422);
  r.itens[2].quantidade = 3;
  const ok = await salvar(l, r.leituraId, receita, r.itens); assert.equal(ok.status, 201, JSON.stringify(ok.json));
  const p = await prisma.produto.findUniqueOrThrow({ where: { id: burger.id }, include: { tipoProduto: true } });
  assert.equal(p.tipoProduto!.codigo, 'KIT'); assert.equal(p.rendimentoReceita, null); assert.equal(p.controlaEstoque, false); assert.equal(Number(p.custo), 6.06); // 5,01 + 1 + 0,05
  const { componentes } = await prisma.$transaction((tx) => expandirKitParaVenda(tx, l.id, burger, 2));
  assert.deepEqual(componentes.map((x) => [x.produtoId, x.quantidadeBaixa]), [[carne.id, 0.334], [pao.id, 2], [oregano.id, 0.002]]);
});

test('xícara, unidade sem conversão, repetido e ingrediente novo', opcoes, async () => {
  const l = await novaLoja(); const bolo = await produto(l, 'Bolo de cenoura', { precoVenda: 40 });
  const oleo = await produto(l, 'Óleo de soja', { unidade: 'KG', custo: 8 }, 5);
  ia = responde(com({ itens: [linha('Açúcar', '2', 'xícaras'), linha('Óleo de soja', '200', 'ml'), linha('Cenoura', '250', 'g'), linha('Ovos', '3')] }));
  const r = (await ler(l, bolo.id)).json; const receita = { produtoId: bolo.id, modo: 'FORNADA', rendimento: 1, trocar: false }; const it = r.itens;
  const travas = async () => (await conferir(l, r.leituraId, receita, it)).itens.map((i: any) => i.travas.join(' '));
  let t = await travas();
  assert.deepEqual([it[0].quantidade, it[0].unidade], [400, 'g'], '2 xícaras de açúcar na medida padrão'); assert.match(t[0], /Não achei este ingrediente/); assert.deepEqual([it[1].quantidade, it[1].unidade], [183, 'g'], 'óleo controlado em kg: 200 mL viram gramas'); assert.equal(t[1], '');
  Object.assign(it[0], { destino: 'NOVO', quantidade: 360, unidade: 'g' }); it[1].unidade = 'g'; it[2].destino = 'NOVO'; Object.assign(it[3], { destino: 'NOVO', nome: 'óleo de SOJA' });
  t = await travas(); assert.deepEqual(t.slice(0, 3), ['', '', '']); assert.match(t[3], /Já existe um produto com este nome/);
  Object.assign(it[3], { nome: 'cenoura' }); t = await travas(); assert.match(t[2], /mais de uma vez/); assert.match(t[3], /mais de uma vez/);
  Object.assign(it[3], { nome: 'Ovos' });
  const ok = await salvar(l, r.leituraId, receita, it); assert.equal(ok.status, 201, JSON.stringify(ok.json)); assert.equal(ok.json.novos, 3);
  const novos = await prisma.produto.findMany({ where: { empresaId: l.id, origem: 'IA' }, include: { tipoProduto: true, estoques: true }, orderBy: { nome: 'asc' } });
  assert.deepEqual(novos.map((n) => [n.nome, n.unidade, n.tipoProduto!.codigo, n.enviaCozinha, n.estoques.length]), [['Açúcar', 'kg', 'INSUMO', false, 1], ['Cenoura', 'kg', 'INSUMO', false, 1], ['Ovos', 'UN', 'INSUMO', false, 1]]);
  const comp = await prisma.composicaoKit.findMany({ where: { empresaId: l.id }, orderBy: { ordem: 'asc' } }); assert.deepEqual(comp.map((x) => Number(x.quantidadePorKit)), [0.36, 0.183, 0.25, 3]);
  assert.equal(comp[1].ingredienteProdutoId, oleo.id);
});

test('peso: líquido pela densidade, ovo pela média; o que não dá para saber não é chutado', () => {
  assert.deepEqual([[2, 'kg', 'x'], [500, 'mg', 'x'], [1, 'L', 'Leite'], [240, 'mL', 'Óleo'], [3, 'UN', 'Ovos'], [1, 'DZ', 'ovo caipira']].map(([q, u, n]) => pesoEmGramas(q as number, u as string, n as string)), [2000, 0.5, 1000, 220, 150, 600]);
  assert.deepEqual(['Clara de ovo', 'Claras em neve', 'Gemas', 'Ovos inteiros grandes'].map((n) => pesoEmGramas(1, 'UN', n)), [32, 32, 18, 50]);
  for (const [u, n] of [['UN', 'Ovos de codorna'], ['UN', 'Ovo de páscoa'], ['UN', 'Cebola'], ['mL', 'Calda especial'], ['CX', 'Ovos']]) assert.equal(pesoEmGramas(2, u, n), null);
});

test('xícara: a tela abre com a medida padrão, pede conferência e troca mL por gramas com o produto do estoque', opcoes, async () => {
  const l = await novaLoja(); const bolo = await produto(l, 'Bolo de fubá', { precoVenda: 30 });
  const leite = await produto(l, 'Leite de caixinha', { unidade: 'KG', custo: 5 }, 10); await produto(l, 'Açúcar', { unidade: 'KG', custo: 4 }, 10); await produto(l, 'Farinha de amêndoas', { unidade: 'KG', custo: 60 }, 5);
  ia = responde(com({ itens: [linha('Leite', '1', 'xícara'), linha('Açúcar', '1/2', 'xícara'), linha('Farinha de amêndoas', '1', 'xícara')], duvidas: [{ campo: 'quantidade', linha: 2, motivo: 'borrado' }] }));
  const r = (await ler(l, bolo.id)).json; const receita = { produtoId: bolo.id, modo: 'FORNADA', rendimento: 1, trocar: false };
  assert.deepEqual(r.itens.map((i: any) => [i.quantidade, i.unidade]), [[240, 'mL'], [100, 'g'], [null, null]]);
  assert.deepEqual(r.conferencia.itens[1].avisos.filter((x: string) => /Medida|incerta/.test(x)), ['Medida padrão: 1/2 xícara = 100 g. Confira.', 'Leitura incerta: borrado']);
  Object.assign(r.itens[0], { destino: 'EXISTENTE', produtoId: leite.id });
  const c = await conferir(l, r.leituraId, receita, r.itens);
  assert.match(c.itens[0].travas.join(), /converter de mL/);   assert.deepEqual(c.itens[0].sugestao, { quantidade: 240, unidade: 'g' }); assert.match(c.itens[2].travas.join(), /Na receita está “1 xícara”\. Pese/);
  assert.equal((await salvar(l, r.leituraId, receita, r.itens)).status, 422);
  Object.assign(r.itens[0], c.itens[0].sugestao); Object.assign(r.itens[2], { quantidade: 96, unidade: 'g' });
  assert.equal((await salvar(l, r.leituraId, receita, r.itens)).status, 201);
  assert.deepEqual((await prisma.composicaoKit.findMany({ where: { empresaId: l.id }, orderBy: { ordem: 'asc' } })).map((x) => Number(x.quantidadePorKit)), [0.24, 0.1, 0.096]);
  assert.deepEqual(c.receita.pesoPorUnidade, { gramas: 340, semPeso: ['Farinha de amêndoas'] });
});

test('ficha que já existe só troca com o aceite; massa pronta entra no prato na hora, não em outra fornada', opcoes, async () => {
  const l = await novaLoja(); const { pao, r, receita } = await padaria(l);
  assert.equal((await salvar(l, r.leituraId, receita, r.itens)).status, 201);
  const de = (await ler(l, pao.id)).json; de.itens[0].quantidade = 2;
  const x = await salvar(l, de.leituraId, receita, de.itens); assert.equal(x.status, 422); assert.match(x.json.error, /já tem ficha técnica com 4 ingredientes/);
  assert.equal((await salvar(l, de.leituraId, { ...receita, rendimento: 50, trocar: true }, de.itens)).status, 201);
  assert.equal(await prisma.composicaoKit.count({ where: { kitProdutoId: pao.id } }), 4); assert.equal(Number((await prisma.produto.findUniqueOrThrow({ where: { id: pao.id } })).rendimentoReceita), 50);

  // O pão (que tem ficha própria) como ingrediente.
  ia = responde(com({ itens: [linha('Pão francês', '1')] }));
  const misto = await produto(l, 'Misto quente', { precoVenda: 12 }); const m = (await ler(l, misto.id)).json;
  assert.match((await conferir(l, m.leituraId, { produtoId: misto.id, modo: 'FORNADA', rendimento: 1, trocar: false }, m.itens)).itens[0].travas.join(), /já tem ficha técnica própria/);
  assert.equal((await salvar(l, m.leituraId, { produtoId: misto.id, modo: 'NA_HORA', rendimento: 1, trocar: false }, m.itens)).status, 201);
  // E o pão, agora ingrediente e com rendimento, não pode virar kit por nenhum caminho.
  const kit = await prisma.tipoProduto.findFirstOrThrow({ where: { empresaId: l.id, codigo: 'KIT' } });
  await assert.rejects(validarMudancaDeTipo(prisma, l.id, await prisma.produto.findUniqueOrThrow({ where: { id: pao.id } }), kit.id), /rende 50/);
  ia = responde(PAO); const z = (await ler(l, pao.id)).json; assert.match((await salvar(l, z.leituraId, { ...receita, modo: 'NA_HORA', trocar: true, rendimento: 1 }, z.itens)).json.error, /ingrediente de outra ficha/);
});

test('ficha antiga, sem rendimento, continua igual; tela antiga não estraga ficha com rendimento', opcoes, async () => {
  const l = await novaLoja(); const { pao, farinha, r, receita } = await padaria(l);
  const fab = await prisma.tipoProduto.findFirstOrThrow({ where: { empresaId: l.id, codigo: 'FABRICADO' } });
  const torta = await produto(l, 'Torta', { tipoProdutoId: fab.id });
  assert.equal((await req(l, 'PUT', `/produtos/${torta.id}/kit`, { componentes: [{ produtoId: farinha.id, quantidadePorKit: 0.25 }] })).status, 200);
  const t = await prisma.produto.findUniqueOrThrow({ where: { id: torta.id } }); assert.equal(t.rendimentoReceita, null);
  const antes = await saldoDe(l, farinha.id); assert.equal((await produzir(l, torta.id, 3)).status, 201); assert.equal(antes - (await saldoDe(l, farinha.id)), 0.75);
  // Prato antigo sem tipo continua avisando falta de ingrediente na mesa.
  const antigo = await produto(l, 'Prato antigo', { ehKit: true }); await prisma.composicaoKit.create({ data: { empresaId: l.id, kitProdutoId: antigo.id, ingredienteProdutoId: farinha.id, quantidadePorKit: 1 } });
  assert.equal((await faltasDeIngredientes(l.id, l.filial, { produtoId: antigo.id, quantidade: 500 })).length, 1);
  assert.equal((await produzir(l, torta.id, 1.5)).status, 400, 'produto por unidade não produz fração');

  assert.equal((await salvar(l, r.leituraId, receita, r.itens)).status, 201);
  const kg = (await req(l, 'GET', `/produtos/${pao.id}/kit`)).json.componentes[0];
  assert.equal((await req(l, 'PUT', `/produtos/${pao.id}/kit`, { componentes: [{ produtoId: farinha.id, quantidadePorKit: 0.033 }] })).status, 409);
  // A aba da ficha manda a receita inteira; sem o campo rendimento, vale o que já estava.
  assert.equal((await req(l, 'PUT', `/produtos/${pao.id}/kit`, { componentes: [{ produtoId: farinha.id, quantidade: 3, unidadeId: kg.unidadeId }] })).status, 200);
  assert.equal(Number((await prisma.composicaoKit.findFirstOrThrow({ where: { kitProdutoId: pao.id } })).quantidadePorKit), 0.1);
  assert.equal((await req(l, 'PUT', `/produtos/${pao.id}/kit`, { componentes: [{ produtoId: farinha.id, quantidade: 3, unidadeId: kg.unidadeId }], rendimento: 60 })).status, 200);
  assert.equal(Number((await prisma.composicaoKit.findFirstOrThrow({ where: { kitProdutoId: pao.id } })).quantidadePorKit), 0.05);
  assert.equal((await req(l, 'PUT', `/produtos/${pao.id}/kit`, { componentes: [{ produtoId: farinha.id, quantidade: 3 }], rendimento: 0 })).status, 400);
});

test('vinte cliques gravam uma vez; erro no último passo não deixa nada pela metade', opcoes, async () => {
  const l = await novaLoja(); const { pao, r, receita } = await padaria(l);
  Object.assign(r.itens[3], { nome: 'Melhorador', destino: 'NOVO', produtoId: null });
  const c = await conferir(l, r.leituraId, receita, r.itens); const corpo = { leituraId: r.leituraId, receita, itens: r.itens, confirmados: ids(c) };
  await assert.rejects(gravarReceita({ empresaId: l.id, usuarioId: 'nao-existe', ...corpo, leitura: interpretarReceita(PAO), podeVerCusto: true }), /fkey/);
  const p = await prisma.produto.findUniqueOrThrow({ where: { id: pao.id } });
  assert.equal(p.tipoProdutoId, null); assert.equal(p.ehKit, false); assert.equal(await prisma.composicaoKit.count({ where: { empresaId: l.id } }), 0); assert.equal(await prisma.produto.count({ where: { empresaId: l.id, nome: 'Melhorador' } }), 0);
  const s = (await Promise.all(Array.from({ length: 20 }, () => pede(l, 'gravar', corpo)))).map((x) => x.status);
  assert.equal(s.filter((x) => x === 201).length, 1, s.join()); assert.ok(s.every((x) => x === 201 || x === 409), s.join());
  assert.equal(await prisma.produto.count({ where: { empresaId: l.id, nome: 'Melhorador' } }), 1); assert.equal(await prisma.composicaoKit.count({ where: { empresaId: l.id } }), 4);
});

test('desligada, plano, permissões e outra empresa', opcoes, async () => {
  const [a, b, desligada, semEditar, semCriar, semCusto, essencial, mercado] = [await novaLoja(), await novaLoja(), await novaLoja({ ligada: false }), await novaLoja({ semPermissao: 'produtos.editar' }), await novaLoja({ semPermissao: 'produtos.criar' }), await novaLoja({ semPermissao: 'custos.visualizar' }), await novaLoja({ plano: 'ESSENCIAL' }), await novaLoja({ ramo: 'MERCADO' })];
  assert.equal((await ler(desligada)).status, 409); assert.equal((await ler(semEditar)).status, 403); assert.equal((await ler(essencial)).status, 403); assert.equal(pedidosIa.length, 0, 'nada foi enviado à IA');
  assert.equal((await ler(mercado)).status, 200, 'padaria de mercado também usa');
  const { r, receita, farinha } = await padaria(a);
  assert.equal((await pede(b, 'conferir', { leituraId: r.leituraId, receita, itens: r.itens })).status, 404); assert.equal((await pede(b, 'gravar', { leituraId: r.leituraId, receita, itens: r.itens, confirmados: [] })).status, 404);
  const deB = await padaria(b);
  const c = await conferir(b, deB.r.leituraId, { ...deB.receita, produtoId: receita.produtoId }, deB.r.itens.map((i: any, n: number) => (n ? i : { ...i, produtoId: farinha.id })));
  assert.match(c.receita.travas.join(), /não está mais ativo/); assert.match(c.itens[0].travas.join(), /não está mais ativo/);
  const cego = await padaria(semCusto); const v = await conferir(semCusto, cego.r.leituraId, cego.receita, cego.r.itens);
  assert.equal(v.receita.custoTotal, undefined); assert.equal(v.itens[0].custo, undefined);
  const novo = await padaria(semCriar); Object.assign(novo.r.itens[3], { nome: 'Melhorador', destino: 'NOVO', produtoId: null });
  assert.equal((await salvar(semCriar, novo.r.leituraId, novo.receita, novo.r.itens)).status, 403);
  ia = () => new Response('{}', { status: 500 }); const fora = await ler(a); assert.equal(fora.status, 503); assert.match(fora.json.error, /ficha técnica em Produtos/);
});
