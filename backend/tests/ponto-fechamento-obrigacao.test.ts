/**
 * C-04 (Master Stress Lab 16/12): falta só existe quando havia OBRIGAÇÃO de
 * trabalhar no dia e nenhuma batida. Antes, o fechamento marcava falta de
 * segunda a sexta para todos, inclusive em férias, suspensão, folga da escala e
 * para quem nem usa o ponto do NEXUS — e a folha descontava.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diasDeFalta, obrigacaoDoDia, feriadoNacional, type ContextoApuracao } from '../src/modules/rh/ponto-fechamento.service.js';

// 2026-09-21 (segunda) a 2026-09-27 (domingo)
const DE = '2026-09-21';
const ATE = '2026-09-27';
const F = { id: 'f1', dataAdmissao: null, dataDesligamento: null };
const base = (o: Partial<ContextoApuracao> = {}): ContextoApuracao => ({
  inicioDoControle: '2026-01-01', escala: new Map(), jornada: null, semTrabalho: [], afastado: false, ...o,
});
const SEG_SEX = ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25'];

test('funcionário normal que usa o ponto: falta nos dias úteis sem batida', () => {
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base()), SEG_SEX);
});

test('funcionário com batida no dia não tem falta (registro incompleto também não)', () => {
  const batidas = new Set(['f1|2026-09-22']); // só a entrada, sem saída
  assert.deepEqual(diasDeFalta(F, batidas, DE, ATE, base()), SEG_SEX.filter((d) => d !== '2026-09-22'));
});

test('funcionário em férias não tem falta no período', () => {
  const ctx = base({ semTrabalho: [{ de: '2026-09-22', ate: '2026-09-30', motivo: 'FERIAS' }] });
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, ctx), ['2026-09-21']);
});

test('funcionário suspenso não tem falta nos dias da suspensão', () => {
  const ctx = base({ semTrabalho: [{ de: '2026-09-23', ate: '2026-09-25', motivo: 'SUSPENSAO' }] });
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, ctx), ['2026-09-21', '2026-09-22']);
});

test('funcionário afastado não tem falta', () => {
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base({ afastado: true })), []);
});

test('folga na escala vence o padrão; trabalho no sábado pela escala vira obrigação', () => {
  const escala = new Map([['2026-09-23', true], ['2026-09-26', false]]);
  const r = diasDeFalta(F, new Set(), DE, ATE, base({ escala }));
  assert.equal(r.includes('2026-09-23'), false, 'folga da escala não é falta');
  assert.equal(r.includes('2026-09-26'), true, 'sábado escalado sem batida é falta');
  assert.equal(obrigacaoDoDia('2026-09-26', base({ escala })), 'escala');
});

test('escala variável pela jornada: só os dias da jornada contam', () => {
  // Jornada de terça a sábado (2 a 6).
  const dias = [2, 3, 4, 5, 6].map((dia) => ({ dia, entrada: '10:00', saida: '18:00', intervaloMin: 60 }));
  const ctx = base({ jornada: { tipo: 'SEMANAL', dias, entrada: null, saida: null, intervaloMin: 60 } });
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, ctx), ['2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26']);
});

test('12x36 sem escala gerada não acusa falta (não dá para saber o plantão)', () => {
  const ctx = base({ jornada: { tipo: 'DOZE_TRINTA_SEIS', dias: [], entrada: '07:00', saida: '19:00', intervaloMin: 60 } });
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, ctx), []);
});

test('quem nunca bateu ponto no NEXUS não recebe falta (não usa o controle)', () => {
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base({ inicioDoControle: null })), []);
});

test('sem falta retroativa antes de começar a usar o ponto', () => {
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base({ inicioDoControle: '2026-09-24' })), ['2026-09-24', '2026-09-25']);
});

test('feriado nacional não é falta; a escala manda se a pessoa foi escalada', () => {
  assert.equal(feriadoNacional('2026-12-25'), true);
  assert.equal(feriadoNacional('2026-11-20'), true);
  assert.equal(feriadoNacional('2026-12-24'), false);
  assert.deepEqual(diasDeFalta(F, new Set(), '2026-12-21', '2026-12-27', base()), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  const escala = new Map([['2026-12-25', false]]);
  assert.equal(obrigacaoDoDia('2026-12-25', base({ escala })), 'escala');
});

test('virada de mês e de ano: 29/12/2026 a 02/01/2027', () => {
  // 01/01 é feriado; 02/01/2027 é sábado.
  assert.deepEqual(diasDeFalta(F, new Set(), '2026-12-29', '2027-01-02', base()), ['2026-12-29', '2026-12-30', '2026-12-31']);
});

test('reprocessar o mesmo período dá o mesmo resultado (idempotente)', () => {
  const ctx = base({ semTrabalho: [{ de: '2026-09-24', ate: '2026-09-24', motivo: 'FERIAS' }] });
  const a = diasDeFalta(F, new Set(), DE, ATE, ctx);
  const b = diasDeFalta(F, new Set(), DE, ATE, ctx);
  assert.deepEqual(a, b);
});

test('admissão e desligamento continuam valendo com o contexto', () => {
  const f = { id: 'f1', dataAdmissao: new Date('2026-09-23T00:00:00Z'), dataDesligamento: new Date('2026-09-25T00:00:00Z') };
  assert.deepEqual(diasDeFalta(f, new Set(), DE, ATE, base()), ['2026-09-23', '2026-09-24']);
});

test('relógio integrado sincronizado depois do dia: apura normalmente (cenário 12)', () => {
  const ctx = base({ fonte: 'RELOGIO', relogioAte: '2026-09-30' });
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, ctx), SEG_SEX);
});

test('relógio sem sincronizar depois do dia: o dia fica pendente, não vira falta (cenário 13)', () => {
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base({ fonte: 'RELOGIO', relogioAte: '2026-09-23' })), ['2026-09-21', '2026-09-22', '2026-09-23']);
  assert.deepEqual(diasDeFalta(F, new Set(), DE, ATE, base({ fonte: 'RELOGIO', relogioAte: null })), [], 'relógio nunca sincronizado');
  assert.equal(obrigacaoDoDia('2026-09-24', base({ fonte: 'RELOGIO', relogioAte: '2026-09-23' })), null);
});
