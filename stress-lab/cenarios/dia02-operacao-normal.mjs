// DIA 02 — Operação normal dos caixas: todos os operadores abrem caixa ao mesmo tempo,
// vendem, recebem suprimento, fazem sangria com autorização do supervisor e fecham.
// O laboratório guarda o "esperado" de cada gaveta e confere com o que o NEXUS calculou.
import crypto from 'crypto';
import { chamar } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { escolher, inteiro } from '../lib/dados.mjs';

export const DIA = 2;
export const DATA = '2027-01-02';
const ctxBase = { dataSimulada: DATA };
const arred = (n) => Math.round(n * 100) / 100;

export function operadores(emp) { return emp.atores.filter((a) => a.papel === 'caixa' && a.token); }
export function supervisor(emp, filialId) {
  return emp.atores.find((a) => ['gerente', 'gerente_filial'].includes(a.papel) && a.filial?.id === filialId) ?? emp.atores.find((a) => a._def?.cargoUsuario === 'GESTOR');
}

export async function abrirCaixa(op, emp, fundo, ctx) {
  const r = await chamar(op, 'POST', '/pdv/caixa/abrir', { filialId: op.filial.id, fundoTroco: fundo }, { ...ctx, modulo: 'pdv', operacao: 'Abrir caixa', funcionario: op.nome });
  if (r.ok) {
    const c = r.dados.caixa ?? r.dados;
    op.caixa = { id: c.id, numero: c.numero, fundo, dinheiroEsperado: fundo, vendas: [], rotulo: `Caixa ${String(c.numero ?? '?').padStart(2, '0')} · ${op.filial.nome}` };
  }
  return r;
}

/** Venda à vista em dinheiro (valor exato) ou mista dinheiro + transferência. Devolve a venda. */
export async function vender(op, emp, ctx, { itens: nItens = inteiro(1, 4), misto = false, desconto = 0, produtos = null } = {}) {
  const lista = produtos ?? Array.from({ length: nItens }, () => escolher(emp.produtos));
  const itens = [...new Map(lista.map((p) => [p.id, p])).values()].map((p) => ({ produtoId: p.id, quantidade: p.unidade === 'KG' ? arred(inteiro(3, 20) / 10) : inteiro(1, 3) }));
  const bruto = arred(itens.reduce((t, i) => t + arred(i.quantidade * lista.find((p) => p.id === i.produtoId).preco), 0)); // NEXUS arredonda por linha
  if (desconto === 'auto') desconto = arred(Math.floor(bruto * 2) / 100); // 2%: dentro da alçada do operador
  const total = arred(bruto - desconto);
  const corpo = { filialId: op.filial.id, caixaId: op.caixa.id, itens, desconto, formaPagamento: 'DINHEIRO' };
  if (misto && total < 2) misto = false;
  if (misto) {
    const emDinheiro = arred(Math.floor(total / 2));
    corpo.pagamentos = [{ forma: 'DINHEIRO', valor: emDinheiro, valorRecebido: emDinheiro }, { forma: 'TRANSFERENCIA', valor: arred(total - emDinheiro), referencia: `TRF-LAB-${crypto.randomUUID().slice(0, 8)}` }];
  }
  const chave = crypto.randomUUID();
  const r = await chamar(op, 'POST', '/vendas', corpo, { ...ctx, modulo: 'pdv', operacao: misto ? 'Venda paga em dinheiro + transferência' : desconto ? `Venda com desconto de R$ ${desconto}` : 'Venda em dinheiro', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': chave } });
  if (r.ok) {
    const v = r.dados.venda ?? r.dados;
    const totalNexus = Number(v.total);
    const venda = { id: v.id, total: totalNexus, esperadoLab: total, itens, misto, chave, dinheiro: misto ? corpo.pagamentos[0].valor : totalNexus };
    op.caixa.vendas.push(venda);
    op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado + venda.dinheiro);
    if (Math.abs(totalNexus - total) > 0.009) {
      registrar({ ...ctx, empresa: emp.chave, caixa: op.caixa.rotulo, usuario: op.nome, modulo: 'pdv', operacao: 'Conferir total da venda', registroId: v.id, esperado: `R$ ${total}`, encontrado: `R$ ${totalNexus}`, status: 'REPROVADO' });
    }
    return venda;
  }
  return null;
}

export async function autorizacaoSupervisor(sup, acao, op, ctx) {
  const r = await chamar(op, 'POST', '/pdv/autorizacoes', { email: sup.email, senha: sup._senha, acao }, { ...ctx, modulo: 'pdv', operacao: `Supervisor ${sup.nome} autoriza ${acao}`, caixa: op.caixa?.rotulo, funcionario: op.nome });
  return r.ok ? (r.dados.autorizacao ?? r.dados.token) : null;
}

export async function movimentar(op, emp, tipo, valor, ctx, sup) {
  const headers = { 'x-idempotency-key': crypto.randomUUID() };
  if (tipo === 'SANGRIA' && sup) {
    const aut = await autorizacaoSupervisor(sup, 'SANGRIA', op, ctx);
    if (aut) headers['x-autorizacao-supervisor'] = aut;
  }
  const r = await chamar(op, 'POST', '/pdv/caixa/movimentacoes', { tipo, valor, motivo: tipo === 'SANGRIA' ? 'Recolhimento ao cofre (LAB)' : 'Troco extra (LAB)' }, { ...ctx, modulo: 'pdv', operacao: tipo === 'SANGRIA' ? `Sangria de R$ ${valor}` : `Suprimento de R$ ${valor}`, caixa: op.caixa.rotulo, funcionario: op.nome, headers });
  if (r.ok) op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado + (tipo === 'SANGRIA' ? -valor : valor));
  return r;
}

