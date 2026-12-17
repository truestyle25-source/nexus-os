import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

// Fase 7 (F7-01) — toda chamada a serviço externo tem tempo limite. Antes, 16 chamadas
// (OAuth e consultas do Mercado Livre, envio de e-mail pela Resend e o bucket de arquivos)
// iam sem prazo: um provedor que aceita a conexão e não responde prendia a requisição.
// O teste troca o fetch por um registrador (nenhuma chamada sai da máquina) e confere que
// cada chamada leva um AbortSignal.

type Chamada = { url: string; temPrazo: boolean };
function registrarFetch(resposta: () => Response) {
  const chamadas: Chamada[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: RequestInit) => {
    chamadas.push({ url: String(url), temPrazo: init?.signal instanceof AbortSignal });
    return resposta();
  }) as typeof fetch;
  return { chamadas, restaurar: () => { globalThis.fetch = original; } };
}
const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });

test('F7-01: e-mail (Resend) sai com tempo limite', async () => {
  const antes = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = `re_teste_${randomUUID()}`;
  const f = registrarFetch(() => json({ id: 'x' }));
  try {
    const { enviarEmail } = await import('../src/lib/email.js');
    const r = await enviarEmail({ para: 'alguem@teste.local', assunto: 'teste', texto: 'oi' });
    assert.equal(r.enviado, true);
    assert.equal(f.chamadas.length, 1);
    assert.ok(f.chamadas.every((c) => c.temPrazo), JSON.stringify(f.chamadas));
  } finally {
    f.restaurar();
    if (antes === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = antes;
  }
});

test('F7-01: bucket de arquivos (Supabase e S3) sai com tempo limite', async () => {
  const salvo = { ...process.env };
  const storage = await import('../src/lib/storage.js');
  try {
    for (const provedor of ['supabase', 's3']) {
      Object.assign(process.env, {
        STORAGE_PROVIDER: provedor, STORAGE_BUCKET: 'teste',
        SUPABASE_URL: 'https://projeto-teste.supabase.co', SUPABASE_SERVICE_ROLE_KEY: `chave-${randomUUID()}`,
        AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: `id-${randomUUID()}`, AWS_SECRET_ACCESS_KEY: `seg-${randomUUID()}`,
      });
      const f = registrarFetch(() => (provedor === 'supabase' ? json([{ path: 'a/b.pdf', signedURL: '/object/sign/x' }]) : new Response('ok', { status: 200 })));
      try {
        await storage.enviarObjeto('a/b.pdf', Buffer.from('%PDF-1.4'), 'application/pdf');
        await storage.baixarObjeto('a/b.pdf');
        await storage.removerObjeto('a/b.pdf');
        if (provedor === 'supabase') await storage.urlsAssinadas(['a/b.pdf'], 300);
        assert.equal(f.chamadas.length, provedor === 'supabase' ? 4 : 3, provedor);
        assert.ok(f.chamadas.every((c) => c.temPrazo), `${provedor}: ${JSON.stringify(f.chamadas)}`);
      } finally { f.restaurar(); }
    }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in salvo)) delete process.env[k];
    Object.assign(process.env, salvo);
  }
});

test('F7-01: Mercado Livre (consulta da conta, renovação, API e revogação) sai com tempo limite', async () => {
  const { testarConectividade, renovarToken, revogarCadastro } = await import('../src/modules/integracoes/mercadolivre.service.js');
  const { chamarML } = await import('../src/modules/integracoes/mercadolivre-api.client.js');
  const empresa = await prisma.empresa.create({ data: { nome: `F7 ML ${randomUUID().slice(0, 8)}`, cnpj: generateRandomValidCnpj() } });
  const cad = await prisma.integracaoExterno.create({
    data: {
      empresaId: empresa.id, tipo: 'MERCADO_LIVRE', nome: 'ML F7', status: 'CONECTADO',
      accessToken: encryptSecret(`tok-${randomUUID()}`), refreshToken: encryptSecret(`ref-${randomUUID()}`),
      tokenExpiry: new Date(Date.now() + 3_600_000), clientId: encryptSecret('cid'), clientSecret: encryptSecret('csec'),
    },
  });
  const f = registrarFetch(() => json({ id: 123, nickname: 'LOJA F7', access_token: 'novo', refresh_token: 'novo-r', expires_in: 21600 }));
  try {
    await testarConectividade(empresa.id, cad.id);
    await renovarToken(empresa.id, cad.id);
    await chamarML(empresa.id, cad.id, 'GET', '/users/me');
    await revogarCadastro(empresa.id, cad.id);
    assert.ok(f.chamadas.length >= 4, JSON.stringify(f.chamadas));
    assert.ok(f.chamadas.every((c) => c.temPrazo), JSON.stringify(f.chamadas));
  } finally {
    f.restaurar();
    await prisma.integracaoExterno.deleteMany({ where: { empresaId: empresa.id } }).catch(() => undefined);
    await prisma.empresa.delete({ where: { id: empresa.id } }).catch(() => undefined);
  }
});
