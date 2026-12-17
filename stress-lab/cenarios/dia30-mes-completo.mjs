// DIAS 04 a 30 — o resto do mês. Cada dia útil: todos os caixas abrem, vendem e fecham.
// Toda semana: compra de reposição e contas do mês. Dia 12: confirma o achado C-08
// (o app manda Content-Type JSON sem corpo). Dia 30: folha do mês, DRE, estoque e faltas.
// Datas do servidor são reais (ele recusa datas futuras); a "data simulada" é só o rótulo.
import { chamar } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { controle } from '../lib/controle.mjs';
const ponto = () => controle.ponto();
import { escolher } from '../lib/dados.mjs';
import { operadores, supervisor, abrirCaixa, vender, movimentar, fechar } from './dia02-operacao-normal.mjs';

export const DIA = 30;
export const DATA = '2027-01-30';
const PULAR = new Set([1, 2, 3, 5, 8]); // dias que já têm cenário próprio
const HOJE = new Date().toISOString().slice(0, 10);
const COMPETENCIA = HOJE.slice(0, 7);
const VENDAS_POR_CAIXA = Number(process.env.LAB_VENDAS_DIA ?? 6);
const domingo = (d) => new Date(`2027-01-${String(d).padStart(2, '0')}T12:00:00Z`).getUTCDay() === 0;
const gestorDe = (emp) => emp.atores.find((a) => a._def?.cargoUsuario === 'GESTOR' && a.token) ?? emp.atores.find((a) => a.papel === 'dono');

async function diaDeCaixa(emp, ctx, dia) {
  const ops = operadores(emp);
  await Promise.all(ops.map((op) => abrirCaixa(op, emp, 200, ctx)));
  await Promise.all(ops.filter((o) => o.caixa).map(async (op, i) => {
    const sup = supervisor(emp, op.filial.id);
    for (let n = 0; n < VENDAS_POR_CAIXA; n++) {
      await ponto();
      if (n === 2 && dia % 3 === 0) await movimentar(op, emp, 'SANGRIA', 50, ctx, sup);
      await vender(op, emp, ctx, { misto: n % 4 === 3, desconto: n % 5 === 4 ? 'auto' : 0 });
    }
    await fechar(op, emp, ctx, (dia + i) % 9 === 0 ? -3 : 0);
    op.caixa = null;
  }));
}

async function reposicao(emp, ctx) {
  const g = gestorDe(emp); const filial = emp.filiais[0];
  const prods = [...new Set(Array.from({ length: 4 }, () => escolher(emp.produtos)))];
  const itens = prods.map((p) => ({ produtoId: p.id, quantidade: 30, valorUnit: p.custo }));
  const c = await chamar(g, 'POST', '/compras', { filialId: filial.id, fornecedorId: escolher(emp.fornecedores).id, condPagamento: '30 dias', itens }, { ...ctx, modulo: 'compras', operacao: 'Compra semanal de reposição' });
  const id = c.dados?.id ?? c.dados?.compra?.id; if (!id) return;
  await chamar(g, 'POST', `/compras/${id}/confirmar`, {}, { ...ctx, modulo: 'compras', operacao: 'Confirmar reposição' });
  await chamar(g, 'POST', `/compras/${id}/receber`, {}, { ...ctx, modulo: 'compras', operacao: 'Receber reposição' });
}

async function contas(emp, ctx, dia) {
  const fin = emp.atores.find((a) => a.papel === 'financeiro' && a.token) ?? gestorDe(emp);
  const r = await chamar(fin, 'POST', '/financeiro', { tipo: 'DESPESA', categoria: 'operacionais', descricao: `Despesa semanal dia ${dia} (LAB)`, valor: 150 + dia, vencimento: HOJE, filialId: emp.filiais[0].id }, { ...ctx, modulo: 'financeiro', operacao: 'Lançar despesa da semana' });
  if (r.dados?.id) await chamar(fin, 'POST', `/financeiro/${r.dados.id}/baixa`, { dataPagamento: HOJE }, { ...ctx, modulo: 'financeiro', operacao: 'Pagar despesa da semana' });
}

