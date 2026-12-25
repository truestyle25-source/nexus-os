/**
 * Plano da IA (25/12/2026) — Fase 4: resumo curto do dia no WhatsApp.
 *
 * Critério do plano: a tela mostra o resultado real e chega no máximo uma mensagem por dia.
 * A Meta e o e-mail são trocados por um servidor de mentira no `fetch`: nada sai de verdade, mas o
 * código exercitado é o mesmo da produção (Central, WhatsApp, webhook, agendador e rotas).
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { ACOES, MODULOS } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { gravarParametros, limparCacheParametros } from '../src/modules/parametros/parametros.service.js';
import { fase8Routes } from '../src/modules/gestao/fase8.routes.js';
import { deveEnviar, enviarPainel, rodarEnviosPainel, temNovaTentativa } from '../src/modules/gestao/painel-dono.service.js';
import { CHAVE_RESUMO_CURTO, MODELO_RESUMO, quandoAcaba, resumoCurto } from '../src/modules/gestao/resumo-dia.service.js';
import { processarWebhook } from '../src/modules/integracoes/central/whatsapp.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const opcoes = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };
const SUF = randomUUID().slice(0, 8);
const SP = 'America/Sao_Paulo';
const PHONE = '109876543219999';
/** 25/12/2026, 08:05 em Brasília. */
const AGORA = new Date('2026-12-25T11:05:00Z');
const mais = (min: number, base = AGORA) => new Date(base.getTime() + min * 60_000);

type Loja = { id: string; f1: string; f2: string; dono: string; email: string; H: Record<string, string> };
type Meta = () => Response | Promise<Response>;
let app: FastifyInstance;
const metas: Array<{ empresa?: string; corpo: any }> = [];
const emails: any[] = [];
let meta: Meta;
let wamid = 0;
const aceita: Meta = () => Response.json({ messages: [{ id: `wamid.${SUF}.${++wamid}` }] });
const recusa = (code: number, message: string, status = 400): Meta => () => Response.json({ error: { code, message } }, { status });
const caiu = (code: string): Meta => () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code } }));
const demorou: Meta = () => Promise.reject(new DOMException('timeout', 'TimeoutError'));
const fetchReal = globalThis.fetch; const resendAntes = process.env.RESEND_API_KEY;

