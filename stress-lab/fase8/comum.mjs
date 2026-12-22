// Fase 8 — utilidades comuns dos cenários de resiliência (só laboratório local).
// Controla o Postgres e o backend do laboratório e confere a integridade no banco.
import fs from 'fs';
import crypto from 'crypto';
import { execSync, spawn } from 'child_process';
import { API, entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';

export { pool, API };
// Conexão ociosa derrubada pela queda proposital do banco: o pool reconecta sozinho.
pool.on('error', () => {});
export const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
export const uuid = () => crypto.randomUUID();

export async function req(tok, metodo, rota, corpo, extra = {}, timeoutMs = 30000) {
  try {
    const r = await fetch(API + rota, { method: metodo, headers: { authorization: `Bearer ${tok}`, ...(corpo ? { 'content-type': 'application/json' } : {}), 'x-confirmar-valor-extra': '1', ...extra }, body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { d = t; }
    return { status: r.status, dados: d };
  } catch (e) { return { status: 0, dados: String(e?.name || e) }; }
}

// --- Postgres do laboratório (/tmp/pgdata, porta 5432) ---
const PG = '/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata';
export function pararBanco() { execSync(`su postgres -c "${PG} stop -m fast"`, { stdio: 'ignore' }); }
export function subirBanco() { execSync(`su postgres -c "${PG} -o '-p 5432 -c max_connections=300' -l /tmp/pg.log start"`, { stdio: 'ignore' }); }

// --- backend do laboratório (dist/server.js, porta 4333) ---
export function pidBackend() { try { return Number(execSync('pgrep -f "node dist/server.js"').toString().trim().split('\n')[0]); } catch { return null; } }
export function matarBackend(sinal = 'SIGKILL') { const p = pidBackend(); if (p) process.kill(p, sinal); return p; }
export function subirBackend() {
  const env = execSync('bash -c ". /root/lab/env.sh && env"').toString().split('\n').reduce((o, l) => { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1); return o; }, {});
  const out = fs.openSync('/root/lab/server.log', 'a');
  spawn('node', ['dist/server.js'], { cwd: '/home/user/nexus-os/backend', env, detached: true, stdio: ['ignore', out, out] }).unref();
}
export async function esperarPronto(limiteMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < limiteMs) {
    try { const r = await fetch(API + '/health/ready', { signal: AbortSignal.timeout(2000) }); if (r.status === 200) return Date.now() - t0; } catch { /* ainda subindo */ }
    await dormir(200);
  }
  return null;
}

// --- operadores de caixa com caixa aberto ---
export async function operadores(max = 99) {
  const ops = [];
  for (const emp of Object.values(est.empresas)) {
    for (const a of emp.atores.filter((x) => x.papel === 'caixa')) {
      if (ops.length >= max) break;
      const ator = { ...a, _senha: senha, empresa: { chave: emp.chave } };
      await entrar(ator, { silencioso: true });
      if (!ator.token) continue;
      const atual = await req(ator.token, 'GET', '/pdv/caixa/atual');
      let caixa = atual.dados?.caixa ?? (atual.dados?.id ? atual.dados : null);
      if (!caixa) { const ab = await req(ator.token, 'POST', '/pdv/caixa/abrir', { filialId: a.filial.id, fundoTroco: 100 }); caixa = ab.dados?.caixa ?? ab.dados; }
      if (caixa?.id) ops.push({ emp, ator, caixaId: caixa.id, filialId: a.filial.id });
    }
  }
  return ops;
}
export const produtosUn = (emp) => emp.produtos.filter((p) => p.unidade !== 'KG');
export function itensAleatorios(emp) {
  const lista = produtosUn(emp);
  return [...new Map(Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => lista[Math.floor(Math.random() * lista.length)]).map((p) => [p.id, p])).values()].map((p) => ({ produtoId: p.id, quantidade: 1 }));
}
export const corpoVenda = (o, itens) => ({ filialId: o.filialId, caixaId: o.caixaId, itens, desconto: 0, formaPagamento: 'DINHEIRO' });

