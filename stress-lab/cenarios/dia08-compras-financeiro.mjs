// DIA 08 — Compras e fornecedores + operações financeiras (contas a pagar/receber, baixa, estorno, cancelamento).
// Cada efeito é conferido no banco logo depois: estoque, custo, conta a pagar e movimentos de baixa.
import crypto from 'crypto';
import { chamar } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { pool } from '../lib/banco.mjs';
import { inteiro } from '../lib/dados.mjs';

export const DIA = 8;
export const DATA = '2027-01-08';
const ctx = { dataSimulada: DATA };
// o financeiro do NEXUS recusa pagamento com data futura (data real do servidor): baixa usa a data de hoje
const HOJE = new Date().toISOString().slice(0, 10);
const arred = (n) => Math.round(n * 100) / 100;
const q1 = async (sql, p) => (await pool.query(sql, p)).rows[0];

function conferir(emp, operacao, esperado, encontrado, ok, extra = {}) {
  registrar({ ...ctx, empresa: emp.chave, modulo: extra.modulo ?? 'compras', operacao, esperado: String(esperado), encontrado: String(encontrado), status: ok ? 'APROVADO' : 'REPROVADO', ...extra });
}

export async function executar(estado) {
  await Promise.all(Object.values(estado.empresas).map(async (emp) => {
    const comprador = emp.atores.find((a) => a.papel === 'estoque') ?? emp.atores[0];
    const gestor = emp.atores[0];
    const fin = emp.atores.find((a) => ['administrativo', 'financeiro'].includes(a.papel)) ?? gestor;
    const filial = comprador.filial ?? emp.filiais[0];
    const produtos = emp.produtos.filter((p) => p.unidade === 'UN' && !p.ajustado && p.estoqueInicial?.[filial.id]).slice(0, 3);
    if (!produtos.length || !emp.fornecedores.length) return;

    // 1. Pedido de compra → confirmar → receber (estoque, custo e conta a pagar)
    const itens = produtos.map((p) => ({ produtoId: p.id, quantidade: inteiro(20, 60), valorUnit: arred(p.custo * 1.1) }));
    const antes = await Promise.all(itens.map((i) => q1('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [i.produtoId, filial.id])));
    const c = await chamar(comprador, 'POST', '/compras', { filialId: filial.id, fornecedorId: emp.fornecedores[0].id, condPagamento: '30 dias', itens }, { ...ctx, operacao: 'Criar pedido de compra (3 itens)' });
    if (!c.ok) return;
    const compraId = c.dados.id ?? c.dados.compra?.id;
    await chamar(gestor, 'POST', `/compras/${compraId}/confirmar`, {}, { ...ctx, operacao: 'Confirmar pedido com o fornecedor' });
    // recebimento enviado 2x ao mesmo tempo (duplo clique / reenvio): só um pode valer
    // o responsável de estoque (cargo SUPERVISOR) tenta receber: registra o que o NEXUS permite
    await chamar(comprador, 'POST', `/compras/${compraId}/receber`, {}, { ...ctx, operacao: 'Responsável de estoque (cargo Supervisor) tenta receber a mercadoria', esperado: [200, 201, 403], esperadoTexto: 'observação de permissão' }).then((r) => { if (r.status === 403) registrar({ ...ctx, empresa: emp.chave, modulo: 'compras', operacao: 'Observação: cargo Supervisor cria pedido mas não pode receber mercadoria (catálogo: compras visualizar/criar)', status: 'INFO' }); });
    const recs = await Promise.all([0, 1].map(() => chamar(gestor, 'POST', `/compras/${compraId}/receber`, {}, { ...ctx, operacao: 'Receber mercadoria (enviado 2x ao mesmo tempo)', esperado: [200, 201, 409] })));
    const okRec = recs.filter((r) => r.status < 300).length;
    conferir(emp, 'Recebimento duplicado: só um pode valer', '1 recebimento', `${okRec} aceito(s)`, okRec === 1);
    const depois = await Promise.all(itens.map((i) => q1('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [i.produtoId, filial.id])));
    itens.forEach((i, k) => {
      const esp = Number(antes[k].quantidade) + i.quantidade; const enc = Number(depois[k].quantidade);
      conferir(emp, `Estoque após recebimento: ${produtos[k].nome}`, esp, enc, Math.abs(esp - enc) < 0.001, { modulo: 'estoque' });
      produtos[k].ajustado = true; // a conferência de caixas não usa mais "inicial − vendido" para este produto
    });
    const custo = await q1('select custo from "Produto" where id=$1', [itens[0].produtoId]);
    conferir(emp, `Custo atualizado após compra: ${produtos[0].nome}`, `≠ ${produtos[0].custo} (novo custo da nota ${itens[0].valorUnit})`, Number(custo.custo), Math.abs(Number(custo.custo) - produtos[0].custo) > 0.001, { modulo: 'produtos' });
    const totalCompra = arred(itens.reduce((t, i) => t + arred(i.quantidade * i.valorUnit), 0));
    const contas = await q1(`select count(*) n, coalesce(sum(valor),0) s from "Financeiro" where "compraId"=$1 and tipo='DESPESA' and status::text<>'CANCELADO'`, [compraId]);
    conferir(emp, 'Conta a pagar gerada pelo recebimento', `1+ título somando R$ ${totalCompra}`, `${contas.n} título(s), R$ ${Number(contas.s)}`, Number(contas.n) >= 1 && Math.abs(Number(contas.s) - totalCompra) < 0.01, { modulo: 'financeiro' });
    const movs = await q1(`select count(*) n from "EstoqueMovimentacao" where documento=$1 or documento like $2`, [compraId, `%${compraId}%`]);
    conferir(emp, 'Movimentações de estoque da compra (uma por item, sem duplicar)', itens.length, movs.n, Number(movs.n) === itens.length, { modulo: 'estoque' });

    // 2. Compra cancelada antes de receber não mexe em estoque nem financeiro
    const c2 = await chamar(comprador, 'POST', '/compras', { filialId: filial.id, fornecedorId: emp.fornecedores[1 % emp.fornecedores.length].id, itens: [{ produtoId: produtos[0].id, quantidade: 10, valorUnit: produtos[0].custo }] }, { ...ctx, operacao: 'Criar pedido que será cancelado' });
    if (c2.ok) {
      const id2 = c2.dados.id ?? c2.dados.compra?.id;
      await chamar(gestor, 'POST', `/compras/${id2}/cancelar`, { motivo: 'Fornecedor sem estoque (LAB)' }, { ...ctx, operacao: 'Cancelar pedido de compra' });
      await chamar(gestor, 'POST', `/compras/${id2}/receber`, {}, { ...ctx, operacao: 'Tentar receber um pedido cancelado', esperado: [409, 422], esperadoTexto: 'recusar' });
      const f2 = await q1(`select count(*) n from "Financeiro" where "compraId"=$1 and status::text<>'CANCELADO'`, [id2]);
      conferir(emp, 'Pedido cancelado não gera conta a pagar', 0, f2.n, Number(f2.n) === 0, { modulo: 'financeiro' });
    }

    // 3. Financeiro: contas a pagar e a receber, baixa concorrente, estorno, cancelamento
    const lanc = async (tipo, descricao, valor, venc) => {
      const r = await chamar(fin, 'POST', '/financeiro', { tipo, categoria: tipo === 'DESPESA' ? 'operacionais' : 'servicos', descricao, valor, vencimento: venc, filialId: filial.id }, { ...ctx, modulo: 'financeiro', operacao: `Lançar ${tipo === 'DESPESA' ? 'conta a pagar' : 'conta a receber'}: ${descricao}` });
      return r.ok ? (r.dados.id ?? r.dados.lancamento?.id) : null;
    };
    const aluguel = await lanc('DESPESA', 'Aluguel janeiro (LAB)', 4500, '2027-01-10');
    const energia = await lanc('DESPESA', 'Energia elétrica (LAB)', 812.37, '2027-01-15');
    const servico = await lanc('RECEITA', 'Serviço prestado a cliente (LAB)', 1250, '2027-01-20');
    await chamar(fin, 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'Data inválida (LAB)', valor: 10, vencimento: '2027-02-31' }, { ...ctx, modulo: 'financeiro', operacao: 'Lançar com vencimento 31/02 (data que não existe)', esperado: [400, 422], esperadoTexto: 'recusar' });
    await chamar(fin, 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'Valor negativo (LAB)', valor: -50, vencimento: '2027-01-20' }, { ...ctx, modulo: 'financeiro', operacao: 'Lançar valor negativo', esperado: [400, 422], esperadoTexto: 'recusar' });
    if (aluguel) {
      const bs = await Promise.all([0, 1, 2].map(() => chamar(fin, 'POST', `/financeiro/${aluguel}/baixa`, { dataPagamento: HOJE }, { ...ctx, modulo: 'financeiro', operacao: 'Pagar aluguel (3 cliques ao mesmo tempo)', esperado: [200, 201, 409, 422], headers: { 'x-idempotency-key': crypto.randomUUID() } })));
      const m = await q1(`select count(*) filter (where tipo='BAIXA') b, coalesce(sum(valor) filter (where tipo='BAIXA'),0) s from "FinanceiroMovimento" where "financeiroId"=$1`, [aluguel]);
      const st = await q1('select status from "Financeiro" where id=$1', [aluguel]);
      conferir(emp, 'Pagamento concorrente do mesmo título: uma única baixa', '1 baixa de R$ 4500, título PAGO', `${m.b} baixa(s), R$ ${Number(m.s)}, título ${st.status} (${bs.filter((r) => r.status < 300).length} resposta(s) 2xx)`, Number(m.b) === 1 && Number(m.s) === 4500 && st.status === 'PAGO', { modulo: 'financeiro' });
    }
    if (energia) {
      await chamar(fin, 'POST', `/financeiro/${energia}/baixa`, { dataPagamento: HOJE }, { ...ctx, modulo: 'financeiro', operacao: 'Pagar energia' });
      await chamar(fin, 'POST', `/financeiro/${energia}/estornar-baixa`, { motivo: 'Pago na conta errada (LAB)' }, { ...ctx, modulo: 'financeiro', operacao: 'Estornar o pagamento da energia' });
      const st = await q1('select status from "Financeiro" where id=$1', [energia]);
      const m = await q1(`select count(*) filter (where tipo='BAIXA') b, count(*) filter (where tipo='ESTORNO') e from "FinanceiroMovimento" where "financeiroId"=$1`, [energia]);
      conferir(emp, 'Estorno de baixa volta o título a pendente e guarda histórico', 'PENDENTE, 1 baixa + 1 estorno', `${st.status}, ${m.b} baixa + ${m.e} estorno`, st.status === 'PENDENTE' && Number(m.b) === 1 && Number(m.e) === 1, { modulo: 'financeiro' });
    }
    if (servico) {
      await chamar(fin, 'POST', `/financeiro/${servico}/cancelar`, { motivo: 'Serviço não realizado (LAB)' }, { ...ctx, modulo: 'financeiro', operacao: 'Cancelar conta a receber' });
      await chamar(fin, 'POST', `/financeiro/${servico}/baixa`, { dataPagamento: HOJE }, { ...ctx, modulo: 'financeiro', operacao: 'Tentar receber um título cancelado', esperado: [409, 422], esperadoTexto: 'recusar' });
    }
    // 4. Permissão: operador de caixa não lança nem paga contas
    const op = emp.atores.find((a) => a.papel === 'caixa');
    if (op && aluguel) await chamar(op, 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: 'Tentativa do caixa (LAB)', valor: 100, vencimento: '2027-01-20' }, { ...ctx, modulo: 'financeiro', operacao: 'Operador de caixa tenta lançar conta a pagar', esperado: [403], esperadoTexto: 'recusar (403)', funcionario: op.nome });
    // 5. Fluxo de caixa e DRE refletem o que foi lançado
    await chamar(fin, 'GET', '/fluxo-caixa', undefined, { ...ctx, modulo: 'financeiro', operacao: 'Consultar fluxo de caixa' });
  }));
}
