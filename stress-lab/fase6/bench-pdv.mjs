// Fase 6 — PDV sob concorrência: todos os operadores de caixa das 5 empresas vendendo ao mesmo
// tempo por N segundos (venda real em POST /vendas, com chave de idempotência), medindo o tempo de
// cada venda. Antes de vender, garante estoque (entrada pelo próprio NEXUS) para não medir recusa
// por falta de produto. Depois confere no banco: nenhuma venda duplicada e nenhum estoque negativo.
// Uso: node fase6/bench-pdv.mjs <rotulo> [segundos=20]   Saída: fase6/resultados/<rotulo>.json
import fs from 'fs';
import crypto from 'crypto';
import { API, entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';

const rotulo = process.argv[2] ?? 'pdv';
const DURACAO = Number(process.argv[3] ?? 20) * 1000;
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]); };
const req = async (tok, metodo, rota, corpo, extra = {}) => {
  const r = await fetch(API + rota, { method: metodo, headers: { authorization: `Bearer ${tok}`, ...(corpo ? { 'content-type': 'application/json' } : {}), 'x-confirmar-valor-extra': '1', ...extra }, body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(30000) });
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, dados: d };
};

// 1) estoque garantido: 500 unidades a mais de cada produto UN em cada filial (SQL no banco do laboratório)
await pool.query(`update "Estoque" e set quantidade = e.quantidade + 500 from "Produto" p, "Empresa" em
  where p.id = e."produtoId" and em.id = p."empresaId" and em.nome like '%(LAB)%' and e.quantidade < 500`);

// 2) operadores: login e caixa aberto
const ops = [];
for (const emp of Object.values(est.empresas)) {
  for (const a of emp.atores.filter((x) => x.papel === 'caixa')) {
    const ator = { ...a, _senha: senha, empresa: { chave: emp.chave } };
    await entrar(ator, { silencioso: true });
    if (!ator.token) continue;
    let atual = await req(ator.token, 'GET', '/pdv/caixa/atual');
    let caixa = atual.dados?.caixa ?? (atual.dados?.id ? atual.dados : null);
    if (!caixa) {
      const ab = await req(ator.token, 'POST', '/pdv/caixa/abrir', { filialId: a.filial.id, fundoTroco: 100 });
      caixa = ab.dados?.caixa ?? ab.dados;
    }
    if (caixa?.id) ops.push({ emp, ator, caixaId: caixa.id, filialId: a.filial.id });
  }
}
console.log('operadores com caixa aberto:', ops.length);
const produtosUn = (emp) => emp.produtos.filter((p) => p.unidade !== 'KG');

const tempos = []; const status = {}; let falhas = 0; const chaves = [];
const fim = Date.now() + DURACAO;
await Promise.all(ops.map(async (o) => {
  const lista = produtosUn(o.emp);
  while (Date.now() < fim) {
    const itens = [...new Map(Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => lista[Math.floor(Math.random() * lista.length)]).map((p) => [p.id, p])).values()].map((p) => ({ produtoId: p.id, quantidade: 1 }));
    const chave = crypto.randomUUID(); chaves.push(chave);
    const t0 = performance.now();
    try {
      const r = await req(o.ator.token, 'POST', '/vendas', { filialId: o.filialId, caixaId: o.caixaId, itens, desconto: 0, formaPagamento: 'DINHEIRO' }, { 'x-idempotency-key': chave });
      status[r.status] = (status[r.status] ?? 0) + 1;
      if (r.status >= 400 && (status[r.status] ?? 0) <= 2) console.log('  recusa', r.status, JSON.stringify(r.dados).slice(0, 160));
    } catch (e) { falhas++; }
    tempos.push(performance.now() - t0);
  }
}));
const dup = await pool.query(`select count(*)::int n from (select "idempotencyKey" from "Venda" where "idempotencyKey" = any($1) group by 1 having count(*) > 1) x`, [chaves]);
const neg = await pool.query(`select count(*)::int n from "Estoque" e join "Produto" p on p.id = e."produtoId" join "Empresa" em on em.id = p."empresaId" where em.nome like '%(LAB)%' and e.quantidade < 0`);
const gravadas = await pool.query(`select count(*)::int n from "Venda" where "idempotencyKey" = any($1)`, [chaves]);
const res = {
  rotulo, quando: new Date().toISOString(), caixasSimultaneos: ops.length, duracaoS: DURACAO / 1000,
  vendas: tempos.length, porSegundo: Math.round((tempos.length / (DURACAO / 1000)) * 10) / 10,
  p50: pct(tempos, 0.5), p95: pct(tempos, 0.95), p99: pct(tempos, 0.99), status, falhasRede: falhas,
  vendasGravadas: gravadas.rows[0].n, chavesDuplicadas: dup.rows[0].n, estoquesNegativos: neg.rows[0].n,
};
console.log(JSON.stringify(res));
fs.mkdirSync(new URL('./resultados/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL(`./resultados/${rotulo}.json`, import.meta.url), JSON.stringify(res, null, 1));
await pool.end();
