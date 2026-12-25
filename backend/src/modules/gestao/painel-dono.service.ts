/**
 * Fase 8 — painel do dono: o resumo do negócio numa resposta só, com comparação ao período
 * anterior, e envio agendado por e-mail ou WhatsApp (só com PAINEL_ENVIO=1 no servidor).
 * Só leitura do que já existe: vendas, custo, financeiro, estoque, perdas, crediário e delivery.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { comTenant, comoSistema } from '../../lib/tenant-context.js';
import { painelPerdas } from '../mercado/perdas-caixa.service.js';
import { carteira } from '../roupas/crediario.service.js';
import { horaLocal } from '../comandas/operacao-restaurante.service.js';
import { diaLocal, equipeDoDia, linhasDaEquipe } from '../rh/equipe-do-dia.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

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
  return { vendas: t?.vendas ?? 0, total: r2(Number(t?.total ?? 0)), custo: r2(Number(t?.custo ?? 0)) };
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
      AND p."sku" NOT LIKE 'NXC-%' ${p.filialId ? Prisma.sql`AND v."filialId" = ${p.filialId}` : Prisma.empty}
    GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 5`);
  const em7 = new Date(hoje.getTime() + 7 * 86_400_000);
  const filtroFin = { empresaId, ...(p.filialId ? { filialId: p.filialId } : {}) };
  const [receber, pagar, vencidoReceber, vencidoPagar] = await Promise.all([
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'RECEITA', status: 'PENDENTE', vencimento: { gte: hoje, lte: em7 } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'DESPESA', status: 'PENDENTE', vencimento: { gte: hoje, lte: em7 } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'RECEITA', status: { in: ['PENDENTE', 'VENCIDO'] }, vencimento: { lt: hoje } }, _sum: { valor: true } }),
    prisma.financeiro.aggregate({ where: { ...filtroFin, tipo: 'DESPESA', status: { in: ['PENDENTE', 'VENCIDO'] }, vencimento: { lt: hoje } }, _sum: { valor: true } }),
  ]);
  const [estoque] = await prisma.$queryRaw<Array<{ valor: number; ruptura: number; abaixo: number }>>(Prisma.sql`
    SELECT COALESCE(SUM(GREATEST(e."quantidade", 0) * p."custo"), 0)::float8 AS valor,
      COUNT(*) FILTER (WHERE e."quantidade" <= 0 AND p."status" = 'ATIVO' AND p."controlaEstoque")::int AS ruptura,
      COUNT(*) FILTER (WHERE e."quantidade" > 0 AND e."quantidade" < p."estoqueMinimo" AND p."status" = 'ATIVO' AND p."controlaEstoque")::int AS abaixo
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
    vendas: { total: atual.total, quantidade: atual.vendas, ticketMedio: atual.vendas ? r2(atual.total / atual.vendas) : 0, anterior: anterior.total, variacaoPct: v, margemBruta: margem, margemPct: atual.total ? r2((margem / atual.total) * 100) : null },
    porFilial: porFilial.map((x) => ({ filialId: x.filialId, nome: filiais.get(x.filialId) ?? '—', total: r2(Number(x.total)), vendas: x.vendas })),
    topProdutos: topProdutos.map((x) => ({ produtoId: x.produtoId, nome: x.nome, quantidade: Number(x.qtd), total: r2(Number(x.total)) })),
    financeiro: { receber7dias: r2(Number(receber._sum.valor ?? 0)), pagar7dias: r2(Number(pagar._sum.valor ?? 0)), receberVencido: r2(Number(vencidoReceber._sum.valor ?? 0)), pagarVencido: r2(Number(vencidoPagar._sum.valor ?? 0)) },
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
export function deveEnviar(e: { frequencia: string; hora: string; diaSemana: number | null; ultimoEnvioEm: Date | null; ultimoErro?: string | null; updatedAt?: Date }, agora: Date): boolean {
  const { dia, hhmm } = horaLocal(agora);
  if (hhmm < e.hora) return false;
  const hojeLocal = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora);
  if (e.ultimoEnvioEm && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(e.ultimoEnvioEm) === hojeLocal) return false;
  if (e.ultimoErro && e.updatedAt && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(e.updatedAt) === hojeLocal) {
    if (agora.getTime() - e.updatedAt.getTime() < HORA_MS) return false;
    if (minutosDoDia(hhmm) > minutosDoDia(e.hora) + 185) return false;
  }
  if (e.frequencia === 'SEMANAL') return dia === e.diaSemana;
  if (e.frequencia === 'MENSAL') return hojeLocal.endsWith('-01');
  return true;
}

/** E-mail e WhatsApp devolvem { status: 'FALHOU', erro } em vez de lançar; aqui isso vira erro. */
function conferirEnvio(r: unknown) {
  const x = r as { status?: string; erro?: string } | null | undefined;
  if (x?.status === 'FALHOU') throw new Error(x.erro || 'O envio foi recusado.');
}

export async function enviarPainel(envioId: string, empresaId: string, agora = new Date(), enviar?: { email?: (para: string, assunto: string, texto: string) => Promise<unknown>; whatsapp?: (para: string, texto: string) => Promise<unknown> }) {
  const e = await prisma.painelEnvio.findFirst({ where: { id: envioId, empresaId } });
  if (!e) throw NaoEncontrado('Envio não encontrado.');
  const per = periodoDoEnvio(e.frequencia, agora);
  const emp = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { nome: true } });
  const texto = textoDoPainel(emp?.nome ?? '', per.rotulo, await painelDoDono(empresaId, { de: per.de, ate: per.ate, filialId: e.filialId }, agora));
  try {
    if (e.canal === 'EMAIL') {
      const f = enviar?.email ?? (async (para: string, assunto: string, t: string) => (await import('../integracoes/central/email.service.js')).enviarEmail(empresaId, null, { para: [para], assunto, texto: t, origem: 'PAINEL_DONO' }));
      conferirEnvio(await f(e.destino, `Resumo do negócio (${per.rotulo})`, texto));
    } else {
      const f = enviar?.whatsapp ?? (async (para: string, t: string) => (await import('../integracoes/central/whatsapp.service.js')).enviarWhatsApp(empresaId, null, { para, tipo: 'TEXTO', texto: t, origem: 'PAINEL_DONO', consentimento: true }));
      conferirEnvio(await f(e.destino, texto));
    }
    await prisma.painelEnvio.update({ where: { id: e.id }, data: { ultimoEnvioEm: agora, ultimoErro: null } });
    return { ok: true, texto };
  } catch (err) {
    await prisma.painelEnvio.update({ where: { id: e.id }, data: { ultimoErro: (err instanceof Error ? err.message : 'falha').slice(0, 300) } });
    return { ok: false, erro: err instanceof Error ? err.message : 'falha' };
  }
}

let timer: NodeJS.Timeout | null = null;
export function iniciarEnviosPainel(log?: { warn: (o: unknown, m: string) => void }) {
  if (timer || process.env.PAINEL_ENVIO !== '1') return;
  timer = setInterval(async () => {
    const agora = new Date();
    const envios = await comoSistema('painel:envios', () => prisma.painelEnvio.findMany({ where: { ativo: true } })).catch(() => []);
    for (const e of envios) {
      if (!deveEnviar(e, agora)) continue;
      await comTenant(e.empresaId, () => enviarPainel(e.id, e.empresaId, agora)).catch((err) => log?.warn({ err: err instanceof Error ? err.message : 'erro' }, 'envio do painel falhou'));
    }
  }, 5 * 60_000);
  timer.unref?.();
}
export function pararEnviosPainel() { if (timer) clearInterval(timer); timer = null; }
