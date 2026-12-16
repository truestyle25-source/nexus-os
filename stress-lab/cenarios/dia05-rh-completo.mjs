// DIA 05 — RH completo: ponto (normal, atraso, hora extra, esquecimento, duplicado, correção),
// férias (em curso, futuras, cancelada), advertência, suspensão, desligamento, alterações de cadastro,
// permissões e indicadores. Cada efeito é conferido direto no banco.
// Observação: o ponto do NEXUS só aceita datas de hoje para trás (data real do servidor),
// então as batidas usam os últimos dias reais; o rótulo de dia simulado fica no evento.
import { chamar, entrar } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { pool } from '../lib/banco.mjs';

export const DIA = 5;
export const DATA = '2027-01-05';
const ctx = { dataSimulada: DATA, modulo: 'rh' };
const diaReal = (n) => { const d = new Date(Date.now() - 3 * 3600e3 - n * 86400e3); return d.toISOString().slice(0, 10); }; // horário de Brasília
const q1 = async (sql, p) => (await pool.query(sql, p)).rows[0];
const conferir = (emp, operacao, esperado, encontrado, ok, extra = {}) => registrar({ ...ctx, empresa: emp.chave, operacao, esperado: String(esperado), encontrado: String(encontrado), status: ok ? 'APROVADO' : 'REPROVADO', ...extra });

async function bater(rh, f, tipo, data, hora, emp, extra = {}) {
  return chamar(rh, 'POST', '/ponto/manual', { funcionarioId: f.id, tipo, data, hora, justificativa: 'Lançamento do laboratório (LAB)' }, { ...ctx, operacao: `Ponto ${tipo} ${data} ${hora}`, funcionario: f.nome, ...extra });
}

