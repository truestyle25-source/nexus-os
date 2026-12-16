import { test } from 'node:test';
import assert from 'node:assert/strict';

// Fuso de Brasília: é onde a data de meia-noite UTC voltava um dia.
process.env.TZ = 'America/Sao_Paulo';

test('data só de dia vinda do servidor (meia-noite UTC) não volta um dia', async () => {
  const { formatDate } = await import('../lib/format');
  assert.equal(formatDate('2026-01-10T00:00:00.000Z'), '10/01/2026');
  assert.equal(formatDate('2026-01-10T00:00:00Z'), '10/01/2026');
  assert.equal(formatDate('2026-01-10'), '10/01/2026');
});

test('instante com hora continua no fuso local', async () => {
  const { formatDate } = await import('../lib/format');
  // 02h30 UTC do dia 10 = 23h30 do dia 09 em Brasília
  assert.equal(formatDate('2026-01-10T02:30:00.000Z'), '09/01/2026');
});