const novaLoja = async (nome: string, p: { ligado?: boolean; modelo?: string | null; fuso?: string } = {}): Promise<Loja> => {
  const e = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj(), ...(p.fuso ? { fusoHorario: p.fuso } : {}) } });
  const [f1, f2] = await Promise.all(['Loja 1', 'Loja 2'].map(async (n) => (await prisma.filial.create({ data: { empresaId: e.id, nome: n, status: 'ATIVO' } })).id));
  const email = `f4-${randomUUID().slice(0, 8)}@teste.local`;
  const u = await prisma.usuario.create({ data: { empresaId: e.id, nome: 'dono', cargo: 'ADMIN', email, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((modulo) => ACOES.map((acao) => ({ usuarioId: u.id, modulo, acao, permitido: true }))) });
  const modelo = p.modelo === undefined ? 'resumo_do_dia' : p.modelo;
  await prisma.integracaoExterno.create({ data: { empresaId: e.id, tipo: 'WHATSAPP', nome: 'WhatsApp', status: 'CONECTADO', config: { phoneNumberId: PHONE, wabaId: '1', ...(modelo ? { modeloResumoDia: modelo } : {}) }, credenciais: encryptSecret(JSON.stringify({ accessToken: randomBytes(12).toString('hex') })) } as any });
  const l = { id: e.id, f1, f2, dono: u.id, email, H: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: e.id, email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` } };
  if (p.ligado !== false) await gravarParametros(l.id, '', { [CHAVE_RESUMO_CURTO]: true }, { usuarioId: l.dono });
  return l;
};
const agendar = (l: Loja, extra: Record<string, unknown> = {}) => prisma.painelEnvio.create({ data: { empresaId: l.id, canal: 'WHATSAPP', destino: '43999990000', frequencia: 'DIARIA', hora: '08:00', criadoPorId: l.dono, ...extra } as any });
const ler = (id: string) => prisma.painelEnvio.findUniqueOrThrow({ where: { id } });
/** O @updatedAt usa o relógio real; aqui ele acompanha o relógio do teste, como na produção. */
const rodar = async (l: Loja, quando: Date) => {
  const antes = new Map((await prisma.painelEnvio.findMany({ where: { empresaId: l.id } })).map((e) => [e.id, e.updatedAt.getTime()]));
  await rodarEnviosPainel(quando, { warn: (o) => assert.fail(JSON.stringify(o)) });
  for (const e of await prisma.painelEnvio.findMany({ where: { empresaId: l.id } })) if (e.updatedAt.getTime() !== antes.get(e.id)) await prisma.painelEnvio.update({ where: { id: e.id }, data: { updatedAt: quando } });
};
const daLoja = (l: Loja) => prisma.whatsappMensagem.findMany({ where: { empresaId: l.id, direcao: 'ENVIADA' }, orderBy: { createdAt: 'asc' } });
const venda = (l: Loja, total: number, quando: string, filialId = l.f1, status = 'FINALIZADA') => prisma.venda.create({ data: { empresaId: l.id, filialId, total, subtotal: total, desconto: 0, status, createdAt: new Date(quando) } as any });
const conta = (l: Loja, valor: number, vencimento: string, extra: Record<string, unknown> = {}) => prisma.financeiro.create({ data: { empresaId: l.id, filialId: l.f1, tipo: 'DESPESA', categoria: 'fornecedores', descricao: 'conta', valor, vencimento: new Date(vencimento), ...extra } as any });
const status = (l: Loja, id: string, s: string, errors?: unknown[]) => processarWebhook(l.id, PHONE, { entry: [{ changes: [{ value: { metadata: { phone_number_id: PHONE }, statuses: [{ id, status: s, errors }] } }] }] });
/** Só os envios agendados deste teste podem rodar. */
const pausar = () => prisma.painelEnvio.updateMany({ where: { ativo: true }, data: { ativo: false } });

before(async () => {
  if (!BANCO_DE_TESTE) return;
  process.env.RESEND_API_KEY = randomBytes(12).toString('hex');
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url); const corpo = JSON.parse(init?.body ?? '{}');
    if (u.startsWith('https://graph.facebook.com/')) { metas.push({ corpo }); return meta(); }
    if (u.includes('resend.com')) { emails.push(corpo); return Response.json({ id: 'e1' }); }
    throw new Error(`chamada inesperada: ${u}`);
  }) as typeof fetch;
  app = Fastify();
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  registerAuthentication(app);
  app.setErrorHandler((err, _req, reply) => { const r = classificarErro(err as any); return reply.status(r.status).send(r.corpo ?? { error: (err as Error).message }); });
  await app.register(fase8Routes);
  await app.ready();
});
beforeEach(async () => { metas.length = 0; emails.length = 0; meta = aceita; if (BANCO_DE_TESTE) await pausar(); });
after(async () => {
  globalThis.fetch = fetchReal;
  if (resendAntes === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = resendAntes;
  if (BANCO_DE_TESTE) await pausar();
  if (app) await app.close(); await prisma.$disconnect();
});

test('regras puras: quando acaba, nova tentativa e virada do dia', () => {
  assert.deepEqual([[0, -2], [0, 0], [0, 4], [1, 9], [5, 9]].map(([d, s]) => quandoAcaba(d, s)), ['acabou', 'acabou', 'acaba hoje', '1 dia', '5 dias']);
  assert.ok(!/^\{\{|\}\}$/.test(MODELO_RESUMO), 'a Meta recusa modelo que começa ou termina com variável');
  const z = (h: string) => new Date(`2026-12-25T${h}:00Z`);
  assert.equal(temNovaTentativa('08:00', z('11:05'), SP), true);
  assert.equal(temNovaTentativa('08:00', z('13:10'), SP), false, '10:10 + 1 h passa do limite de 11:05');
  assert.equal(temNovaTentativa('23:00', new Date('2026-12-26T02:05:00Z'), SP), false, 'não atravessa a meia-noite');
  const e = { frequencia: 'DIARIA', hora: '08:00', diaSemana: null, ultimoEnvioEm: null };
  assert.equal(deveEnviar({ ...e, reservadoEm: z('11:00') }, z('13:00')), false, 'sem saber se saiu, não repete no dia');
  assert.equal(deveEnviar({ ...e, reservadoEm: z('11:00') }, new Date('2026-12-26T11:00:00Z')), true, 'no dia seguinte volta ao normal');
  assert.equal(deveEnviar(e, z('11:30'), 'America/Manaus'), false, '07:30 em Manaus');
  assert.equal(deveEnviar(e, z('12:30'), 'America/Manaus'), true);
});

test('o resumo: vendas, até 5 produtos e contas de hoje e amanhã, por filial e no fuso da loja', opcoes, async () => {
  const l = await novaLoja('Conteudo'); const outra = await novaLoja('Vizinha');
  await venda(l, 100, '2026-12-24T03:00:00Z'); // 00:00 do dia 24
  await venda(l, 1134.5, '2026-12-25T02:59:59Z', l.f2); // 23:59:59 do dia 24
  await venda(l, 999, '2026-12-24T02:59:59Z'); // ainda dia 23
  await venda(l, 50, '2026-12-25T03:00:00Z'); // já dia 25
  await venda(l, 777, '2026-12-24T15:00:00Z', l.f1, 'CANCELADA');
  await venda(outra, 5000, '2026-12-24T15:00:00Z');
  await conta(l, 300.1, '2026-12-25T00:00:00Z'); // só data
  await conta(l, 0.2, '2026-12-26T02:30:00Z', { status: 'VENCIDO' }); // 23:30 do dia 25
  await conta(l, 80, '2026-12-26T15:00:00Z', { filialId: l.f2 });
  await conta(l, 11, '2026-12-27T00:00:00Z'); await conta(l, 12, '2026-12-24T15:00:00Z');
  await conta(l, 13, '2026-12-25T15:00:00Z', { status: 'PAGO' }); await conta(l, 14, '2026-12-25T15:00:00Z', { tipo: 'RECEITA' });
  await conta(outra, 4000, '2026-12-25T15:00:00Z');
  // 7 produtos vendendo 10 por dia: saldo 0, 4, 10, 20, 30, 40 e 5000 (este não acaba).
  for (const [i, saldo] of [0, 4, 10, 20, 30, 40, 5000].entries()) {
    const p = await prisma.produto.create({ data: { empresaId: l.id, nome: i === 1 ? 'Leite\n  integral\tcaixa' : `Produto ${i}`, unidade: 'UN', custo: 1, precoVenda: 2, status: 'ATIVO' } as any });
    await prisma.estoque.create({ data: { empresaId: l.id, filialId: l.f1, produtoId: p.id, quantidade: saldo } });
    for (let d = 1; d <= 30; d++) await prisma.estoqueMovimentacao.create({ data: { empresaId: l.id, filialId: l.f1, produtoId: p.id, tipo: 'VENDA', origem: 'MANUAL', quantidade: -10, saldoAnterior: saldo + d * 10, saldoPosterior: saldo + (d - 1) * 10, createdAt: new Date(AGORA.getTime() - (d - 0.5) * 86_400_000) } as any });
  }
  const r = await resumoCurto(l.id, { hora: '08:00', fuso: SP }, AGORA);
  assert.equal(r.parametros[0], `Conteudo ${SUF}`);
  assert.equal(r.parametros[1], 'de ontem (24/12): R$ 1.234,50 em 2 vendas');
  assert.match(r.parametros[2], /^Produto 0 \(acabou\), Leite integral caixa \(acaba hoje\), Produto 2 \(1 dia\), Produto 3 \(2 dias\), Produto 4 \(3 dias\) e mais 1$/);
  assert.equal(r.parametros[3], 'hoje R$ 300,30 (2 contas), amanhã R$ 80,00 (1 conta)');
  assert.ok(r.parametros.every((x) => x && !/[\n\t]| {2}/.test(x)), 'a Meta recusa quebra de linha e espaços seguidos na variável');
  assert.ok(r.texto.length < 1024 && !r.texto.includes('{{'));

  const f2 = await resumoCurto(l.id, { hora: '08:00', filialId: l.f2, fuso: SP }, AGORA);
  assert.deepEqual(f2.parametros, [`Conteudo ${SUF} · Loja 2`, 'de ontem (24/12): R$ 1.134,50 em 1 venda', 'nenhum produto', 'amanhã R$ 80,00 (1 conta)']);
  // Marcado para o fim do dia, fala das vendas de hoje até a hora do envio.
  const noite = await resumoCurto(l.id, { hora: '21:00', fuso: SP }, new Date('2026-12-26T00:00:00Z'));
  assert.equal(noite.parametros[1], 'de hoje (25/12) até 21:00: R$ 50,00 em 1 venda');
  // Dia sem venda e sem nada a avisar.
  const vazia = await novaLoja('Vazia');
  assert.deepEqual((await resumoCurto(vazia.id, { hora: '08:00', fuso: SP }, AGORA)).parametros.slice(1), ['de ontem (24/12): nenhuma venda', 'nenhum produto', 'nenhuma vence hoje nem amanhã']);
  // Manaus (UTC-4): o dia 24 vai das 04:00Z às 04:00Z.
  assert.equal((await resumoCurto(l.id, { hora: '08:00', fuso: 'America/Manaus' }, mais(60))).parametros[1], 'de ontem (24/12): R$ 1.184,50 em 2 vendas');
});

test('fora das 24 h vai o modelo aprovado; sem modelo, texto só com a janela aberta', opcoes, async () => {
  const l = await novaLoja('Modelo'); await agendar(l);
  await rodar(l, AGORA);
  assert.equal(metas.length, 1);
  const { corpo } = metas[0];
  assert.deepEqual([corpo.type, corpo.to, corpo.template.name, corpo.template.language.code, corpo.template.components[0].parameters.length], ['template', '5543999990000', 'resumo_do_dia', 'pt_BR', 4]);
  assert.equal(corpo.template.components[0].parameters[1].text, 'de ontem (24/12): nenhuma venda');

  const s = await novaLoja('Sem modelo', { modelo: null }); await pausar(); const e = await agendar(s);
  await rodar(s, AGORA);
  assert.equal(metas.length, 1, 'fora da janela nem chama a Meta');
  assert.match((await ler(e.id)).ultimoErro!, /Falta o modelo aprovado/);
  const recebida = await prisma.whatsappMensagem.create({ data: { empresaId: s.id, direcao: 'RECEBIDA', telefone: '554399990000', tipo: 'text', status: 'RECEBIDA', createdAt: mais(-22 * 60) } });
  await rodar(s, mais(65));
  assert.equal(metas.length, 2);
  assert.deepEqual([metas[1].corpo.type, metas[1].corpo.to], ['text', '554399990000'], 'responde ao número que escreveu (sem o 9)');
  assert.match(metas[1].corpo.text.body, /^Resumo do dia da loja Sem modelo/);
  // 25 h depois da última mensagem a janela já fechou.
  await prisma.whatsappMensagem.update({ where: { id: recebida.id }, data: { createdAt: mais(-60) } });
  await rodar(s, mais(24 * 60));
  assert.equal(metas.length, 2);
});

test('no máximo uma mensagem por dia: dois envios juntos, clique duplo, rodadas e virada do dia', opcoes, async () => {
  const l = await novaLoja('Uma so'); const e = await agendar(l);
  meta = async () => { await new Promise((r) => setTimeout(r, 80)); return aceita(); };
  await Promise.all([1, 2, 3, 4].map(() => rodarEnviosPainel(AGORA)));
  assert.equal(metas.length, 1, 'quatro agendadores no mesmo instante');
  for (const m of [5, 60, 65, 300, 900]) await rodar(l, mais(m));
  assert.equal(metas.length, 1, 'o resto do dia');
  await rodar(l, new Date('2026-12-26T02:59:00Z')); assert.equal(metas.length, 1, '23:59');
  await rodar(l, new Date('2026-12-26T03:05:00Z')); assert.equal(metas.length, 1, '00:05: ainda não é a hora');
  await rodar(l, mais(24 * 60)); assert.equal(metas.length, 2, 'dia seguinte');
  assert.equal((await daLoja(l)).length, 2);

  // Um servidor leu a lista antes do outro terminar: a leitura velha não envia de novo.
  const velho = await ler(e.id);
  await prisma.painelEnvio.update({ where: { id: e.id }, data: { ultimoErro: null } });
  assert.equal((await enviarPainel(e.id, l.id, mais(48 * 60), undefined, velho)).ok, false);
  assert.equal(metas.length, 2);

  // Clique duplo em "Enviar agora", junto e em seguida.
  await pausar(); const c = await agendar(l); const clicar = () => app.inject({ method: 'POST', url: `/painel-dono/envios/${c.id}/enviar-agora`, headers: l.H });
  const r = (await Promise.all([clicar(), clicar(), clicar()])).map((x) => x.json());
  assert.equal(r.filter((x) => x.ok).length, 1);
  const depois = (await clicar()).json();
  assert.equal(depois.ok, false); assert.match(depois.erro, /acabou de ser enviado/);
  assert.equal(metas.length, 3);
  assert.equal((await ler(c.id)).ultimoErro, null, 'o clique repetido não marca erro no envio que deu certo');

  // 23:58: a rodada das 23:5x ainda é hoje.
  await pausar(); const t = await agendar(l, { hora: '23:58' });
  await rodar(l, new Date('2026-12-26T02:45:00Z')); assert.equal(metas.length, 3);
  await rodar(l, new Date('2026-12-26T02:52:00Z')); await rodar(l, new Date('2026-12-26T02:57:00Z')); await rodar(l, new Date('2026-12-26T03:02:00Z'));
  assert.equal(metas.length, 4);
  assert.match((await daLoja(l)).at(-1)!.conteudo!, /de hoje \(25\/12\) até 23:52/);
  assert.ok((await ler(t.id)).ultimoEnvioEm);
});

test('Meta fora do ar: tenta de hora em hora, para e avisa uma vez por e-mail', opcoes, async () => {
  const l = await novaLoja('Fora do ar'); const e = await agendar(l);
  meta = recusa(131016, 'Service unavailable', 503);
  for (let m = 0; m <= 15 * 60; m += 5) await rodar(l, mais(m));
  assert.equal(metas.length, 3, '08:05, 09:05 e 10:05');
  assert.equal(emails.length, 1);
  assert.deepEqual([].concat(emails[0].to), [l.email]);
  assert.match(emails[0].text, /131016[\s\S]*Resumo do dia da loja Fora do ar/, 'o e-mail leva o motivo e o resumo');
  assert.match((await ler(e.id)).ultimoErro!, /131016/);

  // Rede caiu e voltou: a segunda tentativa entrega, sem e-mail.
  await pausar(); await agendar(l); metas.length = 0; emails.length = 0;
  meta = caiu('ECONNREFUSED'); await rodar(l, AGORA); await rodar(l, mais(5));
  assert.equal(metas.length, 1);
  meta = aceita; await rodar(l, mais(60)); await rodar(l, mais(120));
  assert.deepEqual([metas.length, emails.length], [2, 0]);
});

test('sem resposta da Meta: não repete, porque pode ter chegado, e avisa', opcoes, async () => {
  for (const falha of [demorou, caiu('ECONNRESET')]) {
    const l = await novaLoja('Sem resposta'); await pausar(); const e = await agendar(l); metas.length = 0; emails.length = 0;
    meta = falha; await rodar(l, AGORA); meta = aceita;
    for (let m = 5; m <= 15 * 60; m += 30) await rodar(l, mais(m));
    assert.deepEqual([metas.length, emails.length], [1, 1]);
    assert.match((await ler(e.id)).ultimoErro!, /pode ter chegado/);
    await rodar(l, mais(24 * 60)); assert.equal(metas.length, 2, 'no dia seguinte volta ao normal');
    assert.equal((await ler(e.id)).ultimoErro, null);
  }
  // O servidor caiu no meio do envio: a reserva ficou e ninguém sabe se saiu.
  const l = await novaLoja('Queda'); await pausar(); await agendar(l, { reservadoEm: mais(-7) }); metas.length = 0; emails.length = 0;
  for (let m = 0; m <= 180; m += 5) await rodar(l, mais(m));
  assert.deepEqual([metas.length, emails.length], [0, 1]);
});

test('número errado: a Meta aceita, depois recusa; a tela mostra e o dono recebe o e-mail', opcoes, async () => {
  const l = await novaLoja('Numero errado'); const e = await agendar(l);
  const lista = async () => (await app.inject({ method: 'GET', url: '/painel-dono/envios', headers: l.H })).json()[0];
  await rodar(l, AGORA);
  const ultima = async () => (await daLoja(l)).at(-1)!.waMessageId!;
  assert.equal((await lista()).entrega.status, 'ENVIADA', 'aceita ainda não é entregue');
  assert.ok(!('reservadoEm' in await lista()) && !('ultimaMensagemId' in await lista()), 'campos internos não saem');
  await status(l, await ultima(), 'delivered'); assert.equal((await lista()).entrega.status, 'ENTREGUE');
  await status(l, await ultima(), 'read'); assert.equal((await lista()).entrega.status, 'LIDA');
  await rodar(l, mais(65)); assert.equal(metas.length, 1, 'entregue não repete');

  const amanha = mais(24 * 60); await rodar(l, amanha); assert.equal(metas.length, 2);
  await status(l, await ultima(), 'failed', [{ code: 131026, title: 'Message undeliverable' }]);
  const d = await lista(); assert.deepEqual([d.entrega.status, /131026/.test(d.entrega.erro)], ['FALHOU', true]);
  for (let m = 5; m <= 15 * 60; m += 5) {
    await rodar(l, mais(m, amanha));
    await status(l, await ultima(), 'failed', [{ code: 131026, title: 'Message undeliverable' }]);
  }
  assert.equal(metas.length, 4, 'três tentativas no dia');
  assert.equal(emails.length, 1);
  const fim = await ler(e.id); assert.equal(fim.ultimoEnvioEm, null); assert.match(fim.ultimoErro!, /131026/);

  // Telefone impossível: recusado aqui, sem chamar a Meta. Descadastrado (SAIR): também.
  metas.length = 0; await pausar(); const x = await agendar(l, { destino: '1234567890123456789' });
  assert.equal((await enviarPainel(x.id, l.id, AGORA)).ok, false);
  await prisma.whatsappDescadastro.create({ data: { empresaId: l.id, telefone: '5543999990000', origem: 'MANUAL' } });
  const y = await agendar(l); const r = await enviarPainel(y.id, l.id, AGORA);
  assert.match(r.erro!, /SAIR/); assert.equal(metas.length, 0);
});

test('desligado, e-mail, semanal e outra empresa: tudo como antes', opcoes, async () => {
  const l = await novaLoja('Desligado', { ligado: false }); const e = await agendar(l);
  await rodar(l, AGORA);
  assert.equal(metas[0].corpo.type, 'text'); assert.match(metas[0].corpo.text.body, /^NEXUS OS · Desligado .* · ontem\nVendas: R\$ 0,00 em 0 venda\(s\)/);
  const listar = async (x: Loja) => (await app.inject({ method: 'GET', url: '/painel-dono/envios', headers: x.H })).json();
  assert.deepEqual(Object.keys((await listar(l))[0]).sort(), ['ativo', 'canal', 'createdAt', 'criadoPorId', 'destino', 'diaSemana', 'empresaId', 'filialId', 'frequencia', 'hora', 'id', 'ultimoEnvioEm', 'ultimoErro', 'updatedAt'], 'a resposta é a de antes');
  // Desligado: sem resposta da Meta continua tentando de hora em hora, sem e-mail.
  await pausar(); const d = await agendar(l); metas.length = 0; meta = demorou;
  for (let m = 0; m <= 300; m += 5) await rodar(l, mais(m));
  assert.deepEqual([metas.length, emails.length], [4, 0]); assert.ok((await ler(d.id)).ultimoErro);

  // Ligado: semanal por WhatsApp e diário por e-mail continuam com o texto completo.
  await gravarParametros(l.id, '', { [CHAVE_RESUMO_CURTO]: true }, { usuarioId: l.dono }); limparCacheParametros(l.id);
  const textos: string[] = []; const canais = { email: async (_p: string, _a: string, t: string) => { textos.push(t); }, whatsapp: async (_p: string, t: string) => { textos.push(t); } };
  await enviarPainel((await agendar(l, { frequencia: 'SEMANAL', diaSemana: 5 })).id, l.id, AGORA, canais);
  await enviarPainel((await agendar(l, { canal: 'EMAIL', destino: 'a@b.com' })).id, l.id, AGORA, canais);
  assert.equal(textos.length, 2); assert.ok(textos.every((t) => t.startsWith('NEXUS OS · ')));

  const X = await novaLoja('Intrusa');
  assert.equal((await app.inject({ method: 'POST', url: `/painel-dono/envios/${e.id}/enviar-agora`, headers: X.H })).statusCode, 404);
  assert.deepEqual(await listar(X), []);
});
