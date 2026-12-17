// Confere no banco, de forma independente, o que o executor diz ter criado no Dia 01.
import fs from 'fs'; import pg from 'pg';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const db = new pg.Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/nexus_homolog' }); await db.connect();
const linhas = []; let falhas = 0;
const conf = (empresa, item, esperado, banco) => { const ok = String(esperado) === String(banco); if (!ok) falhas++; linhas.push({ empresa, item, esperado, banco, resultado: ok ? 'APROVADO' : 'REPROVADO' }); };
for (const e of Object.values(est.empresas)) {
  const q = async (sql) => Number((await db.query(sql, [e.empresaId])).rows[0].n);
  conf(e.chave, 'funcionários', e.def.equipe.length, await q('select count(*) n from "Funcionario" where "empresaId"=$1'));
  conf(e.chave, 'filiais', e.def.filiais.length, await q('select count(*) n from "Filial" where "empresaId"=$1'));
  conf(e.chave, 'usuários', e.def.equipe.filter((m) => m.cargoUsuario).length, await q('select count(*) n from "Usuario" where "empresaId"=$1'));
  conf(e.chave, 'gerentes e supervisores com 2 etapas ligado', e.def.equipe.filter((m) => ['GESTOR', 'SUPERVISOR'].includes(m.cargoUsuario)).length, await q('select count(*) n from "Usuario" where "empresaId"=$1 and "doisFatoresAtivoEm" is not null'));
  conf(e.chave, 'funcionários ligados a usuário', e.def.equipe.filter((m) => m.cargoUsuario).length, await q('select count(*) n from "Funcionario" where "empresaId"=$1 and "usuarioId" is not null'));
  conf(e.chave, 'fornecedores', 3, await q('select count(*) n from "Fornecedor" where "empresaId"=$1'));
  conf(e.chave, 'clientes', 10, await q('select count(*) n from "Cliente" where "empresaId"=$1'));
  conf(e.chave, 'produtos', e.produtos.length + (e.def.grade ? Object.values(e.def.categorias).flat().length : 0), await q('select count(*) n from "Produto" where "empresaId"=$1'));
  // estoque de cada produto em cada filial = o que foi lançado
  let difs = 0;
  for (const p of e.produtos) for (const [filialId, qtd] of Object.entries(p.estoqueInicial ?? {})) {
    const r = await db.query('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [p.id, filialId]);
    if (Number(r.rows[0]?.quantidade) !== qtd) difs++;
  }
  conf(e.chave, 'saldos de estoque divergentes do lançado', 0, difs);
  conf(e.chave, 'movimentações sem histórico (saldo>0 sem movimento)', 0, await q('select count(*) n from "Estoque" s where s."empresaId"=$1 and s.quantidade>0 and not exists (select 1 from "EstoqueMovimentacao" m where m."produtoId"=s."produtoId" and m."filialId"=s."filialId")'));
  conf(e.chave, 'funcionários de outra empresa ligados a usuário daqui', 0, await q('select count(*) n from "Funcionario" f join "Usuario" u on u.id=f."usuarioId" where f."empresaId"=$1 and u."empresaId"<>f."empresaId"'));
}
await db.end();
fs.writeFileSync(new URL('../saida/conferencia-dia01.json', import.meta.url), JSON.stringify(linhas, null, 1));
console.table(linhas); console.log('falhas', falhas);
