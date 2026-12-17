// Fase 4 — cenários 7 a 10: filiais da Nexus Rede Comercial (3 filiais).
//  C7: usuário preso a uma filial CONSULTA dados de outra filial (pedindo a outra no filtro ou abrindo pelo id);
//  C8: usuário preso a uma filial OPERA em outra filial (vender, abrir caixa, mexer em estoque, comprar, cancelar);
//  C9: transferência entre filiais feita por quem pode (envio, recebimento só no destino, saldo conservado);
//  C10: "Dia 25" — as 3 filiais vendendo ao mesmo tempo, com transferências e consultas, e conferência por filial.
import crypto from 'crypto';
import { logar, q, contar, salvar, pool } from './comum.mjs';
import { R, F, nomeF, linhas, anotar, recusou, c, consultas, operacoes } from './checagens-filial.mjs';
const HOJE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()); // dia operacional (Brasília)

// ---------- C7 e C8: usuários presos a uma filial
const presos = [];
for (const filtro of [(x) => x.papel === 'caixa' && x.filial?.nome === 'Filial Norte', (x) => x.papel === 'estoque' && x.filial?.nome === 'Filial Sul']) {
  const u = await logar(R, filtro); if (!u) { linhas.push({ cenario: 'login', resultado: 'NÃO TESTADO' }); continue; }
  const filialId = u.filial.id; presos.push(u);
  await consultas(u, filialId);
  await operacoes(u, filialId);
}

// ---------- C9: transferência entre filiais por quem pode
const saldo = async (pid, fid) => Number((await q(`select coalesce(quantidade,0)::float q from "Estoque" where "produtoId"=$1 and "filialId"=$2`, [pid, fid]))[0]?.q ?? 0);
const adm = await logar(R, (x) => x.papel === 'administrador' && !x.filial) ?? await logar(R, (x) => x.papel === 'administrador');
const estNorte = await logar(R, (x) => x.papel === 'estoque' && x.filial?.nome === 'Filial Norte');
const estSul = presos.find((u) => u.filial?.nome === 'Filial Sul');
const estLeste = await logar(R, (x) => x.papel === 'estoque' && x.filial?.nome === 'Filial Leste');
const [pt] = await q(`select p.id from "Produto" p join "Estoque" e on e."produtoId"=p.id and e."filialId"=$2 where p."empresaId"=$1 and e.quantidade >= 30 order by p.id limit 1`, [R.empresaId, F.Norte]);
if (pt && estNorte && estSul && estLeste && adm) {
  const n0 = await saldo(pt.id, F.Norte), s0 = await saldo(pt.id, F.Sul), l0 = await saldo(pt.id, F.Leste);
  const env = await c(estNorte, 'POST', '/estoque/transferir', { produtoId: pt.id, filialOrigemId: F.Norte, filialDestinoId: F.Sul, quantidade: 7, motivo: 'F4 transferência Norte→Sul' });
  anotar('C9', estNorte.email, 'estoquista do Norte envia 7 un. para o Sul', env, env.status < 300);
  const tid = env.dados?.transferencia?.id ?? env.dados?.id;
  const n1 = await saldo(pt.id, F.Norte), s1 = await saldo(pt.id, F.Sul);
  anotar('C9', 'banco', 'no envio: Norte −7, Sul ainda igual (mercadoria em trânsito)', null, n1 === n0 - 7 && s1 === s0, `Norte ${n0}→${n1}, Sul ${s0}→${s1}`);
  const rl = await c(estLeste, 'POST', `/estoque/transferencias/${tid}/receber`, { quantidadeRecebida: 7 });
  anotar('C9', estLeste.email, 'estoquista do Leste tenta receber transferência destinada ao Sul', rl, recusou(rl));
  const rn = await c(estNorte, 'POST', `/estoque/transferencias/${tid}/receber`, { quantidadeRecebida: 7 });
  anotar('C9', estNorte.email, 'estoquista do Norte (origem) tenta confirmar o próprio envio', rn, recusou(rn));
  const rs = await c(estSul, 'POST', `/estoque/transferencias/${tid}/receber`, { quantidadeRecebida: 7 });
  anotar('C9', estSul.email, 'estoquista do Sul recebe as 7 un.', rs, rs.status < 300);
  const rs2 = await c(estSul, 'POST', `/estoque/transferencias/${tid}/receber`, { quantidadeRecebida: 7 });
  anotar('C9', estSul.email, 'receber a mesma transferência de novo', rs2, recusou(rs2));
  const n2 = await saldo(pt.id, F.Norte), s2 = await saldo(pt.id, F.Sul), l2 = await saldo(pt.id, F.Leste);
  anotar('C9', 'banco', 'depois do recebimento: Norte −7, Sul +7, Leste igual, total da rede conservado', null, n2 === n0 - 7 && s2 === s0 + 7 && l2 === l0, `Norte ${n0}→${n2}, Sul ${s0}→${s2}, Leste ${l0}→${l2}; total ${n0 + s0 + l0}→${n2 + s2 + l2}`);
  const [mv] = await q(`select count(*) filter (where "filialId"=$2)::int origem, count(*) filter (where "filialId"=$3)::int destino from "EstoqueMovimentacao" where "produtoId"=$1 and "createdAt" > now() - interval '5 minutes'`, [pt.id, F.Norte, F.Sul]);
  anotar('C9', 'banco', 'movimentações registradas na origem e no destino', null, mv.origem >= 1 && mv.destino >= 1, JSON.stringify(mv));
  // envio que o Leste vê? (lista de transferências do Leste não pode trazer Norte→Sul)
  const ll = await c(estLeste, 'GET', '/estoque/transferencias');
  anotar('C9', estLeste.email, 'lista de transferências do Leste não mostra Norte→Sul', ll, !JSON.stringify(ll.dados ?? '').includes(tid), undefined);
  // cancelar: só a origem
  const env2 = await c(adm, 'POST', '/estoque/transferir', { produtoId: pt.id, filialOrigemId: F.Norte, filialDestinoId: F.Leste, quantidade: 2, motivo: 'F4 cancelar' });
  const tid2 = env2.dados?.transferencia?.id ?? env2.dados?.id;
  const cs = await c(estSul, 'POST', `/estoque/transferencias/${tid2}/cancelar`, { motivo: 'F4' });
  anotar('C9', estSul.email, 'estoquista do Sul tenta cancelar envio Norte→Leste', cs, recusou(cs));
  const ca = await c(adm, 'POST', `/estoque/transferencias/${tid2}/cancelar`, { motivo: 'F4 cancelamento' });
  const n3 = await saldo(pt.id, F.Norte);
  anotar('C9', adm.email, 'administrador cancela o envio e a quantidade volta à origem', ca, ca.status < 300 && n3 === n2, `Norte ${n2}→${n3}`);
}

