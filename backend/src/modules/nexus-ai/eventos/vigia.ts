/**
 * Vigia de hora em hora, com memória (15/12/2026, ideia do "monitor" do OpenJarvis).
 *
 * O monitor diário (insightsDiarios) compara dias INTEIROS. O vigia olha o dia em andamento e
 * avisa cedo, só quando algo foge do normal da própria loja:
 *   1. VENDA_ABAIXO_DO_HORARIO: o faturamento de hoje até agora está bem abaixo do que a loja
 *      costuma fazer até a mesma hora no mesmo dia da semana (mediana das últimas 4 semanas).
 *   2. PRODUTO_PAROU_DE_VENDER: produto que vendia quase todo dia, tem estoque e não vende há
 *      3 dias (preço errado, código de barras, produto escondido na loja...).
 *   3. CAIXA_COM_DIFERENCA: caixa fechado com sobra/falta acima do limite.
 *
 * MEMÓRIA: cada aviso guarda o "assunto" (ex.: o produto, o operador do caixa). Antes de avisar,
 * o vigia conta quantas vezes o mesmo assunto apareceu nos últimos 30 dias e diz isso no texto
 * ("3ª vez em 30 dias"); a repetição sobe a severidade. Sem tabela nova: a memória é a própria
 * outbox AIEvento.
 *
 * Determinístico (sem modelo de IA): funciona com o Gemini fora do ar e não gasta tokens.
 * Os eventos seguem o caminho de sempre (AIEvento → worker → Alerta + insight).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { valorDevolvido } from '../../../lib/devolucoes.js';
import type { EventoDetectado, Severidade } from './regras.js';
import { diaLocal } from '../../rh/equipe-do-dia.service.js';

const DIA_MS = 86_400_000;
/** Brasília (UTC−3, sem horário de verão desde 2019) — o mesmo corte de dia do Painel do dono. */
const FUSO_MS = 3 * 3_600_000;

