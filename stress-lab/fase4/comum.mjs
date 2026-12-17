// Fase 4 — utilidades comuns: login dos atores do laboratório, ids de outra empresa,
// "impressão digital" dos dados de cada empresa (para provar que nada foi alterado).
// Só homologação local (lib/api.mjs e lib/banco.mjs travam em localhost).
import fs from 'fs';
import { entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';

export const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
export const emps = Object.values(est.empresas);
export const q = async (sql, p) => (await pool.query(sql, p)).rows;
export { pool };

/** Faz login de um ator (com 2 etapas quando for gestor). Devolve null se não conseguir. */
export async function logar(emp, filtro) {
  const a = emp.atores.find(filtro); if (!a) return null;
  const ator = { ...a, _senha: senha, empresa: { chave: emp.chave }, filial: a.filial };
  await entrar(ator, { silencioso: true });
  return ator.token ? ator : null;
}
export const gestorDe = (emp) => logar(emp, (x) => x._segredo2fa && ['gerente', 'administrador'].includes(x.papel));

let _tabelas;
/** Tabelas com coluna empresaId (todas as que o RLS protege por empresa). */
export async function tabelasComEmpresa() {
  _tabelas ??= (await q(`select table_name t from information_schema.columns where table_schema='public' and column_name='empresaId' and table_name in (select tablename from pg_tables where schemaname='public') order by 1`)).map((r) => r.t);
  return _tabelas;
}

/** Impressão digital: por tabela, quantidade + md5 de todas as linhas da empresa. */
export async function digital(empresaId) {
  const out = {};
  for (const t of await tabelasComEmpresa()) {
    if (['Auditoria', 'SessaoLogin', 'LoginAttempt', 'RateLimitJanela', 'IdempotencyKey', 'TokenRevogado', 'AIEvento', 'AIConsumo'].includes(t)) continue; // registros de acesso mudam a cada chamada
    const [r] = await q(`select count(*)::int n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from "${t}" x where "empresaId"=$1`, [empresaId]);
    out[t] = `${r.n}:${r.h}`;
  }
  return out;
}
export function diferencas(antes, depois) {
  return Object.keys({ ...antes, ...depois }).filter((t) => antes[t] !== depois[t]);
}

/** Um id de cada tabela da empresa (para usar como "id de outra empresa"). */
export async function idsDaEmpresa(empresaId) {
  const ids = { Empresa: empresaId };
  for (const t of await tabelasComEmpresa()) {
    const [r] = await q(`select id from "${t}" where "empresaId"=$1 order by id limit 1`, [empresaId]).catch(() => [undefined]);
    if (r?.id) ids[t] = r.id;
  }
  // valores que não são id mas apontam para um registro (código de barras/SKU, vale-troca, txid do PIX, chave de idempotência)
  const um = async (sql) => (await q(sql, [empresaId]).catch(() => []))[0]?.v;
  const extras = {
    'Produto.sku': await um(`select coalesce(sku, "codigoBarras") v from "Produto" where "empresaId"=$1 and coalesce(sku, "codigoBarras") is not null order by id limit 1`),
    'ValeTroca.codigo': await um(`select codigo v from "ValeTroca" where "empresaId"=$1 limit 1`),
    'PixCobranca.txid': await um(`select txid v from "PixCobranca" where "empresaId"=$1 limit 1`),
    Ferias: await um(`select fe.id v from "Ferias" fe join "Funcionario" f on f.id=fe."funcionarioId" where f."empresaId"=$1 limit 1`), // Ferias não tem empresaId
    'IdempotencyKey.key': await um(`select key v from "IdempotencyKey" where "empresaId"=$1 limit 1`),
  };
  for (const [k, v] of Object.entries(extras)) if (v) ids[k] = v;
  return ids;
}

/** Conjunto de ids da empresa para procurar vazamento em respostas (empresa, filiais e amostra de cada tabela). */
export async function marcasDaEmpresa(empresaId) {
  const marcas = new Set([empresaId]);
  for (const t of await tabelasComEmpresa()) {
    const rs = await q(`select id from "${t}" where "empresaId"=$1 order by id limit 40`, [empresaId]).catch(() => []);
    for (const r of rs) if (typeof r.id === 'string' && r.id.length >= 20) marcas.add(r.id);
  }
  for (const r of await q(`select id from "Filial" where "empresaId"=$1`, [empresaId])) marcas.add(r.id);
  return marcas;
}
export function vazou(texto, marcas) {
  for (const m of marcas) if (texto.includes(m)) return m;
  return null;
}

export function contar(linhas) {
  return linhas.reduce((t, l) => ((t[l.resultado] = (t[l.resultado] ?? 0) + 1), t), {});
}
export function salvar(nome, dados) {
  fs.mkdirSync(new URL('./saida/', import.meta.url), { recursive: true });
  fs.writeFileSync(new URL(`./saida/${nome}.json`, import.meta.url), JSON.stringify(dados, null, 1));
}
