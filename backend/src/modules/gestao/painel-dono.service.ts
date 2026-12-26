/**
 * Fase 8 — painel do dono: o resumo do negócio numa resposta só, com comparação ao período
 * anterior, e envio agendado por e-mail ou WhatsApp (só com PAINEL_ENVIO=1 no servidor).
 * Só leitura do que já existe: vendas, custo, financeiro, estoque, perdas, crediário e delivery.
 */
import { Prisma, type PainelEnvio } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { devolucoesDoPeriodo, devolvidoPor, devolvidoPorProduto, totalDevolvido } from '../../lib/devolucoes.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { comTenant, comoSistema } from '../../lib/tenant-context.js';
import { painelPerdas } from '../mercado/perdas-caixa.service.js';
import { carteira } from '../roupas/crediario.service.js';
import { horaLocal } from '../comandas/operacao-restaurante.service.js';
import { diaLocal, equipeDoDia, linhasDaEquipe } from '../rh/equipe-do-dia.service.js';
import { falhaIgnorada } from '../../lib/logger.js';
import { descontoDasParcelasAbertas } from '../../lib/crediario-no-caixa.js';
import { dataNoFuso, instanteNaHoraLocal } from '../../lib/fuso.js';
import { fusoDaEmpresa, parametroBooleano } from '../parametros/parametros.service.js';
import { avisarFalhaPorEmail, CHAVE_RESUMO_CURTO, enviarResumoWhatsApp, resumoCurto } from './resumo-dia.service.js';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const variacao = (a: number, b: number) => (b > 0 ? r2(((a - b) / b) * 100) : null);
const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

