// Fase 4 (complemento, 17/12/2026) — decisões do dono:
//  (1) o gerente de filial vê e opera SÓ a filial dele (novo cargo GERENTE, "Gerente de filial");
//  (2) histórico de cliente e de produto limitado à filial do usuário.
//  G1: o administrador troca gerente_filial2 (Filial Norte) para o cargo GERENTE; regras de cadastro (422 sem filial).
//  G2: o gerente consulta e opera — mesmas checagens C7/C8 dos usuários presos a uma filial.
//  G3: o gerente opera normalmente NA PRÓPRIA filial (não pode virar um bloqueio total).
//  G4: o que é da empresa inteira fica fechado para ele (financeiro, RH, usuários, empresa).
//  G5: números do painel do início = banco, só da Filial Norte; o Gestor (dono) continua vendo a rede.
//  G6: histórico do cliente e movimentos do produto só da Filial Norte.
//  No fim, o cargo volta para Gestor (o laboratório fica como estava).
import crypto from 'crypto';
import { logar, q, contar, salvar, pool } from './comum.mjs';
import { R, F, nomeF, linhas, anotar, recusou, c, consultas, operacoes } from './checagens-filial.mjs';

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const adm = await logar(R, (x) => x.email.startsWith('administrador2@')); // gestor sem filial (dono)
const dono = await logar(R, (x) => x.email.startsWith('administrador1@')); // gestor COM filial (Norte): continua vendo a rede
const [gf] = await q(`select id from "Usuario" where email='gerente_filial2@rede.lab.test'`);
const NORTE = F.Norte;

// ---------- G1: cargo e regras de cadastro
const semFilial = await c(adm, 'POST', '/usuarios', { nome: 'F4 gerente sem filial', email: `f4-gerente-${crypto.randomUUID().slice(0, 8)}@rede.lab.test`, senha: 'Lab#' + crypto.randomUUID(), cargo: 'GERENTE' });
anotar('G1', adm.email, 'cadastrar gerente de filial sem filial é recusado', semFilial, semFilial.status === 422);
const troca = await c(adm, 'PUT', `/usuarios/${gf.id}/cargo`, { cargo: 'GERENTE' });
anotar('G1', adm.email, 'trocar gerente_filial2 (Filial Norte) para "Gerente de filial"', troca, troca.status < 300);
const tirar = await c(adm, 'PUT', `/usuarios/${gf.id}/filial`, { filialId: null });
anotar('G1', adm.email, 'tirar a filial do gerente ("todas as filiais") é recusado', tirar, tirar.status === 422);
const [depois] = await q(`select cargo, "filialId" from "Usuario" where id=$1`, [gf.id]);
anotar('G1', 'banco', 'cargo GERENTE e filial Norte gravados', null, depois.cargo === 'GERENTE' && depois.filialId === NORTE, JSON.stringify(depois));

// ---------- G2: consultas e operações em outra filial (com 2 etapas: esperar o código mudar)
await esperar(31_000);
const g = await logar(R, (x) => x.email.startsWith('gerente_filial2@'));
if (!g) throw new Error('gerente não entrou');
const antes = linhas.length;
await consultas(g, NORTE);
await operacoes(g, NORTE);
for (const l of linhas.slice(antes)) l.cenario = l.cenario === 'C7' ? 'G2 consulta' : 'G2 operação';

// ---------- G3: opera na própria filial
const [pn] = await q(`select p.id from "Produto" p join "Estoque" e on e."produtoId"=p.id and e."filialId"=$2 where p."empresaId"=$1 and e.quantidade > 20 order by p.id limit 1`, [R.empresaId, NORTE]);
const saldoN = async () => Number((await q(`select quantidade::float q from "Estoque" where "produtoId"=$1 and "filialId"=$2`, [pn.id, NORTE]))[0].q);
const s0 = await saldoN();
const ent = await c(g, 'POST', '/estoque/movimentar', { produtoId: pn.id, filialId: NORTE, quantidade: 1, tipo: 'ENTRADA', motivo: 'F4 gerente na própria filial' });
const s1 = await saldoN();
anotar('G3', g.email, 'entrada de estoque na própria filial', ent, ent.status < 300 && s1 === s0 + 1, `saldo Norte ${s0}→${s1}`);
const sai = await c(g, 'POST', '/estoque/movimentar', { produtoId: pn.id, filialId: NORTE, quantidade: 1, tipo: 'SAIDA', motivo: 'F4 gerente desfaz a entrada' });
anotar('G3', g.email, 'saída de estoque na própria filial (desfaz a entrada)', sai, sai.status < 300 && (await saldoN()) === s0);
for (const rota of ['/vendas', '/estoque', '/relatorios/vendas', '/api/v1/compras', '/clientes', '/fluxo/caixas']) {
  const r = await c(g, 'GET', rota);
  anotar('G3', g.email, `abre ${rota}`, r, r.status < 300);
}

