/**
 * FGTS: alíquota por contrato, base de incidência, 13º, rescisão e multa.
 * Valores conferidos à mão (Lei 8.036/90 art. 15 e 18; CLT art. 457 §2º e 484-A;
 * Súmula 305 e OJ 195 do TST).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  enquadrarFgts, apurarFgtsDaFolha, efeitoNaBaseFgts, fgtsSobreValor,
  percentualMultaFgts, apurarFgtsRescisao, estimarDepositosFgts,
} from "../src/lib/fgts.js";
import { apurarFolha } from "../src/lib/folha.js";
import { devePagarMulta } from "../src/modules/rh/verbas.js";

const cents = (v: number) => Math.round(v * 100);
const L = (codigo: string, tipo: "PROVENTO" | "DESCONTO", valor: number, descricao = codigo, observacoes: string | null = null) =>
  ({ codigo, tipo, valor, descricao, observacoes });

test("aliquota: CLT 8%, aprendiz 2%, estagio e PJ sem FGTS, vazio = CLT", () => {
  assert.equal(enquadrarFgts("CLT").aliquota, 0.08);
  assert.equal(enquadrarFgts(null).aliquota, 0.08);
  assert.equal(enquadrarFgts("").aliquota, 0.08);
  assert.equal(enquadrarFgts("Aprendiz").aliquota, 0.02);
  assert.equal(enquadrarFgts("Jovem aprendiz").aliquota, 0.02);
  assert.equal(enquadrarFgts("Estagio").aliquota, 0);
  assert.equal(enquadrarFgts("Estágio").aliquota, 0);
  assert.equal(enquadrarFgts("PJ").aliquota, 0);
});

test("base: salario, hora extra, comissao e aviso incidem; VA, VR, premio e reembolso nao", () => {
  const r = apurarFgtsDaFolha([
    L("001", "PROVENTO", 3000),
    L("HORA_EXTRA", "PROVENTO", 200),
    L("COMISSAO", "PROVENTO", 500, "Comissão de vendas"),
    L("VALE_ALIMENTACAO", "PROVENTO", 600),
    L("VALE_REFEICAO", "PROVENTO", 400),
    L("PREMIO", "PROVENTO", 300, "Prêmio por meta"),
    L("REEMB", "PROVENTO", 80, "Reembolso de combustível"),
    L("AVISO", "PROVENTO", 1000, "Aviso prévio indenizado"),
    L("INSS", "DESCONTO", 350),
    L("IRRF", "DESCONTO", 120),
    L("VALE_TRANSPORTE", "DESCONTO", 180),
  ], "CLT");
  assert.equal(cents(r.base), cents(3000 + 200 + 500 + 1000));
  assert.equal(cents(r.valor), cents(4700 * 0.08));
});

test("faltas e atrasos reduzem a base; adiantamento nao", () => {
  const r = apurarFgtsDaFolha([
    L("001", "PROVENTO", 2200),
    L("FALTA", "DESCONTO", 100),
    L("ATRASO", "DESCONTO", 20),
    L("ADIANTAMENTO", "DESCONTO", 800),
  ], "CLT");
  assert.equal(cents(r.base), cents(2080));
  assert.equal(cents(r.valor), cents(166.4));
});

test("aprendiz recolhe 2%; estagiario nao recolhe", () => {
  assert.equal(cents(apurarFgtsDaFolha([L("001", "PROVENTO", 1518)], "Aprendiz").valor), cents(30.36));
  const est = apurarFgtsDaFolha([L("001", "PROVENTO", 1200)], "Estagio");
  assert.equal(est.base, 0);
  assert.equal(est.valor, 0);
});

test("linha antiga de 'soma dos manuais' fica fora da base (nao conta em dobro)", () => {
  const soma = L("OUTRO_PROVENTO", "PROVENTO", 500, "Outros proventos lançados", "Somatória dos lançamentos manuais de provento.");
  assert.equal(efeitoNaBaseFgts(soma), "fora");
  const r = apurarFgtsDaFolha([L("001", "PROVENTO", 3000), L("COMISSAO", "PROVENTO", 500), soma], "CLT");
  assert.equal(cents(r.base), cents(3500));
});

test("motor da folha: FGTS do mes fica fora do liquido e ignora VA", () => {
  const r = apurarFolha({
    funcionario: { id: "f", nome: "A", matricula: null, salario: 2500, dataAdmissao: null, dataDesligamento: null, tipoContrato: "CLT", valeAlimentacao: true, valorValeAlimentacao: 500 },
    ponto: { minutosExtra: 0, minutosBanco: 0, diasFalta: 0, minutosAtraso: 0, diasUteis: 22, temDados: false },
  });
  assert.equal(cents(r.fgts.base), cents(2500));
  assert.equal(cents(r.fgts.valor), cents(200));
  assert.equal(cents(r.liquido), cents(r.totalProventos - r.totalDescontos));
});

test("13o: 8% sobre cada parcela", () => {
  assert.equal(cents(fgtsSobreValor(1500, 0.08)), cents(120));
  assert.equal(cents(fgtsSobreValor(1500, 0.02)), cents(30));
});

test("multa: 40% sem justa causa, 20% acordo, zero em pedido e justa causa", () => {
  assert.equal(percentualMultaFgts("sem-justa-causa"), 0.4);
  assert.equal(percentualMultaFgts("acordo"), 0.2);
  assert.equal(percentualMultaFgts("pedido"), 0);
  assert.equal(percentualMultaFgts("justa-causa"), 0);
  // Pedido de demissao nunca gera multa, nem com menos de 1 ano de contrato.
  assert.equal(devePagarMulta("pedido", new Date("2026-06-01"), new Date("2026-09-01")), false);
  assert.equal(devePagarMulta("sem-justa-causa"), true);
});

test("rescisao: FGTS sobre saldo + aviso + 13o (ferias indenizadas fora) e multa sobre depositos + FGTS do mes", () => {
  const r = apurarFgtsRescisao({
    tipo: "sem-justa-causa", tipoContrato: "CLT",
    saldoSalario: 1000, avisoPrevio: 3000, decimoTerceiro: 2250,
    saldoExtrato: 5000, depositosEstimados: 99999,
  });
  assert.equal(cents(r.baseMes), cents(6250));
  assert.equal(cents(r.fgtsMes), cents(500));
  assert.equal(r.origemSaldo, "EXTRATO");
  assert.equal(cents(r.depositosContrato), cents(5000));
  assert.equal(cents(r.baseMulta), cents(5500));
  assert.equal(cents(r.multa), cents(2200));
  assert.equal(cents(r.totalGuia), cents(2700));
});

test("rescisao sem extrato usa a estimativa e marca como ESTIMADO; acordo paga 20%", () => {
  const r = apurarFgtsRescisao({
    tipo: "acordo", tipoContrato: "CLT",
    saldoSalario: 0, avisoPrevio: 0, decimoTerceiro: 1000,
    saldoExtrato: null, depositosEstimados: 2920,
  });
  assert.equal(r.origemSaldo, "ESTIMADO");
  assert.equal(cents(r.multa), cents((2920 + 80) * 0.2));
});

test("rescisao: pedido de demissao recolhe o FGTS do mes, sem multa", () => {
  const r = apurarFgtsRescisao({ tipo: "pedido", tipoContrato: "CLT", saldoSalario: 1000, avisoPrevio: 0, decimoTerceiro: 0, depositosEstimados: 4000 });
  assert.equal(cents(r.fgtsMes), cents(80));
  assert.equal(r.multa, 0);
  assert.equal(cents(r.totalGuia), cents(80));
});

test("estimativa de depositos: folhas do NEXUS quando ha, salario do cadastro quando nao, mais 13o dos anos fechados", () => {
  // Admitido 01/03/2025, desligado 15/02/2026: meses mar/2025..jan/2026 = 11 meses.
  const est = estimarDepositosFgts({
    dataAdmissao: new Date(Date.UTC(2025, 2, 1)),
    dataDesligamento: new Date(Date.UTC(2026, 1, 15)),
    salario: 2000,
    tipoContrato: "CLT",
    fgtsPorCompetencia: new Map([["2026-01", 200]]), // janeiro veio da folha do NEXUS
  });
  assert.equal(est.mesesNexus, 1);
  assert.equal(est.mesesCadastro, 10);
  // 10 meses x 160 + 200 (folha) + 13o de 2025: 2000/12*10 meses*8% = 133,33
  assert.equal(cents(est.total), cents(1600 + 200 + 133.33));
});

test("estimativa: mes da admissao e proporcional", () => {
  const est = estimarDepositosFgts({
    dataAdmissao: new Date(Date.UTC(2026, 0, 16)),
    dataDesligamento: new Date(Date.UTC(2026, 1, 10)),
    salario: 3000,
    tipoContrato: "CLT",
    fgtsPorCompetencia: new Map(),
  });
  // Janeiro: 15 de 30 dias = 1500 x 8% = 120.
  assert.equal(cents(est.total), cents(120));
});
