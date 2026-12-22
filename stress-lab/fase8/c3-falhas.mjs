// Fase 8 · Cenários 3 a 7 — falha no meio da transação, conexão perdida, pedidos repetidos e
// fechamento de caixa interrompido. Só no banco do laboratório.
// Uso: node fase8/c3-falhas.mjs
import { pool, operadores, itensAleatorios, corpoVenda, req, garantirEstoque, fotoEstoque, conferir, salvar, dormir, uuid, matarBackend, subirBackend, esperarPronto } from './comum.mjs';

const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
const resultado = { quando: new Date().toISOString(), cenarios: {} };
await garantirEstoque();
const ops = await operadores();
const [o1, o2] = ops;

// ---------- 3a. Falha DENTRO da transação da venda (erro no banco no último passo) ----------
{
  // A receita no Financeiro é gravada dentro da mesma transação da venda. Um gatilho temporário
  // faz o banco recusar essa gravação: a venda inteira precisa ser desfeita (itens, estoque, caixa).
  await q(`create or replace function lab_f8_falha() returns trigger language plpgsql as $$ begin raise exception 'LAB F8: falha simulada no meio da transação'; end $$`);
  await q(`create trigger lab_f8_falha before insert on "Financeiro" for each row when (new."vendaId" is not null) execute function lab_f8_falha()`);
  const antes = await fotoEstoque();
  const chave = uuid(); const corpo = corpoVenda(o1, itensAleatorios(o1.emp));
  let r1;
  try { r1 = await req(o1.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave }); }
  finally { await q(`drop trigger if exists lab_f8_falha on "Financeiro"`); await q(`drop function if exists lab_f8_falha()`); }
  const durante = await conferir([chave], antes);
  const estoqueNaFalha = await fotoEstoque();
  const estoqueMexido = corpo.itens.filter((it) => { const k = `${it.produtoId}|${o1.filialId}`; return estoqueNaFalha.get(k) !== antes.get(k); }).length;
  const chaveDepoisFalha = (await q(`select status from "IdempotencyKey" where key=$1`, [chave]))[0]?.status ?? null;
  const r2 = await req(o1.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave });
  const r3 = await req(o1.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave });
  const depois = await conferir([chave], antes);
  resultado.cenarios.falhaNaTransacaoDaVenda = {
    respostaComFalha: r1.status, vendasGravadasNaFalha: durante.vendasGravadas, estoqueMexidoNaFalha: estoqueMexido,
    chaveDepoisDaFalha: chaveDepoisFalha, reenvio: r2.status, reenvioDeNovo: r3.status, mesmaVendaNosDois: r2.dados?.venda?.id && r2.dados?.venda?.id === r3.dados?.venda?.id,
    integridadeFinal: depois, ok: r1.status >= 500 && durante.vendasGravadas === 0 && estoqueMexido === 0 && r2.status === 201 && r3.status === 201 && depois.vendasGravadas === 1 && depois.ok,
  };
}

// ---------- 4. Conexão perdida no meio da venda (o caixa desiste de esperar a resposta) ----------
{
  const antes = await fotoEstoque(); const chaves = []; const linhas = [];
  for (const corte of [1, 5, 15, 40, 80]) {
    const chave = uuid(); chaves.push(chave); const corpo = corpoVenda(o2, itensAleatorios(o2.emp));
    const r1 = await req(o2.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave }, corte); // aborta em `corte` ms
    await dormir(1500);
    // como o PDV: consulta o desfecho pela chave e, se não houver, reenvia a MESMA chave
    const c = await req(o2.ator.token, 'GET', `/vendas/idempotencia/${chave}`);
    let r2 = await req(o2.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave });
    let espera = 0; while (r2.status === 409 && espera < 10) { await dormir(1000); espera++; r2 = await req(o2.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave }); }
    linhas.push({ corteMs: corte, primeiraResposta: r1.status, consulta: c.dados?.status ?? c.status, reenvio: r2.status });
  }
  const integ = await conferir(chaves, antes);
  resultado.cenarios.conexaoPerdidaNaVenda = { tentativas: linhas, integridade: integ, ok: integ.ok && integ.vendasGravadas === chaves.length };
}

// ---------- 5. Mesma venda enviada 20 vezes ao mesmo tempo (duplo clique / reenvio em massa) ----------
{
  const antes = await fotoEstoque(); const chave = uuid(); const corpo = corpoVenda(o1, itensAleatorios(o1.emp));
  const rs = await Promise.all(Array.from({ length: 20 }, () => req(o1.ator.token, 'POST', '/vendas', corpo, { 'x-idempotency-key': chave })));
  const st = {}; rs.forEach((r) => { st[r.status] = (st[r.status] ?? 0) + 1; });
  const ids = new Set(rs.filter((r) => r.status === 201).map((r) => r.dados?.venda?.id));
  const integ = await conferir([chave], antes);
  resultado.cenarios.vinteEnviosSimultaneos = { status: st, vendasDistintasNasRespostas: ids.size, integridade: integ, ok: integ.vendasGravadas === 1 && integ.ok && ids.size <= 1 };
}

