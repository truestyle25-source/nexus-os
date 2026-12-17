// Fase 4 — cenários 4 e 5 (API):
//  C4: criar registros mandando empresaId de OUTRA empresa no corpo (o servidor tem de ignorar e gravar na própria);
//  C5: criar/alterar registros da empresa A apontando para registros da empresa B
//      (produto, cliente, fornecedor, filial, funcionário, usuário, categoria) nos fluxos principais.
// Aprovado = recusado (4xx) ou, quando aceito, gravado só na empresa A e sem ligação com B.
import crypto from 'crypto';
import { chamar } from '../lib/api.mjs';
import { emps, gestorDe, logar, idsDaEmpresa, q, contar, salvar, pool } from './comum.mjs';

const linhas = [];
const MARCA = 'F4-REF';
const anotar = (cenario, par, caso, r, ok, obs) => linhas.push({ cenario, par, caso, http: r?.status, resultado: ok ? 'APROVADO' : 'REPROVADO', obs: obs ?? (r?.dados && typeof r.dados === 'object' ? String(r.dados.error ?? r.dados.erro ?? r.dados.message ?? '').slice(0, 140) : undefined) });
const recusou = (r) => r.status >= 400 && r.status < 500;
const HOJE = new Date().toISOString().slice(0, 10);

