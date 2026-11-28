/**
 * Foto do produto criada por IA.
 *
 * Regras puras (sempre rodam) e, com o Postgres de teste, a API real (Fastify + Prisma)
 * contra um Google Gemini FALSO e um armazenamento FALSO, ambos em memória (o `fetch`
 * é trocado só para esses hosts — nada sai da máquina e nada é cobrado):
 *  - sem chave, ou Google sem crédito (429/403) → 503 "indisponível", e NÃO conta no limite;
 *  - geração devolve só a PRÉVIA (nada vai para o armazenamento nem para o produto);
 *  - salvar com `ia: true` grava na pasta `produtos-ia` e a ficha marca "gerada por IA";
 *  - limite de 30 por mês por empresa (a 31ª é recusada; outra empresa não é afetada);
 *  - sem permissão → 403; produto de outra empresa → 404.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import sharp from 'sharp';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { ErroDeNegocio } from '../src/lib/erros.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { produtoFotoRoutes } from '../src/modules/produtos/produto-foto.routes.js';
import { produtoFichaRoutes } from '../src/modules/produtos/produto-ficha.routes.js';
import {
  ENTIDADE_USO_IA, LIMITE_MENSAL_FOTOS_IA, fotoGeradaPorIa, inicioDoMesBrasil, montarPromptFoto,
} from '../src/modules/produtos/produto-foto-ia.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);
const SEGREDO = 'segredo-teste-produto-foto-ia-0123456789abcdef';
const HOST_STORAGE = 'http://storage-falso-ia.teste.local';
const HOST_GEMINI = 'https://generativelanguage.googleapis.com/';
const BUCKET = 'fotos-teste-ia';

// ---------------------------------------------------------------- regras puras
test('foto por IA — regras puras', () => {
  assert.equal(LIMITE_MENSAL_FOTOS_IA, 30);
  assert.equal(fotoGeradaPorIa('e1/produtos-ia/2026-11-28/abc.webp'), true);
  assert.equal(fotoGeradaPorIa('e1/produtos/2026-11-28/abc.webp'), false);
  assert.equal(fotoGeradaPorIa(null), false);
  // Mês no horário de Brasília: 01/12 às 01:00 UTC ainda é 30/11 no Brasil.
  assert.equal(inicioDoMesBrasil(new Date('2026-12-01T01:00:00Z')).toISOString(), '2026-11-01T03:00:00.000Z');
  assert.equal(inicioDoMesBrasil(new Date('2026-12-01T03:00:00Z')).toISOString(), '2026-12-01T03:00:00.000Z');
  const p = montarPromptFoto({ nome: 'Café   torrado 500 g', marca: 'Pilão', categoria: 'Mercearia', descricao: null }, 'pacote a vácuo preto');
  assert.match(p, /photorealistic/);
  assert.match(p, /- Produto: Café torrado 500 g/);
  assert.match(p, /- Marca: Pilão/);
  assert.match(p, /- Detalhes pedidos pelo lojista: pacote a vácuo preto/);
  assert.doesNotMatch(p, /Descrição/, 'campo vazio não entra');
});

// ---------------------------------------------------------------- serviços falsos
type ModoGemini = 'ok' | 'sem-credito' | 'sem-imagem';
function instalarFalsos() {
  const objetos = new Map<string, Buffer>();
  const estado = { modo: 'ok' as ModoGemini, chamadas: 0, ultimoPedido: '' };
  const original = globalThis.fetch;
  const falso: typeof fetch = async (entrada, init) => {
    const url = String(entrada instanceof Request ? entrada.url : entrada);
    const metodo = (init?.method ?? 'GET').toUpperCase();
    if (url.startsWith(HOST_GEMINI)) {
      estado.chamadas++;
      estado.ultimoPedido = String(init?.body);
      if (estado.modo === 'sem-credito') return new Response(JSON.stringify({ error: { code: 429, message: 'quota exceeded (free tier)' } }), { status: 429 });
      if (estado.modo === 'sem-imagem') return new Response(JSON.stringify({ candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] }), { status: 200 });
      const png = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: 120, g: 70, b: 30 } } }).png().toBuffer();
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }), { status: 200 });
    }
    if (!url.startsWith(HOST_STORAGE)) return original(entrada as any, init);
    const assinar = `${HOST_STORAGE}/storage/v1/object/sign/${BUCKET}`;
    if (url === assinar && metodo === 'POST') {
      const { paths } = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(paths.map((p: string) => (objetos.has(p)
        ? { path: p, signedURL: `/object/sign/${BUCKET}/${p}?token=tk`, error: null }
        : { path: p, signedURL: null, error: 'Object not found' }))), { status: 200 });
    }
    const chave = decodeURIComponent(url.slice(`${HOST_STORAGE}/storage/v1/object/${BUCKET}/`.length));
    if (metodo === 'POST') { objetos.set(chave, Buffer.from(init?.body as Uint8Array)); return new Response('{}', { status: 200 }); }
    if (metodo === 'DELETE') return new Response('{}', { status: objetos.delete(chave) ? 200 : 404 });
    return new Response('', { status: 404 });
  };
  globalThis.fetch = falso;
  return { objetos, estado, restaurar: () => { globalThis.fetch = original; } };
}

async function montarApp() {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error: any, _req: any, reply: any) => {
    if (error?.name === 'ZodError') return reply.status(400).send({ error: 'Dados inválidos.' });
    if (error instanceof ErroDeNegocio) return reply.status(error.status).send({ error: error.message });
    if (error?.statusCode >= 400 && error?.statusCode < 500) return reply.status(error.statusCode).send({ error: error.message });
    return reply.status(500).send({ error: 'Erro interno do servidor.', detalhe: String(error?.message).slice(0, 300) });
  });
  await app.register(jwt, { secret: SEGREDO });
  await registerAuthentication(app);
  for (const r of [produtoFotoRoutes, produtoFichaRoutes]) await app.register(r);
  await app.ready();
  return app;
}

async function criarEmpresa(nome: string) {
  const empresa = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
  const mk = async (rotulo: string, negadas: string[]) => {
    const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial.id, nome: rotulo, email: `${rotulo}-${nome}-${SUF}@teste.local`.toLowerCase(), senhaHash: 'x' } });
    await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.filter((a) => !negadas.includes(`${m}.${a}`)).map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
    return u;
  };
  const produto = await prisma.produto.create({ data: { empresaId: empresa.id, nome: `Café IA ${nome} ${SUF}`, marca: 'Marca Teste', sku: `FOTOIA-${nome}-${SUF}`, custo: 5, precoVenda: 20, unidade: 'UN', status: 'ATIVO' } });
  return { empresa, produto, admin: await mk('admin', []), leitor: await mk('leitor', ['produtos.editar']) };
}

test('foto por IA — API real com Gemini e storage falsos', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async (t) => {
  const chaves = ['STORAGE_PROVIDER', 'STORAGE_BUCKET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'GEMINI_IMAGE_MODEL'] as const;
  const envOriginal = Object.fromEntries(chaves.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { STORAGE_PROVIDER: 'supabase', STORAGE_BUCKET: BUCKET, SUPABASE_URL: HOST_STORAGE, SUPABASE_SERVICE_ROLE_KEY: randomBytes(12).toString('hex') });
  delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_IMAGE_MODEL;
  const falsos = instalarFalsos();
  const app = await montarApp();
  const A = await criarEmpresa('IaA');
  const B = await criarEmpresa('IaB');
  const tok = (u: { id: string; empresaId: string; email: string }) => ({ authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` });
  const HA = tok(A.admin); const HL = tok(A.leitor); const HB = tok(B.admin);
  const call = async (method: string, url: string, headers: any, payload?: any) => {
    const r = await app.inject({ method: method as any, url, headers, payload });
    let body: any; try { body = r.json(); } catch { body = r.body; }
    return { s: r.statusCode, b: body };
  };
  const gerar = (h: any, id: string, detalhes?: string) => call('POST', `/produtos/${id}/imagem/ia`, h, detalhes ? { detalhes } : {});
  const usadas = (empresaId: string) => prisma.auditoria.count({ where: { empresaId, entidade: ENTIDADE_USO_IA } });

  try {
    await t.test('sem chave do Google: botão avisa "indisponível" e nada conta', async () => {
      const u = await call('GET', '/produtos/foto-ia/uso', HA);
      assert.equal(u.s, 200);
      assert.deepEqual(u.b, { usadas: 0, limite: 30, configurada: false });
      const r = await gerar(HA, A.produto.id);
      assert.equal(r.s, 503, JSON.stringify(r.b));
      assert.match(r.b.error, /indisponível no momento/);
      assert.equal(falsos.estado.chamadas, 0);
      assert.equal(await usadas(A.empresa.id), 0);
    });

    process.env.GEMINI_API_KEY = randomBytes(16).toString('hex');

    await t.test('Google sem crédito (429) ou sem imagem: mensagem clara e NÃO conta', async () => {
      falsos.estado.modo = 'sem-credito';
      const r = await gerar(HA, A.produto.id);
      assert.equal(r.s, 503, JSON.stringify(r.b));
      assert.match(r.b.error, /indisponível no momento/);
      assert.doesNotMatch(r.b.error, /quota|free tier/, 'detalhe técnico não vai para a tela');
      falsos.estado.modo = 'sem-imagem';
      const s = await gerar(HA, A.produto.id);
      assert.equal(s.s, 422, JSON.stringify(s.b));
      assert.equal(await usadas(A.empresa.id), 0);
      falsos.estado.modo = 'ok';
    });

    await t.test('sem permissão → 403; produto de outra empresa → 404', async () => {
      assert.equal((await gerar(HL, A.produto.id)).s, 403);
      assert.equal((await call('GET', '/produtos/foto-ia/uso', HL)).s, 403);
      assert.equal((await gerar(HB, A.produto.id)).s, 404);
      assert.equal(await usadas(A.empresa.id), 0);
      assert.equal(await usadas(B.empresa.id), 0);
    });

    let previa = '';
    await t.test('geração devolve só a prévia (1000 px, WEBP), conta 1 e não grava nada', async () => {
      const antes = falsos.objetos.size;
      const r = await gerar(HA, A.produto.id, 'pacote a vácuo preto');
      assert.equal(r.s, 200, JSON.stringify(r.b));
      assert.equal(r.b.usadas, 1); assert.equal(r.b.limite, 30);
      const m = await sharp(Buffer.from(r.b.imagem.base64, 'base64')).metadata();
      assert.equal(m.format, 'webp'); assert.equal(m.width, 1000); assert.equal(m.height, 1000);
      previa = r.b.imagem.base64;
      assert.match(falsos.estado.ultimoPedido, /Café IA IaA/);
      assert.match(falsos.estado.ultimoPedido, /Marca Teste/);
      assert.match(falsos.estado.ultimoPedido, /pacote a vácuo preto/);
      assert.equal(falsos.objetos.size, antes, 'nada vai para o armazenamento antes de salvar');
      assert.equal((await prisma.produto.findUnique({ where: { id: A.produto.id } }))!.imagemChave, null);
      assert.equal(await usadas(A.empresa.id), 1);
      assert.equal((await call('GET', '/produtos/foto-ia/uso', HA)).b.usadas, 1);
    });

    await t.test('salvar a prévia grava na pasta produtos-ia e a ficha marca "gerada por IA"', async () => {
      const r = await call('POST', `/produtos/${A.produto.id}/imagem`, HA, { arquivo: { nome: 'foto-ia.webp', base64: previa }, ia: true });
      assert.equal(r.s, 201, JSON.stringify(r.b));
      const chave = (await prisma.produto.findUnique({ where: { id: A.produto.id } }))!.imagemChave!;
      assert.ok(chave.startsWith(`${A.empresa.id}/produtos-ia/`), chave);
      const f = await call('GET', `/produtos/${A.produto.id}/ficha`, HA);
      assert.equal(f.b.fotoGeradaPorIa, true);
      const aud = await prisma.auditoria.findFirst({ where: { empresaId: A.empresa.id, entidade: 'Produto', entidadeId: A.produto.id, origem: 'IA' } });
      assert.ok(aud, 'salvamento registrado como origem IA');
      // Foto enviada do aparelho depois troca a marca.
      const jpg = await sharp({ create: { width: 700, height: 700, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();
      assert.equal((await call('POST', `/produtos/${A.produto.id}/imagem`, HA, { arquivo: { nome: 'a.jpg', base64: jpg.toString('base64') } })).s, 201);
      assert.equal((await call('GET', `/produtos/${A.produto.id}/ficha`, HA)).b.fotoGeradaPorIa, false);
    });

    await t.test('limite de 30 por mês por empresa; outra empresa não é afetada; mês anterior não conta', async () => {
      const base = { usuarioId: A.admin.id, empresaId: A.empresa.id, acao: 'CRIAR' as const, entidade: ENTIDADE_USO_IA, entidadeId: A.produto.id, origem: 'IA' as const };
      await prisma.auditoria.create({ data: { ...base, createdAt: new Date(inicioDoMesBrasil().getTime() - 60_000) } });
      await prisma.auditoria.createMany({ data: Array.from({ length: 28 }, () => base) });
      const ultima = await gerar(HA, A.produto.id);
      assert.equal(ultima.s, 200, JSON.stringify(ultima.b));
      assert.equal(ultima.b.usadas, 30);
      const chamadas = falsos.estado.chamadas;
      const r = await gerar(HA, A.produto.id);
      assert.equal(r.s, 429, JSON.stringify(r.b));
      assert.match(r.b.error, /Limite de 30 imagens/);
      assert.equal(falsos.estado.chamadas, chamadas, 'passou do limite: o Google nem é chamado');
      assert.deepEqual((await call('GET', '/produtos/foto-ia/uso', HA)).b, { usadas: 30, limite: 30, configurada: true });
      const b = await gerar(HB, B.produto.id);
      assert.equal(b.s, 200, JSON.stringify(b.b));
      assert.equal(b.b.usadas, 1);
    });
  } finally {
    falsos.restaurar();
    await app.close();
    for (const k of chaves) { if (envOriginal[k] === undefined) delete process.env[k]; else process.env[k] = envOriginal[k]; }
  }
});
