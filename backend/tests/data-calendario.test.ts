/** C-02: datas que não existem no calendário são recusadas (antes 31/02 virava 03/03). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ehDiaValido, ehDataOuInstanteValido, zDia, zDataOuInstante, zDataReal } from '../src/lib/data-calendario.js';

test('dia de calendário', () => {
  for (const ok of ['2027-02-28', '2028-02-29', '2026-12-31', '2000-02-29', '2027-04-30']) assert.equal(ehDiaValido(ok), true, ok);
  for (const ruim of ['2027-02-31', '2027-02-30', '2027-02-29', '1900-02-29', '2027-04-31', '2027-13-01', '2027-00-10', '2027-01-00', '2027-1-1', '31/02/2027', '', 'abc', null, 20270101])
    assert.equal(ehDiaValido(ruim), false, String(ruim));
});

test('dia ou data e hora ISO', () => {
  for (const ok of ['2027-03-03', '2027-03-03T10:00', '2027-03-03T10:00:00Z', '2027-03-03T10:00:00.000Z', '2027-03-03T10:00:00-03:00']) assert.equal(ehDataOuInstanteValido(ok), true, ok);
  for (const ruim of ['2027-02-31T00:00:00Z', '2027-04-31T03:00:00.000Z', '2027-02-29T10:00:00.000Z', '10/05/2031', '2027-03-03 10:00', 'amanhã'])
    assert.equal(ehDataOuInstanteValido(ruim), false, ruim);
});

test('schemas zod', () => {
  assert.equal(zDia().safeParse('2027-02-31').success, false);
  assert.equal(zDia().parse(' 2027-03-01 '), '2027-03-01');
  assert.equal(zDataOuInstante().safeParse('2027-02-31T00:00:00.000Z').success, false);
  assert.equal(zDataReal().safeParse('2027-02-31').success, false, 'coerce.date rolaria para 03/03');
  assert.equal(zDataReal().parse('2027-03-03').toISOString(), '2027-03-03T00:00:00.000Z');
  assert.equal(zDataReal().parse(new Date('2027-03-03T00:00:00Z')).toISOString(), '2027-03-03T00:00:00.000Z');
  assert.equal(zDataReal().optional().parse(undefined), undefined);
  assert.equal(zDataReal().nullable().parse(null), null);
});
