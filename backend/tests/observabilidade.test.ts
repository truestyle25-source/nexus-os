import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { Prisma } from '@prisma/client';
import Fastify, { LogController } from 'fastify';
import {
  _zerarMetricas, alertasDaJanela, anotarRequisicao, anotarSobrecarga, diagnosticarFalha, fecharJanela,
  fotografiaDasMetricas, ligarMonitorDeServicosExternos, moduloDaRota, percentil, registrarLogDeRequisicao,
} from '../src/lib/observabilidade.js';

test('observabilidade: módulo vem do 1º pedaço da rota registrada', () => {
  assert.equal(moduloDaRota('/pdv/caixa/fechar'), 'pdv');
  assert.equal(moduloDaRota('/vendas/:id'), 'vendas');
  assert.equal(moduloDaRota(undefined), '(sem rota)');
  assert.equal(moduloDaRota('/:x'), '(raiz)');
});

test('observabilidade: percentis por faixa e janela de 5 min com alertas de limiar', () => {
  _zerarMetricas();
  for (let i = 0; i < 95; i++) anotarRequisicao('GET', '/produtos', 200, 40);
  for (let i = 0; i < 5; i++) anotarRequisicao('GET', '/produtos', 500, 4000);
  const foto = fotografiaDasMetricas();
  assert.equal(foto.janelaAtual.geral.total, 100);
  assert.equal(foto.janelaAtual.geral.erros5xx, 5);
  assert.equal(foto.janelaAtual.geral.p50Ms, 50);
  assert.equal(foto.janelaAtual.geral.p95Ms, 50);
  assert.equal(foto.janelaAtual.geral.p99Ms, 5000);
  // 5 erros em 100 não alertam (mínimo de 10 erros).
  let r = fecharJanela();
  assert.deepEqual(r.alertas, []);
  assert.equal(fotografiaDasMetricas().janelaAtual.geral.total, 0, 'janela nova começa zerada');
  assert.equal(fotografiaDasMetricas().desdeQueSubiu.geral.total, 100, 'o acumulado continua');

  for (let i = 0; i < 40; i++) anotarRequisicao('POST', '/vendas', 200, 3000);
  for (let i = 0; i < 12; i++) anotarRequisicao('POST', '/vendas', 503, 3000);
  for (let i = 0; i < 6; i++) anotarSobrecarga();
  r = fecharJanela();
  const chaves = r.alertas.map((a) => a.chave).sort();
  assert.deepEqual(chaves, ['banco-sobrecarga', 'lentidao', 'taxa-5xx']);
  assert.equal(r.resumo.rotasComFalha[0].rota, 'POST /vendas');
});

test('observabilidade: percentil sem dados é nulo', () => {
  assert.equal(percentil({ total: 0, erros4xx: 0, erros5xx: 0, somaMs: 0, maxMs: 0, faixas: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, 0.95), null);
});

test('observabilidade: diagnóstico diz a dependência, se gravou e se é seguro repetir', () => {
  const banco = new Prisma.PrismaClientKnownRequestError('x', { code: 'P1001', clientVersion: '5' });
  assert.deepEqual(diagnosticarFalha(banco, 'POST', false), { dependencia: 'banco', codigo: 'P1001', persistida: 'nao', seguroRepetir: 'verificar' });
  assert.deepEqual(diagnosticarFalha(banco, 'POST', true), { dependencia: 'banco', codigo: 'P1001', persistida: 'nao', seguroRepetir: 'sim' });
  assert.deepEqual(diagnosticarFalha(banco, 'GET', false), { dependencia: 'banco', codigo: 'P1001', persistida: 'nao-se-aplica', seguroRepetir: 'sim' });
  const rede = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  assert.deepEqual(diagnosticarFalha(rede, 'PUT', false), { dependencia: 'servico-externo', codigo: 'ECONNREFUSED', persistida: 'verificar', seguroRepetir: 'verificar' });
  const tempo = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  assert.equal(diagnosticarFalha(tempo, 'GET', false).dependencia, 'servico-externo');
  assert.equal(diagnosticarFalha(new RangeError('bug'), 'DELETE', false).dependencia, 'codigo');
});

test('observabilidade: uma linha por requisição com rota, módulo, status, duração e empresa — sem query string', async () => {
  _zerarMetricas();
  const linhas: Record<string, unknown>[] = [];
  const app = Fastify({ logger: { level: 'info', stream: { write: (s: string) => linhas.push(JSON.parse(s)) } }, logController: new LogController({ disableRequestLogging: true }) });
  app.decorateRequest('usuarioValidado', null);
  app.addHook('preHandler', async (req) => { (req as any).usuarioValidado = { id: 'usr_1', empresaId: 'emp_1' }; });
  registrarLogDeRequisicao(app);
  app.get('/vendas/:id', async () => ({ ok: true }));
  app.get('/quebra', async () => { throw new Error('x'); });
  app.setErrorHandler((_e, _r, reply) => reply.status(500).send({}));
  await app.inject({ method: 'GET', url: '/vendas/abc123?token=segredo-de-teste' });
  await app.inject({ method: 'GET', url: '/quebra' });
  await app.close();
  const reqs = linhas.filter((l) => l.evento === 'requisicao');
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0].rota, '/vendas/:id');
  assert.equal(reqs[0].modulo, 'vendas');
  assert.equal(reqs[0].status, 200);
  assert.equal(reqs[0].empresaId, 'emp_1');
  assert.equal(reqs[0].usuarioId, 'usr_1');
  assert.equal(typeof reqs[0].duracaoMs, 'number');
  assert.ok(reqs[0].reqId);
  assert.equal(reqs[1].status, 500);
  assert.equal(reqs[1].level, 40, '5xx vai como aviso');
  const tudo = JSON.stringify(linhas);
  assert.ok(!tudo.includes('segredo-de-teste'), 'a query string não pode ir para o log');
  assert.ok(!tudo.includes('abc123'), 'só a rota registrada, não o id da URL');
  assert.equal(fotografiaDasMetricas().janelaAtual.geral.total, 2);
});

