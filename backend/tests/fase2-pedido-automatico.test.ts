/**
 * Plano da IA (25/12/2026) — Fase 2: pedido por fornecedor para revisar.
 *
 * Critério do plano: nada sai sem confirmação e não existe pedido em dobro. As movimentações saem dos
 * serviços reais (só a data é recuada) e tudo passa pelas rotas reais, até a aprovação, o envio e o
 * recebimento que Compras já tinha. Conta base dos produtos: 60 vendidos em 30 dias = 2 por dia; para
 * 15 dias são 30; o que falta é 30 menos o saldo.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { ACOES, MODULOS } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { aplicarMovimento } from '../src/modules/estoque/estoque.service.js';
import { CHAVE_REPOSICAO } from '../src/modules/compras/reposicao.service.js';
import { quantidadeDoPedido } from '../src/modules/compras/pedido-automatico.service.js';
import { gravarParametros } from '../src/modules/parametros/parametros.service.js';
import { rotaNoPlano, modulosDoPlano } from '../src/modules/assinatura/planos.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);
const DIA = 86400_000;
const SUGESTAO = '/api/v1/compras/sugestao-pedidos';
const CRIAR = '/api/v1/compras/pedidos-automaticos';

type H = Record<string, string>;
type Loja = { empresaId: string; f1: string; f2: string; donoId: string; H: H };
let app: FastifyInstance;

const usuario = async (empresaId: string, nome: string, cargo: string, filialId: string | null, perms: Array<[string, string]>) => {
  const u = await prisma.usuario.create({ data: { empresaId, filialId, nome, cargo, email: `f2-${nome}-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: perms.map(([modulo, acao]) => ({ usuarioId: u.id, modulo, acao, permitido: true })) });
  return { id: u.id, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } as H };
};
const ligar = (l: Loja, v: boolean) => gravarParametros(l.empresaId, '', { [CHAVE_REPOSICAO]: v }, { usuarioId: l.donoId } as any);
const novaLoja = async (nome: string): Promise<Loja> => {
  const e = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const f1 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 1', status: 'ATIVO' } })).id;
  const f2 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 2', status: 'ATIVO' } })).id;
  const dono = await usuario(e.id, 'dono', 'ADMIN', null, MODULOS.flatMap((m) => ACOES.map((a) => [m, a] as [string, string])));
  const l = { empresaId: e.id, f1, f2, donoId: dono.id, H: dono.H };
  await ligar(l, true);
  return l;
};
const fornecedor = (l: Loja, nome: string, extra: Record<string, unknown> = {}) => prisma.fornecedor.create({ data: { empresaId: l.empresaId, nome: `${nome} ${SUF}`, status: 'Ativo', ...extra } as any });
const vincular = (l: Loja, fornecedorId: string, produtoId: string, extra: Record<string, unknown> = {}) => prisma.fornecedorProduto.create({ data: { empresaId: l.empresaId, fornecedorId, produtoId, ...extra } as any });
const mover = async (l: Loja, produtoId: string, tipo: string, quantidade: number, diasAtras: number, filialId = l.f1) => {
  await prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: l.empresaId, filialId, produtoId, tipo: tipo as any, quantidade, origem: 'MANUAL', usuarioId: l.donoId }));
  const m = await prisma.estoqueMovimentacao.findFirstOrThrow({ where: { produtoId, filialId }, orderBy: { createdAt: 'desc' } });
  await prisma.estoqueMovimentacao.update({ where: { id: m.id }, data: { createdAt: new Date(Date.now() - diasAtras * DIA) } });
};
/** Produto que vende 2 por dia e está com `saldo`: faltam 30 − saldo. */
const vende = async (l: Loja, nome: string, saldo: number, extra: Record<string, unknown> = {}, filialId = l.f1) => {
  const p = await prisma.produto.create({ data: { empresaId: l.empresaId, nome: `${nome} ${SUF}`, unidade: 'UN', custo: 10, precoVenda: 20, estoqueMinimo: 0, status: 'ATIVO', ...extra } as any });
  await mover(l, p.id, 'ENTRADA', 60 + saldo, 40.5, filialId); await mover(l, p.id, 'VENDA', 60, 5.5, filialId);
  return p.id;
};
const pedir = async (method: 'GET' | 'POST', url: string, headers: H, payload?: unknown, chave?: string) => {
  const r = await app.inject({ method, url, headers: { ...headers, ...(chave === undefined ? {} : { 'x-idempotency-key': chave }) }, ...(payload ? { payload: payload as any } : {}) });
  return { s: r.statusCode, b: r.json() as any };
};
const sugestao = async (l: Loja, filialId = l.f1) => { const r = await pedir('GET', `${SUGESTAO}?filialId=${filialId}`, l.H); assert.equal(r.s, 200, JSON.stringify(r.b)); return r.b; };
const item = (s: any, id: string) => s.itens.find((i: any) => i.produtoId === id);
/** O que a tela envia: agrupa a sugestão pelo fornecedor escolhido. */
const corpo = (s: any, trocar: (i: any) => any = (i) => i) => {
  const porForn = new Map<string, any[]>();
  for (const i of s.itens.map(trocar).filter((x: any) => x?.fornecedorId)) porForn.set(i.fornecedorId, [...(porForn.get(i.fornecedorId) ?? []), { produtoId: i.produtoId, quantidade: i.quantidade, emPedidos: i.emPedidos }]);
  return { filialId: s.filial.id, pedidos: [...porForn].map(([fornecedorId, itens]) => ({ fornecedorId, itens })) };
};
const compras = (l: Loja) => prisma.compra.findMany({ where: { empresaId: l.empresaId }, include: { itens: true }, orderBy: { numero: 'asc' } });

