/**
 * Habilidade de Equipe/RH da NEXUS AI (15/12/2026, ideias do OpenJarvis: cada área uma
 * "habilidade" separada). Somente leitura: escala do dia (quem trabalha, folga, férias) e
 * férias lançadas num período. Nada de salário, CPF ou dados pessoais além do nome.
 */
import { filtroFeriasValidas } from '../../rh/ferias-status.js';
import { z } from 'zod';
import { prisma } from '../../../lib/prisma.js';
import type { Ferramenta } from '../tipos.js';
import { diaLocal, equipeDoDia } from '../../rh/equipe-do-dia.service.js';
import { zDia } from '../../../lib/data-calendario.js';


export const equipeDoDiaFerramenta: Ferramenta<{ dia?: string; filialId?: string }> = {
  nome: 'equipe_do_dia',
  descricao: 'Escala de um dia: quem trabalha (com horário de entrada e saída), quem está de folga e quem está de férias. Sem "dia", usa hoje. temEscala=false quando o RH não lançou escala para o dia.',
  parametros: { type: 'object', properties: {
    dia: { type: 'string', description: 'Dia no formato AAAA-MM-DD. Padrão: hoje.' },
    filialId: { type: 'string', description: 'Id da filial (use listar_filiais). Sem ele, a empresa toda.' },
  } },
  validar: z.object({ dia: zDia().optional(), filialId: z.string().trim().min(1).max(60).optional() }),
  permissao: { modulo: 'rh', acao: 'visualizar' },
  escopoFilial: 'filial',
  async executar(ctx, { dia, filialId }) {
    const r = await equipeDoDia(ctx.empresaId, dia ?? diaLocal(new Date()), filialId ?? null);
    return { ...r, totais: { trabalham: r.trabalham.length, folga: r.folga.length, ferias: r.ferias.length } };
  },
};

export const feriasDoPeriodo: Ferramenta<{ dias: number }> = {
  nome: 'ferias_do_periodo',
  descricao: 'Férias lançadas (não canceladas) que estão acontecendo agora ou começam nos próximos N dias: nome, início e fim.',
  parametros: { type: 'object', properties: { dias: { type: 'integer', description: 'Próximos dias (1 a 180). Padrão 30.' } } },
  validar: z.object({ dias: z.coerce.number().int().min(1).max(180).default(30) }),
  permissao: { modulo: 'rh', acao: 'visualizar' },
  async executar(ctx, { dias }) {
    const hoje = diaLocal(new Date());
    const ini = new Date(`${hoje}T00:00:00Z`);
    const fim = new Date(ini.getTime() + dias * 86_400_000);
    const fs = await prisma.ferias.findMany({
      where: { funcionario: { empresaId: ctx.empresaId }, status: filtroFeriasValidas, inicio: { lte: fim }, fim: { gte: ini } },
      select: { inicio: true, fim: true, funcionario: { select: { nome: true } } }, orderBy: { inicio: 'asc' }, take: 200,
    });
    const d = (x: Date) => x.toISOString().slice(0, 10);
    return { periodo: `${hoje} a ${d(fim)}`, total: fs.length, ferias: fs.map((f) => ({ nome: f.funcionario.nome, de: d(f.inicio), ate: d(f.fim), emAndamento: d(f.inicio) <= hoje })) };
  },
};

export const FERRAMENTAS_RH = [equipeDoDiaFerramenta, feriasDoPeriodo];
