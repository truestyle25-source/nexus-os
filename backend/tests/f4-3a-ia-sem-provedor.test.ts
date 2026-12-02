/**
 * Fase 4, plano 3a — NEXUS AI sem provedor (ou com a chave recusada) responde o motivo real,
 * sem chamar ferramentas nem contar consumo. Com provedor, nada muda.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomBytes } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { MODULOS, ACOES } from '../src/lib/permissoes-catalogo.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { nexusAiRoutes } from '../src/modules/nexus-ai/gateway.routes.js';
import { definirProvedorDeTeste } from '../src/modules/nexus-ai/provedores/roteador.js';
import { ProvedorIndisponivel, ProvedorRecusou, type Provedor } from '../src/modules/nexus-ai/tipos.js';
import { MENSAGEM_PROVEDOR_RECUSOU, MENSAGEM_SEM_PROVEDOR } from '../src/lib/ia-mensagens.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');
const SUF = Date.now().toString(36);

let modo: 'sem' | 'recusa' | 'fora' | 'ok' = 'sem';
let chamadas = 0;
const provedor: Provedor = {
  nome: 'teste-3a',
  configurado: () => modo !== 'sem',
  async gerar() {
    chamadas++;
    if (modo === 'recusa') throw new ProvedorRecusou('Provedor recusou a requisição (HTTP 403): API key not valid');
    if (modo === 'fora') throw new ProvedorIndisponivel('provedor respondeu HTTP 503');
    return { texto: 'Tudo certo por aqui.', tokensEntrada: 10, tokensSaida: 5, modelo: 'teste' };
  },
};

test('3a: NEXUS AI sem provedor diz o motivo real e não gasta nada', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  definirProvedorDeTeste(provedor);
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(nexusAiRoutes);
  await app.ready();
  const empresa = await prisma.empresa.create({ data: { nome: `3a ${SUF}`, cnpj: generateRandomValidCnpj() } });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Matriz', status: 'ATIVO' } });
  const u = await prisma.usuario.create({ data: { empresaId: empresa.id, filialId: filial.id, nome: 'Admin 3a', email: `3a-${SUF}@teste.local`, senhaHash: 'x' } });
  await prisma.permissao.createMany({ data: MODULOS.flatMap((m) => ACOES.map((a) => ({ usuarioId: u.id, modulo: m, acao: a, permitido: true }))) });
  const H = { authorization: `Bearer ${app.jwt.sign({ id: u.id, empresaId: empresa.id, email: u.email, jti: `j-${u.id}`, emitidoEmMs: Date.now() } as any)}` };
  const perguntar = async (pergunta: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/nexus-ai/perguntar', headers: H, payload: { pergunta } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };

  try {
    // Sem chave: status próprio, mensagem clara, nenhuma chamada e nenhum consumo
    modo = 'sem'; chamadas = 0;
    const sem = await perguntar('Quanto vendi hoje?');
    assert.equal(sem.status, 'SEM_PROVEDOR');
    assert.equal(sem.resposta, MENSAGEM_SEM_PROVEDOR);
    assert.equal(chamadas, 0);
    const ex = await prisma.aIExecucao.findUniqueOrThrow({ where: { id: sem.execucaoId } });
    assert.equal(ex.tokensEntrada, 0);
    assert.equal(await prisma.aIExecucaoFerramenta.count({ where: { execucaoId: sem.execucaoId } }), 0);
    const consumo = await prisma.aIConsumo.findMany({ where: { empresaId: empresa.id } });
    assert.equal(consumo.reduce((s, c: any) => s + Number(c.execucoes ?? 0), 0), 0, 'não conta execução');
    // A mensagem fica na conversa (o usuário vê o aviso no histórico)
    const msgs = await prisma.aIMensagem.findMany({ where: { conversaId: sem.conversaId }, orderBy: { createdAt: 'asc' } });
    assert.equal(msgs.at(-1)?.conteudo, MENSAGEM_SEM_PROVEDOR);
    // Retomar não faz nada (não é "aguardando provedor")
    const ret = await app.inject({ method: 'POST', url: `/api/v1/nexus-ai/execucoes/${sem.execucaoId}/retomar`, headers: H });
    if (ret.statusCode === 200) assert.equal(ret.json().status, 'SEM_PROVEDOR');

    // Chave recusada pelo provedor: status próprio e mensagem clara
    modo = 'recusa';
    const rec = await perguntar('Quanto vendi hoje?');
    assert.equal(rec.status, 'PROVEDOR_RECUSOU');
    assert.equal(rec.resposta, MENSAGEM_PROVEDOR_RECUSOU);
    assert.equal(rec.resposta.includes('API key'), false, 'não repassa o texto técnico do provedor');

    // Provedor fora do ar: continua AGUARDANDO_PROVEDOR (retomável)
    modo = 'fora';
    assert.equal((await perguntar('Quanto vendi hoje?')).status, 'AGUARDANDO_PROVEDOR');

    // Com provedor: igual a antes
    modo = 'ok';
    const ok = await perguntar('Tudo bem?');
    assert.equal(ok.status, 'CONCLUIDA');
  } finally {
    definirProvedorDeTeste(null);
    await app.close();
    const id = empresa.id;
    await prisma.aIMensagem.deleteMany({ where: { empresaId: id } });
    await prisma.aIConversa.deleteMany({ where: { empresaId: id } });
    await prisma.aIExecucaoFerramenta.deleteMany({ where: { empresaId: id } });
    await prisma.aIExecucao.deleteMany({ where: { empresaId: id } });
    await prisma.aIConsumo.deleteMany({ where: { empresaId: id } });
    await prisma.aILimite.deleteMany({ where: { empresaId: id } });
    await prisma.auditoria.deleteMany({ where: { empresaId: id } });
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: id } } });
    await prisma.usuario.deleteMany({ where: { empresaId: id } });
    await prisma.filial.deleteMany({ where: { empresaId: id } });
    await prisma.empresa.delete({ where: { id } }).catch(() => undefined);
  }
});