export async function executar(estado) {
  await Promise.all(Object.values(estado.empresas).map(async (emp) => {
    const rh = emp.atores[0];
    // funcionários sem login (para não mexer em quem opera caixa)
    const semLogin = emp.funcionarios.filter((f) => !f.usuarioId && !['padeiro', 'garcom', 'cozinheiro'].includes(f.papel)); // jornada 08:00–17:00
    const [fNormal, fAtraso, fExtra, fEsquece, fFerias, fFeriasFutura, fAdvert, fSusp, fAlterar] = semLogin;
    const comLogin = emp.funcionarios.find((f) => f.usuarioId && f.papel === 'caixa' && !emp.atores.find((a) => a.funcionarioId === f.id)?.caixa?.fechado === false);
    const d2 = diaReal(2), d1 = diaReal(1);

    // 1. PONTO
    if (fNormal) {
      for (const [t, h] of [['ENTRADA', '08:00'], ['SAIDA_INTERVALO', '12:00'], ['RETORNO', '13:00'], ['SAIDA', '17:00']]) await bater(rh, fNormal, t, d2, h, emp);
      const p = await q1('select entrada, saida, "atrasoMinutos", "horaExtraMinutos", falta from "Ponto" where "funcionarioId"=$1 and data=$2', [fNormal.id, d2]);
      conferir(emp, 'Jornada completa 08–17 com 1h de intervalo', 'entrada e saída gravadas, sem atraso', p ? `atraso ${p.atrasoMinutos} min, extra ${p.horaExtraMinutos} min` : 'sem registro', p && p.entrada && p.saida && p.atrasoMinutos === 0, { funcionario: fNormal.nome });
      // batida "ao vivo" (sem horário) duas vezes hoje: a 2ª tem de ser recusada
      await chamar(rh, 'POST', '/ponto/manual', { funcionarioId: fNormal.id, tipo: 'ENTRADA' }, { ...ctx, operacao: 'Bater entrada agora', funcionario: fNormal.nome });
      await chamar(rh, 'POST', '/ponto/manual', { funcionarioId: fNormal.id, tipo: 'ENTRADA' }, { ...ctx, operacao: 'Bater entrada de novo (duplicada)', funcionario: fNormal.nome, esperado: [409], esperadoTexto: 'recusar (409)' });
      await chamar(rh, 'POST', '/ponto/manual', { funcionarioId: fNormal.id, tipo: 'ENTRADA', data: d1, hora: '08:00' }, { ...ctx, operacao: 'Batida manual com horário e sem justificativa', funcionario: fNormal.nome, esperado: [422], esperadoTexto: 'recusar (422)' });
      await chamar(rh, 'POST', '/ponto/manual', { funcionarioId: fNormal.id, tipo: 'ENTRADA', data: '2099-01-01', hora: '08:00', justificativa: 'Data futura (LAB)' }, { ...ctx, operacao: 'Batida em data futura', funcionario: fNormal.nome, esperado: [422], esperadoTexto: 'recusar (422)' });
      await chamar(rh, 'POST', '/ponto/manual', { funcionarioId: fNormal.id, tipo: 'SAIDA', data: d1, hora: '17:00', justificativa: 'Saída sem entrada (LAB)' }, { ...ctx, operacao: 'Saída sem ter batido a entrada', funcionario: fNormal.nome, esperado: [200, 201, 422], esperadoTexto: 'recusar ou marcar inconsistência' });
      const sp = await q1('select entrada, inconsistencia from "Ponto" where "funcionarioId"=$1 and data=$2', [fNormal.id, d1]);
      if (sp) conferir(emp, 'Saída sem entrada fica marcada como inconsistência', 'inconsistência', sp.inconsistencia ?? 'nenhuma', Boolean(sp.inconsistencia), { funcionario: fNormal.nome });
    }
    if (fAtraso) {
      await bater(rh, fAtraso, 'ENTRADA', d2, '08:40', emp); await bater(rh, fAtraso, 'SAIDA', d2, '17:00', emp);
      const p = await q1('select "atrasoMinutos" from "Ponto" where "funcionarioId"=$1 and data=$2', [fAtraso.id, d2]);
      conferir(emp, 'Atraso de 40 min calculado', '40 min', p ? `${p.atrasoMinutos} min` : 'sem registro', p?.atrasoMinutos === 40, { funcionario: fAtraso.nome });
    }
    if (fExtra) {
      for (const [t, h] of [['ENTRADA', '08:00'], ['SAIDA_INTERVALO', '12:00'], ['RETORNO', '13:00'], ['SAIDA', '19:00']]) await bater(rh, fExtra, t, d2, h, emp);
      const p = await q1('select "horaExtraMinutos" from "Ponto" where "funcionarioId"=$1 and data=$2', [fExtra.id, d2]);
      conferir(emp, 'Hora extra de 2h calculada (saída 19:00)', '120 min', p ? `${p.horaExtraMinutos} min` : 'sem registro', p?.horaExtraMinutos === 120, { funcionario: fExtra.nome });
    }
    if (fEsquece) {
      await bater(rh, fEsquece, 'ENTRADA', d2, '08:00', emp);
      await chamar(rh, 'POST', '/ponto/fechar-expediente', { data: d2 }, { ...ctx, operacao: 'Fechar o expediente do dia (marca faltas e batidas incompletas)' });
      const p = await q1('select saida, inconsistencia from "Ponto" where "funcionarioId"=$1 and data=$2', [fEsquece.id, d2]);
      conferir(emp, 'Esqueceu de bater a saída: dia fica marcado como incompleto', 'inconsistência registrada', p ? (p.inconsistencia ?? 'nenhuma') : 'sem registro', Boolean(p?.inconsistencia), { funcionario: fEsquece.nome });
      const corr = await bater(rh, fEsquece, 'SAIDA', d2, '17:05', emp, { operacao: 'Correção: lançar a saída esquecida com justificativa' });
      const p2 = await q1('select saida from "Ponto" where "funcionarioId"=$1 and data=$2', [fEsquece.id, d2]);
      conferir(emp, 'Correção de ponto grava a saída', 'saída 17:05', p2?.saida ? new Date(p2.saida).toISOString() : 'sem saída', corr.ok && Boolean(p2?.saida), { funcionario: fEsquece.nome });
    }
    // falta: quem não bateu nada no dia d2 e não está de férias deve virar falta após o fechamento
    const faltas = await q1('select count(*) n from "Ponto" where "empresaId"=$1 and data=$2 and falta', [emp.empresaId, d2]);
    const semBatida = await q1(`select count(*) n from "Funcionario" f where f."empresaId"=$1 and f.status='ATIVO' and not exists (select 1 from "Ponto" p where p."funcionarioId"=f.id and p.data=$2 and p.entrada is not null)`, [emp.empresaId, d2]);
    conferir(emp, `Faltas marcadas no fechamento de ${d2}`, `${semBatida.n} (ativos sem nenhuma batida)`, faltas.n, Number(faltas.n) === Number(semBatida.n), { observacao: 'depende da escala/jornada: folga não é falta' });

    // 2. FÉRIAS
    if (fFerias) {
      const r = await chamar(rh, 'POST', '/rh/escala/ferias', { funcionarioId: fFerias.id, de: diaReal(3), ate: diaReal(-10) }, { ...ctx, operacao: 'Lançar férias em curso (começou há 3 dias, 14 dias)', funcionario: fFerias.nome });
      const f = await q1('select status from "Funcionario" where id=$1', [fFerias.id]);
      conferir(emp, 'Funcionário em férias aparece com status FÉRIAS', 'FERIAS', f.status, f.status === 'FERIAS', { funcionario: fFerias.nome, registroId: r.dados?.id });
      const bp = await bater(rh, fFerias, 'ENTRADA', d1, '08:00', emp, { operacao: 'Bater ponto de quem está de férias', esperado: [409, 422], esperadoTexto: 'recusar' });
      const falta = await q1('select count(*) n from "Ponto" where "funcionarioId"=$1 and falta', [fFerias.id]);
      conferir(emp, 'Quem está de férias não pode ganhar falta', 0, falta.n, Number(falta.n) === 0, { funcionario: fFerias.nome });
    }
    if (fFeriasFutura) {
      const r = await chamar(rh, 'POST', '/rh/escala/ferias', { funcionarioId: fFeriasFutura.id, de: diaReal(-20), ate: diaReal(-34) }, { ...ctx, operacao: 'Programar férias futuras', funcionario: fFeriasFutura.nome });
      const f = await q1('select status from "Funcionario" where id=$1', [fFeriasFutura.id]);
      conferir(emp, 'Férias futuras não mudam o status de hoje', 'ATIVO', f.status, f.status === 'ATIVO', { funcionario: fFeriasFutura.nome });
      const sobrepor = await chamar(rh, 'POST', '/rh/escala/ferias', { funcionarioId: fFeriasFutura.id, de: diaReal(-25), ate: diaReal(-30) }, { ...ctx, operacao: 'Lançar férias sobrepostas às já programadas', funcionario: fFeriasFutura.nome, esperado: [409, 422], esperadoTexto: 'recusar' });
      const id = r.dados?.id ?? r.dados?.ferias?.id;
      if (id) await chamar(rh, 'DELETE', `/rh/escala/ferias/${id}`, undefined, { ...ctx, operacao: 'Cancelar férias programadas', funcionario: fFeriasFutura.nome });
    }
    registrar({ ...ctx, empresa: emp.chave, operacao: 'Férias: solicitação pelo funcionário, aprovação e rejeição', esperado: 'fluxo de pedido/aprovação', encontrado: 'NÃO IMPLEMENTADA: o NEXUS só lança férias direto pelo RH (/rh/escala/ferias)', status: 'INFO' });

    // 3. ADVERTÊNCIA
    if (fAdvert) {
      const a = await chamar(rh, 'POST', '/rh/advertencias', { funcionarioId: fAdvert.id, tipo: 'ESCRITA', motivo: 'Atrasos repetidos sem justificativa no mês (LAB)', descricao: 'Registro fictício do laboratório', data: d1, aplicadaPor: rh.nome }, { ...ctx, operacao: 'Registrar advertência escrita', funcionario: fAdvert.nome });
      const n = await q1('select count(*) n from "Advertencia" where "funcionarioId"=$1', [fAdvert.id]);
      conferir(emp, 'Advertência pertence ao funcionário certo', 1, n.n, Number(n.n) === 1, { funcionario: fAdvert.nome, registroId: a.dados?.id });
      await chamar(rh, 'POST', '/rh/advertencias', { funcionarioId: fAdvert.id, tipo: 'GRAVISSIMA', motivo: 'Tipo inválido (LAB)' }, { ...ctx, operacao: 'Advertência com tipo inválido', esperado: [400], esperadoTexto: 'recusar (400)' });
      if (a.ok) await chamar(rh, 'POST', `/rh/advertencias/${a.dados.id}/documento`, {}, { ...ctx, operacao: 'Gerar documento da advertência', funcionario: fAdvert.nome });
    }
    // 4. SUSPENSÃO
    if (fSusp) {
      const s = await chamar(rh, 'POST', '/rh/suspensoes', { funcionarioId: fSusp.id, dias: 3, motivo: 'Descumprimento grave de norma interna (LAB)', inicio: d1, aplicadaPor: rh.nome }, { ...ctx, operacao: 'Registrar suspensão de 3 dias', funcionario: fSusp.nome });
      await chamar(rh, 'POST', '/rh/suspensoes', { funcionarioId: fSusp.id, dias: 45, motivo: 'Acima do limite legal (LAB)' }, { ...ctx, operacao: 'Suspensão de 45 dias (acima de 30)', esperado: [422], esperadoTexto: 'recusar (422)' });
      const f = await q1('select status from "Funcionario" where id=$1', [fSusp.id]);
      registrar({ ...ctx, empresa: emp.chave, funcionario: fSusp.nome, operacao: 'Status do funcionário durante a suspensão', esperado: 'indicação de suspenso', encontrado: `status ${f.status} (não existe status SUSPENSO; a suspensão é um registro com datas)`, status: f.status === 'ATIVO' ? 'INFO' : 'APROVADO' });
      const bp = await bater(rh, fSusp, 'ENTRADA', diaReal(0), '08:00', emp, { operacao: 'Bater ponto durante a suspensão', esperado: [409, 422], esperadoTexto: 'recusar' });
      if (s.ok) await chamar(rh, 'POST', `/rh/suspensoes/${s.dados.id}/documento`, {}, { ...ctx, operacao: 'Gerar documento da suspensão', funcionario: fSusp.nome });
    }
    // 5. ALTERAÇÕES DE CADASTRO (cargo, salário, setor, jornada) com histórico
    if (fAlterar) {
      const r = await chamar(rh, 'PUT', `/funcionarios/${fAlterar.id}`, { cargoTexto: 'Líder de equipe', salario: (fAlterar.salario ?? 2000) + 400, departamentoTexto: 'Operação', horarioEntradaPrevisto: '07:00', horarioSaidaPrevisto: '16:00' }, { ...ctx, operacao: 'Promover: cargo, salário, setor e jornada', funcionario: fAlterar.nome });
      const f = await q1('select c.nome as "cargoTexto", f.salario, f."horarioEntradaPrevisto" from "Funcionario" f left join "Cargo" c on c.id=f."cargoId" where f.id=$1', [fAlterar.id]);
      conferir(emp, 'Alteração de cadastro gravada', `Líder de equipe, R$ ${(fAlterar.salario ?? 2000) + 400}, 07:00`, `${f.cargoTexto}, R$ ${Number(f.salario)}, ${f.horarioEntradaPrevisto}`, f.cargoTexto === 'Líder de equipe' && Number(f.salario) === (fAlterar.salario ?? 2000) + 400, { funcionario: fAlterar.nome });
      const h = await q1(`select count(*) n from "Auditoria" where "entidadeId"=$1`, [fAlterar.id]).catch(() => ({ n: 'tabela?' }));
      conferir(emp, 'Histórico da alteração guardado na auditoria', '≥ 2 registros (criação + alteração)', h.n, Number(h.n) >= 2, { funcionario: fAlterar.nome });
    }
    // 6. DESLIGAMENTO de um funcionário que tem login (caixa) — acesso tem de ser bloqueado
    const caixaDesl = emp.atores.filter((a) => a.papel === 'caixa' && a.funcionarioId).at(-1);
    if (caixaDesl) {
      const fd = { id: caixaDesl.funcionarioId, nome: caixaDesl.nome };
      const antesPonto = await q1('select count(*) n from "Ponto" where "funcionarioId"=$1', [fd.id]);
      await chamar(rh, 'POST', '/rh/desligamentos/preview', { funcionarioId: fd.id, data: d1, tipo: 'sem-justa-causa', motivo: 'Redução de quadro (LAB)' }, { ...ctx, operacao: 'Prévia da rescisão', funcionario: fd.nome });
      const d = await chamar(rh, 'POST', '/rh/desligamentos', { funcionarioId: fd.id, data: d1, tipo: 'sem-justa-causa', motivo: 'Redução de quadro (LAB)' }, { ...ctx, operacao: 'Desligar funcionário (sem justa causa)', funcionario: fd.nome });
      const f = await q1('select status, "usuarioId" from "Funcionario" where id=$1', [fd.id]);
      conferir(emp, 'Status após desligamento', 'DESLIGADO', f.status, f.status === 'DESLIGADO', { funcionario: fd.nome, registroId: d.dados?.id });
      const u = f.usuarioId ? await q1('select status::text as ativo from "Usuario" where id=$1', [f.usuarioId]).catch(() => null) : null;
      const usoToken = await chamar(caixaDesl, 'GET', '/pdv/caixa/atual', undefined, { ...ctx, modulo: 'auth', operacao: 'Desligado usa o token que já tinha', esperado: [401, 403], esperadoTexto: 'bloquear (401/403)', funcionario: fd.nome });
      const login = await entrar(caixaDesl, { ...ctx, esperado: [401, 403], esperadoTexto: 'bloquear (401/403)', operacao: 'Desligado tenta entrar de novo' });
      conferir(emp, 'Acesso do desligado bloqueado', 'token antigo e novo login recusados', `token antigo HTTP ${usoToken.status}, login HTTP ${login.status}${u ? `, usuário status=${u.ativo}` : ''}`, usoToken.status >= 401 && usoToken.status <= 403 && login.status >= 401 && login.status <= 403, { funcionario: fd.nome });
      const depoisPonto = await q1('select count(*) n from "Ponto" where "funcionarioId"=$1', [fd.id]);
      conferir(emp, 'Histórico preservado (ponto e vendas não apagados)', `ponto ${antesPonto.n}`, `ponto ${depoisPonto.n}`, Number(depoisPonto.n) === Number(antesPonto.n), { funcionario: fd.nome });
      await chamar(rh, 'POST', '/rh/advertencias', { funcionarioId: fd.id, tipo: 'VERBAL', motivo: 'Teste com desligado (LAB)' }, { ...ctx, operacao: 'Advertir funcionário já desligado', esperado: [409], esperadoTexto: 'recusar (409)', funcionario: fd.nome });
      await bater(rh, fd, 'ENTRADA', diaReal(0), '08:00', emp, { operacao: 'Ponto de funcionário desligado', esperado: [409], esperadoTexto: 'recusar (409)' });
    }
    // 7. PERMISSÃO: operador de caixa não mexe no RH
    const op = emp.atores.find((a) => a.papel === 'caixa' && a.token && a !== caixaDesl);
    if (op && fAdvert) await chamar(op, 'POST', '/rh/advertencias', { funcionarioId: fAdvert.id, tipo: 'VERBAL', motivo: 'Tentativa do caixa (LAB)' }, { ...ctx, operacao: 'Operador de caixa tenta advertir colega', esperado: [403], esperadoTexto: 'recusar (403)', funcionario: op.nome });
    // 8. INDICADORES do RH × banco
    const ind = await chamar(rh, 'GET', '/rh/indicadores', undefined, { ...ctx, operacao: 'Consultar indicadores do RH' });
    const banco = await q1(`select count(*) filter (where status not in ('DESLIGADO','ARQUIVADO')) total, count(*) filter (where status='ATIVO') ativos, count(*) filter (where status='FERIAS') ferias, count(*) filter (where status='DESLIGADO') desl from "Funcionario" where "empresaId"=$1`, [emp.empresaId]);
    const d = ind.dados ?? {};
    const pega = (...ks) => { for (const k of ks) if (d[k] !== undefined) return Number(d[k]); return undefined; };
    conferir(emp, 'Indicador "total de funcionários" = banco', banco.total, pega('total', 'totalFuncionarios'), pega('total', 'totalFuncionarios') === Number(banco.total));
    conferir(emp, 'Indicador "ativos" = banco', banco.ativos, pega('ativos', 'funcionariosAtivos'), pega('ativos', 'funcionariosAtivos') === Number(banco.ativos));
    emp.rh = { indicadores: d };
  }));
}
