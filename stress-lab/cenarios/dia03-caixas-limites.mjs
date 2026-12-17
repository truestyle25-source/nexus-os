// DIA 03 — Operação intensa e casos difíceis dos caixas:
// concorrência no mesmo produto, reenvio após timeout (idempotência), permissões,
// venda sem estoque, PIX/cartão sem provedor, cancelamento, devolução, troca de operador.
import crypto from 'crypto';
import { chamar } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { pool } from '../lib/banco.mjs';
import { operadores, supervisor, abrirCaixa, vender, fechar, autorizacaoSupervisor } from './dia02-operacao-normal.mjs';

export const DIA = 3;
export const DATA = '2027-01-03';
const ctx = { dataSimulada: DATA };
const arred = (n) => Math.round(n * 100) / 100;

// saldo lido direto no banco de homologação (conferência independente da API)
async function saldo(_ator, produtoId, filialId) {
  const r = await pool.query('select quantidade from "Estoque" where "produtoId"=$1 and "filialId"=$2', [produtoId, filialId]);
  return r.rows[0] ? Number(r.rows[0].quantidade) : null;
}

export async function executar(estado) {
  await Promise.all(Object.values(estado.empresas).map(async (emp) => {
    const ops = operadores(emp);
    await Promise.all(ops.map((op) => abrirCaixa(op, emp, 150, ctx)));
    const abertos = ops.filter((o) => o.caixa && !o.caixa.fechado);
    const dono = emp.atores[0];

    // 1. CONCORRÊNCIA: todos os caixas da mesma filial vendem o MESMO produto no mesmo instante
    const porFilial = new Map(); for (const o of abertos) (porFilial.get(o.filial.id) ?? porFilial.set(o.filial.id, []).get(o.filial.id)).push(o);
    for (const [filialId, grupo] of porFilial) {
      const alvo = emp.produtos.find((p) => p.unidade === 'UN' && p.estoqueInicial?.[filialId]) ?? emp.produtos[0];
      const antes = await saldo(dono, alvo.id, filialId);
      const vendas = await Promise.all(grupo.flatMap((op) => [0, 1, 2].map(() => vender(op, emp, ctx, { produtos: [alvo] }))));
      const vendidas = vendas.filter(Boolean);
      const qtd = vendidas.reduce((t, v) => t + v.itens[0].quantidade, 0);
      const depois = await saldo(dono, alvo.id, filialId);
      registrar({ ...ctx, empresa: emp.chave, modulo: 'pdv', operacao: `Concorrência: ${grupo.length} caixas × 3 vendas simultâneas de ${alvo.nome}`, esperado: `saldo ${antes} − ${qtd} = ${antes === null ? '?' : antes - qtd}`, encontrado: `saldo ${depois} (${vendidas.length} vendas aprovadas)`, status: antes !== null && depois === antes - qtd ? 'APROVADO' : 'REPROVADO' });
    }

    // 2. ESTOQUE ESGOTANDO SOB CONCORRÊNCIA: 2+ caixas disputam as últimas unidades
    if (abertos.length >= 2) {
      const [a, b] = abertos;
      const filialId = a.filial.id;
      const alvo = emp.produtos.filter((p) => p.unidade === 'UN' && p.estoqueInicial?.[filialId]).at(-1);
      if (alvo && b.filial.id === filialId) {
        const atual = await saldo(dono, alvo.id, filialId);
        // baixa por ajuste até sobrarem 3 unidades
        await chamar(dono, 'POST', '/estoque/movimentar', { produtoId: alvo.id, filialId, quantidade: 3, tipo: 'AJUSTE', motivo: 'Preparar teste de últimas unidades (LAB)' }, { ...ctx, modulo: 'estoque', operacao: `Ajustar ${alvo.nome} para 3 unidades` });
        const corpo = (op) => ({ filialId, caixaId: op.caixa.id, itens: [{ produtoId: alvo.id, quantidade: 2 }], formaPagamento: 'DINHEIRO' });
        const [ra, rb] = await Promise.all([a, b].map((op) => chamar(op, 'POST', '/vendas', corpo(op), { ...ctx, modulo: 'pdv', operacao: 'Disputa: vender 2 das últimas 3 unidades', caixa: op.caixa.rotulo, funcionario: op.nome, esperado: [200, 201, 409, 422], headers: { 'x-idempotency-key': crypto.randomUUID() } })));
        const aprovadas = [ra, rb].filter((r) => r.status === 200 || r.status === 201);
        for (const [op, r] of [[a, ra], [b, rb]]) if (r.status < 300) { const v = r.dados.venda ?? r.dados; op.caixa.vendas.push({ id: v.id, total: Number(v.total), itens: corpo(op).itens, dinheiro: Number(v.total) }); op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado + Number(v.total)); }
        const fim = await saldo(dono, alvo.id, filialId);
        registrar({ ...ctx, empresa: emp.chave, modulo: 'pdv', operacao: 'Disputa pelas últimas unidades: só uma venda pode passar e o saldo não pode ficar negativo', esperado: '1 aprovada, saldo 1', encontrado: `${aprovadas.length} aprovada(s), saldo ${fim}`, status: aprovadas.length === 1 && fim === 1 ? 'APROVADO' : 'REPROVADO' });
        // repõe para o resto da simulação
        await chamar(dono, 'POST', '/estoque/movimentar', { produtoId: alvo.id, filialId, quantidade: atual ?? 100, tipo: 'AJUSTE', motivo: 'Repor após teste (LAB)' }, { ...ctx, modulo: 'estoque', operacao: `Repor ${alvo.nome}` });
        alvo.ajustado = true;
      }
    }

    // 3. IDEMPOTÊNCIA: a mesma venda reenviada 3 vezes (rede caiu, operador apertou de novo)
    const op = abertos[0];
    if (op) {
      const p = emp.produtos.find((x) => x.unidade === 'UN');
      const chave = crypto.randomUUID();
      const corpo = { filialId: op.filial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' };
      const rs = await Promise.all([0, 1, 2].map(() => chamar(op, 'POST', '/vendas', corpo, { ...ctx, modulo: 'pdv', operacao: 'Reenvio da mesma venda (mesma chave, ao mesmo tempo)', caixa: op.caixa.rotulo, funcionario: op.nome, esperado: [200, 201, 409], headers: { 'x-idempotency-key': chave } })));
      const r4 = await chamar(op, 'POST', '/vendas', corpo, { ...ctx, modulo: 'pdv', operacao: 'Reenvio da mesma venda depois (mesma chave)', caixa: op.caixa.rotulo, funcionario: op.nome, esperado: [200, 201, 409], headers: { 'x-idempotency-key': chave } });
      const ids = new Set([...rs, r4].filter((r) => r.status < 300).map((r) => (r.dados.venda ?? r.dados).id));
      registrar({ ...ctx, empresa: emp.chave, modulo: 'pdv', operacao: 'Idempotência: 4 envios com a mesma chave', esperado: '1 venda gravada', encontrado: `${ids.size} venda(s) distinta(s): ${[...ids].join(', ')}`, status: ids.size === 1 ? 'APROVADO' : 'REPROVADO', caixa: op.caixa.rotulo });
      if (ids.size >= 1) { const v = [...rs, r4].find((r) => r.status < 300).dados; const vv = v.venda ?? v; op.caixa.vendas.push({ id: vv.id, total: Number(vv.total), itens: corpo.itens, dinheiro: Number(vv.total), extrasMesmaChave: ids.size - 1 }); op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado + Number(vv.total)); }

      // 4. PERMISSÕES do operador de caixa
      await chamar(op, 'POST', '/pdv/caixa/abrir', { filialId: op.filial.id, fundoTroco: 10 }, { ...ctx, modulo: 'pdv', operacao: 'Abrir um segundo caixa com outro já aberto', esperado: [409], esperadoTexto: 'recusar (409)', caixa: op.caixa.rotulo, funcionario: op.nome });
      await chamar(op, 'POST', '/pdv/caixa/movimentacoes', { tipo: 'SANGRIA', valor: 10, motivo: 'Tentativa sem supervisor (LAB)' }, { ...ctx, modulo: 'pdv', operacao: 'Sangria sem autorização do supervisor', esperado: [403], esperadoTexto: 'recusar (403)', caixa: op.caixa.rotulo, funcionario: op.nome });
      await chamar(op, 'GET', '/funcionarios', undefined, { ...ctx, modulo: 'rh', operacao: 'Operador de caixa tenta ver a lista de funcionários (salários)', esperado: [403], esperadoTexto: 'recusar (403)', funcionario: op.nome });
      await chamar(op, 'GET', '/financeiro', undefined, { ...ctx, modulo: 'financeiro', operacao: 'Operador de caixa tenta abrir o financeiro', esperado: [403], esperadoTexto: 'recusar (403)', funcionario: op.nome });
      await chamar(op, 'POST', '/usuarios', { nome: 'Invasor Teste', email: `invasor@${emp.def.dominio}.lab.test`, senha: 'qualquer-coisa-123', cargo: 'GESTOR' }, { ...ctx, modulo: 'usuarios', operacao: 'Operador tenta criar um usuário gerente', esperado: [403], esperadoTexto: 'recusar (403)', funcionario: op.nome });
      const outraFilial = emp.filiais.find((f) => f.id !== op.filial.id);
      if (outraFilial) {
        await chamar(op, 'POST', '/vendas', { filialId: outraFilial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' }, { ...ctx, modulo: 'pdv', operacao: `Operador da ${op.filial.nome} tenta vender na ${outraFilial.nome}`, esperado: [403, 422], esperadoTexto: 'recusar (403/422)', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': crypto.randomUUID() } });
      }
      // 5. Venda acima do estoque
      await chamar(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 99999 }], formaPagamento: 'DINHEIRO' }, { ...ctx, modulo: 'pdv', operacao: 'Vender 99.999 unidades (sem estoque)', esperado: [409, 422], esperadoTexto: 'recusar (sem estoque)', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': crypto.randomUUID() } });
      // 6. PIX e cartão sem provedor ligado: o NEXUS deve recusar (nunca registrar pagamento não confirmado)
      await chamar(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'PIX', pagamentos: [{ forma: 'PIX', valor: p.preco, referencia: 'txid-falso-LAB' }] }, { ...ctx, modulo: 'pdv', operacao: 'Venda em PIX com código inventado (sem provedor)', esperado: [409, 422, 503], esperadoTexto: 'recusar', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': crypto.randomUUID() } });
      await chamar(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'CARTAO_DEBITO', pagamentos: [{ forma: 'CARTAO_DEBITO', valor: p.preco, referencia: 'cobranca-falsa-LAB' }] }, { ...ctx, modulo: 'pdv', operacao: 'Venda em cartão com código inventado (sem maquininha)', esperado: [409, 422, 503], esperadoTexto: 'recusar', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': crypto.randomUUID() } });
      await chamar(op, 'POST', '/vendas', { filialId: op.filial.id, caixaId: op.caixa.id, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO', desconto: arred(p.preco * 0.5) }, { ...ctx, modulo: 'pdv', operacao: 'Desconto de 50% sem supervisor', esperado: [403], esperadoTexto: 'recusar (403)', caixa: op.caixa.rotulo, funcionario: op.nome, headers: { 'x-idempotency-key': crypto.randomUUID() } });

      // 7. CANCELAMENTO com autorização do supervisor e DEVOLUÇÃO
      const sup = supervisor(emp, op.filial.id);
      const venda = await vender(op, emp, ctx, { produtos: [p] });
      if (venda) {
        const semAut = await chamar(op, 'POST', `/vendas/${venda.id}/cancelar`, { motivo: 'Cliente desistiu (LAB)' }, { ...ctx, modulo: 'pdv', operacao: 'Cancelar venda sem supervisor', esperado: [403], esperadoTexto: 'recusar (403)', caixa: op.caixa.rotulo, funcionario: op.nome });
        const aut = await autorizacaoSupervisor(sup, 'CANCELAMENTO', op, ctx);
        const c = await chamar(op, 'POST', `/vendas/${venda.id}/cancelar`, { motivo: 'Cliente desistiu (LAB)' }, { ...ctx, modulo: 'pdv', operacao: 'Cancelar venda com autorização do supervisor', caixa: op.caixa.rotulo, funcionario: op.nome, headers: aut ? { 'x-autorizacao-supervisor': aut } : {} });
        if (c.ok) { venda.cancelada = true; op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado - venda.total); }
        await chamar(op, 'POST', `/vendas/${venda.id}/cancelar`, { motivo: 'Cancelar de novo (LAB)' }, { ...ctx, modulo: 'pdv', operacao: 'Cancelar a mesma venda pela 2ª vez', esperado: [403, 409, 422], esperadoTexto: 'recusar', caixa: op.caixa.rotulo, funcionario: op.nome, headers: aut ? { 'x-autorizacao-supervisor': aut } : {} });
      }
      const v2 = await vender(op, emp, ctx, { produtos: [p] });
      if (v2) {
        const autDev = await autorizacaoSupervisor(sup, 'CANCELAMENTO', op, ctx);
        const d = await chamar(op, 'POST', `/vendas/${v2.id}/devolucao`, { itens: [{ produtoId: p.id, quantidade: v2.itens[0].quantidade }], motivo: 'Produto com defeito (LAB)', destino: 'DINHEIRO' }, { ...ctx, modulo: 'pdv', operacao: 'Devolução de itens em dinheiro no próprio caixa', caixa: op.caixa.rotulo, funcionario: op.nome, headers: autDev ? { 'x-autorizacao-supervisor': autDev } : {} });
        if (d.ok) { v2.devolvida = true; op.caixa.dinheiroEsperado = arred(op.caixa.dinheiroEsperado - v2.total); }
      }
    }

    // 8. TROCA DE OPERADOR: o 2º caixa fecha e um gerente abre na mesma filial
    if (abertos.length >= 2) {
      const sai = abertos[1];
      await fechar(sai, emp, ctx, 0);
      const entra = supervisor(emp, sai.filial.id);
      if (entra && !entra.caixa) {
        entra.filial ??= sai.filial;
        await abrirCaixa(entra, emp, 100, { ...ctx, operacao: 'Troca de operador: gerente assume o caixa' });
        if (entra.caixa) {
          for (let i = 0; i < 3; i++) await vender(entra, emp, ctx);
          // devolução de itens feita pelo gerente no caixa dele (regra do NEXUS: dinheiro sai do caixa de quem devolve)
          const vd = await vender(entra, emp, ctx, { produtos: [emp.produtos.find((x) => x.unidade === 'UN')] });
          if (vd) {
            const d = await chamar(entra, 'POST', `/vendas/${vd.id}/devolucao`, { itens: [{ produtoId: vd.itens[0].produtoId, quantidade: vd.itens[0].quantidade }], motivo: 'Produto com defeito (LAB)', destino: 'DINHEIRO' }, { ...ctx, modulo: 'pdv', operacao: 'Gerente devolve itens em dinheiro no caixa dele', caixa: entra.caixa.rotulo, funcionario: entra.nome });
            if (d.ok) { vd.devolvida = true; entra.caixa.dinheiroEsperado = arred(entra.caixa.dinheiroEsperado - vd.total); }
          }
          await fechar(entra, emp, ctx, 0);
        }
      }
    }
    // 9. Volume: os caixas restantes fazem 20 vendas seguidas cada, em paralelo, e fecham
    await Promise.all(abertos.filter((o) => !o.caixa.fechado).map(async (o) => { for (let i = 0; i < 20; i++) await vender(o, emp, ctx, { misto: i % 6 === 5 }); await fechar(o, emp, ctx, 0); }));
    // 10. Consultas administrativas durante o dia
    for (const rota of ['/dashboard/stats', '/relatorios/vendas', '/pdv/caixa/historico', '/estoque', '/financeiro']) await chamar(dono, 'GET', rota, undefined, { ...ctx, modulo: 'gestao', operacao: `Gerente consulta ${rota}`, esperado: [200] });
  }));
}
