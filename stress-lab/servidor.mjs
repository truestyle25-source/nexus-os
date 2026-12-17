// NEXUS STRESS LAB — servidor do painel e executor dos cenários.
// Escuta só em 127.0.0.1 (nunca publicado). Usa o backend REAL de homologação.
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFileSync, spawn } from 'child_process';
import { barramento, eventosRecentes, estatisticas, percentil, registrar, zerarEventos } from './lib/eventos.mjs';
import { controle, Encerrado } from './lib/controle.mjs';
import { resumoEmpresas, conexoesBanco } from './lib/banco.mjs';
import { API } from './lib/api.mjs';
import { reiniciarSemente, limparNomes } from './lib/dados.mjs';

const RAIZ = path.dirname(new URL(import.meta.url).pathname);
const PORTA = Number(process.env.LAB_PORTA || 4400);
const SEGREDOS = path.join(RAIZ, 'saida', 'segredos.json');

// senha única dos usuários fictícios, gerada aqui e guardada só em saida/ (fora do git)
function senhaDoLab() {
  if (fs.existsSync(SEGREDOS)) return JSON.parse(fs.readFileSync(SEGREDOS, 'utf8')).senha;
  const senha = 'Lab#' + crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(SEGREDOS, JSON.stringify({ senha }), { mode: 0o600 });
  return senha;
}

// --- cenários (um arquivo por dia simulado, executados em ordem) ---
async function carregarCenarios() {
  const dir = path.join(RAIZ, 'cenarios');
  const arquivos = fs.readdirSync(dir).filter((f) => /^dia\d+.*\.mjs$/.test(f)).sort();
  const lista = [];
  for (const f of arquivos) lista.push({ arquivo: f, ...(await import(path.join(dir, f))) });
  return lista.sort((a, b) => a.DIA - b.DIA);
}

const estado = { senha: senhaDoLab(), empresas: {}, diaAtual: null, ultimoDia: (process.env.LAB_ATE_DIA ? Number(process.env.LAB_ATE_DIA) : 99), inicio: null, fim: null };

async function rodar() {
  if (['RODANDO', 'PAUSADA', 'ENCERRANDO'].includes(controle.estado)) return;
  controle.estado = 'RODANDO'; controle.pedidoParar = false; estado.inicio = new Date().toISOString(); estado.fim = null;
  registrar({ modulo: 'laboratorio', operacao: 'Simulação iniciada', status: 'INFO' });
  try {
    for (const c of await carregarCenarios()) {
      if (c.DIA > estado.ultimoDia) break;
      if (estado.diasConcluidos?.includes(c.DIA)) continue;
      estado.diaAtual = c.DIA;
      registrar({ modulo: 'laboratorio', operacao: `Dia ${String(c.DIA).padStart(2, '0')} começou`, dataSimulada: c.DATA, status: 'INFO' });
      await c.executar(estado);
      (estado.diasConcluidos ??= []).push(c.DIA);
      registrar({ modulo: 'laboratorio', operacao: `Dia ${String(c.DIA).padStart(2, '0')} terminou`, status: 'INFO' });
    }
    controle.estado = 'CONCLUIDA';
  } catch (e) {
    if (e instanceof Encerrado) {
      // espera as chamadas que já estavam no ar terminarem
      while (controle.emAndamento > 0) await new Promise((r) => setTimeout(r, 100));
      controle.estado = 'PARADA';
      registrar({ modulo: 'laboratorio', operacao: 'Simulação encerrada com segurança (nenhuma chamada em andamento)', status: 'INFO' });
    } else {
      controle.estado = 'FALHOU';
      registrar({ modulo: 'laboratorio', operacao: 'Executor falhou', encontrado: String(e?.stack || e).slice(0, 500), status: 'ERRO' });
    }
  } finally {
    estado.fim = new Date().toISOString();
    fs.writeFileSync(path.join(RAIZ, 'saida', 'estado.json'), JSON.stringify(estado, (k, v) => (k === 'token' || k === '_senha' || k === 'senha' || k === '_ator' || k === '_def' ? undefined : v), 1));
  }
}

async function reiniciar() {
  if (['RODANDO', 'PAUSADA', 'ENCERRANDO'].includes(controle.estado)) return { erro: 'Encerre a simulação antes de reiniciar.' };
  const script = path.join(RAIZ, 'scripts', 'reiniciar-banco.sh');
  const codigo = await new Promise((ok) => spawn('bash', [script], { stdio: 'ignore', detached: true }).on('exit', ok));
  if (codigo !== 0) return { erro: `Falha ao recriar o banco (código ${codigo}).` };
  zerarEventos(); reiniciarSemente(); limparNomes();
  Object.assign(estado, { empresas: {}, diaAtual: null, diasConcluidos: [], inicio: null, fim: null });
  controle.estado = 'PARADA';
  registrar({ modulo: 'laboratorio', operacao: 'Cenário reiniciado: banco de homologação recriado vazio', status: 'INFO' });
  return { ok: true };
}