// ---------- 6. Falha dentro da transação do fechamento de caixa ----------
async function caixaDe(o) { return (await q(`select id, status, "valorContado", "fechadoEm" from "Caixa" where id=$1`, [o.caixaId]))[0]; }
async function reabrir(o) {
  const a = await req(o.ator.token, 'POST', '/pdv/caixa/abrir', { filialId: o.filialId, fundoTroco: 100 });
  const c = a.dados?.caixa ?? a.dados; if (c?.id) o.caixaId = c.id; return a.status;
}
// "saldo" do caixa aberto = dinheiro esperado na gaveta (fundo + vendas em dinheiro ± movimentos).
async function esperadoNaGaveta(o) { const r = await req(o.ator.token, 'GET', '/pdv/caixa/atual'); const c = r.dados?.caixa ?? r.dados; return Number(c?.saldo ?? 0); }
{
  const o = ops[2];
  await q(`create or replace function lab_f8_falha_fech() returns trigger language plpgsql as $$ begin raise exception 'LAB F8: falha simulada no fechamento'; end $$`);
  await q(`create trigger lab_f8_falha_fech before update on "Caixa" for each row when (new.status = 'FECHADO' and old.status = 'ABERTO') execute function lab_f8_falha_fech()`);
  const valor = await esperadoNaGaveta(o);
  let r1; try { r1 = await req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor }); }
  finally { await q(`drop trigger if exists lab_f8_falha_fech on "Caixa"`); await q(`drop function if exists lab_f8_falha_fech()`); }
  const depoisFalha = await caixaDe(o);
  const divergencias = (await q(`select count(*)::int n from "DivergenciaCaixa" where "caixaId"=$1`, [o.caixaId]))[0].n;
  const r2 = await req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor });
  const r3 = await req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor });
  const final = await caixaDe(o);
  resultado.cenarios.falhaNoFechamento = { respostaComFalha: r1.status, caixaDepoisDaFalha: depoisFalha.status, valorContadoGravadoNaFalha: depoisFalha.valorContado, divergenciasCriadas: divergencias, reenvio: r2.status, segundoFechamento: r3.status, caixaFinal: final.status, ok: r1.status >= 500 && depoisFalha.status === 'ABERTO' && depoisFalha.valorContado == null && r2.status === 200 && r3.status === 422 && final.status === 'FECHADO' };
  await reabrir(o);
}

// ---------- 7. Servidor morto (SIGKILL) durante o fechamento de caixa ----------
{
  const linhas = [];
  for (const [i, atraso] of [[3, 0], [4, 2], [5, 5], [6, 10], [7, 25]]) {
    const o = ops[i]; if (!o) continue;
    const valor = await esperadoNaGaveta(o);
    const caixaId = o.caixaId;
    const envio = req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor }, {}, 10000);
    await dormir(atraso); matarBackend('SIGKILL');
    const r1 = await envio;
    subirBackend(); await esperarPronto();
    const c = (await q(`select status, "valorContado", "fechadoEm", diferenca from "Caixa" where id=$1`, [caixaId]))[0];
    const consistente = (c.status === 'ABERTO' && c.valorContado == null && c.fechadoEm == null) || (c.status === 'FECHADO' && c.valorContado != null && c.fechadoEm != null);
    const r2 = await req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor });
    const fim = (await q(`select status from "Caixa" where id=$1`, [caixaId]))[0].status;
    const abertosDoOperador = (await q(`select count(*)::int n from "Caixa" where "usuarioId"=(select "usuarioId" from "Caixa" where id=$1) and status='ABERTO'`, [caixaId]))[0].n;
    linhas.push({ matarAposMs: atraso, respostaAntesDaQueda: r1.status, estadoAposVolta: c.status, consistente, reenvioDoFechamento: r2.status, estadoFinal: fim, caixasAindaAbertos: abertosDoOperador });
    await reabrir(o);
  }
  resultado.cenarios.servidorCaiNoFechamento = { tentativas: linhas, ok: linhas.every((l) => l.consistente && l.estadoFinal === 'FECHADO' && l.caixasAindaAbertos === 0 && [200, 422].includes(l.reenvioDoFechamento)) };
}

// ---------- 8. Dez fechamentos simultâneos do mesmo caixa ----------
{
  const o = ops[8] ?? ops[1];
  const valor = await esperadoNaGaveta(o); const caixaId = o.caixaId;
  const rs = await Promise.all(Array.from({ length: 10 }, () => req(o.ator.token, 'POST', '/pdv/caixa/fechar', { valorContado: valor })));
  const st = {}; rs.forEach((r) => { st[r.status] = (st[r.status] ?? 0) + 1; });
  const c = (await q(`select status from "Caixa" where id=$1`, [caixaId]))[0];
  const div = (await q(`select count(*)::int n from "DivergenciaCaixa" where "caixaId"=$1`, [caixaId]))[0].n;
  resultado.cenarios.dezFechamentosSimultaneos = { status: st, caixa: c.status, divergencias: div, ok: st[200] === 1 && c.status === 'FECHADO' };
  await reabrir(o);
}

resultado.ok = Object.values(resultado.cenarios).every((c) => c.ok);
salvar('c3-falhas', resultado);
process.exit(0);