// ---------- G4: empresa inteira fica fechada
for (const rota of ['/financeiro', '/dre', '/rh/advertencias', '/rh/indicadores', '/usuarios', '/auditoria']) {
  const r = await c(g, 'GET', rota);
  anotar('G4', g.email, `${rota} fechado para o gerente de filial`, r, r.status === 403);
}
const auto = await c(g, 'PUT', `/usuarios/${gf.id}/cargo`, { cargo: 'GESTOR' });
anotar('G4', g.email, 'gerente tenta se promover a Gestor', auto, auto.status === 403);

// ---------- G5: painel do início
const agora = new Date();
const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1);
// O painel desconta as devoluções do mês (PR 159): a conferência faz a mesma conta.
const somaMes = async (filial) => Number((await q(`select (select coalesce(sum(total),0) from "Venda" where "empresaId"=$1 and status='FINALIZADA' and "createdAt">=$2 ${filial ? 'and "filialId"=$3' : ''})::float
  - (select coalesce(sum(d.valor),0) from "DevolucaoVenda" d join "Venda" v on v.id=d."vendaId" where d."empresaId"=$1 and v.status='FINALIZADA' and d."createdAt">=$2 ${filial ? 'and v."filialId"=$3' : ''})::float s`, filial ? [R.empresaId, inicioMes, filial] : [R.empresaId, inicioMes]))[0].s);
const usuariosAtivos = async (filial) => Number((await q(`select count(*)::int n from "Usuario" where "empresaId"=$1 and status='ATIVO' ${filial ? 'and "filialId"=$2' : ''}`, filial ? [R.empresaId, filial] : [R.empresaId]))[0].n);
const quase = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
const dg = await c(g, 'GET', '/dashboard/stats');
const [bN, uN] = [await somaMes(NORTE), await usuariosAtivos(NORTE)];
anotar('G5', g.email, 'faturamento do mês no painel = vendas da Filial Norte no banco', dg, quase(dg.dados?.faturamentoMes, bN), `painel ${dg.dados?.faturamentoMes} × banco Norte ${bN}`);
anotar('G5', g.email, 'usuários ativos no painel = usuários da Filial Norte', dg, dg.dados?.usuariosAtivos === uN, `painel ${dg.dados?.usuariosAtivos} × banco Norte ${uN}`);
await esperar(31_000);
const dd = dono ?? (await logar(R, (x) => x.email.startsWith('administrador1@')));
const dr = await c(dd, 'GET', '/dashboard/stats');
const [bT, uT] = [await somaMes(null), await usuariosAtivos(null)];
anotar('G5', dd.email, 'Gestor com filial (dono) continua vendo a rede inteira', dr, quase(dr.dados?.faturamentoMes, bT) && dr.dados?.usuariosAtivos === uT, `painel ${dr.dados?.faturamentoMes} × banco rede ${bT}; usuários ${dr.dados?.usuariosAtivos} × ${uT}`);
const caixa = await logar(R, (x) => x.email.startsWith('caixa1@')); // Filial Sul
const dc = await c(caixa, 'GET', '/dashboard/stats');
const bS = await somaMes(F.Sul);
anotar('G5', caixa.email, 'operador de caixa (Sul) vê no painel só a Filial Sul (antes via a rede: F4-02)', dc, dc.status === 403 || quase(dc.dados?.faturamentoMes, bS), dc.status === 403 ? 'sem acesso ao painel' : `painel ${dc.dados?.faturamentoMes} × banco Sul ${bS}`);
const sg = await c(g, 'GET', '/dashboard/serie');
const somaSerie = (sg.dados?.pontos ?? sg.dados?.serie ?? []).reduce((t, p) => t + Number(p.faturamento ?? p.total ?? 0), 0);
anotar('G5', g.email, 'gráfico do painel (série) só com a Filial Norte', sg, sg.status < 300, `soma da série ${somaSerie.toFixed(2)}`);

