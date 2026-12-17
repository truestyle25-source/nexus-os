// Fase 4 — semente para a varredura: cria UM registro mínimo (direto no banco de homologação,
// como superusuário local) em cada tabela que ainda não tem nenhum registro nas empresas do lab,
// para que toda rota com :id possa ser atacada com um id real de outra empresa.
// Ids começam com "f4seed" (fáceis de achar e apagar). Uso: node fase4/semear-vitima.mjs <CHAVE> <Tabela...>
import crypto from 'crypto';
import { emps, q, pool } from './comum.mjs';

const [chave, ...tabelas] = process.argv.slice(2);
const V = emps.find((e) => e.chave === chave); if (!V) throw new Error('empresa?');
const novoId = () => 'f4seed' + crypto.randomBytes(10).toString('hex').slice(0, 19);

async function colunas(t) {
  return q(`select c.column_name n, c.data_type tipo, c.udt_name udt, c.is_nullable='YES' nulo, c.column_default def
            from information_schema.columns c where c.table_schema='public' and c.table_name=$1 order by c.ordinal_position`, [t]);
}
async function fks(t) {
  return q(`select a.attname col, cl2.relname alvo from pg_constraint k join pg_class cl on cl.oid=k.conrelid join pg_class cl2 on cl2.oid=k.confrelid
            join pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1] where k.contype='f' and cl.relname=$1`, [t]);
}
async function uniques(t) {
  return (await q(`select a.attname col from pg_index i join pg_class cl on cl.oid=i.indrelid join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
            where cl.relname=$1 and i.indisunique`, [t])).map((r) => r.col);
}
const feitos = {};
async function idEm(t, profundidade = 0) {
  if (feitos[t]) return feitos[t];
  const cols = await colunas(t);
  const temEmpresa = cols.some((c) => c.n === 'empresaId');
  if (t === 'Empresa') return V.empresaId;
  if (temEmpresa) { const [r] = await q(`select id from "${t}" where "empresaId"=$1 limit 1`, [V.empresaId]); if (r) return (feitos[t] = r.id); }
  else { const [r] = await q(`select id from "${t}" limit 1`).catch(() => []); if (r && profundidade > 0) return (feitos[t] = r.id); }
  if (profundidade > 6) throw new Error(`profundidade em ${t}`);
  const ref = Object.fromEntries((await fks(t)).map((f) => [f.col, f.alvo]));
  const unicos = await uniques(t);
  const valores = {}; 
  for (const c of cols) {
    if (c.n === 'id') { valores.id = novoId(); continue; }
    if (c.n === 'empresaId') { valores.empresaId = V.empresaId; continue; }
    if (c.n === 'filialId') { valores.filialId = V.filiais[0].id; continue; }
    if (c.nulo || c.def != null) continue;
    if (ref[c.n]) { valores[c.n] = await idEm(ref[c.n], profundidade + 1); continue; }
    if (c.tipo === 'USER-DEFINED') { const [e] = await q(`select enumlabel v from pg_enum e join pg_type ty on ty.oid=e.enumtypid where ty.typname=$1 order by enumsortorder limit 1`, [c.udt]); valores[c.n] = e.v; continue; }
    if (c.tipo === 'ARRAY') { valores[c.n] = '{}'; continue; }
    if (/char|text/.test(c.tipo)) { valores[c.n] = unicos.includes(c.n) ? 'F4' + crypto.randomBytes(6).toString('hex') : 'LAB F4 ' + c.n; continue; }
    if (/int|numeric|double|real/.test(c.tipo)) { valores[c.n] = 1; continue; }
    if (/timestamp|date/.test(c.tipo)) { valores[c.n] = new Date(); continue; }
    if (c.tipo === 'boolean') { valores[c.n] = false; continue; }
    if (/json/.test(c.tipo)) { valores[c.n] = '{}'; continue; }
    throw new Error(`${t}.${c.n}: tipo ${c.tipo}`);
  }
  // completa FKs opcionais que a rota usa para achar o pai (ex.: compraId, fornecedorId, chamadoId)
  for (const [col, alvo] of Object.entries(ref)) if (!(col in valores) && /^(compra|fornecedor|chamado|cotacao|comanda|contrato|crediarioContrato|treinamento|folha|funcionario|caixa|conversa|execucao|produto|cliente)Id$/.test(col)) valores[col] = await idEm(alvo, profundidade + 1).catch(() => undefined);
  for (const k of Object.keys(valores)) if (valores[k] === undefined) delete valores[k];
  const ks = Object.keys(valores);
  await q(`insert into "${t}" (${ks.map((k) => `"${k}"`).join(',')}) values (${ks.map((_, i) => `$${i + 1}`).join(',')})`, ks.map((k) => valores[k]));
  console.log('semeado', t, valores.id);
  return (feitos[t] = valores.id);
}
for (const t of tabelas) { try { await idEm(t); } catch (e) { console.log('FALHOU', t, e.message.slice(0, 200)); } }
await pool.end();
