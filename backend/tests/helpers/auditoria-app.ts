/** Base dos testes da auditoria geral de dez/2026: app real, empresa própria e usuários com permissões à escolha. */
import 'dotenv/config';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../../src/lib/prisma.js';
import { registerAuthentication } from '../../src/middlewares/auth.js';
import { classificarErro } from '../../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../../src/domain/cnpj.js';
import { MODULOS, ACOES } from '../../src/lib/permissoes-catalogo.js';

export const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
export const SEM_BANCO = { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' };

type Pessoa = { id: string; email: string; empresaId: string };
type Resposta = { s: number; b: any };

export async function montarLoja(rotas: any[]) {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  for (const r of rotas) await app.register(r);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresa = await prisma.empresa.create({ data: { nome: `Aud ${suf}`, cnpj: generateRandomValidCnpj() } });
  const empresaId = empresa.id;
  const loja = await prisma.filial.create({ data: { empresaId, nome: 'Loja A' } });
  const lojaB = await prisma.filial.create({ data: { empresaId, nome: 'Loja B' } });
  let n = 0;
  /** `permissoes`: lista "modulo.acao"; sem lista, recebe todas. */
  const pessoa = async (dados: Record<string, unknown> = {}, permissoes?: string[]): Promise<Pessoa> => {
    const lista = permissoes ? permissoes.map((p) => p.split('.')) : MODULOS.flatMap((m) => ACOES.map((a) => [m, a]));
    return prisma.usuario.create({ data: { empresaId, nome: `Pessoa ${++n}`, email: `aud-${suf}-${n}@teste.local`, senhaHash: 'x', ...dados, permissoes: { create: lista.map(([modulo, acao]) => ({ modulo, acao, permitido: true })) } } as any });
  };
  const gerente = await pessoa();
  const chamar = async (u: Pessoa, method: string, url: string, payload?: any, headers: Record<string, string> = {}): Promise<Resposta> => {
    const r = await app.inject({ method: method as any, url, payload, headers: { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email } as any)}`, 'x-idempotency-key': randomUUID(), ...headers } });
    let b: any; try { b = r.json(); } catch { b = r.body; }
    return { s: r.statusCode, b };
  };
  const produto = async (precoVenda: number, quantidade = 10, extra: Record<string, unknown> = {}) => {
    const p = await prisma.produto.create({ data: { empresaId, nome: `Produto ${++n} ${suf}`, sku: `aud-${suf}-${n}`, custo: 5, precoVenda, unidade: 'UN', status: 'ATIVO', ...extra } as any });
    if (quantidade) await prisma.estoque.create({ data: { empresaId, filialId: loja.id, produtoId: p.id, quantidade, valorTotal: 0 } });
    return p;
  };
  const saldo = async (produtoId: string) => Number((await prisma.estoque.findUnique({ where: { filialId_produtoId: { filialId: loja.id, produtoId } } }))?.quantidade ?? 0);
  const abrirCaixa = async (u: Pessoa, fundoTroco = 0): Promise<string> => {
    const r = await chamar(u, 'POST', '/pdv/caixa/abrir', { filialId: loja.id, fundoTroco });
    if (r.s > 201) throw new Error(`caixa: ${JSON.stringify(r.b)}`);
    return r.b.id;
  };
  const fechar = async () => {
    await prisma.empresa.update({ where: { id: empresaId }, data: { status: 'INATIVO' } as any }).catch(() => undefined);
    await app.close();
  };
  return { app, suf, empresaId, loja, lojaB, gerente, pessoa, chamar, produto, saldo, abrirCaixa, fechar };
}
