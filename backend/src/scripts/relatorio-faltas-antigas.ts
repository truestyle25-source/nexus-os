/**
 * Relatório SÓ DE LEITURA das faltas automáticas antigas (Fase 1, 17/12/2026).
 *
 * Antes da regra nova, o fechamento marcava falta de segunda a sexta para
 * todos, sem olhar férias, suspensão, folga da escala, afastamento ou feriado
 * (achado C-04 do Master Stress Lab). Este relatório lista, por empresa, as
 * faltas automáticas já gravadas que a regra nova NÃO criaria, com o motivo.
 *
 * NÃO altera nada: só faz SELECT. Estornar qualquer falta depende de
 * autorização expressa do Samuel, item por item ou empresa por empresa.
 *
 * Uso: npx tsx src/scripts/relatorio-faltas-antigas.ts [saida.json]
 * (usa o DATABASE_URL do ambiente; na produção, só com autorização)
 */
import { writeFileSync } from 'node:fs';
import { prisma } from '../lib/prisma.js';
import { dataNoFuso } from '../lib/fuso.js';
import { obrigacaoDoDia, feriadoNacional, type ContextoApuracao, type PeriodoSemTrabalho } from '../modules/rh/ponto-fechamento.service.js';
import { filtroFeriasValidas } from '../modules/rh/ferias-status.js';
import type { DiaJornada } from '../modules/rh/escala-banco.service.js';

const dia = (d: Date) => dataNoFuso(d, 'UTC');

type Motivo = 'FERIAS' | 'SUSPENSAO' | 'AFASTADO' | 'FOLGA_ESCALA' | 'FERIADO' | 'FORA_DA_JORNADA' | 'SEM_CONTROLE_DE_PONTO';

async function main() {
  const saida = process.argv[2];
  // Falta automática antiga: gravada pelo fechamento (texto padrão), origem PONTO, sem id do relógio.
  const faltas = await prisma.ponto.findMany({
    where: { falta: true, origem: { in: ['PONTO', 'AUTOMATICO'] }, idExterno: null, inconsistencia: { startsWith: 'Falta apurada no fechamento' } },
    select: { id: true, empresaId: true, funcionarioId: true, data: true },
  });
  const porFunc = new Map<string, typeof faltas>();
  for (const f of faltas) porFunc.set(f.funcionarioId, [...(porFunc.get(f.funcionarioId) ?? []), f]);
  const ids = [...porFunc.keys()];
  const [funcs, ferias, suspensoes, escalas, controle] = await Promise.all([
    prisma.funcionario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, empresaId: true, status: true, jornadaTrabalhoId: true } }),
    prisma.ferias.findMany({ where: { funcionarioId: { in: ids }, status: filtroFeriasValidas }, select: { funcionarioId: true, inicio: true, fim: true } }),
    prisma.suspensao.findMany({ where: { funcionarioId: { in: ids }, statusPedido: { not: 'CANCELADA' } }, select: { funcionarioId: true, inicio: true, fim: true } }),
    prisma.escalaDia.findMany({ where: { funcionarioId: { in: ids } }, select: { funcionarioId: true, data: true, folga: true } }),
    prisma.ponto.groupBy({ by: ['funcionarioId'], where: { funcionarioId: { in: ids }, falta: false, entrada: { not: null }, origem: 'PONTO' }, _min: { data: true } }),
  ]);
  const jornadaIds = [...new Set(funcs.map((f) => f.jornadaTrabalhoId).filter((x): x is string => !!x))];
  const jornadas = new Map((await prisma.jornadaTrabalho.findMany({ where: { id: { in: jornadaIds } }, select: { id: true, tipo: true, dias: true, entrada: true, saida: true, intervaloMin: true } })).map((j) => [j.id, j]));
  const empresas = new Map((await prisma.empresa.findMany({ where: { id: { in: [...new Set(faltas.map((f) => f.empresaId))] } }, select: { id: true, nome: true } })).map((e) => [e.id, e.nome]));
  const inicio = new Map(controle.map((c) => [c.funcionarioId, c._min.data ? dia(c._min.data) : null]));

  const linhas: { empresa: string; funcionario: string; data: string; motivo: Motivo; pontoId: string }[] = [];
  let mantidas = 0;
  for (const f of funcs) {
    const semTrabalho: PeriodoSemTrabalho[] = [
      ...ferias.filter((x) => x.funcionarioId === f.id).map((x) => ({ de: dia(x.inicio), ate: dia(x.fim), motivo: 'FERIAS' as const })),
      ...suspensoes.filter((x) => x.funcionarioId === f.id).map((x) => ({ de: dia(x.inicio), ate: dia(x.fim), motivo: 'SUSPENSAO' as const })),
    ];
    const j = f.jornadaTrabalhoId ? jornadas.get(f.jornadaTrabalhoId) : undefined;
    const ctx: ContextoApuracao = {
      inicioDoControle: '0000-01-01', // o controle é avaliado à parte, como último motivo
      escala: new Map(escalas.filter((e) => e.funcionarioId === f.id).map((e) => [e.data, e.folga])),
      jornada: j ? { ...j, dias: (j.dias as unknown as DiaJornada[]) ?? [] } : null,
      semTrabalho,
      afastado: f.status === 'AFASTADO',
    };
    for (const p of porFunc.get(f.id) ?? []) {
      const d = dia(p.data);
      let motivo: Motivo | null = null;
      const periodo = semTrabalho.find((x) => x.de <= d && d <= x.ate);
      if (periodo) motivo = periodo.motivo;
      else if (ctx.afastado) motivo = 'AFASTADO';
      else if (ctx.escala.get(d) === true) motivo = 'FOLGA_ESCALA';
      else if (ctx.escala.get(d) === undefined && feriadoNacional(d)) motivo = 'FERIADO';
      else if (!obrigacaoDoDia(d, ctx)) motivo = 'FORA_DA_JORNADA';
      else { const ini = inicio.get(f.id); if (!ini || d < ini) motivo = 'SEM_CONTROLE_DE_PONTO'; }
      if (!motivo) { mantidas += 1; continue; }
      linhas.push({ empresa: empresas.get(f.empresaId) ?? f.empresaId, funcionario: f.nome, data: d, motivo, pontoId: p.id });
    }
  }
  const resumo: Record<string, Record<Motivo, number>> = {};
  for (const l of linhas) { resumo[l.empresa] ??= {} as Record<Motivo, number>; resumo[l.empresa][l.motivo] = (resumo[l.empresa][l.motivo] ?? 0) + 1; }
  const resultado = { geradoEm: new Date().toISOString(), somenteLeitura: true, faltasAntigas: faltas.length, quePermaneceriam: mantidas, queARegraNovaNaoCriaria: linhas.length, resumoPorEmpresa: resumo, linhas };
  if (saida) writeFileSync(saida, JSON.stringify(resultado, null, 2));
  console.log(JSON.stringify({ ...resultado, linhas: `${linhas.length} linha(s)${saida ? ` em ${saida}` : ''}` }, null, 2));
}

main().finally(() => prisma.$disconnect());
