/**
 * Plano da IA (25/12/2026) — Fase 0: defeitos corrigidos antes do pedido automático.
 * As movimentações saem dos serviços REAIS (não são semeadas à mão): foi a semente com saída
 * positiva que escondeu o primeiro defeito.
 *  1. a IA lia a saída (gravada negativa) com sinal trocado: giro negativo e nenhuma reposição;
 *  2. venda cancelada/devolvida continuava contando como consumo;
 *  4. /compras/sugestao ignorava a filial do usuário e a permissão de custos;
 *  6. compra por XML que espera aprovação perdia as datas dos boletos da nota;
 *  8. resumo recusado pelo provedor ficava marcado como enviado.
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
import { aplicarMovimento, baixarVendaEmLote } from '../src/modules/estoque/estoque.service.js';
import { carregarCatalogo } from '../src/modules/nexus-ai/catalogo.js';
import { agente } from '../src/modules/nexus-ai/agentes/registro.js';
import { executarFerramenta } from '../src/modules/nexus-ai/ferramentas/registro.js';
import { contexto } from '../src/modules/nexus-ai/motor.js';
import { mercadoRoutes } from '../src/modules/mercado/mercado.routes.js';
import { compraFichaRoutes } from '../src/modules/compras/compra-ficha.routes.js';
import { compraXmlRoutes } from '../src/modules/compras/compra-xml.routes.js';
import { deveEnviar, enviarPainel, salvarEnvio } from '../src/modules/gestao/painel-dono.service.js';
import { xmlNotaFornecedor } from './fixtures/nfe-entrada.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);

type Perm = [string, string];
let app: FastifyInstance;
let empresa: { id: string; cnpj: string | null };
let f1: string;
let f2: string;
let dono: { id: string; H: Record<string, string> };

const usuario = async (nome: string, cargo: string, filialId: string | null, perms: Perm[]) => {
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId, nome, cargo, email: `f0-${nome}-${SUF}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: perms.map(([modulo, acao]) => ({ usuarioId: u.id, modulo, acao, permitido: true })) });
  return { id: u.id, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } };
};
const TODAS: Perm[] = MODULOS.flatMap((m) => ACOES.map((a) => [m, a] as Perm));
const produto = (nome: string, extra: Record<string, unknown> = {}) =>
  prisma.produto.create({ data: { empresaId: empresa.id, nome, unidade: 'UN', custo: 10, precoVenda: 20, estoqueMinimo: 0, status: 'ATIVO', ...extra } as any });
const mover = (filialId: string, produtoId: string, tipo: string, quantidade: number) =>
  prisma.$transaction((tx) => aplicarMovimento(tx, { empresaId: empresa.id, filialId, produtoId, tipo: tipo as any, quantidade, origem: 'MANUAL', usuarioId: dono.id }));
const venderNoPdv = (filialId: string, p: { id: string }, quantidade: number) =>
  prisma.$transaction((tx) => baixarVendaEmLote(tx, { empresaId: empresa.id, filialId, usuarioId: dono.id, motivo: 'Venda', documento: randomUUID(), origem: 'PDV' as any, linhas: [{ produto: p as any, quantidade }] }));
const ia = async (nome: string, args: Record<string, unknown> = {}) =>
  (await executarFerramenta(contexto(empresa.id, dono.id), nome, agente('estoque')!.ferramentas, args)).resultado as any;
const pedir = async (method: 'GET' | 'POST', url: string, H: Record<string, string>, payload?: unknown) => {
  const r = await app.inject({ method, url, headers: { ...H, 'x-idempotency-key': randomUUID() }, ...(payload ? { payload: payload as any } : {}) });
  return { s: r.statusCode, b: r.json() as any };
};

before(async () => {
  if (!BANCO_DE_TESTE) return;
  carregarCatalogo();
  app = Fastify();
  app.setErrorHandler((e, req, reply) => { const r = classificarErro(e, req.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(mercadoRoutes); await app.register(compraFichaRoutes); await app.register(compraXmlRoutes);
  await app.ready();
  empresa = await prisma.empresa.create({ data: { nome: `Fase0 IA ${SUF}`, cnpj: generateRandomValidCnpj(), comprasExigeAprovacao: true } });
  f1 = (await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 1', status: 'ATIVO' } })).id;
  f2 = (await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja 2', status: 'ATIVO' } })).id;
  dono = await usuario('dono', 'ADMIN', null, TODAS);
});
after(async () => { await app?.close(); });

test('1. IA lê a saída real (gravada negativa) como consumo positivo', opcoes, async () => {
  const p = await produto(`Refrigerante ${SUF}`);
  await mover(f1, p.id, 'ENTRADA', 100);
  await venderNoPdv(f1, p, 90);
  await mover(f1, p.id, 'PERDA', 6);
  assert.equal(Number((await prisma.estoqueMovimentacao.findFirstOrThrow({ where: { produtoId: p.id, tipo: 'VENDA' } })).quantidade), -90, 'o sistema grava saída negativa');

  const giro = (await ia('giro_estoque', { dias: 30, limite: 50 })).itens.find((i: any) => i.id === p.id);
  assert.deepEqual([giro.saidas, giro.saldo, giro.giro, giro.consumoMedioDiario, giro.diasCobertura], [96, 4, 24, 3.2, 1.3]);
  const sug = (await ia('sugestao_reposicao', { diasCobertura: 15, diasHistorico: 30, limite: 50 })).itens.find((i: any) => i.id === p.id);
  assert.equal(sug?.quantidadeSugerida, 44, '3,2 × 15 − 4');
  const mov = await ia('movimentacoes_estoque', { produtoId: p.id });
  assert.deepEqual([mov.totalEntradas, mov.totalSaidas], [100, 96]);
  assert.equal(mov.porTipo.find((t: any) => t.tipo === 'VENDA').quantidade, 90);
  assert.ok(mov.ultimas.every((u: any) => u.quantidade > 0));

  // Por filial: o consumo da loja 1 não aparece na loja 2.
  const na2 = await ia('giro_estoque', { filialId: f2, limite: 50 });
  assert.equal(na2.itens.find((i: any) => i.id === p.id), undefined);

  // Ruptura: vendeu tudo.
  await venderNoPdv(f1, p, 4);
  const rup = (await ia('rupturas_estoque', { limite: 50 })).itens.find((i: any) => i.id === p.id);
  assert.equal(rup.saidasNoPeriodo, 100);
});

test('2. venda cancelada ou devolvida não é consumo', opcoes, async () => {
  const tudo = await produto(`Tudo cancelado ${SUF}`);
  await mover(f1, tudo.id, 'ENTRADA', 100); await venderNoPdv(f1, tudo, 95); await mover(f1, tudo.id, 'DEVOLUCAO', 95);
  const parte = await produto(`Parte devolvida ${SUF}`);
  await mover(f1, parte.id, 'ENTRADA', 100); await venderNoPdv(f1, parte, 60); await mover(f1, parte.id, 'DEVOLUCAO', 30);

  const giro = (await ia('giro_estoque', { limite: 50 })).itens;
  assert.equal(giro.find((i: any) => i.id === tudo.id), undefined);
  assert.equal(giro.find((i: any) => i.id === parte.id).saidas, 30);
  assert.ok((await ia('produtos_parados', { limite: 50 })).itens.some((i: any) => i.id === tudo.id), 'nada saiu de verdade: está parado');

  const prev = async (produtoId: string) => (await ia('previsao_demanda', { produtoId, horizonteDias: 10 })).itens[0];
  const a = await prev(tudo.id);
  assert.deepEqual([a.demandaPrevista, a.diasAteAcabar, a.saldoAtual], [0, null, 100]);
  assert.equal((await prev(parte.id)).mediaDiariaHistorica, 30);

  // Devolução dias depois desconta do dia da venda, sem criar dia negativo.
  const antigo = await produto(`Devolvido depois ${SUF}`);
  await mover(f1, antigo.id, 'ENTRADA', 100); await venderNoPdv(f1, antigo, 40);
  await prisma.estoqueMovimentacao.updateMany({ where: { produtoId: antigo.id }, data: { createdAt: new Date(Date.now() - 4 * 86_400_000) } });
  await mover(f1, antigo.id, 'DEVOLUCAO', 10);
  const c = await prev(antigo.id);
  assert.deepEqual([c.diasDeHistoricoUsados, c.mediaDiariaHistorica], [5, 6], '30 em 5 dias');
});

test('4. /compras/sugestao respeita filial e permissão de custos', opcoes, async () => {
  const p = await produto(`Só na loja 2 ${SUF}`);
  await mover(f2, p.id, 'ENTRADA', 100);
  await prisma.venda.create({ data: { empresaId: empresa.id, filialId: f2, funcionarioId: dono.id, subtotal: 1800, total: 1800, status: 'FINALIZADA', itens: { create: [{ produtoId: p.id, quantidade: 90, preco: 20, custoUnitario: 10, total: 1800 }] } } as any });
  const parado = await produto(`Parado ${SUF}`);
  await mover(f1, parado.id, 'ENTRADA', 5);

  const limitado = await usuario('comprador1', 'COMPRADOR', f1, [['compras', 'visualizar']]);
  assert.equal((await pedir('GET', `/compras/sugestao?filialId=${f2}`, limitado.H)).s, 403, 'pedir outra filial é recusado');
  const semPedir = await pedir('GET', '/compras/sugestao', limitado.H);
  assert.equal(semPedir.s, 200);
  assert.ok(!JSON.stringify(semPedir.b).includes(p.id), 'sem informar filial, vê só a dele');

  const livre = await usuario('livre', 'COMPRADOR', null, [['compras', 'visualizar']]);
  const r = await pedir('GET', '/compras/sugestao', livre.H);
  const item = r.b.itens.find((i: any) => i.produtoId === p.id);
  assert.equal(item.quantidadeVendida, 90);
  assert.deepEqual([item.margem, item.custoSugerido, r.b.resumo.custoSugestao], [null, null, null]);
  assert.ok(r.b.encalhados.length > 0 && r.b.encalhados.every((e: any) => e.valorParado === null));

  // Quem vê custos continua recebendo os mesmos números de antes.
  const d = await pedir('GET', `/compras/sugestao?filialId=${f2}`, dono.H);
  const doDono = d.b.itens.find((i: any) => i.produtoId === p.id);
  assert.deepEqual([doDono.margem, doDono.sugeridoComprar, doDono.custoSugerido, d.b.resumo.custoSugestao], [900, 0, 0, 0]);
});

let sequencia = 0;
async function importarPendente(comprador: { H: Record<string, string> }) {
  const [arroz, oleo] = [await produto(`Arroz ${randomUUID().slice(0, 6)}`), await produto(`Oleo ${randomUUID().slice(0, 6)}`)];
  const chave = `352612${String(Date.now()).padStart(20, '0')}${++sequencia}`.padEnd(44, '7').slice(0, 44);
  const datas = ['2027-01-08', '2027-01-15'];
  const xml = xmlNotaFornecedor({ chave, cnpjEmit: generateRandomValidCnpj().replace(/\D/g, ''), cnpjDest: empresa.cnpj!.replace(/\D/g, ''), ean: '7890000000017' })
    .replace(/<dVenc>[^<]*<\/dVenc><vDup>[^<]*<\/vDup>/g, () => { const d = datas.shift(); return `<dVenc>${d}</dVenc><vDup>${d === '2027-01-08' ? '100.01' : '344.99'}</vDup>`; });
  const r = await pedir('POST', '/api/v1/compras/xml/importar', comprador.H, { xml, filialId: f1, vinculos: [{ nItem: 1, produtoId: arroz.id, fator: 1 }, { nItem: 2, produtoId: oleo.id, fator: 12 }] });
  assert.equal(r.s, 201, JSON.stringify(r.b)); assert.equal(r.b.recebida, false, 'espera aprovação');
  return r.b.compraId as string;
}
const aprovar = async (id: string) => assert.equal((await pedir('POST', `/api/v1/compras/${id}/acao`, dono.H, { acao: 'APROVAR' })).s, 200);
const receber = async (id: string, fracao = 1) => {
  const itens = await prisma.compraItem.findMany({ where: { compraId: id } });
  const r = await pedir('POST', `/api/v1/compras/${id}/recebimentos`, dono.H, {
    idempotencyKey: randomUUID(),
    itens: itens.map((i) => ({ compraItemId: i.id, quantidadeRecebida: fracao === 1 ? Number(i.quantidade) - Number(i.quantidadeRecebida) : Number(i.quantidade) * fracao })),
  });
  assert.equal(r.s, 201, JSON.stringify(r.b));
};
const contas = async (id: string) => (await prisma.financeiro.findMany({ where: { compraId: id }, orderBy: [{ vencimento: 'asc' }, { createdAt: 'asc' }] }))
  .map((c) => [c.vencimento!.toISOString().slice(0, 10), Number(c.valor)] as [string, number]);
const porData = (c: Array<[string, number]>) => Object.fromEntries([...new Set(c.map((x) => x[0]))].map((d) => [d, Math.round(c.filter((x) => x[0] === d).reduce((s, x) => s + x[1], 0) * 100) / 100]));

test('6. boletos da nota: datas e valores mantidos depois da aprovação', opcoes, async (t) => {
  const comprador = await usuario('comprador-xml', 'COMPRADOR', f1, TODAS.filter(([, a]) => a !== 'administrar'));

  await t.test('recebimento total', async () => {
    const id = await importarPendente(comprador);
    const ficha = await pedir('GET', `/api/v1/compras/${id}/ficha`, dono.H);
    const previsto = ficha.b.financeiro.cronogramaPrevisto;
    assert.deepEqual(previsto.map((p: any) => [p.vencimento.slice(0, 10), p.valor]), [['2027-01-08', 100.01], ['2027-01-15', 344.99]], 'a ficha já mostra os boletos');
    await aprovar(id); await receber(id);
    assert.deepEqual(await contas(id), [['2027-01-08', 100.01], ['2027-01-15', 344.99]]);
    assert.match((await prisma.financeiro.findFirstOrThrow({ where: { compraId: id }, orderBy: { vencimento: 'asc' } })).descricao!, /^NF 4521 — duplicata 001 \(compra /);
  });
  await t.test('recebimento em duas partes fecha cada boleto no centavo', async () => {
    const id = await importarPendente(comprador);
    await aprovar(id); await receber(id, 0.5); await receber(id);
    const c = await contas(id);
    assert.equal(c.length, 4);
    assert.deepEqual(porData(c), { '2027-01-08': 100.01, '2027-01-15': 344.99 });
  });
  await t.test('condição mudada pela pessoa antes de aprovar é respeitada', async () => {
    const id = await importarPendente(comprador);
    await prisma.compra.update({ where: { id }, data: { condPagamento: '30/60/90', primeiroVencimento: null, parcelas: 3 } });
    await aprovar(id); await receber(id);
    assert.equal((await contas(id)).length, 3);
  });
});

test('8. resumo: recusa do provedor não conta como envio e a nova tentativa tem limite', opcoes, async () => {
  const criar = (canal: 'EMAIL' | 'WHATSAPP') => prisma.painelEnvio.create({ data: { empresaId: empresa.id, canal, destino: canal === 'EMAIL' ? 'dono@teste.local' : '43999990000', frequencia: 'DIARIA', hora: '08:00', criadoPorId: dono.id } });
  const ler = (id: string) => prisma.painelEnvio.findUniqueOrThrow({ where: { id } });
  const recusa = async () => ({ status: 'FALHOU', erro: 'Fora da janela de 24 h' });
  for (const canal of ['WHATSAPP', 'EMAIL'] as const) {
    const e = await criar(canal);
    const r = await enviarPainel(e.id, empresa.id, new Date(), { whatsapp: recusa, email: recusa });
    assert.equal(r.ok, false, canal);
    let d = await ler(e.id);
    assert.deepEqual([d.ultimoEnvioEm, d.ultimoErro], [null, 'Fora da janela de 24 h'], canal);
    const ok = await enviarPainel(e.id, empresa.id, new Date(), { whatsapp: async () => ({ status: 'ENVIADA' }), email: async () => ({ status: 'ENVIADO' }) });
    d = await ler(e.id);
    assert.equal(ok.ok, true); assert.ok(d.ultimoEnvioEm); assert.equal(d.ultimoErro, null);
  }

  // Agendador: 08:00 em Brasília = 11:00Z.
  const z = (h: string) => new Date(`2026-12-11T${h}:00Z`);
  const falhou = (quando: string) => ({ frequencia: 'DIARIA', hora: '08:00', diaSemana: null, ultimoEnvioEm: null, ultimoErro: 'x', updatedAt: z(quando) });
  assert.equal(deveEnviar(falhou('11:00'), z('11:05')), false, 'não repete a cada 5 minutos');
  assert.equal(deveEnviar(falhou('11:00'), z('12:00')), true, 'uma hora depois tenta de novo');
  assert.equal(deveEnviar(falhou('14:05'), z('15:10')), false, 'para 3 h depois do horário');
  assert.equal(deveEnviar({ ...falhou('11:00'), updatedAt: new Date('2026-12-10T14:00:00Z') }, z('18:00')), true, 'erro de ontem não impede hoje');

  // Corrigir o destino limpa o erro: a próxima passada do agendador já envia.
  const e = await criar('WHATSAPP');
  await enviarPainel(e.id, empresa.id, new Date(), { whatsapp: recusa });
  await salvarEnvio(empresa.id, dono.id, { canal: 'WHATSAPP', destino: '43988887777', frequencia: 'DIARIA', hora: '08:00' }, e.id);
  assert.equal((await ler(e.id)).ultimoErro, null);
});
