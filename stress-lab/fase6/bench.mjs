// Fase 6 — benchmark de carga (antes/depois). Mesma mistura do Bloco E (70% leituras das
// telas mais usadas, 30% cadastro de cliente), para comparar com o laboratório de 16/12,
// e agora também: p50/p95/p99 por rota, CPU e memória do processo do servidor e conexões no banco.
// Uso: node fase6/bench.mjs <rotulo> [10,25,50,100,250]   Saída: fase6/resultados/<rotulo>.json
// Só roda contra localhost (trava em lib/api.mjs e lib/banco.mjs).
import fs from 'fs';
import { execSync } from 'child_process';
import { API, entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';

const rotulo = process.argv[2] ?? 'sem-rotulo';
const niveis = (process.argv[3] ?? '10,25,50,100,250').split(',').map(Number);
const DURACAO = Number(process.env.CARGA_S ?? 30) * 1000;
const LEITURAS = (process.env.BENCH_LEITURAS ?? '/produtos?limite=50,/dashboard/stats,/vendas?limite=50,/clientes?limite=50,/estoque?resumo=1,/financeiro?limite=50,/auth/me').split(',');
const SO_LEITURA = process.env.BENCH_SO_LEITURA === '1';

const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;

const sessoes = [];
for (const emp of Object.values(est.empresas)) {
  const a = emp.atores.find((x) => x._segredo2fa && x.papel !== 'dono') ?? emp.atores.find((x) => x.papel === 'dono');
  const ator = { ...a, _senha: senha, empresa: { chave: emp.chave } };
  await entrar(ator, { silencioso: true });
  if (ator.token) sessoes.push({ chave: emp.chave, token: ator.token });
}
if (sessoes.length < 5) { console.error('login falhou (código de 2 etapas repetido?); rode de novo em 30 s'); process.exit(1); }

const pidServidor = Number(execSync("pgrep -f 'dist/server.js' | head -1").toString().trim());
const HZ = 100;
const lerProc = () => {
  const stat = fs.readFileSync(`/proc/${pidServidor}/stat`, 'utf8').split(') ')[1].split(' ');
  const cpu = (Number(stat[11]) + Number(stat[12])) / HZ; // utime+stime em segundos
  const rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pidServidor}/status`, 'utf8'))[1]) / 1024;
  return { cpu, rss };
};
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]); };

const resultado = { rotulo, quando: new Date().toISOString(), commit: execSync('git -C /home/user/nexus-os rev-parse --short HEAD').toString().trim(), duracaoS: DURACAO / 1000, leituras: LEITURAS, soLeitura: SO_LEITURA, niveis: [] };
for (const n of niveis) {
  const tempos = []; const porRota = {}; const status = {}; let falhasRede = 0;
  let picoConexoes = 0; let picoAtivas = 0; let picoRss = 0; const amostrasRss = [];
  const p0 = lerProc(); const t0Nivel = Date.now();
  const fim = Date.now() + DURACAO;
  const vigia = setInterval(async () => {
    try {
      const r = await pool.query(`select count(*)::int n, count(*) filter (where state='active')::int ativas from pg_stat_activity where datname = current_database() and usename='nexus_app'`);
      picoConexoes = Math.max(picoConexoes, r.rows[0].n); picoAtivas = Math.max(picoAtivas, r.rows[0].ativas);
      const { rss } = lerProc(); picoRss = Math.max(picoRss, rss); amostrasRss.push(rss);
    } catch {}
  }, 1000);
  await Promise.all(Array.from({ length: n }, async (_, i) => {
    const s = sessoes[i % sessoes.length];
    let k = 0;
    while (Date.now() < fim) {
      const grava = !SO_LEITURA && (k % 10) < 3;
      const rota = grava ? 'POST /clientes' : LEITURAS[(i + k) % LEITURAS.length];
      k++;
      const t0 = performance.now();
      try {
        const r = grava
          ? await fetch(`${API}/clientes`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', 'x-confirmar-valor-extra': '1' }, body: JSON.stringify({ nome: `Cliente carga ${n}-${i}-${k} (LAB)` }), signal: AbortSignal.timeout(30000) })
          : await fetch(`${API}${rota}`, { headers: { authorization: `Bearer ${s.token}` }, signal: AbortSignal.timeout(30000) });
        await r.arrayBuffer();
        status[r.status] = (status[r.status] ?? 0) + 1;
      } catch (e) { if (!falhasRede++) console.log('  primeira falha:', e.message); }
      const ms = performance.now() - t0;
      tempos.push(ms); (porRota[rota] ??= []).push(ms);
    }
  }));
  clearInterval(vigia);
  const p1 = lerProc(); const segs = (Date.now() - t0Nivel) / 1000;
  const total = tempos.length;
  const erros = Object.entries(status).filter(([c]) => Number(c) >= 400).reduce((t, [, v]) => t + v, 0);
  const linha = {
    usuarios: n, requisicoes: total, porSegundo: Math.round(total / (DURACAO / 1000)),
    p50: pct(tempos, 0.5), p95: pct(tempos, 0.95), p99: pct(tempos, 0.99),
    status, erros, falhasRede,
    cpuServidorPct: Math.round(((p1.cpu - p0.cpu) / segs) * 100), // 100% = 1 núcleo inteiro
    memoriaMbMedia: Math.round(amostrasRss.reduce((a, b) => a + b, 0) / Math.max(1, amostrasRss.length)), memoriaMbPico: Math.round(picoRss),
    conexoesBancoPico: picoConexoes, conexoesAtivasPico: picoAtivas,
    rotas: Object.fromEntries(Object.entries(porRota).map(([r, t]) => [r, { n: t.length, p50: pct(t, 0.5), p95: pct(t, 0.95), p99: pct(t, 0.99) }])),
  };
  resultado.niveis.push(linha);
  const { rotas, ...resumo } = linha; console.log(JSON.stringify(resumo));
  const h = await fetch(`${API}/health/ready`).then((r) => r.status).catch(() => 'sem resposta');
  console.log('  saúde depois do nível:', h);
  await new Promise((r) => setTimeout(r, 5000));
}
fs.mkdirSync(new URL('./resultados/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL(`./resultados/${rotulo}.json`, import.meta.url), JSON.stringify(resultado, null, 1));
await pool.end();
