/**
 * TESTE — E-mail da empresa no modo "Pelo NEXUS" (sem SMTP: o Render grátis bloqueia as portas).
 * Envio pela API HTTP da Resend com o nome da empresa e Reply-To = e-mail da empresa.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { remetenteComNome } from '../src/lib/email.js';
import { ADAPTADORES } from '../src/modules/integracoes/central/adaptadores.js';
import { enviarEmail } from '../src/modules/integracoes/central/email.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('remetente: endereço da plataforma com o nome da empresa', () => {
  assert.equal(remetenteComNome('NEXUS OS <nao-responda@nexusos.app.br>', 'Padaria "Central"'), '"Padaria Central" <nao-responda@nexusos.app.br>');
  assert.equal(remetenteComNome('a@b.com', 'Loja'), '"Loja" <a@b.com>');
  assert.equal(remetenteComNome('NEXUS OS <a@b.com>'), 'NEXUS OS <a@b.com>');
});

test('teste do card no modo NEXUS: sem senha e sem SMTP', async () => {
  const antes = process.env.RESEND_API_KEY;
  try {
    process.env.RESEND_API_KEY = 're_teste';
    const ok = await ADAPTADORES['email-conta'].testar({ modoEnvio: 'NEXUS', emailRemetente: 'loja@gmail.com', nomeExibicao: 'Loja' }, {});
    assert.equal(ok.ok, true, ok.mensagem); assert.match(ok.mensagem, /loja@gmail\.com/);
    assert.equal((await ADAPTADORES['email-conta'].testar({ modoEnvio: 'NEXUS', emailRemetente: 'x' }, {})).codigo, 'CONFIGURACAO_INCOMPLETA');
    assert.equal((await ADAPTADORES['email-conta'].testar({ modoEnvio: 'NEXUS', emailRemetente: 'a@b.com', receber: 'SIM' }, {})).codigo, 'CONFIGURACAO_INCOMPLETA');
    delete process.env.RESEND_API_KEY;
    assert.match((await ADAPTADORES['email-conta'].testar({ modoEnvio: 'NEXUS', emailRemetente: 'a@b.com' }, {})).mensagem, /RESEND_API_KEY/);
    assert.match((await ADAPTADORES['email-conta'].testar({ emailRemetente: 'a@b.com' }, {})).mensagem, /senha/, 'sem modo = SMTP (como antes)');
  } finally { if (antes === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = antes; }
});

test('envio no modo NEXUS vai pela Resend com nome e resposta da empresa', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const antes = { k: process.env.RESEND_API_KEY, f: process.env.EMAIL_FROM };
  process.env.RESEND_API_KEY = 're_teste'; process.env.EMAIL_FROM = 'NEXUS OS <nao-responda@nexusos.app.br>';
  const empresa = await prisma.empresa.create({ data: { nome: `Email ${Date.now()}`, cnpj: generateRandomValidCnpj() } });
  await prisma.integracaoExterno.create({ data: { empresaId: empresa.id, tipo: 'EMAIL', nome: 'E-mail', status: 'CONECTADO', config: { modoEnvio: 'NEXUS', emailRemetente: 'loja@gmail.com', nomeExibicao: 'Loja X' }, credenciais: encryptSecret('{}') } });
  const corpos: any[] = [];
  const m = mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.resend.com/emails'); corpos.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
  });
  try {
    const r = await enviarEmail(empresa.id, null, { para: ['forn@ex.com'], cc: ['cc@ex.com'], assunto: 'Pedido', texto: 'oi', anexos: [{ nome: 'p.pdf', base64: Buffer.from('pdf').toString('base64') }], origem: 'COMPRAS' });
    assert.equal(r.status, 'ENVIADO');
    const b = corpos[0];
    assert.equal(b.from, '"Loja X" <nao-responda@nexusos.app.br>'); assert.deepEqual(b.to, ['forn@ex.com']); assert.deepEqual(b.cc, ['cc@ex.com']);
    assert.equal(b.reply_to, 'loja@gmail.com'); assert.equal(b.attachments[0].filename, 'p.pdf');
    assert.equal((await prisma.emailEnvio.findFirstOrThrow({ where: { empresaId: empresa.id } })).status, 'ENVIADO');
  } finally {
    m.mock.restore();
    for (const [k, v] of [['RESEND_API_KEY', antes.k], ['EMAIL_FROM', antes.f]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
