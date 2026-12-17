/**
 * Fase 3 (A-05): integracoes/shopee/shopee.service.ts tinha 9,9% de cobertura.
 * Autorização da loja (OAuth): state de uso único e com validade, identidade da loja
 * conferida, tokens guardados cifrados, isolamento por empresa, desconectar e testar conexão.
 *
 * A Shopee é simulada trocando o `fetch` por respostas no formato da documentação
 * (open.shopee.com, API v2). Isto testa o CONTRATO; NÃO é homologação com a Shopee.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);
const SHOP = 7654321;
// Tokens inventados gerados na hora (nada fixo no código para o gitleaks confundir com segredo).
const ACESSO = `acesso-${randomBytes(6).toString('hex')}`;
const RENOVA = `renova-${randomBytes(6).toString('hex')}`;

type Resp = { status: number; json: unknown };
function simularShopee(rotas: Record<string, Resp[]>) {
  const chamadas: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const u = new URL(String(url));
    chamadas.push(u.pathname);
    const fila = rotas[u.pathname];
    const r = fila?.shift();
    if (!r) throw new Error(`chamada inesperada à Shopee: ${u.pathname}`);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { chamadas, restaurar: () => { globalThis.fetch = original; } };
}
const stateDa = (authUrl: string) => new URL(new URL(authUrl).searchParams.get('redirect')!).searchParams.get('state')!;

test('Shopee: autorização da loja, tokens cifrados e isolamento', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test', timeout: 120_000 }, async (t) => {
  const envAntes = { ...process.env };
  Object.assign(process.env, { SHOPEE_PARTNER_ID: '2001234', SHOPEE_PARTNER_KEY: 'chave-parceiro-de-teste', SHOPEE_REDIRECT_URI: 'https://app.exemplo.test/integracoes/shopee/retorno' });
  if ((process.env.JWT_SECRET ?? '').length < 32) process.env.JWT_SECRET = 'x'.repeat(40);
  const svc = await import('../src/modules/integracoes/shopee/shopee.service.js');
  const emp = await prisma.empresa.create({ data: { nome: `Shopee ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const outra = await prisma.empresa.create({ data: { nome: `Shopee Outra ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const u = await prisma.usuario.create({ data: { empresaId: emp.id, nome: 'Dono', email: `dono-shopee-${SUF}@teste.local`, senhaHash: 'x', cargo: 'GESTOR' } });
  let conexaoId = '';
  try {
    assert.equal(svc.configuracaoShopeeDisponivel(), true);

    await t.test('iniciar: link assinado com o state; no banco só o hash do state', async () => {
      const { authUrl, expiresAt } = await svc.iniciarAutorizacaoShopee({ empresaId: emp.id, usuarioId: u.id });
      const url = new URL(authUrl);
      assert.equal(url.pathname, '/api/v2/shop/auth_partner');
      assert.equal(url.searchParams.get('partner_id'), '2001234');
      assert.match(url.searchParams.get('sign') ?? '', /^[0-9a-f]{64}$/);
      const state = stateDa(authUrl);
      assert.ok(state.length >= 40);
      assert.ok(expiresAt.getTime() - Date.now() <= 10 * 60_000 + 1000, 'vale no máximo 10 minutos');
      assert.equal(await prisma.shopeeOAuthState.count({ where: { stateHash: state } }), 0, 'state puro nunca é gravado');
      assert.equal(await prisma.shopeeOAuthState.count({ where: { stateHash: createHash('sha256').update(state).digest('hex') } }), 1);
    });

    await t.test('concluir: state desconhecido é recusado sem falar com a Shopee', async () => {
      const s = simularShopee({});
      try {
        await assert.rejects(svc.concluirAutorizacaoShopee({ state: 'inventado', code: 'c', shopId: SHOP }), (e: any) => e.status === 400 && /expirou ou já foi utilizada/.test(e.message));
        assert.equal(s.chamadas.length, 0);
      } finally { s.restaurar(); }
    });

    await t.test('concluir: grava a loja com tokens cifrados; o mesmo state não serve duas vezes', async () => {
      const { authUrl } = await svc.iniciarAutorizacaoShopee({ empresaId: emp.id, usuarioId: u.id });
      const state = stateDa(authUrl);
      const s = simularShopee({
        '/api/v2/auth/token/get': [{ status: 200, json: { access_token: ACESSO, refresh_token: RENOVA, expire_in: 14400, shop_id: SHOP } }],
        '/api/v2/shop/get_shop_info': [{ status: 200, json: { response: { shop_name: 'Loja Teste', shop_id: SHOP } } }],
      });
      try {
        const r = await svc.concluirAutorizacaoShopee({ state, code: 'codigo-1', shopId: String(SHOP) });
        conexaoId = r.connectionId;
        assert.deepEqual({ shopId: r.shopId, shopName: r.shopName }, { shopId: String(SHOP), shopName: 'Loja Teste' });
        const c = await prisma.shopeeConexao.findUniqueOrThrow({ where: { id: conexaoId } });
        assert.equal(c.status, 'CONECTADO');
        assert.ok(c.accessToken && !c.accessToken.includes(ACESSO), 'access token cifrado');
        assert.ok(c.refreshToken && !c.refreshToken.includes(RENOVA), 'refresh token cifrado');
        assert.ok(await prisma.auditoria.findFirst({ where: { empresaId: emp.id, entidade: 'ShopeeConexao', entidadeId: conexaoId } }), 'auditado');
        await assert.rejects(svc.concluirAutorizacaoShopee({ state, code: 'codigo-1', shopId: SHOP }), (e: any) => e.status === 400);
      } finally { s.restaurar(); }
    });

    await t.test('concluir: loja diferente da autorizada é recusada', async () => {
      const { authUrl } = await svc.iniciarAutorizacaoShopee({ empresaId: emp.id, usuarioId: u.id });
      const s = simularShopee({ '/api/v2/auth/token/get': [{ status: 200, json: { access_token: 'a', refresh_token: 'r', expire_in: 100, shop_id: 999 } }] });
      try {
        await assert.rejects(svc.concluirAutorizacaoShopee({ state: stateDa(authUrl), code: 'c', shopId: SHOP }), (e: any) => e.status === 502 && /não corresponde/.test(e.message));
      } finally { s.restaurar(); }
      const s2 = simularShopee({ '/api/v2/auth/token/get': [{ status: 403, json: { error: 'error_auth', message: 'invalid code' } }] });
      const { authUrl: a2 } = await svc.iniciarAutorizacaoShopee({ empresaId: emp.id, usuarioId: u.id });
      try {
        await assert.rejects(svc.concluirAutorizacaoShopee({ state: stateDa(a2), code: 'errado', shopId: SHOP }), (e: any) => e.status === 403 && /recusou a autorização/.test(e.message));
      } finally { s2.restaurar(); }
    });

    await t.test('state vencido não vale', async () => {
      const { authUrl } = await svc.iniciarAutorizacaoShopee({ empresaId: emp.id, usuarioId: u.id });
      const state = stateDa(authUrl);
      await prisma.shopeeOAuthState.updateMany({ where: { stateHash: createHash('sha256').update(state).digest('hex') }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await assert.rejects(svc.concluirAutorizacaoShopee({ state, code: 'c', shopId: SHOP }), (e: any) => e.status === 400);
    });

    await t.test('isolamento: outra empresa não lista, não testa e não desconecta a loja', async () => {
      assert.equal((await svc.listarConexoesShopee(outra.id)).length, 0);
      const minhas = await svc.listarConexoesShopee(emp.id);
      assert.equal(minhas.length, 1);
      assert.ok(!('accessToken' in minhas[0]) && !('refreshToken' in minhas[0]), 'lista nunca devolve tokens');
      await assert.rejects(svc.testarConexaoShopee(outra.id, u.id, conexaoId), (e: any) => e.status === 404);
      await assert.rejects(svc.desconectarLocalmenteShopee(outra.id, u.id, conexaoId), (e: any) => e.status === 404);
    });

    await t.test('testar conexão: token recusado pela Shopee marca REAUTORIZAR', async () => {
      const s = simularShopee({ '/api/v2/shop/get_shop_info': [{ status: 200, json: { response: { shop_name: 'Loja Nova', shop_id: SHOP } } }, { status: 403, json: { error: 'invalid_access_token' } }] });
      try {
        const ok = await svc.testarConexaoShopee(emp.id, u.id, conexaoId);
        assert.equal(ok.shopName, 'Loja Nova');
        await assert.rejects(svc.testarConexaoShopee(emp.id, u.id, conexaoId), (e: any) => e.status === 403);
        assert.equal((await prisma.shopeeConexao.findUniqueOrThrow({ where: { id: conexaoId } })).status, 'REAUTORIZAR');
      } finally { s.restaurar(); }
    });

    await t.test('desconectar apaga os tokens guardados', async () => {
      const r = await svc.desconectarLocalmenteShopee(emp.id, u.id, conexaoId);
      assert.equal(r.status, 'DESCONECTADO');
      const c = await prisma.shopeeConexao.findUniqueOrThrow({ where: { id: conexaoId } });
      assert.equal(c.accessToken, null);
      assert.equal(c.refreshToken, null);
    });
  } finally {
    process.env = envAntes;
    await prisma.shopeeConexao.deleteMany({ where: { empresaId: { in: [emp.id, outra.id] } } });
    await prisma.shopeeOAuthState.deleteMany({ where: { empresaId: { in: [emp.id, outra.id] } } });
    await prisma.auditoria.deleteMany({ where: { empresaId: { in: [emp.id, outra.id] } } });
    await prisma.usuario.deleteMany({ where: { id: u.id } });
    await prisma.empresa.deleteMany({ where: { id: { in: [emp.id, outra.id] } } });
  }
});
