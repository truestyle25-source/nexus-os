// Confere no banco, de forma independente, cada caixa e cada venda que o laboratório fez,
// e o estoque final de cada produto (inicial − vendido). Saída: saida/conferencia-caixas.json
import fs from 'fs'; import pg from 'pg';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const db = new pg.Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/nexus_homolog' }); await db.connect();
const linhas = []; let falhas = 0;
const conf = (empresa, item, esperado, banco, tol = 0.009) => {
  const ok = typeof esperado === 'number' ? Math.abs(esperado - Number(banco)) <= tol : String(esperado) === String(banco);
  if (!ok) falhas++; linhas.push({ empresa, item, esperado, banco, resultado: ok ? 'APROVADO' : 'REPROVADO' });
};
for (const e of Object.values(est.empresas)) {
  const vendidoPorProdutoFilial = new Map();
  for (const c of e.caixasFechados ?? []) {
    const r = (await db.query('select status, "fundoTroco", saldo, "valorContado", diferenca, "filialId" from "Caixa" where id=$1', [c.id])).rows[0];
    const rotulo = `${c.rotulo} (${c.operador})`;
    conf(e.chave, `${rotulo}: dinheiro esperado na gaveta`, c.dinheiroEsperado, r.saldo);
    conf(e.chave, `${rotulo}: valor contado gravado`, c.fechado.contado, r.valorContado);
    conf(e.chave, `${rotulo}: diferença = contado − esperado`, c.fechado.contado - c.dinheiroEsperado, r.diferenca ?? 0);
    const dv = Number((await db.query('select count(*) n from "DivergenciaCaixa" where "caixaId"=$1', [c.id])).rows[0].n);
    conf(e.chave, `${rotulo}: divergência para o gerente (só acima de R$ 5,00)`, Math.abs(c.fechado.contado - c.dinheiroEsperado) > 5.001 ? 1 : 0, dv);
    conf(e.chave, `${rotulo}: status não é ABERTO`, true, r.status !== 'ABERTO');
    const vs = (await db.query(`select count(*) n, coalesce(sum(total) filter (where status::text<>'CANCELADA'),0) t from "Venda" where "caixaId"=$1`, [c.id])).rows[0];
    conf(e.chave, `${rotulo}: quantidade de vendas`, c.vendas.length, vs.n);
    conf(e.chave, `${rotulo}: soma das vendas não canceladas`, c.vendas.filter((v) => !v.cancelada).reduce((t, v) => t + v.total, 0), vs.t);
    for (const v of c.vendas) if (!v.cancelada && !v.devolvida) for (const i of v.itens) {
      const k = `${i.produtoId}|${r.filialId}`; vendidoPorProdutoFilial.set(k, (vendidoPorProdutoFilial.get(k) ?? 0) + i.quantidade);
    }
  }
  // estoque: inicial − vendido, produto a produto, filial a filial
  let difs = 0; const exemplos = [];
  for (const p of e.produtos.filter((x) => !x.ajustado)) for (const [filialId, ini] of Object.entries(p.estoqueInicial ?? {})) {
    const comprado = Number((await db.query(`select coalesce(sum(coalesce(i."quantidadeBase", i.quantidade)),0) n from "CompraItem" i join "Compra" c on c.id=i."compraId" where i."produtoId"=$1 and c."filialId"=$2 and c.status::text='RECEBIDA'`, [p.id, filialId])).rows[0].n);
    const esperado = Math.round((ini + comprado - (vendidoPorProdutoFilial.get(`${p.id}|${filialId}`) ?? 0)) * 1000) / 1000;
    const q = Number((await db.query('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [p.id, filialId])).rows[0]?.quantidade);
    if (Math.abs(q - esperado) > 0.0005) { difs++; if (exemplos.length < 3) exemplos.push(`${p.nome}: esperado ${esperado}, banco ${q}`); }
  }
  conf(e.chave, 'produtos com saldo ≠ inicial + comprado − vendido', 0, difs + (exemplos.length ? ` (${exemplos.join('; ')})` : ''));
  conf(e.chave, 'vendas duplicadas pela mesma chave de idempotência', 0, Number((await db.query('select count(*) n from (select "key" from "IdempotencyKey" where "empresaId"=$1 group by "key" having count(*)>1) x', [e.empresaId]).catch(() => ({ rows: [{ n: 'tabela sem coluna chave' }] }))).rows[0].n));
  conf(e.chave, 'vendas sem baixa de estoque (sem movimentação VENDA)', 0, Number((await db.query(`select count(*) n from "Venda" v where v."empresaId"=$1 and not exists (select 1 from "EstoqueMovimentacao" m where m."empresaId"=v."empresaId" and m.documento=v.id)`, [e.empresaId]).catch((x) => ({ rows: [{ n: 'consulta: ' + x.message.slice(0, 60) }] }))).rows[0].n));
  conf(e.chave, 'saldos negativos', 0, Number((await db.query('select count(*) n from "Estoque" where "empresaId"=$1 and quantidade<0', [e.empresaId])).rows[0].n));
}
await db.end();
fs.writeFileSync(new URL('../saida/conferencia-caixas.json', import.meta.url), JSON.stringify(linhas, null, 1));
const resumo = {}; for (const l of linhas) { resumo[l.empresa] ??= { APROVADO: 0, REPROVADO: 0 }; resumo[l.empresa][l.resultado]++; }
console.table(resumo); console.log(linhas.filter((l) => l.resultado !== 'APROVADO')); console.log('falhas', falhas);
