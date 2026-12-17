// Fase 4 — cenário 6: o banco sozinho (RLS), com o MESMO usuário de banco do servidor (nexus_app).
// Para cada empresa A: dentro de uma transação com app.empresa_id = A,
//   - em TODAS as tabelas com empresaId: nenhuma linha de outra empresa é visível;
//   - UPDATE e DELETE em linhas de outra empresa afetam 0 linhas;
//   - INSERT com empresaId de outra empresa é recusado.
// Sem contexto nenhum (app.empresa_id vazio): nenhuma linha visível.
// Tudo dentro de transações desfeitas (ROLLBACK): nada fica gravado.
import fs from 'fs';
import pg from 'pg';
import { emps, tabelasComEmpresa, salvar, contar, pool } from './comum.mjs';

const senha = fs.readFileSync('/tmp/.app_pwd', 'utf8').trim();
const app = new pg.Client({ connectionString: `postgresql://nexus_app:${encodeURIComponent(senha)}@localhost:5432/nexus_homolog` });
await app.connect();
const [{ usuario, super: ehSuper, bypass }] = (await app.query(`select current_user usuario, rolsuper super, rolbypassrls bypass from pg_roles where rolname=current_user`)).rows;
const linhas = [{ cenario: 'C6', caso: `papel do servidor no banco: ${usuario}`, resultado: !ehSuper && !bypass ? 'APROVADO' : 'REPROVADO', obs: `superusuário=${ehSuper}, ignora RLS=${bypass}` }];
const tabelas = await tabelasComEmpresa();

async function emTransacao(empresaId, fn) {
  await app.query('begin');
  try {
    if (empresaId !== null) await app.query(`select set_config('app.empresa_id', $1, true), set_config('app.escopo', '', true)`, [empresaId]);
    return await fn();
  } finally { await app.query('rollback'); }
}

// sem contexto
let visiveisSemContexto = 0; const comLinhas = [];
await emTransacao(null, async () => {
  for (const t of tabelas) { const { rows: [r] } = await app.query(`select count(*)::int n from "${t}"`); if (r.n) { visiveisSemContexto += r.n; comLinhas.push(t); } }
});
linhas.push({ cenario: 'C6', caso: `sem empresa no contexto: linhas visíveis em ${tabelas.length} tabelas`, resultado: visiveisSemContexto === 0 ? 'APROVADO' : 'REPROVADO', obs: visiveisSemContexto ? `visíveis em: ${comLinhas.join(', ')}` : '0 linhas' });

for (const A of emps) {
  const outras = emps.filter((x) => x !== A).map((x) => x.empresaId);
  let alheias = 0, proprias = 0, alteradas = 0, apagadas = 0; const onde = [];
  await emTransacao(A.empresaId, async () => {
    for (const t of tabelas) {
      const { rows: [r] } = await app.query(`select count(*) filter (where "empresaId" <> $1)::int alheias, count(*)::int total from "${t}"`, [A.empresaId]);
      alheias += r.alheias; proprias += r.total - r.alheias; if (r.alheias) onde.push(t);
    }
    for (const t of ['Produto', 'Cliente', 'Fornecedor', 'Funcionario', 'Financeiro', 'Venda', 'Caixa', 'Estoque', 'Usuario', 'Filial']) {
      await app.query('savepoint s');
      try {
        const col = t === 'Estoque' ? 'quantidade' : 'id';
        alteradas += (await app.query(`update "${t}" set "${col}" = "${col}" where "empresaId" = any($1)`, [outras])).rowCount;
        apagadas += (await app.query(`delete from "${t}" where "empresaId" = any($1)`, [outras])).rowCount;
      } catch (e) { onde.push(`${t}: ${e.message.slice(0, 60)}`); }
      await app.query('rollback to savepoint s');
    }
  });
  linhas.push({ cenario: 'C6', caso: `${A.chave}: SELECT em ${tabelas.length} tabelas`, resultado: alheias === 0 ? 'APROVADO' : 'REPROVADO', obs: `${proprias} linhas próprias, ${alheias} de outras empresas${onde.length ? ' — ' + onde.join(', ') : ''}` });
  // tabelas sem empresaId (protegidas pelo registro pai)
  let filhasAlheias = 0; const filhasOnde = [];
  await emTransacao(A.empresaId, async () => {
    for (const [t, sql] of [
      ['VendaItem', `select count(*)::int n from "VendaItem" x where not exists (select 1 from "Venda" v where v.id=x."vendaId" and v."empresaId"=$1)`],
      ['CompraItem', `select count(*)::int n from "CompraItem" x where not exists (select 1 from "Compra" v where v.id=x."compraId" and v."empresaId"=$1)`],
      ['Ferias', `select count(*)::int n from "Ferias" x where not exists (select 1 from "Funcionario" v where v.id=x."funcionarioId" and v."empresaId"=$1)`],
      ['MovimentacaoCaixa', `select count(*)::int n from "MovimentacaoCaixa" x where not exists (select 1 from "Caixa" v where v.id=x."caixaId" and v."empresaId"=$1)`],
      ['Permissao', `select count(*)::int n from "Permissao" x where not exists (select 1 from "Usuario" v where v.id=x."usuarioId" and v."empresaId"=$1)`],
    ]) { await app.query('savepoint f'); try { const { rows: [r] } = await app.query(sql, [A.empresaId]); filhasAlheias += r.n; if (r.n) filhasOnde.push(`${t}: ${r.n}`); } catch (e) { filhasOnde.push(`${t}: ${e.message.slice(0, 50)}`); await app.query('rollback to savepoint f'); } }
  });
  linhas.push({ cenario: 'C6', caso: `${A.chave}: tabelas sem empresaId (itens de venda/compra, férias, mov. de caixa, permissões)`, resultado: filhasAlheias === 0 && !filhasOnde.length ? 'APROVADO' : 'REPROVADO', obs: filhasOnde.length ? filhasOnde.join(', ') : '0 linhas de outras empresas' });
  linhas.push({ cenario: 'C6', caso: `${A.chave}: UPDATE/DELETE em 10 tabelas de outras empresas`, resultado: alteradas + apagadas === 0 ? 'APROVADO' : 'REPROVADO', obs: `${alteradas} alteradas, ${apagadas} apagadas` });
  // INSERT com empresaId de outra empresa
  for (const [t, sql] of [
    ['Fornecedor', `insert into "Fornecedor" (id, "empresaId", nome, "updatedAt") values ('f4rls'||md5(random()::text), $1, 'F4 RLS', now())`],
    ['Cliente', `insert into "Cliente" (id, "empresaId", nome, "updatedAt") values ('f4rls'||md5(random()::text), $1, 'F4 RLS', now())`],
  ]) {
    let recusado = false, msg = '';
    await emTransacao(A.empresaId, async () => { try { await app.query(sql, [outras[0]]); } catch (e) { recusado = /row-level security/.test(e.message); msg = e.message.slice(0, 90); } });
    linhas.push({ cenario: 'C6', caso: `${A.chave}: INSERT em ${t} com empresaId de outra empresa`, resultado: recusado ? 'APROVADO' : 'REPROVADO', obs: msg || 'aceito' });
  }
}
await app.end();
salvar('rls-banco', linhas);
console.log(contar(linhas));
for (const l of linhas) console.log(l.resultado, '|', l.caso, '|', l.obs);
await pool.end();