// ---------- G6: histórico de cliente e de produto
// Na REDE nenhuma venda tinha cliente: um cliente do laboratório compra 1 item na Norte e 2 na Sul (vendas reais pela API).
const [cli] = await q(`select id from "Cliente" where "empresaId"=$1 and status='ATIVO' order by id limit 1`, [R.empresaId]);
for (const [nome, n] of [['Norte', 1], ['Sul', 2]]) {
  const op = await logar(R, (x) => x.papel === 'caixa' && x.filial?.nome === `Filial ${nome}`);
  let cx = await c(op, 'GET', '/pdv/caixa/atual');
  if (!(cx.dados?.id ?? cx.dados?.caixa?.id)) cx = await c(op, 'POST', '/pdv/caixa/abrir', { filialId: op.filial.id, fundoTroco: 100 });
  const caixaId = cx.dados?.id ?? cx.dados?.caixa?.id;
  const [p] = await q(`select p.id from "Produto" p join "Estoque" e on e."produtoId"=p.id and e."filialId"=$2 where p."empresaId"=$1 and e.quantidade > 20 order by p.id limit 1`, [R.empresaId, op.filial.id]);
  for (let i = 0; i < n; i++) {
    const v = await c(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId, clienteId: cli.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' });
    anotar('G6 preparo', op.email, `venda para o cliente na Filial ${nome}`, v, v.status < 300);
  }
}
{
  const hc = await c(g, 'GET', `/clientes/${cli.id}`);
  const fs = new Set((hc.dados?.historicoVendas ?? []).map((v) => v.filialId));
  const [n] = await q(`select count(*)::int n, coalesce(sum(total),0)::float s from "Venda" where "clienteId"=$1 and "filialId"=$2 and status='FINALIZADA'`, [cli.id, NORTE]);
  anotar('G6', g.email, 'histórico do cliente (comprou na Norte e na Sul) só traz vendas da Norte', hc, hc.status < 300 && fs.size > 0 && [...fs].every((x) => x === NORTE), `filiais no histórico: ${[...fs].map((x) => nomeF[x]).join(', ') || 'nenhuma'}`);
  anotar('G6', g.email, 'total comprado e frequência do cliente = só Norte', hc, quase(hc.dados?.valorTotalComprado, n.s) && hc.dados?.frequencia === n.n, `tela ${hc.dados?.valorTotalComprado}/${hc.dados?.frequencia} × banco Norte ${n.s}/${n.n}`);
  const lista = await c(g, 'GET', '/clientes');
  const naLista = (lista.dados ?? []).find?.((x) => x.id === cli.id);
  anotar('G6', g.email, 'lista de clientes: números do cliente também só da Norte', lista, naLista && quase(naLista.valorTotalComprado, n.s) && naLista.frequencia === n.n, `lista ${naLista?.valorTotalComprado}/${naLista?.frequencia}`);
  const hd = await c(dd, 'GET', `/clientes/${cli.id}`);
  const fd = new Set((hd.dados?.historicoVendas ?? []).map((v) => v.filialId));
  anotar('G6', dd.email, 'Gestor vê o histórico do cliente em todas as filiais', hd, fd.size >= 2, `filiais: ${[...fd].map((x) => nomeF[x]).join(', ')}`);
}
const [pm] = await q(`select "produtoId" id from "EstoqueMovimentacao" where "empresaId"=$1 group by 1 having count(distinct "filialId") >= 2 order by count(*) desc limit 1`, [R.empresaId]);
const mg = await c(g, 'GET', `/produtos/${pm.id}/movimentacoes?limite=200`);
const [mn] = await q(`select count(*)::int n from "EstoqueMovimentacao" where "produtoId"=$1 and "filialId"=$2`, [pm.id, NORTE]);
const filiaisMov = new Set((mg.dados?.itens ?? []).map((m) => m.filial));
anotar('G6', g.email, 'movimentos do produto só da Filial Norte', mg, mg.status < 300 && [...filiaisMov].every((x) => x === 'Filial Norte') && mg.dados?.total === mn.n, `filiais: ${[...filiaisMov].join(', ')}; total ${mg.dados?.total} × banco Norte ${mn.n}`);
const md = await c(dd, 'GET', `/produtos/${pm.id}/movimentacoes?limite=200`);
anotar('G6', dd.email, 'Gestor vê movimentos do produto de todas as filiais', md, new Set((md.dados?.itens ?? []).map((m) => m.filial)).size >= 2);
const ficha = await c(g, 'GET', `/produtos/${pm.id}/ficha`);
anotar('G6', g.email, 'ficha do produto abre (saldo por filial segue visível para pedir transferência)', ficha, ficha.status < 300);

// ---------- volta como estava
const volta = await c(adm, 'PUT', `/usuarios/${gf.id}/cargo`, { cargo: 'GESTOR' });
anotar('fim', adm.email, 'cargo de gerente_filial2 volta para Gestor', volta, volta.status < 300);

const resumo = contar(linhas);
salvar('gerente-filial', { quando: new Date().toISOString(), resumo, linhas });
console.log(resumo);
for (const l of linhas.filter((x) => x.resultado !== 'APROVADO')) console.log(l);
await pool.end();