export async function fechar(op, emp, ctx, diferenca = 0) {
  const contado = arred(op.caixa.dinheiroEsperado + diferenca);
  const r = await chamar(op, 'POST', '/pdv/caixa/fechar', { valorContado: contado, observacao: diferenca ? 'Diferença encontrada na contagem da gaveta (LAB)' : undefined }, { ...ctx, modulo: 'pdv', operacao: diferenca ? `Fechar caixa contando R$ ${diferenca} a ${diferenca > 0 ? 'mais' : 'menos'}` : 'Fechar caixa (gaveta confere)', caixa: op.caixa.rotulo, funcionario: op.nome, esperado: [200, 201] });
  if (r.ok) {
    op.caixa.fechado = { contado, resposta: r.dados };
    (emp.caixasFechados ??= []).push({ ...op.caixa, operador: op.nome });
  }
  return r;
}

export async function executar(estado) {
  await Promise.all(Object.values(estado.empresas).map(async (emp) => {
    const ops = operadores(emp);
    // 1. todos abrem ao mesmo tempo
    await Promise.all(ops.map((op) => abrirCaixa(op, emp, 200, ctxBase)));
    // 2. cada caixa vende em paralelo com os outros
    await Promise.all(ops.filter((o) => o.caixa).map(async (op, i) => {
      const sup = supervisor(emp, op.filial.id);
      for (let n = 0; n < 15; n++) {
        if (n === 3) await movimentar(op, emp, 'SUPRIMENTO', 50, ctxBase);
        if (n === 10) await movimentar(op, emp, 'SANGRIA', 100, ctxBase, sup);
        await vender(op, emp, ctxBase, { misto: n % 5 === 4, desconto: n % 7 === 6 ? 'auto' : 0 });
      }
      // 3. fecha: caixa 1 com R$ 5 a menos (no limite de tolerância do NEXUS, R$ 5,00),
      //    caixa 2 com R$ 12 a menos (acima do limite: exige justificativa e vira divergência), os outros batem
      await fechar(op, emp, ctxBase, i === 0 ? -5 : i === 1 ? -12 : 0);
    }));
  }));
}
