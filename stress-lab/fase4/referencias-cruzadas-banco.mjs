// Fase 4 — cenário 5 (parte banco): em TODA chave estrangeira entre duas tabelas que têm empresaId,
// conta linhas cujo pai é de outra empresa (ex.: item de venda da empresa A apontando para produto da B).
// O RLS não impede isso sozinho (a checagem de chave estrangeira do Postgres não passa pelo RLS),
// então a regra tem de estar no código. Esperado: 0 em todas.
import { q, pool, salvar } from './comum.mjs';

const fks = await q(`
  select cl.relname filho, a.attname col, cl2.relname pai, a2.attname colpai
  from pg_constraint k
  join pg_class cl on cl.oid=k.conrelid join pg_class cl2 on cl2.oid=k.confrelid
  join pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1]
  join pg_attribute a2 on a2.attrelid=k.confrelid and a2.attnum=k.confkey[1]
  where k.contype='f' and array_length(k.conkey,1)=1
    and exists (select 1 from information_schema.columns c where c.table_name=cl.relname and c.column_name='empresaId')
    and exists (select 1 from information_schema.columns c where c.table_name=cl2.relname and c.column_name='empresaId')
    and a.attname <> 'empresaId'
  order by 1,2`);
const linhas = [];
for (const f of fks) {
  const [r] = await q(`select count(*)::int n from "${f.filho}" x join "${f.pai}" p on p."${f.colpai}"=x."${f.col}" where p."empresaId" is distinct from x."empresaId" and x."empresaId" is not null and p."empresaId" is not null`);
  linhas.push({ cenario: 'C5-banco', ligacao: `${f.filho}.${f.col} → ${f.pai}`, cruzadas: r.n, resultado: r.n === 0 ? 'APROVADO' : 'REPROVADO' });
}
// tabelas SEM empresaId (VendaItem, CompraItem, Ferias, MovimentacaoCaixa...): os pais apontados
// por uma mesma linha têm de ser todos da mesma empresa.
const semEmpresa = await q(`
  select cl.relname filho, a.attname col, cl2.relname pai, a2.attname colpai
  from pg_constraint k join pg_class cl on cl.oid=k.conrelid join pg_class cl2 on cl2.oid=k.confrelid
  join pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1]
  join pg_attribute a2 on a2.attrelid=k.confrelid and a2.attnum=k.confkey[1]
  where k.contype='f' and array_length(k.conkey,1)=1 and cl.relnamespace='public'::regnamespace
    and not exists (select 1 from information_schema.columns c where c.table_name=cl.relname and c.column_name='empresaId')
    and exists (select 1 from information_schema.columns c where c.table_name=cl2.relname and c.column_name='empresaId')`);
const porFilho = {}; for (const f of semEmpresa) (porFilho[f.filho] ??= []).push(f);
for (const [filho, lista] of Object.entries(porFilho)) {
  for (let i = 0; i < lista.length; i++) for (let j = i + 1; j < lista.length; j++) {
    const a = lista[i], b = lista[j];
    const [r] = await q(`select count(*)::int n from "${filho}" x join "${a.pai}" p1 on p1."${a.colpai}"=x."${a.col}" join "${b.pai}" p2 on p2."${b.colpai}"=x."${b.col}" where p1."empresaId" is distinct from p2."empresaId"`);
    linhas.push({ cenario: 'C5-banco', ligacao: `${filho}: ${a.col}→${a.pai} x ${b.col}→${b.pai}`, cruzadas: r.n, resultado: r.n === 0 ? 'APROVADO' : 'REPROVADO' });
  }
}
// ligações sem chave estrangeira no banco (conferidas à mão)
for (const [nome, sql] of [
  ['VendaItem: vendaId→Venda x produtoId→Produto (sem FK no banco)', `select count(*)::int n from "VendaItem" i join "Venda" v on v.id=i."vendaId" join "Produto" p on p.id=i."produtoId" where v."empresaId"<>p."empresaId"`],
]) { const [r] = await q(sql); linhas.push({ cenario: 'C5-banco', ligacao: nome, cruzadas: r.n, resultado: r.n === 0 ? 'APROVADO' : 'REPROVADO' }); }
salvar('referencias-cruzadas-banco', linhas);
console.log(linhas.length, 'ligações conferidas;', linhas.filter((l) => l.cruzadas).length, 'com referência cruzada');
for (const l of linhas.filter((x) => x.cruzadas)) console.log(l);
await pool.end();
