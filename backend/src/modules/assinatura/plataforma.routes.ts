/**
 * Etapa B · S2 — painel do dono da plataforma (todas as empresas clientes).
 *
 * Única exceção consciente ao isolamento por empresa: só para quem está em
 * PLATAFORMA_ADMIN_EMAILS (conferido no banco a cada chamada) e, em produção, com o
 * login em duas etapas ligado. Devolve só dados de conta e uso (contagens), nunca
 * vendas, clientes ou produtos das empresas. Toda alteração fica na auditoria.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { ehAdminPlataforma, esquecerAcesso } from './acesso.service.js';
import { nivelDeAcesso, PLANOS, precoDoPlano } from './planos.js';

const DIA = 86_400_000;

export async function plataformaRoutes(app: FastifyInstance) {
  const soAdmin = async (req: any, reply: any) => {
    const r = await ehAdminPlataforma(req.user.id);
    if (!r.ok) return reply.status(403).send({ error: r.motivo });
  };
  const opcoes = { preHandler: [(app as any).authenticate, soAdmin] };

  app.get('/plataforma/acesso', { preHandler: [(app as any).authenticate] }, async (req: any) => ehAdminPlataforma(req.user.id));

  app.get('/plataforma/resumo', opcoes, async () => comoSistema('plataforma:resumo', async () => {
    const agora = new Date();
    const desde30 = new Date(agora.getTime() - 30 * DIA);
    const empresas = await prisma.empresa.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, nome: true, cnpj: true, cidade: true, estado: true, ramo: true, status: true, createdAt: true,
        assinatura: { select: { status: true, plano: true, valorMensal: true, trialFim: true, proximaCobranca: true, atrasadaDesde: true, isenta: true, cobrancaAssinaturaId: true } },
        _count: { select: { usuarios: true, filiais: true, produtos: true } },
      },
    });
    const ids = empresas.map((e) => e.id);
    const inicioMesUtc = agora.toISOString().slice(0, 8) + '01';
    const [vendas30, ultimos, ia, chamados] = await Promise.all([
      prisma.venda.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, createdAt: { gte: desde30 } }, _count: { _all: true } }),
      prisma.usuario.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids } }, _max: { ultimoLogin: true } }),
      // S10 — custo por cliente: o que a IA gastou no mês (o maior custo variável hoje).
      prisma.aIConsumo.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, dia: { gte: inicioMesUtc } }, _sum: { custoCentavos: true, execucoes: true } }),
      prisma.chamadoSuporte.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, status: 'ABERTO' }, _count: { _all: true } }),
    ]);
    const iaPor = new Map(ia.map((i) => [i.empresaId, { custo: (i._sum.custoCentavos ?? 0) / 100, execucoes: i._sum.execucoes ?? 0 }]));
    const chamadosPor = new Map(chamados.map((c) => [c.empresaId, c._count._all]));
    const vendasPor = new Map(vendas30.map((v) => [v.empresaId, v._count._all]));
    const ultimoPor = new Map(ultimos.map((u) => [u.empresaId, u._max.ultimoLogin]));

    const linhas = empresas.map((e) => {
      const a = e.assinatura;
      const acesso = a ? nivelDeAcesso(a, agora) : null;
      const statusEfetivo = a ? (a.status === 'TRIAL' && agora > a.trialFim ? 'EXPIRADA' : a.status) : 'SEM_ASSINATURA';
      return {
        id: e.id, nome: e.nome, cnpj: e.cnpj, cidade: e.cidade, estado: e.estado, ramo: e.ramo, criadaEm: e.createdAt,
        empresaAtiva: e.status === 'ATIVO',
        status: statusEfetivo, plano: a?.plano ?? null, valorMensal: a ? Number(a.valorMensal) : 0, isenta: a?.isenta ?? false,
        trialFim: a?.trialFim ?? null, proximaCobranca: a?.proximaCobranca ?? null, atrasadaDesde: a?.atrasadaDesde ?? null,
        cobrancaAutomatica: Boolean(a?.cobrancaAssinaturaId), nivelAcesso: acesso?.nivel ?? 'LIVRE',
        usuarios: e._count.usuarios, filiais: e._count.filiais, produtos: e._count.produtos,
        vendas30d: vendasPor.get(e.id) ?? 0, ultimoAcesso: ultimoPor.get(e.id) ?? null,
        custoIaMes: iaPor.get(e.id)?.custo ?? 0, usoIaMes: iaPor.get(e.id)?.execucoes ?? 0, chamadosAbertos: chamadosPor.get(e.id) ?? 0,
      };
    });
    const conta = (s: string) => linhas.filter((l) => l.status === s && !l.isenta).length;
    const pagantes = linhas.filter((l) => (l.status === 'ATIVA' || l.status === 'ATRASADA') && !l.isenta);
    const mrr = Math.round(pagantes.reduce((s, l) => s + l.valorMensal, 0) * 100) / 100;
    const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1);
    return {
      indicadores: {
        empresas: linhas.length, ativas: conta('ATIVA'), teste: conta('TRIAL'), atrasadas: conta('ATRASADA'),
        expiradas: conta('EXPIRADA'), canceladas: conta('CANCELADA'), isentas: linhas.filter((l) => l.isenta).length,
        mrr, novasNoMes: linhas.filter((l) => l.criadaEm >= inicioMes).length,
        semUso30d: linhas.filter((l) => l.vendas30d === 0).length,
        custoIaMes: Math.round(linhas.reduce((s, l) => s + l.custoIaMes, 0) * 100) / 100,
        chamadosAbertos: linhas.reduce((s, l) => s + l.chamadosAbertos, 0),
      },
      planos: PLANOS.map((p) => ({ id: p, preco: precoDoPlano(p), empresas: linhas.filter((l) => l.plano === p).length })),
      empresas: linhas,
    };
  }));

  const esquemaAjuste = z.object({
    isenta: z.boolean().optional(),
    plano: z.enum(PLANOS).nullable().optional(),
    valorMensal: z.number().min(0).max(100000).optional(),
    estenderTesteDias: z.number().int().min(1).max(90).optional(),
    motivo: z.string().trim().min(3).max(300),
  });
  app.patch('/plataforma/empresas/:id/assinatura', opcoes, async (req: any, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = esquemaAjuste.parse(req.body);
    return comoSistema('plataforma:ajuste', async () => {
      const a = await prisma.assinatura.findUnique({ where: { empresaId: id } });
      if (!a) return reply.status(404).send({ error: 'Empresa sem assinatura.' });
      const base = a.trialFim > new Date() ? a.trialFim : new Date();
      const dados: Record<string, unknown> = {};
      if (d.isenta !== undefined) dados.isenta = d.isenta;
      if (d.plano !== undefined) dados.plano = d.plano;
      if (d.valorMensal !== undefined) dados.valorMensal = d.valorMensal;
      if (d.estenderTesteDias) Object.assign(dados, { trialFim: new Date(base.getTime() + d.estenderTesteDias * DIA), ...(a.status === 'EXPIRADA' || a.status === 'TRIAL' ? { status: 'TRIAL' } : {}) });
      const novo = await prisma.assinatura.update({ where: { id: a.id }, data: dados as any });
      esquecerAcesso(id);
      await registrarAuditoria({
        usuarioId: req.user.id, empresaId: id, acao: 'EDITAR', entidade: 'Assinatura', entidadeId: a.id,
        valorAnterior: { isenta: a.isenta, plano: a.plano, valorMensal: Number(a.valorMensal), trialFim: a.trialFim.toISOString(), status: a.status },
        valorNovo: { isenta: novo.isenta, plano: novo.plano, valorMensal: Number(novo.valorMensal), trialFim: novo.trialFim.toISOString(), status: novo.status },
        origem: 'MANUAL', ip: req.ip, contexto: `Painel da plataforma: ${d.motivo}`,
      });
      return { ok: true };
    });
  });
}
