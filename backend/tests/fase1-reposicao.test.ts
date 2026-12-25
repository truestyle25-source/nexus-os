/**
 * Plano da IA (25/12/2026) — Fase 1: cálculo único de reposição e aviso ao abrir Compras.
 *
 * Cada cenário tem a conta feita à mão no comentário. As movimentações saem dos serviços e das rotas
 * reais; só a DATA é recuada depois, para montar o histórico. O último teste confere que Compras, Moda
 * e IA mostram o mesmo número, e que com a chave desligada nada muda.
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
import { aplicarMovimento, transferirEstoque } from '../src/modules/estoque/estoque.service.js';
import { calcularReposicao, avisosDeReposicao, diasQueDura, mediaPorDia, quantoRepor, CHAVE_REPOSICAO } from '../src/modules/compras/reposicao.service.js';
import { gravarParametros } from '../src/modules/parametros/parametros.service.js';
import { PARAMETRO_POR_CHAVE } from '../src/modules/parametros/catalogo.js';
import { rotaNoPlano, modulosDoPlano } from '../src/modules/assinatura/planos.js';
import { carregarCatalogo } from '../src/modules/nexus-ai/catalogo.js';
import { agente } from '../src/modules/nexus-ai/agentes/registro.js';
import { executarFerramenta } from '../src/modules/nexus-ai/ferramentas/registro.js';
import { contexto } from '../src/modules/nexus-ai/motor.js';
import { mercadoRoutes } from '../src/modules/mercado/mercado.routes.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { vendasRoutes } from '../src/modules/vendas/vendas.routes.js';
import { reposicaoDaGrade } from '../src/modules/roupas/vendedores.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);
const DIA = 86400_000;

type Perm = [string, string];
type Loja = { empresaId: string; f1: string; f2: string; dono: { id: string; H: Record<string, string> } };
let app: FastifyInstance;
let A: Loja;
let fornecedor: { id: string };

const usuario = async (empresaId: string, nome: string, cargo: string, filialId: string | null, perms: Perm[]) => {
  const u = await prisma.usuario.create({ data: { empresaId, filialId, nome, cargo, email: `f1-${nome}-${randomUUID().slice(0, 8)}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: perms.map(([modulo, acao]) => ({ usuarioId: u.id, modulo, acao, permitido: true })) });
  return { id: u.id, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } };
};
const TODAS: Perm[] = MODULOS.flatMap((m) => ACOES.map((a) => [m, a] as Perm));
const novaLoja = async (nome: string): Promise<Loja> => {
  const e = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const f1 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 1', status: 'ATIVO' } })).id;
  const f2 = (await prisma.filial.create({ data: { empresaId: e.id, nome: 'Loja 2', status: 'ATIVO' } })).id;
  return { empresaId: e.id, f1, f2, dono: await usuario(e.id, 'dono', 'ADMIN', null, TODAS) };
};
const produto = (nome: string, extra: Record<string, unknown> = {}, loja = A) =>
  prisma.produto.create({ data: { empresaId: loja.empresaId, nome: `${nome} ${SUF}`, unidade: 'UN', custo: 10, precoVenda: 20, estoqueMinimo: 0, status: 'ATIVO', ...extra } as any });
/** Recua a data das movimentações novas (as que ainda não estavam em `antes`). */
const recuar = (ids: string[], dias: number) => prisma.estoqueMovimentacao.updateMany({ where: { id: { in: ids } }, data: { createdAt: new Date(Date.now() - dias * DIA) } });
const mover = async (produtoId: string, tipo: string, quantidade: number, diasAtras: number, filialId = A.f1, loja = A) => {
  const m: any = await prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: loja.empresaId, filialId, produtoId, tipo: tipo as any, quantidade, origem: 'MANUAL', usuarioId: loja.dono.id }));
  const id = m?.movimentacao?.id ?? m?.id ?? (await prisma.estoqueMovimentacao.findFirstOrThrow({ where: { produtoId, filialId }, orderBy: { createdAt: 'desc' } })).id;
  await recuar([id], diasAtras);
};
const pedir = async (method: 'GET' | 'POST', url: string, H: Record<string, string>, payload?: unknown) => {
  const r = await app.inject({ method, url, headers: { ...H, 'x-idempotency-key': randomUUID() }, ...(payload ? { payload: payload as any } : {}) });
  return { s: r.statusCode, b: r.json() as any };
};
const vender = async (produtoId: string, quantidade: number, diasAtras: number) => {
  const r = await pedir('POST', '/vendas', A.dono.H, { filialId: A.f1, formaPagamento: 'DINHEIRO', itens: [{ produtoId, quantidade, desconto: 0 }], pagamentos: [{ forma: 'DINHEIRO', valor: 20 * quantidade }] });
  assert.ok(r.s === 200 || r.s === 201, JSON.stringify(r.b));
  const id = r.b.id ?? r.b.venda?.id;
  const quando = new Date(Date.now() - diasAtras * DIA);
  await prisma.venda.update({ where: { id }, data: { createdAt: quando } });
  await prisma.estoqueMovimentacao.updateMany({ where: { documento: id }, data: { createdAt: quando } });
  return id as string;
};
const comprar = (itens: Array<Record<string, unknown>>, dados: Record<string, unknown> = {}, filialId = A.f1) =>
  prisma.compra.create({ data: { empresaId: A.empresaId, filialId, fornecedorId: fornecedor.id, valorTotal: 0, status: 'ENVIADA', enviadoEm: new Date(), ...dados, itens: { create: itens.map((i) => ({ valorUnit: 1, ...i })) } } as any });