function ipDaMaquina(): string | null {
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista ?? []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
}

test('observabilidade: chamadas a serviços externos contam por host (5xx, tempo esgotado, conexão recusada)', async (t) => {
  const ip = ipDaMaquina();
  if (!ip) return t.skip('sem interface de rede externa');
  _zerarMetricas();
  ligarMonitorDeServicosExternos();
  const srv = http.createServer((req, res) => {
    if (req.url === '/lento') return void setTimeout(() => res.end('ok'), 500);
    res.statusCode = req.url === '/falha' ? 503 : 200;
    res.end('x');
  });
  await new Promise<void>((r) => srv.listen(0, ip, r));
  const porta = (srv.address() as { port: number }).port;
  const base = `http://${ip}:${porta}`;
  await fetch(`${base}/ok?token=segredo-de-teste`).then((r) => r.text());
  await fetch(`${base}/falha`).then((r) => r.text());
  await fetch(`${base}/lento`, { signal: AbortSignal.timeout(50) }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  srv.close();
  const host = `${ip}:${porta}`;
  const x = fotografiaDasMetricas().janelaAtual.servicosExternos.find((s) => s.host === host);
  assert.ok(x, 'host aparece nas métricas');
  assert.equal(x!.total, 3);
  assert.equal(x!.erros5xx, 2, '503 + tempo esgotado contam como falha');
  assert.equal(x!.tempoEsgotado, 1);
  assert.ok(!JSON.stringify(fotografiaDasMetricas()).includes('segredo'), 'só o host, nunca o caminho');
  const alertas = alertasDaJanela({ inicio: 0, geral: { total: 0, erros4xx: 0, erros5xx: 0, somaMs: 0, maxMs: 0, faixas: [] }, rotas: new Map(), sobrecarga: 0,
    externos: new Map([['api.exemplo', { total: 6, erros5xx: 4, erros4xx: 0, somaMs: 0, maxMs: 0, faixas: [], falhasRede: 2, tempoEsgotado: 2 }]]) });
  assert.equal(alertas[0].chave, 'externo:api.exemplo');
});

test('observabilidade: promessa sem tratamento não derruba o servidor; exceção solta registra e encerra', () => {
  const script = (tipo: string) => `
    import { capturarFalhasDoProcesso } from './src/lib/monitor-processo.ts';
    capturarFalhasDoProcesso((c) => { console.log('ENCERRAR', c); process.exit(c); });
    ${tipo === 'promessa' ? "Promise.reject(new Error('falha-de-teste')); setTimeout(() => { console.log('VIVO'); process.exit(0); }, 300);" : "setTimeout(() => { throw new Error('falha-de-teste'); }, 10); setInterval(() => {}, 1000);"}
  `;
  const rodar = (tipo: string) => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script(tipo)], {
    cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 20000, env: { ...process.env, ALERTA_ERRO_EMAIL: '', ALERTA_ERRO_WEBHOOK_URL: '' },
  });
  const p = rodar('promessa');
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /promessa_sem_tratamento/);
  assert.match(p.stdout, /VIVO/);
  const e = rodar('excecao');
  assert.equal(e.status, 1, e.stderr);
  assert.match(e.stdout, /excecao_nao_capturada/);
  assert.match(e.stdout, /ENCERRAR 1/);
});