// C-08: o navegador manda Content-Type JSON mesmo sem corpo. Repetimos aqui exatamente isso.
async function confirmarC08(emp, ctx) {
  const g = gestorDe(emp); const comoApp = { headers: { 'content-type': 'application/json' } };
  const casos = [];
  const dep = await chamar(g, 'POST', '/departamentos', { nome: 'Depto temporário LAB' }, { ...ctx, modulo: 'rh', operacao: 'Criar departamento temporário' });
  if (dep.dados?.id) casos.push(['DELETE', `/departamentos/${dep.dados.id}`, 'Excluir departamento']);
  const car = await chamar(g, 'POST', '/cargos', { nome: 'Cargo temporário LAB' }, { ...ctx, modulo: 'rh', operacao: 'Criar cargo temporário' });
  if (car.dados?.id) casos.push(['DELETE', `/cargos/${car.dados.id}`, 'Excluir cargo']);
  const cat = await chamar(g, 'POST', '/categorias', { nome: 'Categoria temporária LAB' }, { ...ctx, modulo: 'produtos', operacao: 'Criar categoria temporária' });
  if (cat.dados?.id) casos.push(['DELETE', `/categorias/${cat.dados.id}`, 'Excluir categoria']);
  const met = await chamar(g, 'POST', '/metas', { nome: 'Meta temporária LAB', tipo: 'VENDAS', periodo: 'MENSAL', valorMeta: 1000, valor: 1000, inicio: HOJE, fim: HOJE }, { ...ctx, modulo: 'metas', operacao: 'Criar meta temporária', esperado: [200, 201, 400, 422] });
  if (met.dados?.id) casos.push(['DELETE', `/metas/${met.dados.id}`, 'Excluir meta']);
  const compras = await chamar(g, 'GET', '/compras', undefined, { ...ctx, modulo: 'compras', operacao: 'Listar compras', silencioso: true });
  const compra = (compras.dados?.dados ?? compras.dados?.itens ?? compras.dados ?? [])[0];
  if (compra?.id) casos.push(['POST', `/api/v1/compras/${compra.id}/duplicar`, 'Duplicar compra']);
  for (const [m, rota, nome] of casos) {
    const r = await chamar(g, m, rota, undefined, { ...ctx, ...comoApp, modulo: 'C-08', operacao: `${nome} como o app faz (sem corpo)`, esperado: [200, 201, 204] });
    if (r.status === 400) {
      registrar({ ...ctx, empresa: emp.chave, modulo: 'C-08', operacao: `${nome}: falha no app (400 corpo vazio). Mesma ação sem o cabeçalho:`, status: 'INFO' });
      await chamar(g, m, rota, undefined, { ...ctx, modulo: 'C-08', operacao: `${nome} sem o cabeçalho (controle)`, esperado: [200, 201, 204] });
    }
  }
}

async function fechamentoDoMes(emp, ctx) {
  const g = gestorDe(emp);
  const f = await chamar(g, 'POST', '/rh/folhas', { competencia: COMPETENCIA }, { ...ctx, modulo: 'rh', operacao: `Abrir folha ${COMPETENCIA}` });
  if (f.dados?.id) {
    await chamar(g, 'POST', `/rh/folhas/${f.dados.id}/processar`, {}, { ...ctx, modulo: 'rh', operacao: 'Processar folha do mês' });
    await chamar(g, 'GET', `/rh/folhas/${f.dados.id}`, undefined, { ...ctx, modulo: 'rh', operacao: 'Ler folha processada' });
  }
  await chamar(g, 'GET', '/dre', undefined, { ...ctx, modulo: 'financeiro', operacao: 'DRE do mês' });
  await chamar(g, 'GET', '/dashboard/stats', undefined, { ...ctx, modulo: 'dashboard', operacao: 'Dashboard do mês' });
  await chamar(g, 'GET', '/fluxo-caixa', undefined, { ...ctx, modulo: 'financeiro', operacao: 'Fluxo de caixa do mês' });
}

export async function executar(estado) {
  const emps = Object.values(estado.empresas);
  for (let dia = 4; dia <= 30; dia++) {
    if (PULAR.has(dia)) continue;
    await ponto();
    const ctx = { dataSimulada: `2027-01-${String(dia).padStart(2, '0')}` };
    registrar({ modulo: 'laboratorio', operacao: `Dia ${String(dia).padStart(2, '0')} (rotina)${domingo(dia) ? ' — domingo, só alimentação abre' : ''}`, ...ctx, status: 'INFO' });
    await Promise.all(emps.map(async (emp) => {
      if (domingo(dia) && !['PADARIA', 'RESTAURANTE'].includes(emp.chave)) return;
      await diaDeCaixa(emp, ctx, dia);
      if (dia % 7 === 2) await reposicao(emp, ctx);
      if (dia % 7 === 3) await contas(emp, ctx, dia);
      if (dia === 12) await confirmarC08(emp, ctx);
      if (dia === 30) await fechamentoDoMes(emp, ctx);
    }));
  }
}
