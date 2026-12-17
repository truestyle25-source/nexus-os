/**
 * Pedido, aprovação e recusa de férias (17/12/2026 — pedido do Samuel após o
 * Master Stress Lab: "pedido/aprovação/recusa não implementados").
 *
 * Fluxo: SOLICITADA → (aprovar) AGENDADA → EM_ANDAMENTO → CONCLUIDA
 *                     → (recusar, com motivo) RECUSADA
 *                     → (cancelar pelo próprio funcionário ou pelo RH) CANCELADA
 *
 * Regras:
 * - Quem pede: o próprio funcionário (usuário ligado ao cadastro) ou o RH em nome dele.
 * - 5 a 30 dias por período (CLT art. 134 §1º); sem sobrepor outro pedido ou férias.
 * - Avisos (não bloqueiam): menos de 30 dias de antecedência (CLT art. 135) e
 *   menos de 12 meses de empresa (período aquisitivo, CLT art. 130).
 * - Só o RH (rh:editar) aprova ou recusa; ninguém aprova o próprio pedido.
 * - Recusa exige motivo. Tudo vai para a auditoria.
 * - Aprovar faz o mesmo que o lançamento direto: marca os dias como FÉRIAS na
 *   escala e o status do cadastro acompanha o período.
 */
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { diasEntre, hojeDaEmpresa, sincronizarStatusFerias } from './escala-banco.service.js';
import { filtroFeriasQueOcupam } from './ferias-status.js';

const dia = (d: Date) => d.toISOString().slice(0, 10);
const br = (s: string) => s.split('-').reverse().join('/');

export interface PedidoFerias {
  empresaId: string;
  usuarioId: string;
  funcionarioId: string;
  de: string;
  ate: string;
  observacao?: string | null;
}

/** Avisos legais do pedido (não bloqueiam; o RH decide). Puro, para teste. */
export function avisosDoPedido(p: { de: string; hoje: string; admissao: string | null }): string[] {
  const avisos: string[] = [];
  const antecedencia = diasEntre(p.hoje, p.de).length - 1;
  if (antecedencia < 30) avisos.push(`Pedido com ${Math.max(antecedencia, 0)} dia(s) de antecedência: a CLT (art. 135) pede aviso de pelo menos 30 dias.`);
  if (p.admissao) {
    const [a, m, d] = p.admissao.split('-').map(Number);
    const umAno = new Date(Date.UTC(a + 1, m - 1, d)).toISOString().slice(0, 10);
    if (p.de < umAno) avisos.push(`Antes de completar 12 meses de empresa (${br(umAno)}): o período aquisitivo ainda não fechou (CLT art. 130).`);
  }
  return avisos;
}

/** Valida período (5 a 30 dias) e choque com outro pedido ou férias. */
async function validarPeriodo(funcionarioId: string, de: string, ate: string, ignorarId?: string) {
  const dias = diasEntre(de, ate);
  if (!dias.length) throw new ErroDeNegocio('A data final tem de ser igual ou depois da inicial.', 422);
  if (dias.length < 5 || dias.length > 30) throw new ErroDeNegocio('Férias de 5 a 30 dias por período (CLT art. 134).', 422);
  const inicio = new Date(`${de}T00:00:00Z`);
  const fim = new Date(`${ate}T00:00:00Z`);
  const choque = await prisma.ferias.findFirst({
    where: { funcionarioId, status: filtroFeriasQueOcupam, inicio: { lte: fim }, fim: { gte: inicio }, ...(ignorarId ? { id: { not: ignorarId } } : {}) },
    select: { inicio: true, fim: true, status: true },
  });
  if (choque) throw Conflito(`Já existe ${choque.status === 'SOLICITADA' ? 'um pedido' : 'férias'} de ${br(dia(choque.inicio))} a ${br(dia(choque.fim))} nesse período.`);
  return dias;
}

/** O funcionário ligado a este usuário (para o pedido feito por ele mesmo). */
export async function funcionarioDoUsuario(empresaId: string, usuarioId: string) {
  return prisma.funcionario.findFirst({ where: { empresaId, usuarioId, status: { in: ['ATIVO', 'FERIAS', 'AFASTADO'] } }, select: { id: true, nome: true, dataAdmissao: true, usuarioId: true } });
}

export async function solicitarFerias(p: PedidoFerias) {
  const f = await prisma.funcionario.findFirst({ where: { id: p.funcionarioId, empresaId: p.empresaId }, select: { id: true, status: true, dataAdmissao: true } });
  if (!f) throw NaoEncontrado('Funcionário não encontrado.');
  if (!['ATIVO', 'FERIAS', 'AFASTADO'].includes(f.status)) throw new ErroDeNegocio('Funcionário fora da empresa não pede férias.', 409);
  const hoje = await hojeDaEmpresa(p.empresaId);
  if (p.de <= hoje) throw new ErroDeNegocio('O pedido precisa começar depois de hoje.', 422);
  const dias = await validarPeriodo(f.id, p.de, p.ate);
  const avisos = avisosDoPedido({ de: p.de, hoje, admissao: f.dataAdmissao ? dia(f.dataAdmissao) : null });
  const r = await prisma.ferias.create({
    data: {
      funcionarioId: f.id, inicio: new Date(`${p.de}T00:00:00Z`), fim: new Date(`${p.ate}T00:00:00Z`), status: 'SOLICITADA',
      solicitadoPorId: p.usuarioId, solicitadoEm: new Date(), observacao: p.observacao?.trim() || null,
    },
  });
  await registrarAuditoria({ usuarioId: p.usuarioId, empresaId: p.empresaId, acao: 'CRIAR', entidade: 'Ferias', entidadeId: r.id, valorNovo: { status: 'SOLICITADA', funcionarioId: f.id, de: p.de, ate: p.ate, dias: dias.length, avisos }, origem: 'MANUAL', contexto: 'Pedido de férias' });
  return { id: r.id, status: 'SOLICITADA', de: p.de, ate: p.ate, dias: dias.length, avisos };
}