before(async () => {
  if (!BANCO_DE_TESTE) return;
  app = Fastify();
  app.setErrorHandler((e, req, reply) => { const r = classificarErro(e, req.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(compraFichaRoutes);
  await app.ready();
});
after(async () => { await app?.close(); });

test('quantidade: fecha a caixa e respeita o mínimo do item', () => {
  const cx = (quantidade: number) => ({ unidade: 'CX', quantidade });
  assert.equal(quantidadeDoPedido(20, {}), 20);
  assert.equal(quantidadeDoPedido(20, { caixa: cx(12) }), 24);
  assert.equal(quantidadeDoPedido(24, { caixa: cx(12) }), 24, 'já fecha: não pede uma caixa a mais');
  assert.equal(quantidadeDoPedido(5, { minimo: 30, caixa: cx(12) }), 36, 'o mínimo também fecha a caixa');
  assert.equal(quantidadeDoPedido(40, { minimo: 30 }), 40);
  assert.equal(quantidadeDoPedido(0, { minimo: 30, caixa: cx(12) }), 0, 'sem falta não há pedido');
  assert.equal(quantidadeDoPedido(26, { caixa: cx(12.5) }), 37.5);
  assert.equal(quantidadeDoPedido(3 * 1.1, { caixa: cx(1.1) }), 3.3, 'ponto flutuante não pede uma caixa a mais');
});

test('dois fornecedores, caixa de 12, mínimos, sem fornecedor e bloqueado: da sugestão ao rascunho', opcoes, async () => {
  const l = await novaLoja('Fase2 geral');
  const atacado = await fornecedor(l, 'Atacado', { pedidoMinimo: 500, condicaoPagamento: '30/60' });
  const serra = await fornecedor(l, 'Serra', { pedidoMinimo: 100 });
  const bloqueado = await fornecedor(l, 'Bloqueado', { status: 'Bloqueado' });

  const caixa = await vende(l, 'Caixa de 12', 10, { fornecedorId: atacado.id });
  await vincular(l, atacado.id, caixa, { principal: true, unidadeNota: 'CX', fatorNota: 12, preco: 7.5, ultimoPrecoCompra: 9 });
  await vincular(l, serra.id, caixa, { preco: 8, pedidoMinimo: 50 });
  const minimo = await vende(l, 'Com mínimo', 10, { fornecedorId: serra.id });
  await vincular(l, serra.id, minimo, { principal: true, pedidoMinimo: 48, ultimoPrecoCompra: 6 });
  const semVinculo = await vende(l, 'Só no cadastro', 0, { fornecedorId: atacado.id });
  const sem = await vende(l, 'Sem fornecedor', 4);
  const impedido = await vende(l, 'Do bloqueado', 4, { fornecedorId: bloqueado.id });
  const suspenso = await vende(l, 'Vínculo suspenso', 4, { fornecedorId: atacado.id });
  await vincular(l, atacado.id, suspenso, { principal: true, status: 'SUSPENSO' });
  const pesado = await vende(l, 'Em quilo', 10, { fornecedorId: atacado.id, unidade: 'G' });
  await vincular(l, atacado.id, pesado, { unidadeNota: 'KG', fatorNota: 1000 });
  const cheio = await vende(l, 'Estoque cheio', 90, { fornecedorId: atacado.id });
  const fora = await vende(l, 'Fora da filial', 0, { fornecedorId: atacado.id });
  await prisma.produtoFilial.create({ data: { empresaId: l.empresaId, filialId: l.f1, produtoId: fora, ativo: false } as any });
  const inativo = await vende(l, 'Inativo', 0, { fornecedorId: atacado.id, status: 'INATIVO' });

  const s = await sugestao(l);
  assert.equal(await prisma.compra.count({ where: { empresaId: l.empresaId } }), 0, 'olhar a sugestão não cria nada');
  const c = item(s, caixa);
  assert.deepEqual([c.mediaDia, c.saldo, c.aCaminho, c.diasDeEstoque, c.necessario, c.quantidade, c.fornecedorId, c.urgente], [2, 10, 0, 5, 20, 24, atacado.id, true]);
  assert.deepEqual(c.opcoes.map((o: any) => [o.fornecedorId, o.preco, o.minimo, o.caixa]), [[atacado.id, 7.5, null, { unidade: 'CX', quantidade: 12 }], [serra.id, 8, 50, null]]);
  assert.deepEqual([item(s, minimo).necessario, item(s, minimo).quantidade], [20, 48]);
  assert.deepEqual([item(s, sem).fornecedorId, item(s, sem).impedido], [null, null]);
  assert.deepEqual([item(s, impedido).fornecedorId, item(s, impedido).impedido], [null, bloqueado.nome], 'bloqueado não recebe pedido');
  assert.equal(item(s, suspenso).fornecedorId, null);
  assert.equal(item(s, pesado).quantidade, 20, 'KG não é caixa de 1.000 G');
  for (const id of [cheio, fora, inativo]) assert.equal(item(s, id), undefined);
  assert.deepEqual(s.fornecedores.map((f: any) => f.id).sort(), [atacado.id, serra.id].sort());
  assert.equal(s.fornecedores.find((f: any) => f.id === atacado.id).pedidoMinimo, 500);

  // Revisão: tira "Só no cadastro", passa "Do bloqueado" para a Serra e muda a quantidade para 7.
  const envio = corpo(s, (i) => (i.produtoId === semVinculo ? null : i.produtoId === impedido ? { ...i, fornecedorId: serra.id, quantidade: 7 } : i));
  const r = await pedir('POST', CRIAR, l.H, envio, randomUUID());
  assert.equal(r.s, 201, JSON.stringify(r.b));
  // Atacado: 24 × 7,50 + 20 × 10 (custo, sem preço no vínculo) = 380 < 500. Serra: 48 × 6 + 7 × 10 = 358.
  assert.deepEqual(r.b.compras.map((x: any) => [x.fornecedor, x.itens, x.valorTotal, x.abaixoDoMinimo]).sort(), [[atacado.nome, 2, 380, true], [serra.nome, 2, 358, false]].sort());
  const [a, b] = ['Atacado', 'Serra'].map((n) => r.b.compras.find((x: any) => x.fornecedor.startsWith(n)).id);
  const todas = await compras(l);
  assert.deepEqual(todas.map((x) => [x.numero, x.status, x.filialId, x.enviadoEm]), [[1, 'RASCUNHO', l.f1, null], [2, 'RASCUNHO', l.f1, null]]);
  const ca = todas.find((x) => x.id === a)!;
  assert.equal(ca.condPagamento, '30/60');
  assert.deepEqual(ca.itens.map((i) => [i.produtoId, +i.quantidade, i.unidadeCompra, +i.quantidadeBase!, +i.valorUnit]).sort(), [[caixa, 24, 'UN', 24, 7.5], [pesado, 20, 'G', 20, 10]].sort());
  assert.ok(todas.every((x) => x.itens.every((i) => ![semVinculo, sem, suspenso].includes(i.produtoId))), 'item retirado e sem fornecedor não entram');
  assert.equal(await prisma.auditoria.count({ where: { empresaId: l.empresaId, entidade: 'Compra', entidadeId: { in: [a, b] }, acao: 'CRIAR' } }), 2);

  // Nova sugestão: o que está em rascunho não volta (aparece à parte); o que foi retirado continua faltando.
  const s2 = await sugestao(l);
  assert.deepEqual([caixa, minimo, pesado].map((id) => item(s2, id)), [undefined, undefined, undefined]);
  // Zerado nos últimos 5 dias: 60 ÷ 25 = 2,4 por dia → 36 para 15 dias.
  assert.equal(item(s2, semVinculo).quantidade, 36);
  assert.deepEqual(s2.jaPedidos.find((j: any) => j.produtoId === caixa).pedidos, [{ id: a, numero: `CP-${String(ca.numero).padStart(6, '0')}` }]);
  // "Do bloqueado": faltavam 26, há 7 em rascunho → faltam 19.
  assert.deepEqual([item(s2, impedido).emRascunho, item(s2, impedido).necessario, item(s2, impedido).emPedidos], [7, 19, 7]);
  // Rascunho esquecido há mais de 30 dias não esconde a falta.
  await prisma.compra.update({ where: { id: a }, data: { atualizadoEm: new Date(Date.now() - 31 * DIA) } });
  assert.deepEqual([item(await sugestao(l), caixa).necessario, item(await sugestao(l), caixa).emPedidos], [20, 24]);
});

test('caixa pelo fator de conversão do produto; com duas embalagens não adivinha', opcoes, async () => {
  const l = await novaLoja('Fase2 fator');
  const f = await fornecedor(l, 'Fardos');
  const dim = await prisma.dimensao.create({ data: { empresaId: l.empresaId, codigo: 'CONTAGEM', nome: 'Contagem' } });
  const un = (simbolo: string) => prisma.unidade.create({ data: { empresaId: l.empresaId, simbolo, nome: simbolo, dimensaoId: dim.id, fatorCanonico: 1 } as any });
  const [UN, FD, CX] = [await un('UN'), await un('FD'), await un('CX')];
  const fator = (produtoId: string, u: { id: string }, n: number, extra = {}) => prisma.fatorConversao.create({ data: { empresaId: l.empresaId, produtoId, unidadeOrigemId: u.id, unidadeDestinoId: UN.id, fator: n, ...extra } });
  const um = await vende(l, 'Um fardo', 10, { fornecedorId: f.id }); await fator(um, FD, 6); await fator(um, CX, 100, { ativo: false });
  const dois = await vende(l, 'Fardo e caixa', 10, { fornecedorId: f.id }); await fator(dois, FD, 6); await fator(dois, CX, 24);
  const escolhida = await vende(l, 'Compra em caixa', 10, { fornecedorId: f.id, unidadeCompraId: CX.id }); await fator(escolhida, FD, 6); await fator(escolhida, CX, 24);
  const s = await sugestao(l);
  assert.deepEqual([item(s, escolhida).quantidade, item(s, escolhida).caixaPadrao], [24, { unidade: 'CX', quantidade: 24 }]);
  assert.deepEqual([item(s, um).quantidade, item(s, um).caixaPadrao], [24, { unidade: 'FD', quantidade: 6 }]);
  assert.deepEqual([item(s, dois).quantidade, item(s, dois).caixaPadrao], [20, null]);
});

test('clicar duas vezes, reenviar e duas pessoas ao mesmo tempo: um pedido só', opcoes, async () => {
  const l = await novaLoja('Fase2 dobro');
  const f = await fornecedor(l, 'Único');
  const p = await vende(l, 'Disputado', 10, { fornecedorId: f.id }); await vende(l, 'Outro', 10, { fornecedorId: f.id });
  const s = await sugestao(l); const envio = corpo(s);

  // Mesma chave, 5 cliques ao mesmo tempo: um cria; os outros recebem o mesmo pedido ou "já estão sendo criados".
  const chave = randomUUID();
  const rs = await Promise.all(Array.from({ length: 5 }, () => pedir('POST', CRIAR, l.H, envio, chave)));
  assert.equal(rs.filter((r) => r.s === 201).length, 1, JSON.stringify(rs.map((r) => [r.s, r.b])));
  assert.ok(rs.every((r) => [200, 201, 409].includes(r.s)));
  assert.ok(rs.filter((r) => r.s === 409).every((r) => /já estão sendo criados/.test(r.b.error)));
  let repetida = await pedir('POST', CRIAR, l.H, envio, chave);
  assert.deepEqual([repetida.s, repetida.b.repetido, repetida.b.compras.length], [200, true, 1]);
  assert.equal((await compras(l)).length, 1);
  // Mesma chave com outra quantidade: avisa em vez de fingir que a mudança valeu.
  const mudado = corpo(s, (i) => ({ ...i, quantidade: 99 }));
  repetida = await pedir('POST', CRIAR, l.H, mudado, chave);
  assert.equal(repetida.s, 409); assert.match(repetida.b.error, /já foram criados \(CP-000001\)/);

  // Outra aba com a sugestão antiga (outra chave): recusa, porque já há pedido mais novo destes produtos.
  const antiga = await pedir('POST', CRIAR, l.H, envio, randomUUID());
  assert.equal(antiga.s, 409); assert.match(antiga.b.error, /Já existe um pedido mais novo/);
  assert.equal((await compras(l)).length, 1);

  // Duas pessoas, chaves diferentes, no mesmo instante, a partir da mesma sugestão.
  await prisma.compra.updateMany({ where: { empresaId: l.empresaId }, data: { status: 'CANCELADA' } });
  const nova = corpo(await sugestao(l));
  const dupla = await Promise.all(Array.from({ length: 6 }, () => pedir('POST', CRIAR, l.H, nova, randomUUID())));
  assert.deepEqual(dupla.map((r) => r.s).sort(), [201, 409, 409, 409, 409, 409], JSON.stringify(dupla.map((r) => r.b)));
  assert.equal((await compras(l)).filter((c) => c.status === 'RASCUNHO').length, 1);

  // Quem viu o rascunho e quer mais 5 consegue: a conferência só barra pedido que a tela não mostrou.
  const mais = { filialId: l.f1, pedidos: [{ fornecedorId: f.id, itens: [{ produtoId: p, quantidade: 5, emPedidos: 20 }] }] };
  assert.equal((await pedir('POST', CRIAR, l.H, mais, randomUUID())).s, 201);
});

test('erro no meio não deixa meio pedido, e a mesma chave tenta de novo', opcoes, async () => {
  const l = await novaLoja('Fase2 erro');
  const f1 = await fornecedor(l, 'Bom'); const f2 = await fornecedor(l, 'Vira bloqueado');
  await vende(l, 'Item 1', 10, { fornecedorId: f1.id }); const p2 = await vende(l, 'Item 2', 10, { fornecedorId: f2.id });
  const envio = corpo(await sugestao(l)); const chave = randomUUID();
  await prisma.fornecedor.update({ where: { id: f2.id }, data: { status: 'Bloqueado' } });
  let r = await pedir('POST', CRIAR, l.H, envio, chave);
  assert.equal(r.s, 422, JSON.stringify(r.b)); assert.equal((await compras(l)).length, 0);
  await prisma.fornecedor.update({ where: { id: f2.id }, data: { status: 'Ativo' } });
  await prisma.produto.update({ where: { id: p2 }, data: { status: 'INATIVO' } });
  r = await pedir('POST', CRIAR, l.H, envio, chave);
  assert.equal(r.s, 422); assert.equal((await compras(l)).length, 0);
  await prisma.produto.update({ where: { id: p2 }, data: { status: 'ATIVO' } });
  r = await pedir('POST', CRIAR, l.H, envio, chave);
  assert.equal(r.s, 201, JSON.stringify(r.b)); assert.equal((await compras(l)).length, 2);

  // Pedidos malformados: nada é criado.
  const it = { produtoId: p2, quantidade: 5, emPedidos: 99 };
  const ruim = async (pedidos: unknown, k: string | undefined = randomUUID()) => (await pedir('POST', CRIAR, l.H, { filialId: l.f1, pedidos }, k)).s;
  assert.deepEqual([
    await ruim([]), await ruim([{ fornecedorId: f1.id, itens: [] }]), await ruim([{ fornecedorId: f1.id, itens: [{ ...it, quantidade: 0 }] }]), await ruim([{ fornecedorId: f1.id, itens: [{ ...it, quantidade: -3 }] }]),
    await ruim([{ fornecedorId: f1.id, itens: [{ ...it, quantidade: 1.2345 }] }]), await ruim([{ fornecedorId: f1.id, itens: [it, it] }]), await ruim([{ fornecedorId: f1.id, itens: [it] }, { fornecedorId: f1.id, itens: [it] }]),
    await ruim([{ fornecedorId: f1.id, itens: [it] }], ''), (await pedir('POST', CRIAR, l.H, { filialId: l.f1, pedidos: [{ fornecedorId: f1.id, itens: [it] }] })).s,
    await ruim([{ fornecedorId: 'nao-existe', itens: [it] }]), await ruim([{ fornecedorId: f1.id, itens: [{ ...it, produtoId: 'nao-existe' }] }]),
  ], [400, 400, 400, 400, 400, 400, 400, 400, 400, 404, 404]);
  assert.equal((await compras(l)).length, 2);
});

test('segue para aprovação, envio que falha, novo envio e recebimento', opcoes, async () => {
  const l = await novaLoja('Fase2 envio');
  await prisma.empresa.update({ where: { id: l.empresaId }, data: { comprasExigeAprovacao: true } });
  const f = await fornecedor(l, 'Envia', { emailPedidos: 'pedidos@fornecedor.test' });
  const p = await vende(l, 'Enviado', 10, { fornecedorId: f.id }); await vincular(l, f.id, p, { principal: true, unidadeNota: 'CX', fatorNota: 12 });
  const criado = await pedir('POST', CRIAR, l.H, corpo(await sugestao(l)), randomUUID());
  const id = criado.b.compras[0].id; const base = `/api/v1/compras/${id}`;
  const enviar = () => pedir('POST', `${base}/envio`, l.H, { canal: 'EMAIL' });
  const situacao = async () => (await prisma.compra.findUniqueOrThrow({ where: { id } })).status;

  assert.equal((await enviar()).s, 409, 'rascunho não sai para o fornecedor');
  for (const acao of ['ENVIAR_APROVACAO', 'APROVAR']) assert.equal((await pedir('POST', `${base}/acao`, l.H, { acao })).s, 200);
  const chaveAntes = process.env.RESEND_API_KEY; const fetchReal = globalThis.fetch; let aceita = false; let chamadas = 0;
  process.env.RESEND_API_KEY = randomBytes(16).toString('hex');
  globalThis.fetch = (async () => { chamadas++; return aceita ? new Response(JSON.stringify({ id: 'msg-1' }), { status: 200 }) : new Response(JSON.stringify({ message: 'fora do ar' }), { status: 500 }); }) as typeof fetch;
  try {
    let r = await enviar();
    assert.deepEqual([r.s, r.b.envio.status, await situacao()], [200, 'FALHOU', 'APROVADA'], 'falhou: o pedido continua aprovado e pode ser reenviado');
    aceita = true; r = await enviar();
    assert.deepEqual([r.s, r.b.envio.status, await situacao()], [200, 'ENVIADO', 'ENVIADA']);
    assert.ok(chamadas >= 2);
  } finally { globalThis.fetch = fetchReal; if (chaveAntes === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = chaveAntes; }
  assert.equal((await compras(l)).length, 1, 'reenviar não cria outro pedido');
  // Enviado, passa a contar como "a caminho" e o produto não é sugerido de novo.
  assert.equal(item(await sugestao(l), p), undefined);

  const itemId = (await prisma.compraItem.findFirstOrThrow({ where: { compraId: id } })).id;
  const rec = await pedir('POST', `${base}/recebimentos`, l.H, { idempotencyKey: randomUUID(), itens: [{ compraItemId: itemId, quantidadeRecebida: 24 }] });
  assert.ok(rec.s < 300, JSON.stringify(rec.b));
  assert.equal(Number((await prisma.estoque.findFirstOrThrow({ where: { produtoId: p, filialId: l.f1 } })).quantidade), 34);
});

test('filial, permissões, custos, outra empresa, planos e chave desligada', opcoes, async () => {
  const l = await novaLoja('Fase2 acesso'); const X = await novaLoja('Fase2 outra');
  const f = await fornecedor(l, 'Da loja', { pedidoMinimo: 900 }); const fx = await fornecedor(X, 'De fora');
  const p = await vende(l, 'Da filial 1', 10, { fornecedorId: f.id }); await vincular(l, f.id, p, { preco: 3 });
  const p2 = await vende(l, 'Da filial 2', 10, { fornecedorId: f.id }, l.f2);
  const px = await vende(X, 'Da outra empresa', 10, { fornecedorId: fx.id });

  const [s1, s2] = [await sugestao(l), await sugestao(l, l.f2)];
  assert.deepEqual([s1, s2].map((s) => s.itens.map((i: any) => i.produtoId)), [[p], [p2]], 'uma filial por vez');
  const comprador = await usuario(l.empresaId, 'comprador', 'OPERADOR', l.f2, [['compras', 'visualizar'], ['compras', 'criar']]);
  const dele = (await pedir('GET', SUGESTAO, comprador.H)).b;
  assert.equal(dele.filial.id, l.f2, 'sem escolher, abre a filial dele');
  assert.deepEqual([s1.filiais, dele.filiais].map((f) => f.map((x: any) => x.id)), [[l.f1, l.f2], [l.f2]]);
  assert.equal(dele.mostraValores, false);
  assert.ok(!/"(preco|custo|pedidoMinimo)"/.test(JSON.stringify(dele)), 'sem permissão de custos, nenhum valor sai');
  assert.equal((await pedir('GET', `${SUGESTAO}?filialId=${l.f1}`, comprador.H)).s, 403);
  assert.equal((await pedir('POST', CRIAR, comprador.H, corpo(s1), randomUUID())).s, 403);
  const feito = await pedir('POST', CRIAR, comprador.H, corpo(dele), randomUUID());
  assert.equal(feito.s, 201, JSON.stringify(feito.b));
  assert.deepEqual([feito.b.compras[0].valorTotal, feito.b.compras[0].abaixoDoMinimo], [undefined, true]);
  assert.equal(Number((await compras(l))[0].valorTotal), 200, 'o preço é o do servidor: 20 × 10');

  const soVe = await usuario(l.empresaId, 'sove', 'OPERADOR', null, [['compras', 'visualizar']]);
  assert.equal((await pedir('GET', SUGESTAO, soVe.H)).s, 403);
  assert.equal((await pedir('POST', CRIAR, soVe.H, corpo(s1), randomUUID())).s, 403);
  assert.equal((await pedir('GET', SUGESTAO, {})).s, 401);

  // Outra empresa: filial, fornecedor e produto alheios respondem "inválido" e nada é criado.
  assert.equal((await pedir('GET', `${SUGESTAO}?filialId=${X.f1}`, l.H)).s, 404);
  const it = { quantidade: 5, emPedidos: 0 };
  for (const [filialId, fornecedorId, produtoId] of [[X.f1, f.id, p], [l.f1, fx.id, p], [l.f1, f.id, px]]) {
    assert.equal((await pedir('POST', CRIAR, l.H, { filialId, pedidos: [{ fornecedorId, itens: [{ ...it, produtoId }] }] }, randomUUID())).s, 404);
  }
  // A mesma chave em empresas diferentes não mistura pedidos.
  const chave = randomUUID();
  const [ra, rb] = [await pedir('POST', CRIAR, l.H, corpo(s1), chave), await pedir('POST', CRIAR, X.H, corpo(await sugestao(X)), chave)];
  assert.deepEqual([ra.s, rb.s], [201, 201]); assert.notEqual(ra.b.compras[0].id, rb.b.compras[0].id);

  for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO']) for (const [rota, m] of [[SUGESTAO, 'GET'], [CRIAR, 'POST']]) assert.ok(rotaNoPlano(modulosDoPlano('ESSENCIAL', ramo), rota, m), `${ramo} ${rota}`);

  // Desligada: não sugere nem cria; o rascunho já feito continua um pedido comum.
  await ligar(l, false);
  assert.deepEqual((await pedir('GET', SUGESTAO, l.H)).b, { ligado: false });
  const antes = (await compras(l)).length;
  assert.equal((await pedir('POST', CRIAR, l.H, corpo(s1), randomUUID())).s, 409);
  assert.equal((await compras(l)).length, antes);
  assert.equal((await pedir('GET', `/api/v1/compras/${ra.b.compras[0].id}/ficha`, l.H)).b.editavel, true);
});