async function vendasDoPeriodo(empresaId: string, de: Date, ate: Date, filialId?: string | null) {
  const f = filialId ? Prisma.sql`AND v."filialId" = ${filialId}` : Prisma.empty;
  const [t] = await prisma.$queryRaw<Array<{ vendas: number; total: number; custo: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS vendas, COALESCE(SUM(v."total"), 0)::float8 AS total,
      COALESCE((SELECT SUM(vi."custoUnitario" * vi."quantidade") FROM "VendaItem" vi JOIN "Venda" v2 ON v2."id" = vi."vendaId"
        WHERE v2."empresaId" = ${empresaId} AND v2."status" = 'FINALIZADA' AND v2."createdAt" >= ${de} AND v2."createdAt" < ${ate}
        ${filialId ? Prisma.sql`AND v2."filialId" = ${filialId}` : Prisma.empty}), 0)::float8 AS custo
    FROM "Venda" v
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${de} AND v."createdAt" < ${ate} ${f}`);
  // Troca e devolução feitas no período saem do faturamento e do custo.
  const devolucoes = await devolucoesDoPeriodo(empresaId, { gte: de, lt: ate }, filialId ? { filialId } : {});
  const volta = totalDevolvido(devolucoes);
  const vendido = r2(Number(t?.total ?? 0));
  return { vendas: t?.vendas ?? 0, vendido, total: r2(vendido - volta.valor), custo: r2(Number(t?.custo ?? 0) - volta.custo), devolucoes };
}

export async function painelDoDono(empresaId: string, p: { de: Date; ate: Date; filialId?: string | null }, hoje = new Date()) {
  if (!(p.ate > p.de)) throw new ErroDeNegocio('Período inválido.', 422);
  const dur = p.ate.getTime() - p.de.getTime();
  const antes = { de: new Date(p.de.getTime() - dur), ate: p.de };
  const [atual, anterior] = await Promise.all([vendasDoPeriodo(empresaId, p.de, p.ate, p.filialId), vendasDoPeriodo(empresaId, antes.de, antes.ate, p.filialId)]);
  const porFilial = await prisma.$queryRaw<Array<{ filialId: string; total: number; vendas: number }>>(Prisma.sql`
    SELECT v."filialId", SUM(v."total")::float8 AS total, COUNT(*)::int AS vendas FROM "Venda" v
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${p.de} AND v."createdAt" < ${p.ate}
      ${p.filialId ? Prisma.sql`AND v."filialId" = ${p.filialId}` : Prisma.empty} GROUP BY 1 ORDER BY 2 DESC`);
  const filiais = new Map((await prisma.filial.findMany({ where: { empresaId }, select: { id: true, nome: true } })).map((f) => [f.id, f.nome]));
  const topProdutos = await prisma.$queryRaw<Array<{ produtoId: string; nome: string; qtd: number; total: number }>>(Prisma.sql`
    SELECT vi."produtoId", p."nome", SUM(vi."quantidade")::float8 AS qtd, SUM(vi."total")::float8 AS total
    FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId" JOIN "Produto" p ON p."id" = vi."produtoId"
    WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${p.de} AND v."createdAt" < ${p.ate}
      AND COALESCE(p."sku", '') NOT LIKE 'NXC-%' ${p.filialId ? Prisma.sql`AND v."filialId" = ${p.filialId}` : Prisma.empty}
    GROUP BY 1, 2 ORDER BY 4 DESC`);
  const devolvidoFilial = devolvidoPor(atual.devolucoes, (d) => d.filialId);
  const devolvidoProduto = devolvidoPorProduto(atual.devolucoes);
  const em7 = new Date(hoje.getTime() + 7 * 86_400_000);
  const filtroFin = { empresaId, ...(p.filialId ? { filialId: p.filialId } : {}) };
  const [receber, pagar, vencidoReceber, vencidoPagar, pagoDasParcelas, pagoDasVencidas] = await Promise.all([
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'RECEITA', status: 'PENDENTE', vencimento: { gte: hoje, lte: em7 } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'DESPESA', status: 'PENDENTE', vencimento: { gte: hoje, lte: em7 } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'RECEITA', status: { in: ['PENDENTE', 'VENCIDO'] }, vencimento: { lt: hoje } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'DESPESA', status: { in: ['PENDENTE', 'VENCIDO'] }, vencimento: { lt: hoje } }, _sum: { valor: true } }),
    // Parcela do crediário paga em parte: só o que falta continua a receber.
    descontoDasParcelasAbertas(empresaId, { filialId: p.filialId, vencimento: { gte: hoje, lte: em7 } }),
    descontoDasParcelasAbertas(empresaId, { filialId: p.filialId, vencimento: { lt: hoje } }),
  ]);
  const [estoque] = await prisma.$queryRaw<Array<{ valor: number; ruptura: number; abaixo: number }>>(Prisma.sql`
    SELECT COALESCE(SUM(GREATEST(e."quantidade", 0) * p."custo"), 0)::float8 AS valor,
      COUNT(*) FILTER (WHERE e."quantidade" <= 0 AND p."status" = 'ATIVO' AND p."controlaEstoque")::int AS ruptura,
      COUNT(*) FILTER (WHERE e."quantidade" > 0 AND e."quantidade" <= p."estoqueMinimo" AND p."status" = 'ATIVO' AND p."controlaEstoque")::int AS abaixo
    FROM "Estoque" e JOIN "Produto" p ON p."id" = e."produtoId"
    WHERE e."empresaId" = ${empresaId} ${p.filialId ? Prisma.sql`AND e."filialId" = ${p.filialId}` : Prisma.empty}`);
  const [perdas, cred, delivery, equipe] = await Promise.all([
    painelPerdas(empresaId, { de: p.de, ate: p.ate, filialId: p.filialId }).catch(falhaIgnorada('gestao/painel-dono.service', null)),
    carteira(empresaId, { filialId: p.filialId, de: p.de, ate: p.ate }, hoje).catch(falhaIgnorada('gestao/painel-dono.service', null)),
    prisma.pedidoDelivery.groupBy({ by: ['status'], where: { empresaId, createdAt: { gte: p.de, lt: p.ate }, ...(p.filialId ? { filialId: p.filialId } : {}) }, _count: { _all: true } }),
    // Quem trabalha, folga ou está de férias HOJE (escala do RH). Falha aqui não derruba o resumo.
    equipeDoDia(empresaId, diaLocal(hoje), p.filialId).catch(falhaIgnorada('gestao/painel-dono.service', null)),
  ]);
  const margem = r2(atual.total - atual.custo);
  const alertas: string[] = [];
  const v = variacao(atual.total, anterior.total);
  if (v != null && v <= -10) alertas.push(`Vendas ${Math.abs(v).toFixed(1).replace('.', ',')}% abaixo do período anterior.`);
  if ((estoque?.ruptura ?? 0) > 0) alertas.push(`${estoque.ruptura} produto(s) sem estoque.`);
  if (Number(vencidoPagar._sum.valor ?? 0) > 0) alertas.push(`Contas a pagar vencidas: ${brl(Number(vencidoPagar._sum.valor))}.`);
  if (perdas?.acimaDaMeta) alertas.push(`Perdas acima da meta (${String(perdas.percentual ?? 0).replace('.', ',')}%).`);
  if (cred && cred.inadimplenciaPct >= 10) alertas.push(`Inadimplência do crediário em ${String(cred.inadimplenciaPct).replace('.', ',')}%.`);
  return {
    periodo: { de: p.de, ate: p.ate }, filialId: p.filialId ?? null,
    vendas: { total: atual.total, quantidade: atual.vendas, ticketMedio: atual.vendas ? r2(atual.vendido / atual.vendas) : 0, anterior: anterior.total, variacaoPct: v, margemBruta: margem, margemPct: atual.total ? r2((margem / atual.total) * 100) : null },
    porFilial: porFilial.map((x) => ({ filialId: x.filialId, nome: filiais.get(x.filialId) ?? '—', total: r2(Number(x.total) - (devolvidoFilial.get(x.filialId) ?? 0)), vendas: x.vendas })).sort((a, b) => b.total - a.total),
    topProdutos: topProdutos.map((x) => {
      const volta = devolvidoProduto.get(x.produtoId);
      return { produtoId: x.produtoId, nome: x.nome, quantidade: Number(x.qtd) - (volta?.quantidade ?? 0), total: r2(Number(x.total) - (volta?.valor ?? 0)) };
    }).filter((x) => x.total > 0).sort((a, b) => b.total - a.total).slice(0, 5),
    financeiro: { receber7dias: r2(Number(receber._sum.valor ?? 0) - pagoDasParcelas.total), pagar7dias: r2(Number(pagar._sum.valor ?? 0)), receberVencido: r2(Number(vencidoReceber._sum.valor ?? 0) - pagoDasVencidas.total), pagarVencido: r2(Number(vencidoPagar._sum.valor ?? 0)) },
    estoque: { valorCusto: r2(Number(estoque?.valor ?? 0)), semEstoque: estoque?.ruptura ?? 0, abaixoDoMinimo: estoque?.abaixo ?? 0 },
    perdas: perdas ? { total: perdas.total, percentual: perdas.percentual, acimaDaMeta: perdas.acimaDaMeta } : null,
    crediario: cred ? { aReceber: cred.aReceber, vencido: cred.vencido, inadimplenciaPct: cred.inadimplenciaPct } : null,
    delivery: Object.fromEntries(delivery.map((d) => [d.status, d._count._all])),
    equipeHoje: equipe,
    alertas,
  };
}

export function textoDoPainel(nomeEmpresa: string, rotulo: string, r: Awaited<ReturnType<typeof painelDoDono>>): string {
  const linhas = [
    `NEXUS OS · ${nomeEmpresa} · ${rotulo}`,
    `Vendas: ${brl(r.vendas.total)} em ${r.vendas.quantidade} venda(s)${r.vendas.variacaoPct != null ? ` (${r.vendas.variacaoPct >= 0 ? '+' : ''}${String(r.vendas.variacaoPct).replace('.', ',')}% vs anterior)` : ''}`,
    `Ticket médio: ${brl(r.vendas.ticketMedio)} · Margem bruta: ${brl(r.vendas.margemBruta)}${r.vendas.margemPct != null ? ` (${String(r.vendas.margemPct).replace('.', ',')}%)` : ''}`,
    ...(r.porFilial.length > 1 ? r.porFilial.map((f) => `  ${f.nome}: ${brl(f.total)}`) : []),
    `A receber em 7 dias: ${brl(r.financeiro.receber7dias)} · A pagar em 7 dias: ${brl(r.financeiro.pagar7dias)}`,
    `Estoque (custo): ${brl(r.estoque.valorCusto)} · Sem estoque: ${r.estoque.semEstoque}`,
    ...(r.topProdutos.length ? [`Mais vendidos: ${r.topProdutos.slice(0, 3).map((t) => t.nome).join(', ')}`] : []),
    ...linhasDaEquipe(r.equipeHoje),
    ...(r.alertas.length ? ['Atenção:', ...r.alertas.map((a) => `- ${a}`)] : []),
  ];
  return linhas.join('\n');
}

// ---------------- Envio agendado ----------------

export interface EnvioEntrada { canal: 'EMAIL' | 'WHATSAPP'; destino: string; frequencia: 'DIARIA' | 'SEMANAL' | 'MENSAL'; hora: string; diaSemana?: number | null; filialId?: string | null; ativo?: boolean }

export async function salvarEnvio(empresaId: string, usuarioId: string, d: EnvioEntrada, id?: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(d.hora)) throw new ErroDeNegocio('Hora em HH:MM.', 422);
  if (d.frequencia === 'SEMANAL' && (d.diaSemana == null || d.diaSemana < 0 || d.diaSemana > 6)) throw new ErroDeNegocio('Escolha o dia da semana.', 422);
  if (d.canal === 'EMAIL' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.destino)) throw new ErroDeNegocio('E-mail inválido.', 422);
  if (d.canal === 'WHATSAPP' && d.destino.replace(/\D/g, '').length < 10) throw new ErroDeNegocio('Telefone inválido (DDD + número).', 422);
  if (d.filialId && !(await prisma.filial.count({ where: { id: d.filialId, empresaId } }))) throw NaoEncontrado('Filial não encontrada.');
  const dados = { canal: d.canal, destino: d.destino.trim().slice(0, 120), frequencia: d.frequencia, hora: d.hora, diaSemana: d.frequencia === 'SEMANAL' ? d.diaSemana! : null, filialId: d.filialId ?? null, ativo: d.ativo ?? true };
  let r;
  if (id) {
    if (!(await prisma.painelEnvio.count({ where: { id, empresaId } }))) throw NaoEncontrado('Envio não encontrado.');
    r = await prisma.painelEnvio.update({ where: { id }, data: { ...dados, ultimoErro: null } });
  } else r = await prisma.painelEnvio.create({ data: { empresaId, criadoPorId: usuarioId, ...dados } });
  await registrarAuditoria({ usuarioId, empresaId, acao: id ? 'EDITAR' : 'CRIAR', entidade: 'PainelEnvio', entidadeId: r.id, valorNovo: { canal: dados.canal, frequencia: dados.frequencia, hora: dados.hora }, origem: 'MANUAL' });
  return r;
}

/** Período do envio (fechado: ontem, semana passada ou mês passado) no fuso de São Paulo. */
export function periodoDoEnvio(frequencia: string, agora: Date): { de: Date; ate: Date; rotulo: string } {
  const dia = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 3)); // 00h BRT
  const hoje0 = dia(new Date(agora.getTime() - 3 * 3600_000));
  if (frequencia === 'DIARIA') return { de: new Date(hoje0.getTime() - 86_400_000), ate: hoje0, rotulo: 'ontem' };
  if (frequencia === 'SEMANAL') return { de: new Date(hoje0.getTime() - 7 * 86_400_000), ate: hoje0, rotulo: 'últimos 7 dias' };
  const ini = new Date(Date.UTC(hoje0.getUTCFullYear(), hoje0.getUTCMonth() - 1, 1, 3));
  return { de: ini, ate: new Date(Date.UTC(hoje0.getUTCFullYear(), hoje0.getUTCMonth(), 1, 3)), rotulo: 'mês passado' };
}

const HORA_MS = 60 * 60_000;
const minutosDoDia = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Está na hora deste envio e ainda não foi hoje? (mensal: dia 1)
 * Se a última tentativa de hoje falhou, tenta de novo de hora em hora, até 3 h depois do
 * horário marcado — sem isso o agendador repetiria a falha a cada 5 minutos.
 */
export function deveEnviar(e: { frequencia: string; hora: string; diaSemana: number | null; ultimoEnvioEm: Date | null; ultimoErro?: string | null; updatedAt?: Date; reservadoEm?: Date | null }, agora: Date, fuso = 'America/Sao_Paulo'): boolean {
  const { dia, hhmm } = horaLocal(agora, fuso);
  if (hhmm < e.hora) return false;
  const hojeLocal = dataNoFuso(agora, fuso);
  if (e.ultimoEnvioEm && dataNoFuso(e.ultimoEnvioEm, fuso) === hojeLocal) return false;
  // Saiu ou não saiu? Sem saber, não repete no mesmo dia: melhor faltar um resumo do que chegar dois.
  if (e.reservadoEm && dataNoFuso(e.reservadoEm, fuso) === hojeLocal) return false;
  if (e.ultimoErro && e.updatedAt && dataNoFuso(e.updatedAt, fuso) === hojeLocal) {
    if (agora.getTime() - e.updatedAt.getTime() < HORA_MS) return false;
    if (minutosDoDia(hhmm) > minutosDoDia(e.hora) + LIMITE_REPETICAO_MIN) return false;
  }
  if (e.frequencia === 'SEMANAL') return dia === e.diaSemana;
  if (e.frequencia === 'MENSAL') return hojeLocal.endsWith('-01');
  return true;
}

const LIMITE_REPETICAO_MIN = 185;
const INTERVALO_MIN = 5;
/** Depois de uma falha agora, o agendador ainda tenta hoje? (conta o intervalo entre as rodadas) */
export function temNovaTentativa(hora: string, agora: Date, fuso: string): boolean {
  const proxima = minutosDoDia(horaLocal(agora, fuso).hhmm) + 60 + INTERVALO_MIN;
  return proxima < 24 * 60 && proxima <= minutosDoDia(hora) + LIMITE_REPETICAO_MIN;
}

/** E-mail e WhatsApp devolvem { status: 'FALHOU', erro } em vez de lançar; aqui isso vira erro. */
class EnvioRecusado extends Error { constructor(mensagem: string, readonly incerto: boolean) { super(mensagem); } }
function conferirEnvio(r: unknown): string | null {
  const x = r as { id?: string; status?: string; erro?: string; incerto?: boolean } | null | undefined;
  if (x?.status === 'FALHOU') throw new EnvioRecusado(x.erro || 'O envio foi recusado.', Boolean(x.incerto));
  return x?.id ?? null;
}

const MINUTO_MS = 60_000;
const ERRO_INCERTO = 'A Meta não respondeu. O resumo pode ter chegado, por isso não foi repetido.';
const ERRO_REPETIDO = 'Este resumo acabou de ser enviado. Espere um minuto para enviar de novo.';

/** O resumo curto vale para o envio diário por WhatsApp de quem ligou o parâmetro. */
const usaResumoCurto = async (e: { empresaId: string; canal: string; frequencia: string }) =>
  e.canal === 'WHATSAPP' && e.frequencia === 'DIARIA' && parametroBooleano(e.empresaId, CHAVE_RESUMO_CURTO);

/** No máximo um e-mail por dia por envio; a falha do aviso não derruba o resto. */
async function avisarFalha(e: PainelEnvio, motivo: string, resumo: string | null, agora: Date, fuso: string, avisar = avisarFalhaPorEmail) {
  const inicio = instanteNaHoraLocal(dataNoFuso(agora, fuso), '00:00', fuso);
  const { count } = await prisma.painelEnvio.updateMany({ where: { id: e.id, OR: [{ avisoFalhaEm: null }, { avisoFalhaEm: { lt: inicio } }] }, data: { avisoFalhaEm: agora } });
  if (count) await avisar(e.empresaId, e.criadoPorId, motivo, resumo).catch(falhaIgnorada('gestao/painel-dono.service', null));
}

export interface CanaisDoPainel {
  email?: (para: string, assunto: string, texto: string) => Promise<unknown>;
  whatsapp?: (para: string, texto: string) => Promise<unknown>;
  avisar?: typeof avisarFalhaPorEmail;
}

export async function enviarPainel(envioId: string, empresaId: string, agora = new Date(), enviar?: CanaisDoPainel, agendado?: { updatedAt: Date }) {
  const e = await prisma.painelEnvio.findFirst({ where: { id: envioId, empresaId } });
  if (!e) throw NaoEncontrado('Envio não encontrado.');
  const recente = (d: Date | null) => !!d && Math.abs(agora.getTime() - d.getTime()) < MINUTO_MS;
  if (recente(e.reservadoEm) || recente(e.ultimoEnvioEm)) return { ok: false, erro: ERRO_REPETIDO };
  const per = periodoDoEnvio(e.frequencia, agora);
  const curto = await usaResumoCurto(e);
  const fuso = curto ? await fusoDaEmpresa(empresaId) : 'America/Sao_Paulo';
  const resumo = curto ? await resumoCurto(empresaId, { hora: e.hora, filialId: e.filialId, fuso }, agora) : null;
  const emp = resumo ? null : await prisma.empresa.findUnique({ where: { id: empresaId }, select: { nome: true } });
  const texto = resumo?.texto ?? textoDoPainel(emp?.nome ?? '', per.rotulo, await painelDoDono(empresaId, { de: per.de, ate: per.ate, filialId: e.filialId }, agora));
  // Reserva: só um dos envios simultâneos (dois servidores, clique duplo) ainda encontra a linha como foi lida.
  const reserva = await prisma.painelEnvio.updateMany({ where: { id: e.id, updatedAt: agendado?.updatedAt ?? e.updatedAt }, data: { reservadoEm: agora } });
  if (!reserva.count) return { ok: false, erro: ERRO_REPETIDO };
  let mensagemId: string | null = null;
  try {
    if (e.canal === 'EMAIL') {
      const f = enviar?.email ?? (async (para: string, assunto: string, t: string) => (await import('../integracoes/central/email.service.js')).enviarEmail(empresaId, null, { para: [para], assunto, texto: t, origem: 'PAINEL_DONO' }));
      conferirEnvio(await f(e.destino, `Resumo do negócio (${per.rotulo})`, texto));
    } else {
      const f = enviar?.whatsapp ?? (resumo ? (para: string) => enviarResumoWhatsApp(empresaId, para, resumo, agora)
        : async (para: string, t: string) => (await import('../integracoes/central/whatsapp.service.js')).enviarWhatsApp(empresaId, null, { para, tipo: 'TEXTO', texto: t, origem: 'PAINEL_DONO', consentimento: true }));
      mensagemId = conferirEnvio(await f(e.destino, texto));
    }
  } catch (err) {
    const incerto = curto && err instanceof EnvioRecusado && err.incerto;
    const erro = incerto ? ERRO_INCERTO : err instanceof Error ? err.message : 'falha';
    await prisma.painelEnvio.update({ where: { id: e.id }, data: { ultimoErro: erro.slice(0, 300), ...(incerto ? {} : { reservadoEm: null }) } });
    if (curto && agendado && (incerto || !temNovaTentativa(e.hora, agora, fuso))) await avisarFalha(e, erro, texto, agora, fuso, enviar?.avisar);
    return { ok: false, erro };
  }
  // Fora do try: se esta gravação falhar, a reserva fica e o resumo não sai duas vezes.
  await prisma.painelEnvio.update({ where: { id: e.id }, data: { ultimoEnvioEm: agora, ultimoErro: null, reservadoEm: null, ultimaMensagemId: curto ? mensagemId : null } });
  return { ok: true, texto };
}

/** Lista da tela; o resumo curto leva junto o que a Meta informou sobre a entrega. */
export async function listarEnvios(empresaId: string) {
  const linhas = await prisma.painelEnvio.findMany({ where: { empresaId }, orderBy: { createdAt: 'asc' } });
  const ids = linhas.flatMap((l) => l.ultimaMensagemId ?? []);
  const mensagens = new Map((ids.length ? await prisma.whatsappMensagem.findMany({ where: { empresaId, id: { in: ids } }, select: { id: true, status: true, erro: true } }) : []).map((m) => [m.id, m]));
  return linhas.map(({ reservadoEm: _r, avisoFalhaEm: _a, ultimaMensagemId, ...e }) => {
    const m = ultimaMensagemId ? mensagens.get(ultimaMensagemId) : undefined;
    return m ? { ...e, entrega: { status: m.status, erro: m.erro } } : e;
  });
}

/**
 * A Meta aceita e só depois diz que não entregou (número sem WhatsApp, modelo pausado). Aqui a falha
 * informada volta para a fila de tentativas, e o envio que parou no meio deixa de ficar sem resposta.
 */
async function conferirEntrega(e: PainelEnvio, agora: Date, fuso: string, avisar?: typeof avisarFalhaPorEmail): Promise<PainelEnvio | null> {
  let erro: string | null = null;
  let dados: Prisma.PainelEnvioUpdateManyMutationInput = {};
  if (e.reservadoEm && !e.ultimoErro && agora.getTime() - e.reservadoEm.getTime() > INTERVALO_MIN * MINUTO_MS) {
    erro = ERRO_INCERTO; dados = { ultimoErro: erro };
  } else if (e.ultimaMensagemId && e.ultimoEnvioEm && agora.getTime() - e.ultimoEnvioEm.getTime() < 24 * HORA_MS) {
    const m = await prisma.whatsappMensagem.findFirst({ where: { id: e.ultimaMensagemId, empresaId: e.empresaId, status: 'FALHOU' }, select: { erro: true } });
    if (m) { erro = m.erro || 'A Meta informou que a mensagem não foi entregue.'; dados = { ultimoErro: erro.slice(0, 300), ultimoEnvioEm: null, ultimaMensagemId: null }; }
  }
  if (!erro) return e;
  const { count } = await prisma.painelEnvio.updateMany({ where: { id: e.id, updatedAt: e.updatedAt }, data: dados });
  if (count && (erro === ERRO_INCERTO || !temNovaTentativa(e.hora, agora, fuso))) await avisarFalha(e, erro, null, agora, fuso, avisar);
  return null; // a próxima tentativa, se houver, é uma hora depois
}

/** Uma rodada do agendador. */
export async function rodarEnviosPainel(agora = new Date(), log?: { warn: (o: unknown, m: string) => void }, enviar?: CanaisDoPainel) {
  const envios = await comoSistema('painel:envios', () => prisma.painelEnvio.findMany({ where: { ativo: true } })).catch(falhaIgnorada('gestao/painel-dono.service', []));
  for (const lido of envios) {
    await comTenant(lido.empresaId, async () => {
      if (!(await usaResumoCurto(lido))) {
        if (deveEnviar({ ...lido, reservadoEm: null }, agora)) await enviarPainel(lido.id, lido.empresaId, agora, enviar, lido);
        return;
      }
      const fuso = await fusoDaEmpresa(lido.empresaId);
      const e = await conferirEntrega(lido, agora, fuso, enviar?.avisar);
      // Só tenta de novo se a falha anterior contou com isso; senão o e-mail já avisou que não chegou.
      if (e?.ultimoErro && dataNoFuso(e.updatedAt, fuso) === dataNoFuso(agora, fuso) && !temNovaTentativa(e.hora, e.updatedAt, fuso)) return;
      // Marcado para os últimos minutos do dia: sai às 23:50, senão a rodada seguinte já seria amanhã.
      if (e && deveEnviar({ ...e, hora: e.hora > '23:50' ? '23:50' : e.hora }, agora, fuso)) await enviarPainel(e.id, e.empresaId, agora, enviar, e);
    }).catch((err) => log?.warn({ err: err instanceof Error ? err.message : 'erro' }, 'envio do painel falhou'));
  }
}

let timer: NodeJS.Timeout | null = null;
export function iniciarEnviosPainel(log?: { warn: (o: unknown, m: string) => void }) {
  if (timer || process.env.PAINEL_ENVIO !== '1') return;
  timer = setInterval(() => void rodarEnviosPainel(new Date(), log), INTERVALO_MIN * MINUTO_MS);
  timer.unref?.();
}
export function pararEnviosPainel() { if (timer) clearInterval(timer); timer = null; }