// --- métricas do backend (processo local) e do banco ---
let cpuAnterior = null;
function pidBackend() {
  try { return Number(execFileSync('pgrep', ['-f', 'node dist/server.js']).toString().trim().split('\n')[0]); } catch { return null; }
}
function metricasProcesso() {
  const pid = pidBackend();
  if (!pid) return { backend: 'fora do ar' };
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const ticks = Number(stat[11]) + Number(stat[12]);
  const agora = Date.now();
  let cpu = null;
  if (cpuAnterior && cpuAnterior.pid === pid) cpu = ((ticks - cpuAnterior.ticks) / 100) / ((agora - cpuAnterior.t) / 1000) * 100;
  cpuAnterior = { pid, ticks, t: agora };
  const rss = Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) * 1024;
  return { pid, cpuPct: cpu === null ? null : Math.round(cpu), memMB: Math.round(rss / 1048576), cargaMaquina: os.loadavg()[0].toFixed(2), nucleos: os.cpus().length };
}

async function painelEstado() {
  const [empresas, conexoes] = await Promise.all([resumoEmpresas(), conexoesBanco().catch(() => null)]);
  const atores = Object.values(estado.empresas).flatMap((e) => e.atores ?? []);
  const errosPorEmpresa = {};
  for (const ev of eventosRecentes()) if (ev.status === 'ERRO' || ev.status === 'REPROVADO') errosPorEmpresa[ev.empresa] = (errosPorEmpresa[ev.empresa] ?? 0) + 1;
  return {
    simulacao: controle.estado, diaAtual: estado.diaAtual, inicio: estado.inicio, fim: estado.fim, api: API,
    sessoesComToken: atores.filter((a) => a.token).length,
    operacoes: { total: estatisticas.total, aprovadas: estatisticas.aprovados, reprovadas: estatisticas.reprovados, erros: estatisticas.erros },
    latencia: { p50: percentil(50), p95: percentil(95), p99: percentil(99), amostras: estatisticas.latencias.length },
    processo: metricasProcesso(), conexoesBanco: conexoes,
    empresas: Array.isArray(empresas) ? empresas.map((e) => ({ ...e, chave: Object.values(estado.empresas).find((x) => x.empresaId === e.id)?.chave, errosExecutor: errosPorEmpresa[Object.values(estado.empresas).find((x) => x.empresaId === e.id)?.chave] ?? 0 })) : empresas,
  };
}

// --- HTTP ---
const json = (res, obj, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(RAIZ, 'painel', 'index.html')));
    }
    if (url.pathname === '/estado') return json(res, await painelEstado());
    // só para o robô de telas na mesma máquina: entrega o token de um usuário fictício
    if (url.pathname === '/interno/token') {
      const emp = estado.empresas[url.searchParams.get('empresa')];
      const a = emp?.atores.find((x) => x.papel === url.searchParams.get('papel') && x.token);
      return a ? json(res, { token: a.token, nome: a.nome, empresaId: emp.empresaId }) : json(res, { erro: 'sem ator' }, 404);
    }
    if (url.pathname === '/eventos/recentes') return json(res, eventosRecentes().slice(-Number(url.searchParams.get('n') || 500)));
    if (url.pathname === '/eventos/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const enviar = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      barramento.on('evento', enviar);
      req.on('close', () => barramento.off('evento', enviar));
      return;
    }
    if (req.method === 'POST') {
      const acoes = {
        '/controle/iniciar': () => { if (url.searchParams.get('ate')) estado.ultimoDia = Number(url.searchParams.get('ate')); rodar(); return { ok: true }; },
        '/controle/pausar': () => { controle.pausar(); return { ok: true }; },
        '/controle/continuar': () => { controle.continuar(); return { ok: true }; },
        '/controle/encerrar': () => { controle.encerrar(); return { ok: true }; },
        '/controle/reiniciar': () => reiniciar(),
      };
      if (acoes[url.pathname]) return json(res, await acoes[url.pathname]());
    }
    json(res, { erro: 'não encontrado' }, 404);
  } catch (e) { json(res, { erro: String(e.message) }, 500); }
});
servidor.listen(PORTA, '127.0.0.1', () => console.log(`Stress Lab em http://127.0.0.1:${PORTA} (API ${API})`));
if (process.env.LAB_AUTOINICIAR === '1') rodar();
