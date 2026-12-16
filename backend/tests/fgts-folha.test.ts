/**
 * TESTE (banco) — FGTS na folha, no 13º e na rescisão, de ponta a ponta pelas rotas:
 *  - folha: FGTS por funcionário (CLT 8%, aprendiz 2%, estágio sem FGTS), VA fora da base,
 *    lançamento manual entra UMA vez (antes entrava em dobro), total da guia e vencimento dia 20;
 *  - 13º pago no mês entra no FGTS da competência;
 *  - rescisão: FGTS do mês + multa 40% (estimada pelo histórico) e depois com o extrato;
 *  - recibo, folha completa e termo em PDF respondem 200.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { calcularInss } from '../src/lib/folha.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);
const cents = (v: number) => Math.round(Number(v) * 100);

test('FGTS: folha, 13º e rescisão', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test', timeout: 300_000 }, async () => {
  const { app } = await import('../src/server.js');
  await app.ready();
  const empresa = await prisma.empresa.create({ data: { nome: `FGTS ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const M = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: M.id, nome: 'RH', email: `rh-fgts-${SUF}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` };
  const req = async (method: any, url: string, payload?: any) => {
    const r = await app.inject({ method, url, headers: H, payload });
    let b: any = null; try { b = r.json(); } catch { b = r.body; }
    return { s: r.statusCode, b, h: r.headers };
  };

  const adm = new Date(Date.UTC(2025, 2, 1));
  const ana = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Ana CLT', salario: 3000, tipoContrato: 'CLT', dataAdmissao: adm, valeAlimentacao: true, valorValeAlimentacao: 500 } });
  const beto = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Beto Aprendiz', salario: 1518, tipoContrato: 'Aprendiz', dataAdmissao: adm } });
  const caio = await prisma.funcionario.create({ data: { empresaId: empresa.id, nome: 'Caio Estagio', salario: 1200, tipoContrato: 'Estagio', dataAdmissao: adm } });

  // --- Folha de novembro/2026 ---
  const folha = (await req('POST', '/rh/folhas', { competencia: '2026-11' })).b;
  assert.equal((await req('POST', `/rh/folhas/${folha.id}/processar`)).s, 200);
  // Lançamento manual: comissão de 500 para a Ana.
  assert.equal((await req('POST', `/rh/folhas/${folha.id}/lancamentos`, { funcionarioId: ana.id, codigo: 'COMISSAO', descricao: 'Comissão de vendas', tipo: 'PROVENTO', valor: 500 })).s, 200);
  // Reprocessar não pode dobrar a comissão.
  assert.equal((await req('POST', `/rh/folhas/${folha.id}/processar`)).s, 200);

  // 13º: gerar 2026 e pagar a 1ª parcela da Ana em novembro.
  assert.equal((await req('POST', '/rh/decimo-terceiro/gerar', { ano: 2026 })).s, 200);
  const decimos = (await req('GET', '/rh/decimo-terceiro?ano=2026')).b;
  const d13 = decimos.find((d: any) => d.funcionarioId === ana.id);
  assert.equal(cents(d13.fgts.total), cents(240), 'FGTS do 13º cheio = 8% de 3000');
  assert.equal((await req('PUT', `/rh/decimo-terceiro/${d13.id}/pagamento`, { parcela: 'PRIMEIRA', dataPagamento: '2026-11-28' })).s, 200);

  const det = (await req('GET', `/rh/folhas/${folha.id}`)).b;
  const linha = (id: string) => det.linhas.find((l: any) => l.funcionario?.id === id);
  // Ana: 3000 + 500 comissão (VA de 500 fora da base). Comissão aparece uma vez só.
  assert.equal(linha(ana.id).lancamentos.filter((l: any) => l.tipo === 'PROVENTO' && cents(l.valor) === cents(500)).length, 2, 'comissão + VA, sem linha de soma');
  assert.equal(cents(linha(ana.id).totalProventos), cents(3000 + 500 + 500));
  assert.equal(cents(linha(ana.id).fgts.base), cents(3500));
  assert.equal(cents(linha(ana.id).fgts.valor), cents(280));
  assert.equal(cents(linha(ana.id).fgts.decimo), cents(120), '8% da 1ª parcela (1500)');
  assert.ok(linha(ana.id).fgts.foraDaBase.some((i: any) => i.codigo === 'VALE_ALIMENTACAO'));
  assert.equal(cents(linha(beto.id).fgts.valor), cents(30.36), 'aprendiz 2%');
  assert.equal(linha(caio.id).fgts.valor, 0, 'estágio sem FGTS');
  assert.ok(!linha(caio.id).lancamentos.some((l: any) => l.codigo === 'INSS' || l.codigo === 'VALE_TRANSPORTE'), 'estágio sem INSS e sem VT');
  assert.ok(!decimos.some((d: any) => d.funcionarioId === caio.id), 'estágio sem 13º');
  // INSS da Ana sobre 3500 (salário + comissão), sem o VA de 500.
  const inssAna = linha(ana.id).lancamentos.find((l: any) => l.codigo === 'INSS');
  assert.equal(cents(inssAna.valor), cents(calcularInss(3500)));
  assert.equal(cents(det.fgts.mensal), cents(280 + 30.36));
  assert.equal(cents(det.fgts.decimo), cents(120));
  assert.equal(cents(det.fgts.total), cents(430.36));
  assert.equal(String(det.fgts.vencimento).slice(0, 10), '2026-12-20');
  // O líquido não muda por causa do FGTS.
  assert.equal(cents(linha(ana.id).liquido), cents(linha(ana.id).totalProventos - linha(ana.id).totalDescontos));

  const recibo = await app.inject({ method: 'GET', url: `/rh/folhas/${folha.id}/recibo/${ana.id}`, headers: H });
  assert.equal(recibo.statusCode, 200);
  assert.equal(recibo.headers['content-type'], 'application/pdf');
  assert.equal((await app.inject({ method: 'GET', url: `/rh/folhas/${folha.id}/completa`, headers: H })).statusCode, 200);

  // --- Rescisão da Ana em 15/12/2026, sem justa causa, aviso indenizado ---
  const prev = await req('POST', '/rh/desligamentos/preview', { funcionarioId: ana.id, data: '2026-12-15', tipo: 'sem-justa-causa', aviso: 'indenizado', saldoDias: 15 });
  assert.equal(prev.s, 200);
  const v = prev.b.verbas; const f = prev.b.fgts;
  assert.equal(cents(f.baseMes), cents(v.saldoSalario + v.avisoPrevio + v.decimoTerceiro), 'férias indenizadas fora');
  assert.equal(f.origemSaldo, 'ESTIMADO');
  assert.equal(f.mesesNexus, 1, 'novembro veio da folha do NEXUS');
  assert.ok(f.depositosContrato > 0);
  assert.equal(cents(f.multa), cents((f.depositosContrato + f.fgtsMes) * 0.4));
  assert.equal(prev.b.apuracao.multaFgtsDevida, true);

  const criado = await req('POST', '/rh/desligamentos', { funcionarioId: ana.id, data: '2026-12-15', tipo: 'sem-justa-causa', motivo: 'Reestruturação', aviso: 'indenizado', saldoDias: 15 });
  assert.equal(criado.s, 200);
  assert.equal(criado.b.fgtsApurado, false);
  assert.equal(cents(criado.b.multaFgts), cents(f.multa));
  // RH informa o extrato: multa recalculada e marcada como apurada.
  const comExtrato = await req('PUT', `/rh/desligamentos/${criado.b.id}`, { saldoFgtsExtrato: 5000 });
  assert.equal(comExtrato.s, 200);
  assert.equal(comExtrato.b.fgtsApurado, true);
  assert.equal(cents(comExtrato.b.saldoFgts), cents(5000));
  assert.equal(cents(comExtrato.b.multaFgts), cents((5000 + f.fgtsMes) * 0.4));
  const lista = (await req('GET', '/rh/desligamentos')).b;
  const naLista = lista.find((d: any) => d.id === criado.b.id);
  assert.equal(naLista.fgts.origemSaldo, 'EXTRATO');
  assert.equal(cents(naLista.fgts.fgtsMes), cents(f.fgtsMes));
  const termo = await app.inject({ method: 'POST', url: `/rh/desligamentos/${criado.b.id}/documento`, headers: H });
  assert.equal(termo.statusCode, 200);

  // Pedido de demissão do aprendiz: FGTS do mês a 2%, sem multa.
  const ped = (await req('POST', '/rh/desligamentos/preview', { funcionarioId: beto.id, data: '2026-12-10', tipo: 'pedido', aviso: 'trabalhado', saldoDias: 10 })).b;
  assert.equal(ped.fgts.aliquota, 0.02);
  assert.equal(ped.fgts.multa, 0);
  assert.equal(ped.apuracao.multaFgtsDevida, false);

  await app.close();
});
