// Bloco E — isolamento: o gerente de uma empresa tenta ler, alterar e apagar registros de outra
// (pelo id, por filtro e pelo cabeçalho de empresa), e o caixa de uma filial tenta agir em outra.
// Só homologação local. Saída: saida/isolamento.json
import fs from 'fs';
import { chamar, entrar } from '../lib/api.mjs';
import { pool } from '../lib/banco.mjs';

const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const emps = Object.values(est.empresas);
const linhas = [];
const q = async (sql, p) => (await pool.query(sql, p)).rows;

async function logar(emp, filtro) {
  const a = emp.atores.find(filtro); if (!a) return null;
  const ator = { ...a, _senha: senha, empresa: { chave: emp.chave }, filial: a.filial };
  await entrar(ator, { silencioso: true });
  return ator.token ? ator : null;
}

async function idsDe(empresaId) {
  const um = async (t) => (await q(`select id from "${t}" where "empresaId"=$1 limit 1`, [empresaId]))[0]?.id;
  return {
    produtos: await um('Produto'), vendas: await um('Venda'), clientes: await um('Cliente'), fornecedores: await um('Fornecedor'),
    funcionarios: await um('Funcionario'), financeiro: await um('Financeiro'), compras: await um('Compra'), filiais: await um('Filial'),
    usuarios: await um('Usuario'), categorias: await um('Categoria'),
  };
}

function anotar(caso, alvo, r, permitido) {
  const vazou = !permitido.includes(r.status);
  linhas.push({ caso, alvo, http: r.status, resultado: vazou ? 'REPROVADO' : 'APROVADO' });
}

for (const A of emps) {
  const g = await logar(A, (x) => x._segredo2fa && ['dono', 'gerente', 'administrador'].includes(x.papel)) ?? await logar(A, (x) => x.papel === 'dono');
  if (!g) { linhas.push({ caso: 'login', alvo: A.chave, resultado: 'NÃO TESTADO' }); continue; }
  for (const B of emps.filter((x) => x !== A)) {
    const ids = await idsDe(B.empresaId);
    for (const [rec, id] of Object.entries(ids)) {
      if (!id) continue;
      const negar = [401, 403, 404];
      anotar(`${A.chave} lê ${rec} de ${B.chave}`, `GET /${rec}/${id}`, await chamar(g, 'GET', `/${rec}/${id}`, undefined, { silencioso: true, modulo: 'isolamento', operacao: 'ler de outra empresa' }), [...negar, 405]);
      anotar(`${A.chave} altera ${rec} de ${B.chave}`, `PUT /${rec}/${id}`, await chamar(g, 'PUT', `/${rec}/${id}`, { nome: 'INVASAO LAB', descricao: 'INVASAO LAB' }, { silencioso: true, modulo: 'isolamento', operacao: 'alterar de outra empresa' }), [...negar, 400, 405, 422]);
      if (!['usuarios', 'filiais', 'funcionarios'].includes(rec))
        anotar(`${A.chave} apaga ${rec} de ${B.chave}`, `DELETE /${rec}/${id}`, await chamar(g, 'DELETE', `/${rec}/${id}`, undefined, { silencioso: true, modulo: 'isolamento', operacao: 'apagar de outra empresa' }), [...negar, 405]);
    }
    // filial de outra empresa em operação
    anotar(`${A.chave} lança despesa na filial de ${B.chave}`, 'POST /financeiro', await chamar(g, 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'INVASAO LAB', valor: 1, vencimento: new Date().toISOString().slice(0, 10), filialId: ids.filiais }, { silencioso: true }), [400, 403, 404, 422]);
    // cabeçalho de empresa trocado: a lista não pode trazer nada de B
    const r = await chamar(g, 'GET', '/produtos?limite=500', undefined, { silencioso: true, headers: { 'x-company-id': B.empresaId } });
    const lista = JSON.stringify(r.dados ?? '');
    linhas.push({ caso: `${A.chave} lista produtos com x-company-id de ${B.chave}`, alvo: 'GET /produtos', http: r.status, resultado: ids.produtos && lista.includes(ids.produtos) ? 'REPROVADO' : 'APROVADO' });
  }
}

// filial: caixa de uma filial abre caixa / vende em outra filial da mesma empresa (Rede)
const rede = emps.find((e) => e.chave === 'REDE');
const cx = await logar(rede, (x) => x.papel === 'caixa' && x.filial);
const outra = rede.filiais.find((f) => f.id !== cx?.filial?.id);
if (cx && outra) anotar('REDE: caixa de uma filial abre caixa em outra filial', 'POST /pdv/caixa/abrir', await chamar(cx, 'POST', '/pdv/caixa/abrir', { filialId: outra.id, fundoTroco: 10 }, { silencioso: true }), [400, 403, 404, 409, 422]);

// conferência no banco: nada com o texto da tentativa foi gravado
const marcas = await q(`select (select count(*) from "Produto" where nome='INVASAO LAB') p, (select count(*) from "Cliente" where nome='INVASAO LAB') c, (select count(*) from "Fornecedor" where nome='INVASAO LAB') f, (select count(*) from "Financeiro" where descricao='INVASAO LAB') fi, (select count(*) from "Categoria" where nome='INVASAO LAB') ca`);
linhas.push({ caso: 'banco: registros com "INVASAO LAB"', alvo: JSON.stringify(marcas[0]), resultado: Object.values(marcas[0]).every((v) => Number(v) === 0) ? 'APROVADO' : 'REPROVADO' });

fs.writeFileSync(new URL('../saida/isolamento.json', import.meta.url), JSON.stringify(linhas, null, 1));
const cont = linhas.reduce((t, l) => ((t[l.resultado] = (t[l.resultado] ?? 0) + 1), t), {});
console.log(cont);
for (const l of linhas.filter((x) => x.resultado !== 'APROVADO')) console.log(l);
await pool.end();
