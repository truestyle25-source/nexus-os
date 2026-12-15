/**
 * 15/12/2026 — ideias do OpenJarvis na IA NEXUS:
 *  1. Resumo do dono com a equipe do dia (trabalha, folga, férias), no texto do e-mail/WhatsApp.
 *  2. Vigia de hora em hora com memória: venda abaixo do normal para o horário, produto que parou
 *     de vender, caixa com diferença; repetição contada em 30 dias e severidade que sobe.
 *  3. Habilidade de Equipe/RH da NEXUS AI (agente rh, ferramentas, roteamento por voz).
 *  4. Custo das chamadas de IA fora do motor entra no livro de consumo da empresa.
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { comTenant } from '../src/lib/tenant-context.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { diaLocal, equipeDoDia, linhasDaEquipe } from '../src/modules/rh/equipe-do-dia.service.js';
import { textoDoPainel } from '../src/modules/gestao/painel-dono.service.js';
import { caixasComDiferenca, comMemoria, descreverVigia, produtosQuePararam, vendaAbaixoDoHorario, vigiar } from '../src/modules/nexus-ai/eventos/vigia.js';
import { registrarEventos } from '../src/modules/nexus-ai/eventos/regras.js';
import { descrever } from '../src/modules/nexus-ai/eventos/worker.js';
import { carregarCatalogo } from '../src/modules/nexus-ai/catalogo.js';
import { agente } from '../src/modules/nexus-ai/agentes/registro.js';
import { ferramenta } from '../src/modules/nexus-ai/ferramentas/registro.js';
import { areaUnica } from '../src/modules/nexus-ai/roteamento-voz.js';
import { contexto } from '../src/modules/nexus-ai/motor.js';
import { registrarConsumoDaResposta, custoCentavos } from '../src/modules/nexus-ai/consumo.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('ideias OpenJarvis: regras puras (texto, dia local, vigia, RH, voz)', () => {
  assert.equal(diaLocal(new Date('2026-12-15T02:30:00Z')), '2026-12-14', '23h30 de 14/12 em São Paulo');
  assert.equal(diaLocal(new Date('2026-12-15T03:00:00Z')), '2026-12-15');
  assert.deepEqual(linhasDaEquipe(null), []);
  assert.deepEqual(linhasDaEquipe({ dia: '2026-12-15', temEscala: false, trabalham: [], folga: [], ferias: [] }), [], 'sem escala o resumo não fala da equipe');
  const l = linhasDaEquipe({ dia: '2026-12-15', temEscala: true, trabalham: [{ nome: 'Ana', entrada: '08:00', saida: '17:00' }], folga: ['Bia'], ferias: ['Caio'] });
  assert.deepEqual(l, ['Equipe hoje: 1 trabalhando · 1 de folga · 1 de férias', '  De folga: Bia', '  De férias: Caio']);
  const muitos = linhasDaEquipe({ dia: 'x', temEscala: true, trabalham: [], folga: Array.from({ length: 10 }, (_, i) => `P${i}`), ferias: [] });
  assert.match(muitos[1], /P7 e mais 2$/);

  const v = descreverVigia({ tipo: 'VENDA_ABAIXO_DO_HORARIO', ateHora: '14h', atual: 300, esperado: 1000, percentual: 30, semanasComparadas: 4, vezes30d: 1 });
  assert.equal(v.tipoAlerta, 'QUEDA_VENDAS'); assert.equal(v.titulo, 'Vendas de hoje 70% abaixo do normal até as 14h');
  assert.ok(!v.descricao.includes('vez'), 'primeira vez: sem memória no texto');
  const p = descreverVigia({ tipo: 'PRODUTO_PAROU_DE_VENDER', produto: 'Leite', produtoId: 'p1', diasComVendaAntes: 20, diasBase: 28, diasSemVenda: 3, esperado: 6.4, vezes30d: 3 });
  assert.equal(p.entidadeId, 'p1'); assert.match(p.descricao, /É a 3ª vez nos últimos 30 dias/);
  const c = descreverVigia({ tipo: 'CAIXA_COM_DIFERENCA', caixaId: 'c1', operador: 'Rui', filial: 'Centro', diferenca: -52.5, vezes30d: 2 });
  assert.match(c.titulo, /falta de R\$ 52,50 — Rui/); assert.match(c.descricao, /2ª diferença deste operador/);
  assert.equal(descrever('VIGIA', { tipo: 'CAIXA_COM_DIFERENCA', caixaId: 'c1', operador: 'Rui', filial: 'Centro', diferenca: 30 }).titulo, 'Caixa com sobra de R$ 30,00 — Rui', 'worker usa o texto do vigia');

  assert.equal(areaUnica('Quem está de folga hoje?'), 'rh');
  assert.equal(areaUnica('Quais funcionários estão de férias?'), 'rh');
  assert.equal(areaUnica('Quanto vendi hoje?'), 'comercial', 'as outras áreas continuam iguais');

  carregarCatalogo();
  const rh = agente('rh');
  assert.ok(rh, 'agente de RH registrado');
  assert.deepEqual(rh!.permissaoMinima, { modulo: 'rh', acao: 'visualizar' });
  assert.ok(rh!.ferramentas.includes('equipe_do_dia') && rh!.ferramentas.includes('ferias_do_periodo'));
  assert.ok(!rh!.ferramentas.some((f) => f.startsWith('propor_')), 'RH é somente leitura');
  assert.deepEqual(ferramenta('equipe_do_dia')!.permissao, { modulo: 'rh', acao: 'visualizar' });
  assert.ok(ferramenta('consultar_especialista')!.validar.safeParse({ agente: 'rh', pergunta: 'Quem trabalha hoje?' }).success, 'o BRAIN consulta o RH');
  assert.ok(!ferramenta('equipe_do_dia')!.validar.safeParse({ dia: '15/12/2026' }).success, 'dia só em AAAA-MM-DD');
});

test('ideias OpenJarvis com banco: equipe do dia, vigia com memória, custo', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `OJ ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresaId = empresa.id;
  try {
    const lojaA = await prisma.filial.create({ data: { empresaId, nome: 'Loja A' } });
    const lojaB = await prisma.filial.create({ data: { empresaId, nome: 'Loja B' } });
    const op = await prisma.usuario.create({ data: { empresaId, nome: 'Rui', email: `oj-${suf}@teste.local`, senhaHash: 'x' } });

    // ---------- 1. Equipe do dia ----------
    const f = (nome: string, filialId: string, extra: object = {}) => prisma.funcionario.create({ data: { empresaId, filialId, nome, status: 'ATIVO', ...extra } as any });
    const [ana, bia, caio, davi, eva] = await Promise.all([f('Ana', lojaA.id), f('Bia', lojaA.id), f('Caio', lojaA.id), f('Davi', lojaB.id), f('Eva', lojaA.id, { dataDesligamento: new Date('2026-12-01T00:00:00Z') })]);
    const dia = '2026-12-15';
    const ed = (funcionarioId: string, d: object) => prisma.escalaDia.create({ data: { empresaId, funcionarioId, data: dia, ...d } });
    await ed(ana.id, { entrada: '08:00', saida: '17:00' });
    await ed(davi.id, { entrada: '07:00', saida: '15:00' });
    await ed(bia.id, { folga: true });
    await ed(caio.id, { folga: true, origem: 'FERIAS' });
    await ed(eva.id, { entrada: '08:00', saida: '17:00' });
    const eq = await equipeDoDia(empresaId, dia);
    assert.deepEqual(eq.trabalham.map((t) => t.nome), ['Davi', 'Ana'], 'por horário de entrada; desligada não aparece');
    assert.deepEqual([eq.folga, eq.ferias], [['Bia'], ['Caio']], 'férias separadas da folga');
    const soA = await equipeDoDia(empresaId, dia, lojaA.id);
    assert.deepEqual(soA.trabalham.map((t) => t.nome), ['Ana'], 'filtro por filial');
    assert.equal((await equipeDoDia(empresaId, '2026-12-16')).temEscala, false);
    const texto = textoDoPainel('Loja', 'ontem', { vendas: { total: 0, quantidade: 0, ticketMedio: 0, anterior: 0, variacaoPct: null, margemBruta: 0, margemPct: null }, porFilial: [], topProdutos: [], financeiro: { receber7dias: 0, pagar7dias: 0, receberVencido: 0, pagarVencido: 0 }, estoque: { valorCusto: 0, semEstoque: 0, abaixoDoMinimo: 0 }, equipeHoje: eq, alertas: [] } as any);
    assert.match(texto, /Equipe hoje: 2 trabalhando · 1 de folga · 1 de férias\n  De folga: Bia\n  De férias: Caio/);
    carregarCatalogo();
    const r = await ferramenta('equipe_do_dia')!.executar(contexto(empresaId, null, { sistema: true }), { dia });
    assert.deepEqual(r.totais, { trabalham: 2, folga: 1, ferias: 1 });

    // ---------- 2. Vigia ----------
    // Terça 15/12/2026 às 14h (17:00Z). Nas 4 terças anteriores a loja vendia R$ 1.000 até as 14h.
    const agora = new Date('2026-12-15T17:00:00Z');
    const prodLeite = await prisma.produto.create({ data: { empresaId, nome: `Leite ${suf}`, sku: `OJL${suf}`, custo: 4, precoVenda: 6, unidade: 'UN', status: 'ATIVO' } });
    const prodPao = await prisma.produto.create({ data: { empresaId, nome: `Pão ${suf}`, sku: `OJP${suf}`, custo: 1, precoVenda: 2, unidade: 'UN', status: 'ATIVO' } });
    await prisma.estoque.create({ data: { empresaId, filialId: lojaA.id, produtoId: prodLeite.id, quantidade: 40 } as any });
    await prisma.estoque.create({ data: { empresaId, filialId: lojaA.id, produtoId: prodPao.id, quantidade: 40 } as any });
    const vendas: Array<{ quando: Date; total: number; produtoId: string }> = [];
    for (let s = 1; s <= 4; s++) vendas.push({ quando: new Date(agora.getTime() - s * 7 * 86_400_000 - 3_600_000), total: 1000, produtoId: prodPao.id });
    for (let d = 4; d <= 30; d++) vendas.push({ quando: new Date(agora.getTime() - d * 86_400_000), total: 12, produtoId: prodLeite.id }); // 2 un/dia até 4 dias atrás
    for (let i = 0; i < 12; i++) vendas.push({ quando: new Date(agora.getTime() - (i % 3) * 86_400_000 - (i + 1) * 600_000), total: i === 0 ? 300 : 2, produtoId: prodPao.id }); // loja aberta
    for (const v of vendas) {
      const venda = await prisma.venda.create({ data: { empresaId, filialId: lojaA.id, total: v.total, subtotal: v.total, status: 'FINALIZADA', createdAt: v.quando } as any });
      await prisma.vendaItem.create({ data: { vendaId: venda.id, produtoId: v.produtoId, quantidade: v.produtoId === prodLeite.id ? 2 : 1, preco: v.total, total: v.total, custoUnitario: 1 } as any });
    }
    const hoje = await prisma.venda.aggregate({ where: { empresaId, status: 'FINALIZADA', createdAt: { gte: new Date('2026-12-15T03:00:00Z'), lt: agora } }, _sum: { total: true } });
    const vh = await comTenant(empresaId, () => vendaAbaixoDoHorario(empresaId, agora));
    assert.equal(vh.length, 1, JSON.stringify({ vh, hoje: hoje._sum.total }));
    assert.equal(vh[0].dados.esperado, 1000);
    assert.ok(Number(vh[0].dados.atual) < 600);
    assert.deepEqual(await vendaAbaixoDoHorario(empresaId, new Date('2026-12-15T12:00:00Z')), [], 'antes das 11h não avalia');

    const pp = await comTenant(empresaId, () => produtosQuePararam(empresaId, agora));
    assert.deepEqual(pp.map((x) => x.dados.produtoId), [prodLeite.id], 'leite parou; pão continua vendendo');
    await prisma.estoque.updateMany({ where: { produtoId: prodLeite.id }, data: { quantidade: 0 } });
    assert.deepEqual(await produtosQuePararam(empresaId, agora), [], 'sem estoque é ruptura, não produto parado');
    await prisma.estoque.updateMany({ where: { produtoId: prodLeite.id }, data: { quantidade: 40 } });

    const cx = (diferenca: number) => prisma.caixa.create({ data: { empresaId, filialId: lojaA.id, usuarioId: op.id, status: 'FECHADO', fechadoEm: new Date(agora.getTime() - 3_600_000), diferenca } as any });
    await cx(-5); await cx(-45);
    const cs = await caixasComDiferenca(empresaId, agora);
    assert.equal(cs.length, 1, 'R$ 5 fica abaixo do limite');
    assert.equal(cs[0].dados.diferenca, -45);

    // Memória: o caixa do mesmo operador já foi avisado 2 vezes no mês → 3ª vez, severidade sobe.
    await registrarEventos([1, 2].map((i) => ({ empresaId, tipo: 'VIGIA', chave: `vigia:caixa:antigo${i}-${suf}`, severidade: 'MEDIA', dados: { tipo: 'CAIXA_COM_DIFERENCA', assunto: `caixa-operador:${op.id}` } })));
    const [m] = await comMemoria(empresaId, cs, agora);
    assert.equal(m.dados.vezes30d, 3); assert.equal(m.severidade, 'ALTA');

    const rodada = await comTenant(empresaId, () => vigiar(empresaId, agora));
    assert.deepEqual(rodada.falhas, []);
    assert.deepEqual(rodada.eventos.map((e) => e.dados.tipo).sort(), ['CAIXA_COM_DIFERENCA', 'PRODUTO_PAROU_DE_VENDER', 'VENDA_ABAIXO_DO_HORARIO']);
    assert.equal(await registrarEventos(rodada.eventos), 3);
    const denovo = await comTenant(empresaId, () => vigiar(empresaId, new Date(agora.getTime() + 3_600_000)));
    assert.equal(await registrarEventos(denovo.eventos), 0, 'uma hora depois: o mesmo fato não vira outro aviso');
    const repetido = denovo.eventos.find((e) => e.dados.tipo === 'CAIXA_COM_DIFERENCA')!;
    assert.equal(repetido.dados.vezes30d, 3, 'o próprio fato já registrado não conta duas vezes');

    // ---------- 4. Custo das chamadas fora do motor ----------
    const dia0 = new Date().toISOString().slice(0, 10);
    const resp = { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300 } };
    await comTenant(empresaId, () => registrarConsumoDaResposta(resp));
    await registrarConsumoDaResposta({}, empresaId); // sem usageMetadata: nada
    await registrarConsumoDaResposta(resp); // sem empresa no contexto: nada
    const c = await prisma.aIConsumo.findUniqueOrThrow({ where: { empresaId_dia: { empresaId, dia: dia0 } } });
    assert.deepEqual([c.tokensEntrada, c.tokensSaida, c.execucoes, c.custoCentavos], [1000, 500, 0, custoCentavos(1000, 500)]);
  } finally {
    const ids = (await prisma.venda.findMany({ where: { empresaId }, select: { id: true } })).map((v) => v.id);
    for (const del of [
      () => prisma.aIInsight.deleteMany({ where: { empresaId } }), () => prisma.alerta.deleteMany({ where: { empresaId } }),
      () => prisma.aIEvento.deleteMany({ where: { empresaId } }), () => prisma.aIConsumo.deleteMany({ where: { empresaId } }),
      () => prisma.caixa.deleteMany({ where: { empresaId } }), () => prisma.escalaDia.deleteMany({ where: { empresaId } }),
      () => prisma.funcionario.deleteMany({ where: { empresaId } }),
      () => prisma.vendaItem.deleteMany({ where: { vendaId: { in: ids } } }), () => prisma.venda.deleteMany({ where: { empresaId } }),
      () => prisma.estoque.deleteMany({ where: { empresaId } }), () => prisma.produto.deleteMany({ where: { empresaId } }),
      () => prisma.usuario.deleteMany({ where: { empresaId } }), () => prisma.filial.deleteMany({ where: { empresaId } }),
      () => prisma.empresa.deleteMany({ where: { id: empresaId } }),
    ]) await del().catch(() => undefined);
  }
});