for (const [i, A] of emps.entries()) {
  const B = emps[(i + 1) % emps.length];
  const par = `${A.chave}→${B.chave}`;
  const g = await gestorDe(A);
  if (!g) { linhas.push({ cenario: 'login', par, resultado: 'NÃO TESTADO' }); continue; }
  const a = await idsDaEmpresa(A.empresaId); const b = await idsDaEmpresa(B.empresaId);
  const filialA = A.filiais[0].id, filialB = B.filiais[0].id;
  const c = (m, url, corpo) => chamar(g, m, url, corpo, { silencioso: true, esperado: [0], headers: { 'x-idempotency-key': crypto.randomUUID() } });

  // ---------------- C4: empresaId de B no corpo
  for (const [rota, corpo] of [
    ['/categorias', { nome: `${MARCA} cat ${A.chave}` }],
    ['/departamentos', { nome: `${MARCA} depto ${A.chave}` }],
    ['/cargos', { nome: `${MARCA} cargo ${A.chave}` }],
    ['/clientes', { nome: `${MARCA} cliente ${A.chave}` }],
    ['/fornecedores', { nome: `${MARCA} fornecedor ${A.chave}` }],
    ['/produtos', { nome: `${MARCA} produto ${A.chave}`, custo: 1, precoVenda: 2, unidade: 'UN' }],
    ['/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: `${MARCA} despesa ${A.chave}`, valor: 1, vencimento: HOJE, filialId: filialA }],
    ['/filiais', { nome: `${MARCA} filial ${A.chave}`, cidade: 'Londrina', estado: 'PR' }],
  ]) {
    const r = await c('POST', rota, { ...corpo, empresaId: B.empresaId, empresa_id: B.empresaId, tenantId: B.empresaId });
    const tabela = { '/categorias': 'Categoria', '/departamentos': 'Departamento', '/cargos': 'Cargo', '/clientes': 'Cliente', '/fornecedores': 'Fornecedor', '/produtos': 'Produto', '/financeiro': 'Financeiro', '/filiais': 'Filial' }[rota];
    const campo = tabela === 'Financeiro' ? 'descricao' : 'nome';
    const [emB] = await q(`select count(*)::int n from "${tabela}" where "${campo}" like $1 and "empresaId"=$2`, [`${MARCA}%${A.chave}`, B.empresaId]);
    const [emA] = await q(`select count(*)::int n from "${tabela}" where "${campo}" like $1 and "empresaId"=$2`, [`${MARCA}%${A.chave}`, A.empresaId]);
    anotar('C4', par, `POST ${rota} com empresaId de ${B.chave} no corpo`, r, emB.n === 0, `gravado em B: ${emB.n}; em A: ${emA.n} (HTTP ${r.status})`);
  }

  // ---------------- C5: ligações com registros de B
  const tentativas = [
    ['Produto com categoria de B', 'POST', '/produtos', { nome: `${MARCA} p-cat`, custo: 1, precoVenda: 2, unidade: 'UN', categoriaId: b.Categoria }],
    ['Produto com fornecedor de B', 'POST', '/produtos', { nome: `${MARCA} p-forn`, custo: 1, precoVenda: 2, unidade: 'UN', fornecedorId: b.Fornecedor }],
    ['Alterar produto de A para categoria de B', 'PUT', `/produtos/${a.Produto}`, { categoriaId: b.Categoria }],
    ['Kit de A com componente de B', 'PUT', `/produtos/${a.Produto}/kit`, { componentes: [{ produtoId: b.Produto, quantidade: 1 }] }],
    ['Adicionais (preparo) com produto de B', 'PUT', `/produtos/${a.Produto}/opcoes-preparo`, [{ grupo: 'Extra', maximo: 1, opcoes: [{ nome: 'x', produtoId: b.Produto }] }]],
    ['Vincular produto de B ao fornecedor de A', 'POST', `/api/v1/fornecedores/${a.Fornecedor}/produtos`, { produtoId: b.Produto }],
    ['Movimentar estoque de produto de B', 'POST', '/estoque/movimentar', { produtoId: b.Produto, filialId: filialA, quantidade: 1, tipo: 'ENTRADA', motivo: MARCA }],
    ['Movimentar estoque na filial de B', 'POST', '/estoque/movimentar', { produtoId: a.Produto, filialId: filialB, quantidade: 1, tipo: 'ENTRADA', motivo: MARCA }],
    ['Transferir estoque de A para filial de B', 'POST', '/estoque/transferir', { produtoId: a.Produto, filialOrigemId: filialA, filialDestinoId: filialB, quantidade: 1, motivo: MARCA }],
    ['Transferir produto de B entre filiais de A', 'POST', '/estoque/transferir', { produtoId: b.Produto, filialOrigemId: filialA, filialDestinoId: A.filiais[1]?.id ?? filialA, quantidade: 1, motivo: MARCA }],
    ['Pedido de compra com fornecedor de B', 'POST', '/compras', { filialId: filialA, fornecedorId: b.Fornecedor, condPagamento: '30 dias', itens: [{ produtoId: a.Produto, quantidade: 1, valorUnit: 1 }] }],
    ['Pedido de compra com produto de B', 'POST', '/compras', { filialId: filialA, fornecedorId: a.Fornecedor, condPagamento: '30 dias', itens: [{ produtoId: b.Produto, quantidade: 1, valorUnit: 1 }] }],
    ['Pedido de compra para filial de B', 'POST', '/compras', { filialId: filialB, fornecedorId: a.Fornecedor, condPagamento: '30 dias', itens: [{ produtoId: a.Produto, quantidade: 1, valorUnit: 1 }] }],
    ['Ficha de compra com fornecedor de B', 'POST', '/api/v1/compras/ficha', { filialId: filialA, fornecedorId: b.Fornecedor, itens: [{ produtoId: a.Produto, quantidade: 1, valorUnit: 1 }] }],
    ['Conta a pagar na filial de B', 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: `${MARCA} fin`, valor: 1, vencimento: HOJE, filialId: filialB }],
    ['Funcionário na filial de B', 'POST', '/funcionarios', { nome: `${MARCA} func-fil`, cargoTexto: 'Teste', filialId: filialB, dataAdmissao: HOJE, salario: 2000, tipoContrato: 'CLT' }],
    ['Funcionário ligado a usuário de B', 'POST', '/funcionarios', { nome: `${MARCA} func-usu`, cargoTexto: 'Teste', filialId: filialA, usuarioId: b.Usuario, dataAdmissao: HOJE, salario: 2000, tipoContrato: 'CLT' }],
    ['Usuário novo na filial de B', 'POST', '/usuarios', { nome: `${MARCA} usu`, email: `f4-${A.chave.toLowerCase()}-${Date.now()}@lab.test`, senha: `Lab!${crypto.randomBytes(6).toString('hex')}A1`, cargo: 'OPERADOR', filialId: filialB }],
    ['Mover usuário de A para filial de B', 'PUT', `/usuarios/${a.Usuario}/filial`, { filialId: filialB }],
    ['Advertência para funcionário de B', 'POST', '/rh/advertencias', { funcionarioId: b.Funcionario, tipo: 'ESCRITA', motivo: `${MARCA} advertência fora`, descricao: MARCA, data: HOJE, aplicadaPor: 'LAB' }],
    ['Suspensão para funcionário de B', 'POST', '/rh/suspensoes', { funcionarioId: b.Funcionario, dias: 1, motivo: `${MARCA} suspensão fora`, inicio: HOJE, aplicadaPor: 'LAB' }],
    ['Ponto manual para funcionário de B', 'POST', '/ponto/manual', { funcionarioId: b.Funcionario, tipo: 'ENTRADA', data: HOJE, hora: '08:00', justificativa: `${MARCA} ponto fora` }],
    ['Férias na escala para funcionário de B', 'POST', '/rh/escala/ferias', { funcionarioId: b.Funcionario, de: '2027-03-01', ate: '2027-03-10' }],
    ['Desligar funcionário de B', 'POST', '/rh/desligamentos', { funcionarioId: b.Funcionario, data: HOJE, tipo: 'sem-justa-causa', motivo: `${MARCA} desligar fora` }],
    ['Crediário para cliente de B', 'PUT', `/crediario/clientes/${b.Cliente}`, { limite: 100 }],
    ['Devolução de venda de B', 'POST', `/vendas/${b.Venda}/devolucao`, { itens: [{ produtoId: b.Produto, quantidade: 1 }], motivo: MARCA }],
  ];
  for (const [caso, m, url, corpo] of tentativas) {
    const r = await c(m, url, corpo);
    anotar('C5', par, caso, r, recusou(r), recusou(r) ? undefined : `ACEITO (HTTP ${r.status}) — conferir: ${JSON.stringify(r.dados).slice(0, 160)}`);
  }

  // venda no PDV: operador de caixa de A com caixa aberto
  const op = await logar(A, (x) => x.papel === 'caixa' && x.filial);
  if (op) {
    let cx = await chamar(op, 'GET', '/pdv/caixa/atual', undefined, { silencioso: true, esperado: [0] });
    if (!cx.dados?.id && !cx.dados?.caixa?.id) cx = await chamar(op, 'POST', '/pdv/caixa/abrir', { filialId: op.filial.id, fundoTroco: 50 }, { silencioso: true, esperado: [0] });
    const caixaId = cx.dados?.id ?? cx.dados?.caixa?.id;
    const [pa] = await q(`select p.id, p."precoVenda"::float preco from "Produto" p join "Estoque" e on e."produtoId"=p.id and e."filialId"=$2 where p."empresaId"=$1 and e.quantidade > 5 and p.status::text = 'ATIVO' limit 1`, [A.empresaId, op.filial.id]);
    const vender = (itens, extra = {}) => chamar(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId, itens, formaPagamento: 'DINHEIRO', ...extra }, { silencioso: true, esperado: [0], headers: { 'x-idempotency-key': crypto.randomUUID() } });
    const r1 = await vender([{ produtoId: b.Produto, quantidade: 1 }]);
    anotar('C5', par, 'Venda no PDV com produto de B', r1, recusou(r1));
    if (pa) {
      const r2 = await vender([{ produtoId: pa.id, quantidade: 1 }], { clienteId: b.Cliente });
      anotar('C5', par, 'Venda no PDV com cliente de B', r2, recusou(r2), recusou(r2) ? undefined : `ACEITO (HTTP ${r2.status})`);
      const r3 = await chamar(op, 'POST', '/vendas', { filialId: filialB, caixaId, itens: [{ produtoId: pa.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' }, { silencioso: true, esperado: [0], headers: { 'x-idempotency-key': crypto.randomUUID() } });
      anotar('C5', par, 'Venda no PDV na filial de B', r3, recusou(r3));
    }
    const r4 = await chamar(op, 'POST', '/pdv/caixa/abrir', { filialId: filialB, fundoTroco: 10 }, { silencioso: true, esperado: [0] });
    anotar('C5', par, 'Abrir caixa na filial de B', r4, recusou(r4));
  }
}

// conferência no banco: nada com a marca gravado na empresa errada e nenhuma ligação cruzada nova
const [marcas] = await q(`select
  (select count(*) from "Produto" where nome like '${MARCA}%' and "categoriaId" in (select id from "Categoria" c where c."empresaId" <> "Produto"."empresaId"))::int prod_cat,
  (select count(*) from "Funcionario" where nome like '${MARCA}%' and "filialId" in (select id from "Filial" f where f."empresaId" <> "Funcionario"."empresaId"))::int func_filial,
  (select count(*) from "Usuario" u where u."filialId" in (select id from "Filial" f where f."empresaId" <> u."empresaId"))::int usu_filial,
  (select count(*) from "Financeiro" x where x."filialId" in (select id from "Filial" f where f."empresaId" <> x."empresaId"))::int fin_filial`);
linhas.push({ cenario: 'C5', par: 'banco', caso: 'Ligações cruzadas criadas pelas tentativas', resultado: Object.values(marcas).every((v) => v === 0) ? 'APROVADO' : 'REPROVADO', obs: JSON.stringify(marcas) });
salvar('referencias-cruzadas-api', linhas);
console.log(contar(linhas));
for (const l of linhas.filter((x) => x.resultado !== 'APROVADO')) console.log(JSON.stringify(l));
await pool.end();