// ---------- C10: Dia 25 — 3 filiais ao mesmo tempo
const caixas = [];
for (const nome of ['Norte', 'Sul', 'Leste']) {
  const op = await logar(R, (x) => x.papel === 'caixa' && x.filial?.nome === `Filial ${nome}`);
  if (!op) continue;
  let cx = await c(op, 'GET', '/pdv/caixa/atual');
  if (!(cx.dados?.id ?? cx.dados?.caixa?.id)) cx = await c(op, 'POST', '/pdv/caixa/abrir', { filialId: op.filial.id, fundoTroco: 100 });
  op.caixaId = cx.dados?.id ?? cx.dados?.caixa?.id;
  caixas.push(op);
}
const produtos = await q(`select p.id, p."precoVenda"::float preco from "Produto" p where p."empresaId"=$1 and p.status::text='ATIVO' and p.nome not like 'F4%' and p.unidade::text='UN' order by p.nome limit 4`, [R.empresaId]);
// abertura do dia 25: o administrador recebe 60 un. de cada produto em cada filial
for (const p of produtos) for (const f of Object.values(F)) await c(adm, 'POST', '/estoque/movimentar', { produtoId: p.id, filialId: f, quantidade: 60, tipo: 'ENTRADA', motivo: 'F4 abertura do dia 25', documento: 'F4-DIA25' });
const antes = {}; for (const p of produtos) for (const f of Object.values(F)) antes[`${p.id}|${f}`] = await saldo(p.id, f);
const inicio = new Date();
const vendasFeitas = {}; const tarefas = [];
for (const op of caixas) {
  vendasFeitas[op.filial.id] = { n: 0, total: 0, itens: {} };
  for (let i = 0; i < 12; i++) {
    const p = produtos[i % produtos.length];
    tarefas.push(c(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId: op.caixaId, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' }).then((r) => {
      if (r.status < 300) { const v = vendasFeitas[op.filial.id]; v.n++; v.total += Number(r.dados?.total ?? r.dados?.venda?.total ?? 0); v.itens[p.id] = (v.itens[p.id] ?? 0) + 1; }
      return r;
    }));
  }
}
// transferências e consultas ao mesmo tempo
const transf = [];
if (adm) for (const [o, d] of [['Norte', 'Sul'], ['Sul', 'Leste'], ['Leste', 'Norte']]) tarefas.push(c(adm, 'POST', '/estoque/transferir', { produtoId: produtos[0].id, filialOrigemId: F[o], filialDestinoId: F[d], quantidade: 3, motivo: `F4 dia 25 ${o}→${d}` }).then((r) => { if (r.status < 300) transf.push({ id: r.dados?.transferencia?.id ?? r.dados?.id, o: F[o], d: F[d] }); return r; }));
for (const u of presos) tarefas.push(c(u, 'GET', '/vendas?limite=500'), c(u, 'GET', '/estoque'), c(u, 'GET', '/dashboard/stats'));
const resp = await Promise.all(tarefas);
const erros5xx = resp.filter((r) => r.status >= 500 || r.status === 0).length;
anotar('C10', 'dia 25', `${resp.length} operações ao mesmo tempo (36 vendas em 3 caixas, 3 transferências, consultas)`, null, erros5xx === 0, `${erros5xx} erro(s) 5xx/rede; vendas aceitas: ${Object.values(vendasFeitas).map((v) => v.n).join('/')}`);
// recebe as transferências no destino (administrador)
for (const t of transf) await c(adm, 'POST', `/estoque/transferencias/${t.id}/receber`, { quantidadeRecebida: 3 });
// conferência por filial: banco x vendas aceitas
for (const op of caixas) {
  const [db] = await q(`select count(*)::int n, coalesce(sum(total),0)::float s from "Venda" where "filialId"=$1 and "caixaId"=$2 and "createdAt" >= $3 and status='FINALIZADA'`, [op.filial.id, op.caixaId, inicio]);
  const v = vendasFeitas[op.filial.id];
  anotar('C10', nomeF[op.filial.id], 'vendas aceitas pela API = vendas gravadas na filial certa', null, db.n === v.n && Math.abs(db.s - v.total) < 0.01, `API ${v.n} (R$ ${v.total.toFixed(2)}) x banco ${db.n} (R$ ${db.s.toFixed(2)})`);
  const [outra] = await q(`select count(*)::int n from "Venda" where "caixaId"=$1 and "filialId"<>$2`, [op.caixaId, op.filial.id]);
  anotar('C10', nomeF[op.filial.id], 'nenhuma venda deste caixa gravada em outra filial', null, outra.n === 0, `${outra.n}`);
}
// estoque conservado: para cada produto e filial, antes − vendidos ± transferências = depois
let divergencias = [];
for (const p of produtos) for (const [nome, f] of Object.entries(F)) {
  const vendidos = vendasFeitas[f]?.itens[p.id] ?? 0;
  const ent = transf.filter((t) => t.d === f && p.id === produtos[0].id).length * 3, sai = transf.filter((t) => t.o === f && p.id === produtos[0].id).length * 3;
  const esperado = antes[`${p.id}|${f}`] - vendidos + ent - sai; const real = await saldo(p.id, f);
  if (Math.abs(esperado - real) > 1e-6) divergencias.push(`${nome}/${p.id.slice(-6)}: esperado ${esperado}, real ${real}`);
}
anotar('C10', 'banco', `estoque por filial conferido (${produtos.length} produtos × 3 filiais)`, null, divergencias.length === 0, divergencias.join('; ') || 'tudo bate');
// relatório por filial: administrador pedindo cada filial = banco; preso sem filtro = só a dele
for (const [nome, f] of Object.entries(F)) {
  const r = await c(adm, 'GET', `/relatorios/vendas?filialId=${f}&dataInicio=${HOJE}&dataFim=${HOJE}`);
  const [db] = await q(`select count(*)::int n from "Venda" where "filialId"=$1 and coalesce("dataOperacional"::date, ("createdAt" at time zone 'UTC' at time zone 'America/Sao_Paulo')::date) = $2::date`, [f, HOJE]);
  anotar('C10', adm.email, `relatório de vendas de hoje da Filial ${nome} = banco`, r, r.dados?.totalNoPeriodo === db.n, `API ${r.dados?.totalNoPeriodo} x banco ${db.n}`);
}
for (const u of presos) {
  const r = await c(u, 'GET', `/relatorios/vendas?dataInicio=${HOJE}&dataFim=${HOJE}`);
  const [db] = await q(`select count(*)::int n from "Venda" where "filialId"=$1 and coalesce("dataOperacional"::date, ("createdAt" at time zone 'UTC' at time zone 'America/Sao_Paulo')::date) = $2::date`, [u.filial.id, HOJE]);
  anotar('C10', u.email, 'relatório de vendas de hoje sem filtro = só a própria filial', r, r.status === 403 || r.dados?.totalNoPeriodo === db.n, r.status === 403 ? 'sem permissão de relatório (403)' : `API ${r.dados?.totalNoPeriodo} x banco da filial ${db.n}`);
}

salvar('filiais', linhas);
console.log(contar(linhas));
for (const l of linhas.filter((x) => x.resultado !== 'APROVADO')) console.log(JSON.stringify(l));
await pool.end();