async function pedidoPendente(empresaId: string, id: string) {
  const r = await prisma.ferias.findFirst({ where: { id, funcionario: { empresaId } }, include: { funcionario: { select: { id: true, usuarioId: true, nome: true } } } });
  if (!r) throw NaoEncontrado('Pedido de férias não encontrado.');
  if (r.status !== 'SOLICITADA') throw Conflito(`Este pedido já foi ${r.status === 'RECUSADA' ? 'recusado' : r.status === 'CANCELADA' ? 'cancelado' : 'aprovado'}.`);
  return r;
}

export async function aprovarFerias(empresaId: string, usuarioId: string, id: string) {
  const r = await pedidoPendente(empresaId, id);
  if (r.funcionario.usuarioId && r.funcionario.usuarioId === usuarioId) throw new ErroDeNegocio('Ninguém aprova as próprias férias: peça a outra pessoa do RH.', 403);
  const de = dia(r.inicio); const ate = dia(r.fim);
  const dias = await validarPeriodo(r.funcionarioId, de, ate, r.id);
  const marca = { entrada: null, saida: null, intervaloMin: 0, saidaIntervalo: null, voltaIntervalo: null, folga: true, origem: 'FERIAS' };
  await prisma.$transaction(async (tx) => {
    // Só aprova se ainda está SOLICITADA (dois cliques ao mesmo tempo aprovam uma vez).
    const n = await tx.ferias.updateMany({ where: { id, status: 'SOLICITADA' }, data: { status: 'AGENDADA', decididoPorId: usuarioId, decididoEm: new Date() } });
    if (n.count !== 1) throw Conflito('Este pedido já foi decidido.');
    for (const data of dias) await tx.escalaDia.upsert({ where: { funcionarioId_data: { funcionarioId: r.funcionarioId, data } }, create: { empresaId, funcionarioId: r.funcionarioId, data, ...marca }, update: marca });
  });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Ferias', entidadeId: id, valorAnterior: { status: 'SOLICITADA' }, valorNovo: { status: 'AGENDADA', de, ate }, origem: 'MANUAL', contexto: `Férias aprovadas (${r.funcionario.nome})` });
  await sincronizarStatusFerias(empresaId, await hojeDaEmpresa(empresaId), usuarioId);
  return { id, status: 'AGENDADA', de, ate, dias: dias.length };
}

export async function recusarFerias(empresaId: string, usuarioId: string, id: string, motivo: string) {
  const texto = motivo.trim();
  if (texto.length < 5) throw new ErroDeNegocio('Explique o motivo da recusa (mínimo 5 letras).', 422);
  const r = await pedidoPendente(empresaId, id);
  if (r.funcionario.usuarioId && r.funcionario.usuarioId === usuarioId) throw new ErroDeNegocio('Ninguém decide as próprias férias: peça a outra pessoa do RH.', 403);
  const n = await prisma.ferias.updateMany({ where: { id, status: 'SOLICITADA' }, data: { status: 'RECUSADA', decididoPorId: usuarioId, decididoEm: new Date(), motivoRecusa: texto } });
  if (n.count !== 1) throw Conflito('Este pedido já foi decidido.');
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Ferias', entidadeId: id, valorAnterior: { status: 'SOLICITADA' }, valorNovo: { status: 'RECUSADA', motivo: texto }, origem: 'MANUAL', contexto: `Férias recusadas (${r.funcionario.nome})` });
  return { id, status: 'RECUSADA' };
}

/** O próprio funcionário desiste do pedido que ainda não foi decidido. */
export async function desistirDoPedido(empresaId: string, usuarioId: string, id: string) {
  const r = await pedidoPendente(empresaId, id);
  if (r.funcionario.usuarioId !== usuarioId) throw NaoEncontrado('Pedido de férias não encontrado.');
  await prisma.ferias.updateMany({ where: { id, status: 'SOLICITADA' }, data: { status: 'CANCELADA', decididoPorId: usuarioId, decididoEm: new Date() } });
  await registrarAuditoria({ usuarioId, empresaId, acao: 'EDITAR', entidade: 'Ferias', entidadeId: id, valorAnterior: { status: 'SOLICITADA' }, valorNovo: { status: 'CANCELADA' }, origem: 'MANUAL', contexto: 'Pedido de férias retirado pelo funcionário' });
  return { id, status: 'CANCELADA' };
}

/** Lista para o RH (pendentes primeiro) ou só os do funcionário. */
export async function listarPedidos(empresaId: string, filtro: { funcionarioId?: string; status?: string } = {}) {
  const lista = await prisma.ferias.findMany({
    where: { funcionario: { empresaId }, solicitadoEm: { not: null }, ...(filtro.funcionarioId ? { funcionarioId: filtro.funcionarioId } : {}), ...(filtro.status ? { status: filtro.status } : {}) },
    include: { funcionario: { select: { nome: true } } },
    orderBy: [{ solicitadoEm: 'desc' }], take: 200,
  });
  const ordem = (s: string) => (s === 'SOLICITADA' ? 0 : 1);
  return lista.sort((a, b) => ordem(a.status) - ordem(b.status)).map((f) => ({
    id: f.id, funcionarioId: f.funcionarioId, nome: f.funcionario.nome, de: dia(f.inicio), ate: dia(f.fim), dias: diasEntre(dia(f.inicio), dia(f.fim)).length,
    status: f.status, observacao: f.observacao, motivoRecusa: f.motivoRecusa, solicitadoEm: f.solicitadoEm, decididoEm: f.decididoEm,
  }));
}