export async function garantirEstoque() {
  await pool.query(`update "Estoque" e set quantidade = e.quantidade + 500 from "Produto" p, "Empresa" em
    where p.id = e."produtoId" and em.id = p."empresaId" and em.nome like '%(LAB)%' and e.quantidade < 500`);
}
export async function fotoEstoque() {
  const r = await pool.query(`select e."produtoId"||'|'||e."filialId" k, e.quantidade::numeric q from "Estoque" e join "Produto" p on p.id=e."produtoId" join "Empresa" em on em.id=p."empresaId" where em.nome like '%(LAB)%'`);
  return new Map(r.rows.map((x) => [x.k, Number(x.q)]));
}

/**
 * Integridade depois de um cenário. `chaves` = todas as chaves de idempotência usadas.
 * Confere: nenhuma chave com 2 vendas; toda venda tem itens e receita no financeiro;
 * chave CONFIRMADA aponta para venda existente; estoque = antes − itens vendidos; nenhum negativo.
 */
export async function conferir(chaves, estoqueAntes) {
  const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
  const vendas = await q(`select id, "idempotencyKey" k, status from "Venda" where "idempotencyKey" = any($1)`, [chaves]);
  const dup = await q(`select "idempotencyKey" k, count(*)::int n from "Venda" where "idempotencyKey" = any($1) group by 1 having count(*) > 1`, [chaves]);
  const ids = vendas.map((v) => v.id);
  const semItens = await q(`select v.id from "Venda" v where v.id = any($1) and not exists (select 1 from "VendaItem" i where i."vendaId"=v.id)`, [ids]);
  const semReceita = await q(`select v.id from "Venda" v where v.id = any($1) and v.status <> 'CANCELADA' and not exists (select 1 from "Financeiro" f where f."vendaId"=v.id)`, [ids]);
  const chavesConf = await q(`select k.key, k."vendaId", k.status from "IdempotencyKey" k where k.key = any($1)`, [chaves]);
  const confSemVenda = chavesConf.filter((c) => c.status === 'CONFIRMADA' && !ids.includes(c.vendaId));
  const vendaSemChaveConf = vendas.filter((v) => !chavesConf.some((c) => c.key === v.k && c.status === 'CONFIRMADA'));
  const presas = chavesConf.filter((c) => c.status === 'PROCESSANDO').length;
  const itens = await q(`select i."produtoId"||'|'||v."filialId" k, sum(i.quantidade)::numeric q from "VendaItem" i join "Venda" v on v.id=i."vendaId" where v.id = any($1) and v.status <> 'CANCELADA' group by 1`, [ids]);
  const depois = await fotoEstoque();
  const estoqueErrado = [];
  for (const it of itens) {
    const esperado = (estoqueAntes.get(it.k) ?? 0) - Number(it.q);
    const real = depois.get(it.k);
    if (real === undefined || Math.abs(real - esperado) > 1e-6) estoqueErrado.push({ k: it.k, esperado, real });
  }
  const negativos = [...depois.values()].filter((x) => x < 0).length;
  return {
    vendasGravadas: vendas.length, chavesComDuasVendas: dup.length, vendasSemItens: semItens.length,
    vendasSemReceita: semReceita.length, chaveConfirmadaSemVenda: confSemVenda.length,
    vendaSemChaveConfirmada: vendaSemChaveConf.length, chavesPresasProcessando: presas,
    estoqueDivergente: estoqueErrado.length, exemplosEstoqueDivergente: estoqueErrado.slice(0, 3), estoquesNegativos: negativos,
    ok: dup.length === 0 && semItens.length === 0 && semReceita.length === 0 && confSemVenda.length === 0 && vendaSemChaveConf.length === 0 && estoqueErrado.length === 0 && negativos === 0,
  };
}

export function salvar(nome, obj) {
  fs.mkdirSync(new URL('./resultados/', import.meta.url), { recursive: true });
  fs.writeFileSync(new URL(`./resultados/${nome}.json`, import.meta.url), JSON.stringify(obj, null, 1));
  console.log(nome, JSON.stringify(obj).slice(0, 1500));
}
