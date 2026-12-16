// Bloco E — carga progressiva: N usuários simultâneos por 30 s, nas 5 empresas.
// Mistura: 70% leituras das telas mais usadas, 30% gravações leves (cliente novo).
// Uso: node bloco-e/carga.mjs 10,25,50,100,250   Saída: saida/carga.json
import fs from 'fs';
import { API, entrar } from '../lib/api.mjs';
import { conexoesBanco, pool } from '../lib/banco.mjs';

const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const niveis = (process.argv[2] ?? '10,25,50,100,250').split(',').map(Number);
const DURACAO = Number(process.env.CARGA_S ?? 30) * 1000;
const LEITURAS = ['/produtos?limite=50', '/dashboard/stats', '/vendas?limite=50', '/clientes?limite=50', '/estoque?resumo=1', '/financeiro?limite=50', '/auth/me'];

// uma sessão por empresa (tokens reaproveitados pelos usuários virtuais da empresa)
const sessoes = [];
for (const emp of Object.values(est.empresas)) {
  const a = emp.atores.find((x) => x._segredo2fa && x.papel !== 'dono') ?? emp.atores.find((x) => x.papel === 'dono');
  const ator = { ...a, _senha: senha, empresa: { chave: emp.chave } };
  await entrar(ator, { silencioso: true });
  if (ator.token) sessoes.push({ chave: emp.chave, token: ator.token });
}

if (sessoes.length < 5) { console.error('login falhou (código de 2 etapas repetido?); rode de novo em 30 s'); process.exit(1); }
console.log('sessões:', sessoes.map((s) => s.chave).join(','));
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const resultado = [];
for (const n of niveis) {
  const tempos = []; const status = {}; let falhasRede = 0; let picoConexoes = 0;
  const fim = Date.now() + DURACAO;
  const vigia = setInterval(async () => { try { const c = await conexoesBanco(); picoConexoes = Math.max(picoConexoes, c.n ?? 0); } catch {} }, 1000);
  await Promise.all(Array.from({ length: n }, async (_, i) => {
    const s = sessoes[i % sessoes.length];
    let k = 0;
    while (Date.now() < fim) {
      const grava = (k++ % 10) < 3;
      const t0 = performance.now();
      try {
        const r = grava
          ? await fetch(`${API}/clientes`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', 'x-confirmar-valor-extra': '1' }, body: JSON.stringify({ nome: `Cliente carga ${n}-${i}-${k} (LAB)` }), signal: AbortSignal.timeout(30000) })
          : await fetch(`${API}${LEITURAS[(i + k) % LEITURAS.length]}`, { headers: { authorization: `Bearer ${s.token}` }, signal: AbortSignal.timeout(30000) });
        await r.arrayBuffer();
        status[r.status] = (status[r.status] ?? 0) + 1;
      } catch (e) { if (!falhasRede++) console.log("  primeira falha:", e.message); }
      tempos.push(performance.now() - t0);
    }
  }));
  clearInterval(vigia);
  const total = tempos.length; const erros5xx = Object.entries(status).filter(([c]) => c >= 500).reduce((t, [, v]) => t + v, 0);
  const linha = { usuarios: n, requisicoes: total, porSegundo: Math.round(total / (DURACAO / 1000)), p50: Math.round(pct(tempos, 0.5)), p95: Math.round(pct(tempos, 0.95)), p99: Math.round(pct(tempos, 0.99)), status, falhasRede, erros5xx, picoConexoesBanco: picoConexoes };
  resultado.push(linha); console.log(JSON.stringify(linha));
  const h = await fetch(`${API}/health/ready`).then((r) => r.status).catch(() => 'sem resposta');
  console.log('  saúde depois do nível:', h);
  await new Promise((r) => setTimeout(r, 5000));
}
fs.writeFileSync(new URL('../saida/carga.json', import.meta.url), JSON.stringify(resultado, null, 1));
await pool.end();