export const LIMIARES_VIGIA = {
  vendaHora: { semanas: 4, semanasComVendaMin: 3, esperadoMinimo: 300, abaixo: 0.6, muitoAbaixo: 0.4, aPartirDaHora: 11, ateHora: 23 },
  produtoParado: { diasSemVenda: 3, diasBase: 28, diasComVendaMin: 8, esperadoMinimo: 3, vendasRecentesMin: 10, maximo: 5 },
  caixa: { diferencaMinima: 20, janelaHoras: 26 },
  memoriaDias: 30,
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const mediana = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const inicioDoDiaLocal = (agora: Date) => new Date(Date.parse(`${diaLocal(agora)}T00:00:00Z`) + FUSO_MS);

/** Evento do vigia antes da memória: `assunto` identifica o que se repete (produto, operador...). */
type Achado = { tipo: string; assunto: string; chave: string; severidade: Severidade; dados: Record<string, unknown> };

async function faturamento(empresaId: string, de: Date, ate: Date): Promise<number> {
  const a = await prisma.venda.aggregate({ where: { empresaId, status: 'FINALIZADA', createdAt: { gte: de, lt: ate } }, _sum: { total: true } });
  return Number(a._sum.total ?? 0) - await valorDevolvido(empresaId, { gte: de, lt: ate });
}

/** 1. Venda de hoje até agora x mesma janela do mesmo dia da semana nas semanas anteriores. */
export async function vendaAbaixoDoHorario(empresaId: string, agora: Date): Promise<Achado[]> {
  const L = LIMIARES_VIGIA.vendaHora;
  const ini = inicioDoDiaLocal(agora);
  const decorrido = agora.getTime() - ini.getTime();
  const hora = Math.floor(decorrido / 3_600_000);
  if (hora < L.aPartirDaHora || hora >= L.ateHora) return [];
  const [hoje, ...anteriores] = await Promise.all([
    faturamento(empresaId, ini, agora),
    ...Array.from({ length: L.semanas }, (_, i) => {
      const de = new Date(ini.getTime() - (i + 1) * 7 * DIA_MS);
      return faturamento(empresaId, de, new Date(de.getTime() + decorrido));
    }),
  ]);
  const comVenda = anteriores.filter((v) => v > 0);
  if (comVenda.length < L.semanasComVendaMin) return [];
  const esperado = mediana(comVenda);
  if (esperado < L.esperadoMinimo || hoje >= esperado * L.abaixo) return [];
  const dia = diaLocal(agora);
  const hh = `${String(hora).padStart(2, '0')}h`;
  return [{
    tipo: 'VENDA_ABAIXO_DO_HORARIO', assunto: 'venda-hora', chave: `vigia:venda-hora:${dia}`,
    severidade: hoje < esperado * L.muitoAbaixo ? 'ALTA' : 'MEDIA',
    dados: { area: 'vendas', dia, ateHora: hh, atual: r2(hoje), esperado: r2(esperado), percentual: Math.round((hoje / esperado) * 100), semanasComparadas: comVenda.length },
  }];
}

/** 2. Produtos que vendiam quase todo dia, têm estoque e pararam de sair. */
export async function produtosQuePararam(empresaId: string, agora: Date): Promise<Achado[]> {
  const L = LIMIARES_VIGIA.produtoParado;
  const recIni = new Date(agora.getTime() - L.diasSemVenda * DIA_MS);
  const baseIni = new Date(recIni.getTime() - L.diasBase * DIA_MS);
  // Loja fechada (feriado, reforma) não é produto parado: exige movimento no período recente.
  const recentes = await prisma.venda.count({ where: { empresaId, status: 'FINALIZADA', createdAt: { gte: recIni } } });
  if (recentes < L.vendasRecentesMin) return [];
  const linhas = await prisma.$queryRaw<Array<{ produtoId: string; nome: string; dias: number; qtd: number; total: number }>>(Prisma.sql`
    WITH base AS (
      SELECT vi."produtoId", COUNT(DISTINCT date_trunc('day', v."createdAt" - interval '3 hours'))::int AS dias,
        SUM(vi."quantidade")::float8 AS qtd, SUM(vi."total")::float8 AS total
      FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId"
      WHERE v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${baseIni} AND v."createdAt" < ${recIni}
      GROUP BY 1
      HAVING COUNT(DISTINCT date_trunc('day', v."createdAt" - interval '3 hours')) >= ${L.diasComVendaMin}
    )
    SELECT b."produtoId", p."nome", b.dias, b.qtd, b.total
    FROM base b JOIN "Produto" p ON p."id" = b."produtoId"
    WHERE p."empresaId" = ${empresaId} AND p."status" = 'ATIVO' AND COALESCE(p."sku", '') NOT LIKE 'NXC-%'
      AND NOT EXISTS (SELECT 1 FROM "VendaItem" vi JOIN "Venda" v ON v."id" = vi."vendaId"
        WHERE vi."produtoId" = b."produtoId" AND v."empresaId" = ${empresaId} AND v."status" = 'FINALIZADA' AND v."createdAt" >= ${recIni})
      AND EXISTS (SELECT 1 FROM "Estoque" e WHERE e."produtoId" = b."produtoId" AND e."empresaId" = ${empresaId} AND e."quantidade" > 0)
    ORDER BY b.total DESC
    LIMIT ${L.maximo * 3}`);
  const semana = Math.floor((agora.getTime() - FUSO_MS) / (7 * DIA_MS));
  return linhas
    .map((l) => ({ ...l, esperado: (Number(l.qtd) / L.diasBase) * L.diasSemVenda }))
    .filter((l) => l.esperado >= L.esperadoMinimo)
    .slice(0, L.maximo)
    .map((l) => ({
      tipo: 'PRODUTO_PAROU_DE_VENDER', assunto: `produto:${l.produtoId}`, chave: `vigia:parado:${l.produtoId}:${semana}`,
      severidade: 'MEDIA' as Severidade,
      dados: { area: 'estoque', produtoId: l.produtoId, produto: l.nome, diasSemVenda: L.diasSemVenda, diasComVendaAntes: Number(l.dias), diasBase: L.diasBase, esperado: r2(l.esperado), faturamentoBase: r2(Number(l.total)) },
    }));
}

/** 3. Caixas fechados recentemente com sobra ou falta acima do limite. */
export async function caixasComDiferenca(empresaId: string, agora: Date): Promise<Achado[]> {
  const L = LIMIARES_VIGIA.caixa;
  const cs = await prisma.caixa.findMany({
    where: { empresaId, status: 'FECHADO', fechadoEm: { gte: new Date(agora.getTime() - L.janelaHoras * 3_600_000) }, OR: [{ diferenca: { gte: L.diferencaMinima } }, { diferenca: { lte: -L.diferencaMinima } }] },
    select: { id: true, usuarioId: true, diferenca: true, fechadoEm: true, usuario: { select: { nome: true } }, filial: { select: { nome: true } } },
    take: 50,
  });
  return cs.map((c) => {
    const d = r2(Number(c.diferenca ?? 0));
    return {
      tipo: 'CAIXA_COM_DIFERENCA', assunto: `caixa-operador:${c.usuarioId}`, chave: `vigia:caixa:${c.id}`,
      severidade: (Math.abs(d) >= 100 ? 'ALTA' : 'MEDIA') as Severidade,
      dados: { area: 'vendas', caixaId: c.id, operador: c.usuario?.nome ?? '—', filial: c.filial?.nome ?? '—', diferenca: d, fechadoEm: c.fechadoEm?.toISOString() ?? null },
    };
  });
}

const SOBE: Record<Severidade, Severidade> = { BAIXA: 'MEDIA', MEDIA: 'ALTA', ALTA: 'ALTA', CRITICA: 'CRITICA' };

/**
 * A memória: quantas vezes o mesmo assunto já foi avisado nos últimos 30 dias (sem contar o
 * próprio fato, que pode já ter sido registrado numa rodada anterior). 3+ vezes sobe a severidade.
 */
export async function comMemoria(empresaId: string, achados: Achado[], agora: Date): Promise<EventoDetectado[]> {
  if (!achados.length) return [];
  const desde = new Date(agora.getTime() - LIMIARES_VIGIA.memoriaDias * DIA_MS);
  const anteriores = await prisma.aIEvento.findMany({ where: { empresaId, tipo: 'VIGIA', createdAt: { gte: desde } }, select: { chave: true, dados: true }, take: 2000 });
  return achados.map((a) => {
    const vezesAntes = anteriores.filter((e) => e.chave !== a.chave && (e.dados as any)?.assunto === a.assunto).length;
    const vezes30d = vezesAntes + 1;
    return { empresaId, tipo: 'VIGIA', chave: a.chave, severidade: vezes30d >= 3 ? SOBE[a.severidade] : a.severidade, dados: { ...a.dados, tipo: a.tipo, assunto: a.assunto, vezes30d } };
  });
}

/** Uma rodada do vigia para uma empresa. Uma verificação que falha não impede as outras. */
export async function vigiar(empresaId: string, agora = new Date()): Promise<{ eventos: EventoDetectado[]; falhas: string[] }> {
  const falhas: string[] = [];
  const verificacoes: Array<[string, (e: string, a: Date) => Promise<Achado[]>]> = [
    ['venda-hora', vendaAbaixoDoHorario], ['produto-parado', produtosQuePararam], ['caixa', caixasComDiferenca],
  ];
  const achados: Achado[] = [];
  for (const [nome, f] of verificacoes) {
    try { achados.push(...(await f(empresaId, agora))); } catch { falhas.push(nome); }
  }
  return { eventos: await comMemoria(empresaId, achados, agora), falhas };
}

const brl = (n: unknown) => `R$ ${Number(n ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ordinal = (n: number) => `${n}ª`;

/** Texto do alerta (usado pelo worker). */
export function descreverVigia(d: any): { titulo: string; descricao: string; modulo: string; tipoAlerta: 'QUEDA_VENDAS' | 'ANOMALIA_IA'; entidade?: string; entidadeId?: string } {
  const memoria = Number(d.vezes30d) >= 2 ? ` É a ${ordinal(Number(d.vezes30d))} vez nos últimos 30 dias.` : '';
  switch (d.tipo) {
    case 'VENDA_ABAIXO_DO_HORARIO':
      return { modulo: 'vendas', tipoAlerta: 'QUEDA_VENDAS',
        titulo: `Vendas de hoje ${100 - Number(d.percentual)}% abaixo do normal até as ${d.ateHora}`,
        descricao: `Até as ${d.ateHora} a loja vendeu ${brl(d.atual)}. No mesmo dia da semana, até a mesma hora, costuma vender ${brl(d.esperado)} (mediana das últimas ${d.semanasComparadas} semanas).${memoria} Vale conferir movimento, PDV e equipe.` };
    case 'PRODUTO_PAROU_DE_VENDER':
      return { modulo: 'estoque', tipoAlerta: 'ANOMALIA_IA', entidade: 'Produto', entidadeId: d.produtoId,
        titulo: `${d.produto} parou de vender`,
        descricao: `${d.produto} vendeu em ${d.diasComVendaAntes} dos ${d.diasBase} dias anteriores, tem estoque e não vende há ${d.diasSemVenda} dias (o normal seria cerca de ${Number(d.esperado).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} unidade(s) nesse tempo).${memoria} Confira preço, código de barras e se o produto está exposto.` };
    case 'CAIXA_COM_DIFERENCA':
      return { modulo: 'vendas', tipoAlerta: 'ANOMALIA_IA', entidade: 'Caixa', entidadeId: d.caixaId,
        titulo: `Caixa com ${Number(d.diferenca) < 0 ? 'falta' : 'sobra'} de ${brl(Math.abs(Number(d.diferenca)))} — ${d.operador}`,
        descricao: `O caixa de ${d.operador} (${d.filial}) fechou com ${Number(d.diferenca) < 0 ? 'falta' : 'sobra'} de ${brl(Math.abs(Number(d.diferenca)))}.${memoria ? memoria.replace('vez', 'diferença deste operador') : ''} Confira a contagem e as sangrias.` };
    default:
      return { modulo: 'ia', tipoAlerta: 'ANOMALIA_IA', titulo: 'Aviso do vigia', descricao: 'Algo fora do normal foi detectado.' };
  }
}
