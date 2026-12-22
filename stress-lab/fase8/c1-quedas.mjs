// Fase 8 · Cenários 1 e 2 — queda do PostgreSQL e reinício brusco do backend no meio das vendas.
// Uso: node fase8/c1-quedas.mjs banco|backend
// Todos os caixas vendem sem parar. No segundo 5 o banco é parado (ou o backend é morto com
// SIGKILL); no segundo 15 volta. Cada venda tem a sua chave de idempotência e o "caixa" reenvia a
// MESMA chave enquanto a resposta for falha de rede, 5xx ou 409 (em processamento), como faz o
// PDV com a fila offline. No fim: integridade no banco (comum.mjs → conferir).
import { pararBanco, subirBanco, matarBackend, subirBackend, esperarPronto, operadores, itensAleatorios, corpoVenda, req, garantirEstoque, fotoEstoque, conferir, salvar, dormir, uuid } from './comum.mjs';

const modo = process.argv[2] ?? 'banco';
const QUEDA_MS = 5000, VOLTA_MS = 15000, FIM_CARGA_MS = 30000, REENVIO_FINAL_MS = 30000;
await garantirEstoque();
const ops = await operadores();
console.log('caixas vendendo:', ops.length);
const antes = await fotoEstoque();

const chaves = []; const pendentes = new Map(); // chave -> { o, corpo }
const eventos = []; // { t, status, ms, fase }
const t0 = Date.now(); let fase = 'antes';
const enviar = async (o, chave, corpo) => {
  const ini = Date.now();
  const r = await req(o.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave }, 20000);
  eventos.push({ t: ini - t0, status: r.status, ms: Date.now() - ini, fase });
  return r;
};
const definitivo = (s) => (s >= 200 && s < 300) || (s >= 400 && s < 500 && s !== 409);

const controle = (async () => {
  await dormir(QUEDA_MS); fase = 'fora';
  if (modo === 'banco') pararBanco(); else matarBackend('SIGKILL');
  const caiuEm = Date.now() - t0;
  await dormir(VOLTA_MS - QUEDA_MS); fase = 'voltando';
  if (modo === 'banco') subirBanco(); else subirBackend();
  const voltouEm = Date.now() - t0;
  const prontoMs = await esperarPronto();
  fase = 'depois';
  return { caiuEm, voltouEm, prontoAposMs: prontoMs };
})();

await Promise.all(ops.map(async (o) => {
  while (Date.now() - t0 < FIM_CARGA_MS) {
    const chave = uuid(); const corpo = corpoVenda(o, itensAleatorios(o.emp)); chaves.push(chave);
    const r = await enviar(o, chave, corpo);
    if (!definitivo(r.status)) { pendentes.set(chave, { o, corpo }); await dormir(1000); }
  }
}));
const tempos = await controle;

// Reenvio final das pendentes com a MESMA chave (fila offline do PDV).
const tReenvio = Date.now(); fase = 'reenvio';
const resultadoReenvio = {};
while (pendentes.size && Date.now() - tReenvio < REENVIO_FINAL_MS) {
  for (const [chave, { o, corpo }] of [...pendentes]) {
    const r = await enviar(o, chave, corpo);
    if (definitivo(r.status)) { pendentes.delete(chave); resultadoReenvio[r.status] = (resultadoReenvio[r.status] ?? 0) + 1; }
  }
  if (pendentes.size) await dormir(1000);
}

const porFase = {};
for (const e of eventos) { const f = (porFase[e.fase] ??= { total: 0, status: {}, msMax: 0 }); f.total++; f.status[e.status] = (f.status[e.status] ?? 0) + 1; f.msMax = Math.max(f.msMax, e.ms); }
const primeiro2xxDepois = eventos.filter((e) => e.t >= tempos.voltouEm && e.status >= 200 && e.status < 300).map((e) => e.t + e.ms).sort((a, b) => a - b)[0];
const integridade = await conferir(chaves, antes);
salvar(`c1-queda-${modo}`, {
  cenario: modo === 'banco' ? 'Queda do PostgreSQL no meio das vendas' : 'Backend morto (SIGKILL) no meio das vendas',
  quando: new Date().toISOString(), caixas: ops.length, ...tempos,
  primeiraVendaOkAposVoltaMs: primeiro2xxDepois ? primeiro2xxDepois - tempos.voltouEm : null,
  vendasTentadas: chaves.length, porFase, reenvioFinal: resultadoReenvio, aindaPendentes: pendentes.size,
  integridade,
});
process.exit(0);