const conta = async (produtoId: string, filialId: string | null = A.f1, coberturaDias = 15) =>
  (await calcularReposicao(A.empresaId, { dias: 30, coberturaDias, filialId })).find((i) => i.produtoId === produtoId);
const ligar = (v: boolean, loja = A) => gravarParametros(loja.empresaId, '', { [CHAVE_REPOSICAO]: v }, { usuarioId: loja.dono.id } as any);
const ia = async (nome: string, args: Record<string, unknown> = {}) => (await executarFerramenta(contexto(A.empresaId, A.dono.id), nome, agente('estoque')!.ferramentas, args)).resultado as any;

before(async () => {
  if (!BANCO_DE_TESTE) return;
  carregarCatalogo();
  app = Fastify();
  app.setErrorHandler((e, req, reply) => { const r = classificarErro(e, req.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(mercadoRoutes); await app.register(compraFichaRoutes); await app.register(vendasRoutes);
  await app.ready();
  A = await novaLoja('Fase1 IA');
  fornecedor = await prisma.fornecedor.create({ data: { empresaId: A.empresaId, nome: `Atacado ${SUF}`, prazoEntregaDias: 5 } as any });
});
after(async () => { await app?.close(); });

test('conta pura: média, duração e quantidade', () => {
  assert.deepEqual(mediaPorDia({ demanda: 60, diasHistorico: 30, diasSemEstoque: 0 }), { media: 2, diasDeVenda: 30 });
  assert.deepEqual(mediaPorDia({ demanda: 60, diasHistorico: 30, diasSemEstoque: 10 }), { media: 3, diasDeVenda: 20 });
  assert.deepEqual(mediaPorDia({ demanda: 6, diasHistorico: 3, diasSemEstoque: 9 }), { media: 6, diasDeVenda: 1 }, 'nunca divide por zero');
  assert.equal(mediaPorDia({ demanda: -5, diasHistorico: 30, diasSemEstoque: 0 }).media, 0);
  assert.deepEqual([diasQueDura(10, 2), diasQueDura(9, 2), diasQueDura(0, 2), diasQueDura(-4, 2), diasQueDura(10, 0)], [5, 4, 0, 0, null]);
  assert.equal(diasQueDura(0.3, 0.1), 3, 'ponto flutuante não rouba um dia');
  assert.equal(quantoRepor({ media: 2, coberturaDias: 15, reserva: 5, saldo: 10, aCaminho: 12 }), 13);
  assert.equal(quantoRepor({ media: 0.1, coberturaDias: 30, reserva: 0, saldo: 0, aCaminho: 0 }), 3, 'ponto flutuante não pede uma unidade a mais');
  assert.equal(quantoRepor({ media: 2, coberturaDias: 15, reserva: 0, saldo: -30, aCaminho: 0 }), 60);
  assert.equal(quantoRepor({ media: 0, coberturaDias: 15, reserva: 5, saldo: 0, aCaminho: 0 }), 0);
});

test('produto antigo, novo, com poucos dados, parado e por kg', opcoes, async () => {
  // Antigo: 60 vendidos ÷ 30 dias = 2/dia; saldo 10 dura 5 dias; 2 × 15 − 10 = 20.
  const antigo = await produto('Antigo');
  await mover(antigo.id, 'ENTRADA', 70, 40.5); await mover(antigo.id, 'VENDA', 60, 5.5);
  let i = (await conta(antigo.id))!;
  assert.deepEqual([i.demanda, i.mediaDia, i.saldo, i.diasDeEstoque, i.repor, i.poucosDados, i.acao], [60, 2, 10, 5, 20, false, 'COMPRAR']);

  // Novo: entrou há 10 dias; 40 ÷ 10 = 4/dia (dividir por 30 daria 1,33); dura 2; 4 × 15 − 10 = 50.
  const novo = await produto('Novo');
  await mover(novo.id, 'ENTRADA', 50, 9.5); await mover(novo.id, 'VENDA', 40, 3.5);
  i = (await conta(novo.id))!;
  assert.deepEqual([i.diasDeVenda, i.mediaDia, i.diasDeEstoque, i.repor, i.poucosDados], [10, 4, 2, 50, false]);

  // Três dias de história: a conta sai, mas marcada como "poucos dados".
  const recente = await produto('Recente');
  await mover(recente.id, 'ENTRADA', 20, 2.5); await mover(recente.id, 'VENDA', 6, 1.5);
  i = (await conta(recente.id))!;
  assert.deepEqual([i.diasDeVenda, i.mediaDia, i.poucosDados], [3, 2, true]);

  // Sem venda no período (a última foi há 35 dias) e nunca vendido: nenhuma sugestão.
  const parado = await produto('Parado', { estoqueMinimo: 5 });
  await mover(parado.id, 'ENTRADA', 9, 60.5); await mover(parado.id, 'VENDA', 9, 35.5);
  const nunca = await produto('Nunca vendeu', { estoqueMinimo: 5 });
  await mover(nunca.id, 'ENTRADA', 3, 20.5);
  assert.equal(await conta(parado.id), undefined); assert.equal(await conta(nunca.id), undefined);

  // Por kg: 12,75 ÷ 30 = 0,425/dia; 7,75 kg duram 18 dias; 0,425 × 15 + 3 − 7,75 = 1,625 → 2.
  const kg = await produto('Queijo kg', { unidade: 'KG', estoqueMinimo: 3 });
  await mover(kg.id, 'ENTRADA', 20.5, 40.5); await mover(kg.id, 'VENDA', 12.75, 5.5);
  i = (await conta(kg.id))!;
  assert.deepEqual([i.mediaDia, i.saldo, i.diasDeEstoque, i.repor], [0.425, 7.75, 18, 2]);
});

test('venda real de kit conta o ingrediente; fabricado é para produzir, não comprar', opcoes, async () => {
  const pao = await produto('Pão'); const carne = await produto('Carne kg', { unidade: 'KG' });
  const tipoKit = await prisma.tipoProduto.create({ data: { empresaId: A.empresaId, codigo: 'KIT', nome: 'Kit' } as any });
  const lanche = await produto('X-Burger', { ehKit: true, tipoProdutoId: tipoKit.id, estoqueMinimo: 5 });
  await prisma.composicaoKit.createMany({ data: [{ empresaId: A.empresaId, kitProdutoId: lanche.id, ingredienteProdutoId: pao.id, quantidadePorKit: 1 }, { empresaId: A.empresaId, kitProdutoId: lanche.id, ingredienteProdutoId: carne.id, quantidadePorKit: 0.15 }] });
  await mover(pao.id, 'ENTRADA', 40, 40.5); await mover(carne.id, 'ENTRADA', 10, 40.5);
  await vender(lanche.id, 30, 5.5);
  // 30 lanches: 30 pães (1/dia, saldo 10 → 5 a comprar) e 4,5 kg de carne (0,15/dia, saldo 5,5 → 0).
  const p = (await conta(pao.id))!; const c = (await conta(carne.id))!;
  assert.deepEqual([p.demanda, p.mediaDia, p.saldo, p.repor], [30, 1, 10, 5]);
  assert.deepEqual([c.demanda, c.mediaDia, c.saldo, c.repor], [4.5, 0.15, 5.5, 0]);
  assert.equal(await conta(lanche.id), undefined, 'o lanche não tem estoque: não se compra');

  // Fabricado: 30 bolos vendidos (1/dia, saldo 6 → 9 a produzir); farinha usada na produção entra como consumo.
  const farinha = await produto('Farinha', { unidade: 'KG' }); const bolo = await produto('Bolo', { ehKit: true });
  await mover(farinha.id, 'ENTRADA', 20, 40.5);
  await mover(farinha.id, 'CONSUMO_INSUMO', 18, 8.5); await mover(bolo.id, 'PRODUCAO', 36, 35.5); await mover(bolo.id, 'VENDA', 30, 5.5);
  const b = (await conta(bolo.id))!; const f = (await conta(farinha.id))!;
  assert.deepEqual([b.acao, b.mediaDia, b.repor], ['PRODUZIR', 1, 9]);
  assert.deepEqual([f.acao, f.mediaDia, f.saldo, f.repor], ['COMPRAR', 0.6, 2, 7]);
});

test('cancelamento real, devolução, perda, dias sem estoque e saldo negativo', opcoes, async () => {
  // Venda de 30 cancelada pela rota: sobra a de 15. 15 ÷ 30 = 0,5/dia.
  const canc = await produto('Cancelado');
  await mover(canc.id, 'ENTRADA', 60, 40.5); await vender(canc.id, 15, 10.5);
  const vendaId = await vender(canc.id, 30, 6.5);
  const r = await pedir('POST', `/vendas/${vendaId}/cancelar`, A.dono.H, { motivo: 'Cliente desistiu', estornarEstoque: true, estornarFinanceiro: true });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  let i = (await conta(canc.id))!;
  assert.deepEqual([i.demanda, i.mediaDia, i.saldo], [15, 0.5, 45]);

  // Devolvido mais do que saiu no período: não vira demanda negativa.
  const dev = await produto('Devolvido');
  await mover(dev.id, 'ENTRADA', 60, 50.5); await mover(dev.id, 'VENDA', 20, 35.5); await mover(dev.id, 'DEVOLUCAO', 20, 4.5);
  assert.equal(await conta(dev.id), undefined);

  // Perda e avaria não são venda: 30 vendidos = 1/dia; 12 perdidos aparecem à parte.
  const perda = await produto('Tomate');
  await mover(perda.id, 'ENTRADA', 50, 40.5); await mover(perda.id, 'VENDA', 30, 9.5); await mover(perda.id, 'PERDA', 8, 7.5); await mover(perda.id, 'AVARIA', 4, 6.5);
  i = (await conta(perda.id))!;
  assert.deepEqual([i.demanda, i.perdas, i.mediaDia, i.saldo, i.repor], [30, 12, 1, 8, 7]);

  // Zerado do dia 20,5 ao 10,5: 10 dias fora. 80 ÷ 20 = 4/dia; saldo 20 dura 5; 4 × 15 − 20 = 40.
  const falta = await produto('Faltou');
  await mover(falta.id, 'ENTRADA', 60, 40.5); await mover(falta.id, 'VENDA', 60, 20.5); await mover(falta.id, 'COMPRA', 40, 10.5); await mover(falta.id, 'VENDA', 20, 5.5);
  i = (await conta(falta.id))!;
  assert.deepEqual([i.diasSemEstoque, i.diasDeVenda, i.mediaDia, i.diasDeEstoque, i.repor], [10, 20, 4, 5, 40]);

  // Já começou o período zerado (acabou há 40 dias, chegou há 12,5): 17 dias inteiros fora; 26 ÷ 13 = 2/dia.
  const volta = await produto('Voltou');
  await mover(volta.id, 'ENTRADA', 5, 50.5); await mover(volta.id, 'VENDA', 5, 40.5); await mover(volta.id, 'COMPRA', 30, 12.5); await mover(volta.id, 'VENDA', 26, 2.5);
  i = (await conta(volta.id))!;
  assert.deepEqual([i.diasSemEstoque, i.diasDeVenda, i.mediaDia, i.saldo], [17, 13, 2, 4]);

  // Vende com saldo negativo: 45 ÷ 30 = 1,5/dia; saldo −30; dura 0; 22,5 + 30 = 52,5 → 53. Não conta dia "sem estoque".
  const neg = await produto('Negativo', { permiteEstoqueNegativo: true });
  await mover(neg.id, 'ENTRADA', 15, 40.5); await mover(neg.id, 'VENDA', 45, 15.5);
  i = (await conta(neg.id))!;
  assert.deepEqual([i.saldo, i.diasSemEstoque, i.mediaDia, i.diasDeEstoque, i.repor], [-30, 0, 1.5, 0, 53]);
});

test('desconta o que já está a caminho (e só o que ainda vai chegar)', opcoes, async () => {
  const p = await produto('Suco', { fornecedorId: fornecedor.id });
  await mover(p.id, 'ENTRADA', 70, 40.5); await mover(p.id, 'VENDA', 60, 5.5);
  assert.equal((await conta(p.id))!.repor, 20);
  // 2 caixas de 12, uma já recebida: 12 a caminho. Rascunho, aguardando aprovação, cancelada, recebida e vencida não contam.
  await comprar([{ produtoId: p.id, quantidade: 2, quantidadeRecebida: 1, fatorAplicado: 12, quantidadeBase: 24 }], { status: 'PARCIAL' });
  for (const status of ['RASCUNHO', 'SOLICITADA', 'AGUARDANDO_APROVACAO', 'CANCELADA', 'RECEBIDA', 'CONCLUIDA']) await comprar([{ produtoId: p.id, quantidade: 100 }], { status });
  await comprar([{ produtoId: p.id, quantidade: 100 }], { previsaoEntrega: new Date(Date.now() - 31 * DIA) });
  await comprar([{ produtoId: p.id, quantidade: 100 }], {}, A.f2);
  let i = (await conta(p.id))!;
  // 2 × 15 − 10 − 12 = 8; dura 5 dias, 11 com o pedido.
  assert.deepEqual([i.aCaminho, i.repor, i.diasDeEstoque, i.diasComPedidos], [12, 8, 5, 11]);

  // Transferência da loja 2 ainda não recebida também está a caminho.
  await mover(p.id, 'ENTRADA', 9, 1.5, A.f2);
  await prisma.$transaction((tx) => transferirEstoque(tx, { empresaId: A.empresaId, produtoId: p.id, filialOrigemId: A.f2, filialDestinoId: A.f1, quantidade: 5, usuarioId: A.dono.id, origem: 'MANUAL' } as any));
  i = (await conta(p.id))!;
  assert.deepEqual([i.aCaminho, i.repor], [17, 3]);
});

test('reserva: mínimo do cadastro, da filial e segurança; prazo do fornecedor estica a cobertura', opcoes, async () => {
  const p = await produto('Reserva', { estoqueMinimo: 4, estoqueSeguranca: 6 });
  await mover(p.id, 'ENTRADA', 40, 40.5); await mover(p.id, 'VENDA', 30, 5.5);
  assert.deepEqual([(await conta(p.id))!.reserva, (await conta(p.id))!.repor], [6, 11]);
  await prisma.produtoFilial.create({ data: { empresaId: A.empresaId, produtoId: p.id, filialId: A.f1, estoqueMinimo: 9 } });
  assert.deepEqual([(await conta(p.id))!.reserva, (await conta(p.id))!.repor], [9, 14]);

  // Entrega em 40 dias: comprar para 15 dias faltaria antes da entrega. 1 × 40 − 10 = 30.
  const longe = await produto('Importado', { fornecedorId: fornecedor.id });
  await prisma.fornecedorProduto.create({ data: { empresaId: A.empresaId, fornecedorId: fornecedor.id, produtoId: longe.id, prazoEntregaDias: 40 } });
  await mover(longe.id, 'ENTRADA', 40, 40.5); await mover(longe.id, 'VENDA', 30, 5.5);
  const i = (await conta(longe.id))!;
  assert.deepEqual([i.prazoEntregaDias, i.prazoInformado, i.repor], [40, true, 30]);
  // Inativo não é sugerido.
  await prisma.produto.update({ where: { id: longe.id }, data: { status: 'INATIVO' } });
  assert.deepEqual([(await conta(longe.id))!.repor, (await conta(longe.id))!.acao], [0, null]);
});

test('aviso: só o que acaba antes da entrega, um por produto, na filial que acaba primeiro', opcoes, async () => {
  const B = await novaLoja('Fase1 avisos');
  const forn = await prisma.fornecedor.create({ data: { empresaId: B.empresaId, nome: 'Rápido', prazoEntregaDias: 5 } as any });
  const novo = async (nome: string, saldoFinal: number, filial = B.f1, id?: string) => {
    const p = id ? { id } : await produto(nome, { fornecedorId: forn.id }, B);
    await mover(p.id, 'ENTRADA', 60 + saldoFinal, 40.5, filial, B); await mover(p.id, 'VENDA', 60, 5.5, filial, B);
    return p.id;
  };
  const quatro = await novo('Dura 4', 8); await novo('Dura 5', 10); // 2/dia: 4 dias avisa, 5 dias (igual ao prazo) não.
  const duas = await novo('Duas lojas', 6); await novo('', 2, B.f2, duas); // 3 dias na loja 1, 1 dia na loja 2.
  const pedido = await novo('Já pedido', 2);
  await prisma.compra.create({ data: { empresaId: B.empresaId, filialId: B.f1, fornecedorId: forn.id, valorTotal: 0, status: 'ENVIADA', enviadoEm: new Date(), itens: { create: [{ produtoId: pedido, quantidade: 30, valorUnit: 1 }] } } });
  const lista = await avisosDeReposicao(B.empresaId, {});
  assert.deepEqual(lista.map((a) => [a.produtoId, a.filial, a.dias, a.sugerido]), [[duas, 'Loja 2', 1, 28], [quatro, 'Loja 1', 4, 22]]);

  // Rota: desligada não avisa; ligada avisa; usuário preso à filial 1 vê só a dela e não pede a outra; sem compras, 403.
  const rota = '/api/v1/compras/avisos-reposicao';
  assert.deepEqual((await pedir('GET', rota, B.dono.H)).b, { ligado: false, itens: [] });
  await ligar(true, B);
  assert.equal((await pedir('GET', rota, B.dono.H)).b.itens.length, 2);
  const preso = await usuario(B.empresaId, 'comprador', 'OPERADOR', B.f1, [['compras', 'visualizar']]);
  const dele = (await pedir('GET', rota, preso.H)).b.itens;
  assert.deepEqual(dele.map((a: any) => [a.produtoId, a.filialId, a.dias]), [[duas, B.f1, 3], [quatro, B.f1, 4]]);
  assert.equal((await pedir('GET', `${rota}?filialId=${B.f2}`, preso.H)).s, 403);
  assert.ok(!/custo/i.test(JSON.stringify(dele)), 'o aviso não leva custo');
  const semCompras = await usuario(B.empresaId, 'caixa', 'OPERADOR', B.f1, [['pdv', 'visualizar']]);
  assert.equal((await pedir('GET', rota, semCompras.H)).s, 403);
  // Outra empresa, com a chave ligada, não vê nada destes produtos.
  await ligar(true);
  const ids = new Set([quatro, duas, pedido]);
  assert.ok((await pedir('GET', rota, A.dono.H)).b.itens.every((a: any) => !ids.has(a.produtoId)));
  assert.equal((await calcularReposicao(A.empresaId, { dias: 30, coberturaDias: 15, produtoIds: [quatro] })).length, 0);
  assert.equal((await calcularReposicao(A.empresaId, { dias: 30, coberturaDias: 15, filialId: B.f1 })).length, 0);
  await ligar(false);
  // Todos os ramos com Compras alcançam o aviso.
  for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO']) assert.ok(rotaNoPlano(modulosDoPlano('ESSENCIAL', ramo), rota, 'GET'), ramo);
});

test('chave ligada: Compras, Moda e IA mostram o mesmo número; desligada (padrão), nada muda', opcoes, async () => {
  assert.equal(PARAMETRO_POR_CHAVE.get(CHAVE_REPOSICAO)!.padrao, false);
  const pai = await produto('Camiseta');
  const p = await produto('Camiseta M', { gradePaiId: pai.id, gradeTamanho: 'M', gradeCor: 'Azul', estoqueMinimo: 5, fornecedorId: fornecedor.id });
  await mover(p.id, 'ENTRADA', 60, 9.5); await vender(p.id, 40, 4.5); await vender(p.id, 10, 3.5);
  const cancelada = await vender(p.id, 5, 2.5);
  await pedir('POST', `/vendas/${cancelada}/cancelar`, A.dono.H, { motivo: 'Erro no caixa', estornarEstoque: true, estornarFinanceiro: true });
  await comprar([{ produtoId: p.id, quantidade: 20 }]);

  const ler = async () => ({
    compras: (await pedir('GET', `/compras/sugestao?dias=30&cobertura=15&filialId=${A.f1}`, A.dono.H)).b,
    moda: (await reposicaoDaGrade({ empresaId: A.empresaId, filialId: A.f1, dias: 30, cobertura: 15 })).itens.find((x) => x.produtoId === p.id)!,
    giro: (await ia('giro_estoque', { dias: 30, filialId: A.f1, limite: 50 })).itens.find((x: any) => x.id === p.id),
    sugestao: (await ia('sugestao_reposicao', { diasCobertura: 15, diasHistorico: 30, filialId: A.f1, limite: 50 })).itens.find((x: any) => x.id === p.id),
    previsao: (await ia('previsao_demanda', { produtoId: p.id, filialId: A.f1 })).itens[0],
  });
  const antes = await ler();
  const linha = antes.compras.itens.find((x: any) => x.produtoId === p.id);
  assert.deepEqual([linha.mediaDia, linha.estoque, linha.diasDeEstoque, linha.sugeridoComprar], [1.667, 10, 6, 20], 'conta antiga: 50 ÷ 30, mínimo 5');
  assert.equal(linha.aCaminho, undefined); assert.equal(antes.giro.aCaminho, undefined); assert.equal(antes.previsao.mediaDiariaAtual, undefined);

  await ligar(true);
  try {
    // 50 ÷ 10 dias = 5/dia; saldo 10 dura 2 dias; 5 × 15 − 10 − 20 = 45 (o mínimo 5 de fábrica não vale na grade).
    const d = await ler();
    const c = d.compras.itens.find((x: any) => x.produtoId === p.id);
    assert.deepEqual([c.mediaDia, c.estoque, c.diasDeEstoque, c.aCaminho, c.sugeridoComprar], [5, 10, 2, 20, 45]);
    assert.deepEqual([d.moda.vendidos, d.moda.estoque, d.moda.diasDeEstoque, d.moda.sugerido], [50, 10, 2, 45]);
    assert.deepEqual([d.giro.saidas, d.giro.saldo, d.giro.consumoMedioDiario, d.giro.diasCobertura], [50, 10, 5, 2]);
    assert.deepEqual([d.sugestao.saldo, d.sugestao.consumoMedioDiario, d.sugestao.diasCobertura, d.sugestao.quantidadeSugerida], [10, 5, 2, 45]);
    assert.deepEqual([d.previsao.saldoAtual, d.previsao.mediaDiariaAtual, d.previsao.diasAteAcabar], [10, 5, 2]);

    // Em todos os produtos desta empresa, linha por linha: Compras = IA = cálculo.
    const giro = new Map<string, any>((await ia('giro_estoque', { dias: 30, filialId: A.f1, limite: 50 })).itens.map((x: any) => [x.id, x]));
    const base = await calcularReposicao(A.empresaId, { dias: 30, coberturaDias: 15, filialId: A.f1 });
    assert.ok(base.length >= 15 && base.length <= 50);
    for (const i of base) {
      const x = d.compras.itens.find((y: any) => y.produtoId === i.produtoId); const g = giro.get(i.produtoId);
      assert.deepEqual([x.mediaDia, x.estoque, x.diasDeEstoque], [i.mediaDia, i.saldo, i.diasDeEstoque], i.nome);
      assert.deepEqual([g.consumoMedioDiario, g.saldo, g.diasCobertura], [i.mediaDia, i.saldo, i.diasDeEstoque], i.nome);
      assert.equal(x.sugeridoComprar, i.acao === 'COMPRAR' ? i.repor : 0, i.nome);
    }
    // O lanche continua na curva de vendas, mas quem aparece para comprar é o pão; pão não é "encalhado".
    const nomes = (l: any[]) => l.map((x) => x.nome);
    const lanche = d.compras.itens.find((x: any) => x.nome.startsWith('X-Burger')); const pao = d.compras.itens.find((x: any) => x.nome.startsWith('Pão'));
    assert.deepEqual([lanche.sugeridoComprar, lanche.faturamento, pao.sugeridoComprar, pao.faturamento], [0, 600, 5, 0]);
    assert.ok(!nomes(d.compras.encalhados).some((n) => n.startsWith('Pão')));
    assert.ok(nomes(d.compras.encalhados).some((n) => n.startsWith('Nunca vendeu')));

    // Sem custos:visualizar, custo e margem continuam ocultos.
    const semCusto = await usuario(A.empresaId, 'semcusto', 'OPERADOR', A.f1, [['compras', 'visualizar']]);
    const r = (await pedir('GET', '/compras/sugestao', semCusto.H)).b;
    assert.ok(r.itens.every((x: any) => x.margem === null && x.custoSugerido === null)); assert.equal(r.resumo.custoSugestao, null);
  } finally { await ligar(false); }
  assert.deepEqual(await ler(), antes, 'desligar volta exatamente ao que era');
});
