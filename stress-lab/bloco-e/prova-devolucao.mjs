// Prova C-01: devolução por item em cada ramo (Supermercado, Padaria, Restaurante, Rede, Roupas).
import fs from 'fs';
import { chamar, entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const q = async (s, p) => (await pool.query(s, p)).rows;
for (const emp of Object.values(est.empresas)) {
  const a = emp.atores.find((x) => x._segredo2fa && x.papel !== 'dono');
  const g = { ...a, _senha: senha, empresa: { chave: emp.chave } };
  await entrar(g, { silencioso: true });
  const v = (await q(`select v.id, v."filialId", i."produtoId", i.quantidade from "Venda" v join "VendaItem" i on i."vendaId"=v.id where v."empresaId"=$1 and v.status::text='FINALIZADA' and i.quantidade>=1 order by v."createdAt" desc limit 1`, [emp.empresaId]))[0];
  if (!v) { console.log(emp.chave, 'sem venda'); continue; }
  const est0 = Number((await q('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [v.produtoId, v.filialId]))[0]?.quantidade);
  const dv = await chamar(g, 'GET', `/vendas/${v.id}/devolvivel`, undefined, { silencioso: true });
  const r = await chamar(g, 'POST', `/vendas/${v.id}/devolucao`, { itens: [{ produtoId: v.produtoId, quantidade: 1 }], motivo: 'Teste C-01 (LAB)', destino: 'VALE_TROCA' }, { silencioso: true });
  const r2 = await chamar(g, 'POST', `/vendas/${v.id}/devolucao`, { itens: [{ produtoId: v.produtoId, quantidade: Number(v.quantidade) + 5 }], motivo: 'Devolver mais do que vendeu (LAB)' }, { silencioso: true });
  const est1 = Number((await q('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [v.produtoId, v.filialId]))[0]?.quantidade);
  const vale = r.dados?.vale?.codigo ? await chamar(g, 'GET', `/vales-troca/${r.dados.vale.codigo}`, undefined, { silencioso: true }) : null;
  console.log(`${emp.chave.padEnd(12)} devolvível ${dv.status} | devolução ${r.status} valor ${r.dados?.valor} | estoque ${est0}→${est1} | vale ${vale?.status} saldo ${vale?.dados?.saldo} | devolver a mais ${r2.status}`);
}
await pool.end();
