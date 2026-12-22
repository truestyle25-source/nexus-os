/**
 * NEXUS Admin — painel do dono da plataforma (etapa B · S2, ampliado em 04/12/2026).
 *
 * Única exceção consciente ao isolamento por empresa: só para quem está em
 * PLATAFORMA_ADMIN_EMAILS (conferido no banco a cada chamada) e, em produção, com o
 * login em duas etapas ligado. Devolve só dados de conta e de uso (contagens, lojas,
 * pessoas, cobranças), nunca vendas, clientes ou produtos das empresas.
 * Toda alteração pede um motivo e vai para a auditoria com o contexto "NEXUS Admin".
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { enviarEmail } from '../../lib/email.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { ehAdminPlataforma, emailsAdminPlataforma, esquecerAcesso, papelNaPlataforma } from './acesso.service.js';
import { nivelDeAcesso, PLANOS, RAMOS } from './planos.js';
import { ADICIONAIS, calcularMensalidade, normalizarTabela, tabelaPadrao } from './precos.js';
import { atualizarMensalidade, salvarTabelaDePrecos, tabelaDePrecos } from './licenca.service.js';
import { esquecerAvisos } from './avisos.service.js';
import { processarExclusoes, exclusaoLigada } from './exclusao-dados.service.js';
import { zDataReal } from '../../lib/data-calendario.js';
import { fotografiaDasMetricas } from '../../lib/observabilidade.js';

const DIA = 86_400_000;
const CONTEXTO = 'NEXUS Admin';

export async function plataformaRoutes(app: FastifyInstance) {
  const soAdmin = async (req: any, reply: any) => {
    const r = await ehAdminPlataforma(req.user.id);
    if (!r.ok) return reply.status(403).send({ error: r.motivo });
  };
  const opcoes = { preHandler: [(app as any).authenticate, soAdmin] };
  const paramId = z.object({ id: z.string().min(1).max(64) });
  const motivo = z.string().trim().min(3).max(300);

  // Sempre em escopo sistema: a ação é sobre OUTRA empresa (ou sobre todas), não a do dono.
  const auditar = (req: any, empresaId: string | null, entidade: string, entidadeId: string | null, valorAnterior: unknown, valorNovo: unknown, texto: string) =>
    comoSistema('plataforma:auditoria', () => registrarAuditoria({
      usuarioId: req.user.id, empresaId: empresaId ?? undefined, acao: 'EDITAR', entidade, entidadeId: entidadeId ?? undefined,
      valorAnterior: valorAnterior as any, valorNovo: valorNovo as any, origem: 'MANUAL', ip: req.ip, contexto: `${CONTEXTO}: ${texto}`,
    } as any));

  // Fase 9: métricas do servidor (tempos por rota, falhas, serviços externos, banco).
  // Sem dado de cliente: só rotas registradas, hosts, contagens e tempos. Só o dono da plataforma.
  app.get('/plataforma/monitoramento', opcoes, async () => fotografiaDasMetricas());

  // ok = mostra o NEXUS Admin no menu; admin = tudo; suporte = só Chamados e Acesso às contas.
  app.get('/plataforma/acesso', { preHandler: [(app as any).authenticate] }, async (req: any) => papelNaPlataforma(req.user.id));

  // ---------------------------------------------------------------------------
  // Clientes (lista + visão geral)
  // ---------------------------------------------------------------------------
  app.get('/plataforma/resumo', opcoes, async () => comoSistema('plataforma:resumo', async () => {
    const agora = new Date();
    const desde30 = new Date(agora.getTime() - 30 * DIA);
    const desde15 = new Date(agora.getTime() - 15 * DIA);
    const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1);
    const tabela = await tabelaDePrecos();
    const empresas = await prisma.empresa.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, nome: true, cnpj: true, cidade: true, estado: true, ramo: true, status: true, createdAt: true,
        assinatura: {
          select: {
            status: true, plano: true, valorMensal: true, trialFim: true, proximaCobranca: true, atrasadaDesde: true, isenta: true, cobrancaAssinaturaId: true,
            ramosExtras: true, adicionais: true, usuariosExtras: true, descontoPercentual: true, ciclo: true, bloqueioManual: true, bloqueioMensagem: true, bloqueioMotivo: true, canceladaEm: true,
          },
        },
        _count: { select: { usuarios: true, filiais: true, produtos: true } },
      },
    });
    const ids = empresas.map((e) => e.id);
    const inicioMesUtc = agora.toISOString().slice(0, 8) + '01';
    const [vendas30, vendas15, ultimos, ia, chamados, lojas, depositos, emAberto] = await Promise.all([
      prisma.venda.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, createdAt: { gte: desde30 } }, _count: { _all: true } }),
      prisma.venda.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, createdAt: { gte: desde15 } }, _count: { _all: true } }),
      prisma.usuario.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids } }, _max: { ultimoLogin: true } }),
      // S10 — custo por cliente: o que a IA gastou no mês (o maior custo variável hoje).
      prisma.aIConsumo.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, dia: { gte: inicioMesUtc } }, _sum: { custoCentavos: true, execucoes: true } }),
      prisma.chamadoSuporte.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, status: 'ABERTO' }, _count: { _all: true } }),
      prisma.filial.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, status: 'ATIVO', deposito: false }, _count: { _all: true } }),
      prisma.filial.groupBy({ by: ['empresaId'], where: { empresaId: { in: ids }, status: 'ATIVO', deposito: true }, _count: { _all: true } }),
      // Inadimplência: cobranças vencidas e não pagas.
      prisma.pagamento.findMany({ where: { status: 'PENDENTE', vencimento: { lt: new Date(agora.getTime() - DIA) } }, select: { valor: true, assinatura: { select: { empresaId: true } } } }),
    ]);
    const mapa = <T,>(lista: Array<{ empresaId: string } & T>, f: (x: T) => number) => new Map(lista.map((x) => [x.empresaId, f(x)]));
    const iaPor = new Map(ia.map((i) => [i.empresaId, { custo: (i._sum.custoCentavos ?? 0) / 100, execucoes: i._sum.execucoes ?? 0 }]));
    const chamadosPor = mapa(chamados as any, (c: any) => c._count._all);
    const vendasPor = mapa(vendas30 as any, (v: any) => v._count._all);
    const vendas15Por = mapa(vendas15 as any, (v: any) => v._count._all);
    const lojasPor = mapa(lojas as any, (v: any) => v._count._all);
    const depositosPor = mapa(depositos as any, (v: any) => v._count._all);
    const ultimoPor = new Map(ultimos.map((u) => [u.empresaId, u._max.ultimoLogin]));
    const abertoPor = new Map<string, number>();
    for (const p of emAberto) abertoPor.set(p.assinatura.empresaId, (abertoPor.get(p.assinatura.empresaId) ?? 0) + Number(p.valor));

    const linhas = empresas.map((e) => {
      const a = e.assinatura;
      const acesso = a ? nivelDeAcesso(a, agora) : null;
      const statusEfetivo = a ? (a.status === 'TRIAL' && agora > a.trialFim ? 'EXPIRADA' : a.status) : 'SEM_ASSINATURA';
      const nLojas = lojasPor.get(e.id) ?? 0;
      const m = a ? calcularMensalidade({ ...a, lojas: nLojas }, tabela) : null;
      return {
        id: e.id, nome: e.nome, cnpj: e.cnpj, cidade: e.cidade, estado: e.estado, ramo: e.ramo, ramosExtras: a?.ramosExtras ?? [], criadaEm: e.createdAt,
        empresaAtiva: e.status === 'ATIVO',
        status: statusEfetivo, plano: a?.plano ?? null, valorMensal: a ? Number(a.valorMensal) : 0, mensalidadeCalculada: m?.total ?? null, isenta: a?.isenta ?? false,
        trialFim: a?.trialFim ?? null, proximaCobranca: a?.proximaCobranca ?? null, atrasadaDesde: a?.atrasadaDesde ?? null, canceladaEm: a?.canceladaEm ?? null,
        cobrancaAutomatica: Boolean(a?.cobrancaAssinaturaId), nivelAcesso: acesso?.nivel ?? 'LIVRE',
        bloqueioManual: a?.bloqueioManual ?? null, bloqueioMotivo: a?.bloqueioMotivo ?? null,
        usuarios: e._count.usuarios, filiais: e._count.filiais, lojas: nLojas, depositos: depositosPor.get(e.id) ?? 0,
        lojasIncluidas: m?.lojasIncluidas ?? null, lojasExtras: m?.lojasExtras ?? 0, produtos: e._count.produtos,
        vendas30d: vendasPor.get(e.id) ?? 0, vendas15d: vendas15Por.get(e.id) ?? 0, ultimoAcesso: ultimoPor.get(e.id) ?? null,
        emAberto: Math.round((abertoPor.get(e.id) ?? 0) * 100) / 100,
        custoIaMes: iaPor.get(e.id)?.custo ?? 0, usoIaMes: iaPor.get(e.id)?.execucoes ?? 0, chamadosAbertos: chamadosPor.get(e.id) ?? 0,
      };
    });
    const conta = (s: string) => linhas.filter((l) => l.status === s && !l.isenta).length;
    const pagantes = linhas.filter((l) => (l.status === 'ATIVA' || l.status === 'ATRASADA') && !l.isenta);
    const mrr = Math.round(pagantes.reduce((s, l) => s + l.valorMensal, 0) * 100) / 100;
    // Receita prevista: o que os pagantes passam a pagar com a tabela de hoje (lojas e extras atuais).
    const previsto = Math.round(pagantes.reduce((s, l) => s + (l.mensalidadeCalculada ?? l.valorMensal), 0) * 100) / 100;
    const semana = new Date(agora.getTime() + 7 * DIA);
    return {
      indicadores: {
        empresas: linhas.length, ativas: conta('ATIVA'), teste: conta('TRIAL'), atrasadas: conta('ATRASADA'),
        expiradas: conta('EXPIRADA'), canceladas: conta('CANCELADA'), isentas: linhas.filter((l) => l.isenta).length,
        bloqueadas: linhas.filter((l) => l.bloqueioManual).length,
        mrr, receitaPrevista: previsto, pagantes: pagantes.length,
        novasNoMes: linhas.filter((l) => l.criadaEm >= inicioMes).length,
        canceladasNoMes: linhas.filter((l) => l.canceladaEm && l.canceladaEm >= inicioMes).length,
        testesAcabandoSemana: linhas.filter((l) => l.status === 'TRIAL' && l.trialFim && l.trialFim <= semana).length,
        inadimplencia: Math.round(linhas.reduce((s, l) => s + l.emAberto, 0) * 100) / 100,
        lojasCobradas: pagantes.reduce((s, l) => s + l.lojas, 0),
        lojasAtivas: linhas.reduce((s, l) => s + l.lojas, 0),
        semUso30d: linhas.filter((l) => l.vendas30d === 0).length,
        semVender15d: linhas.filter((l) => l.vendas15d === 0 && (l.status === 'ATIVA' || l.status === 'ATRASADA')).length,
        custoIaMes: Math.round(linhas.reduce((s, l) => s + l.custoIaMes, 0) * 100) / 100,
        chamadosAbertos: linhas.reduce((s, l) => s + l.chamadosAbertos, 0),
      },
      planos: PLANOS.map((p) => ({ id: p, preco: tabela.planos[p].preco, empresas: linhas.filter((l) => l.plano === p).length })),
      empresas: linhas,
    };
  }));

  // ---------------------------------------------------------------------------
  // Ficha de um cliente
  // ---------------------------------------------------------------------------
  app.get('/plataforma/empresas/:id', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    return comoSistema('plataforma:ficha', async () => {
      const desde30 = new Date(Date.now() - 30 * DIA);
      const e = await prisma.empresa.findUnique({
        where: { id },
        select: { id: true, nome: true, razaoSocial: true, cnpj: true, cidade: true, estado: true, ramo: true, status: true, createdAt: true, assinatura: true },
      });
      if (!e) throw NaoEncontrado('Empresa não encontrada.');
      const a = e.assinatura;
      const [filiais, vendasPorFilial, caixasPorFilial, usuarios, pagamentos, notas, historico, tabela] = await Promise.all([
        prisma.filial.findMany({ where: { empresaId: id }, orderBy: { createdAt: 'asc' }, select: { id: true, nome: true, cidade: true, estado: true, status: true, deposito: true, createdAt: true } }),
        prisma.venda.groupBy({ by: ['filialId'], where: { empresaId: id, createdAt: { gte: desde30 } }, _count: { _all: true } }),
        prisma.caixa.groupBy({ by: ['filialId'], where: { empresaId: id, abertoEm: { gte: desde30 } }, _max: { numero: true } }),
        prisma.usuario.findMany({ where: { empresaId: id }, orderBy: { createdAt: 'asc' }, select: { id: true, nome: true, email: true, cargo: true, status: true, ultimoLogin: true, doisFatoresAtivoEm: true, createdAt: true } }),
        a ? prisma.pagamento.findMany({ where: { assinaturaId: a.id }, orderBy: [{ vencimento: 'desc' }, { createdAt: 'desc' }], take: 24, select: { id: true, valor: true, status: true, vencimento: true, pagoEm: true, linkPagamento: true } }) : [],
        prisma.notaPlataforma.findMany({ where: { empresaClienteId: id }, orderBy: { createdAt: 'desc' }, take: 50 }),
        prisma.auditoria.findMany({ where: { empresaId: id, OR: [{ contexto: { startsWith: CONTEXTO } }, { contexto: { startsWith: 'Painel da plataforma' } }, { entidade: 'Assinatura' }] }, orderBy: { createdAt: 'desc' }, take: 40, select: { id: true, createdAt: true, contexto: true, entidade: true, valorAnterior: true, valorNovo: true } }),
        tabelaDePrecos(),
      ]);
      const vendasF = new Map(vendasPorFilial.map((v) => [v.filialId, v._count._all]));
      const caixasF = new Map(caixasPorFilial.map((c) => [c.filialId, c._max.numero ?? 0]));
      const lojas = filiais.filter((f) => f.status === 'ATIVO' && !f.deposito).length;
      const autores = new Map((await prisma.usuario.findMany({ where: { id: { in: [...new Set(notas.map((n) => n.autorId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
      const { cobrancaClienteId: _c, ...assinaturaPublica } = a ?? ({} as any);
      return {
        empresa: { id: e.id, nome: e.nome, razaoSocial: e.razaoSocial, cnpj: e.cnpj, cidade: e.cidade, estado: e.estado, ramo: e.ramo, ativa: e.status === 'ATIVO', criadaEm: e.createdAt },
        assinatura: a ? { ...assinaturaPublica, valorMensal: Number(a.valorMensal), statusEfetivo: a.status === 'TRIAL' && new Date() > a.trialFim ? 'EXPIRADA' : a.status, temCobrancaRecorrente: Boolean(a.cobrancaAssinaturaId) } : null,
        acesso: a ? nivelDeAcesso(a) : null,
        mensalidade: a ? calcularMensalidade({ ...a, lojas }, tabela) : null,
        filiais: filiais.map((f) => ({ ...f, vendas30d: vendasF.get(f.id) ?? 0, caixasUsados30d: caixasF.get(f.id) ?? 0 })),
        usuarios: usuarios.map(({ doisFatoresAtivoEm, ...u }) => ({ ...u, duasEtapas: Boolean(doisFatoresAtivoEm) })),
        pagamentos: pagamentos.map((p) => ({ ...p, valor: Number(p.valor) })),
        notas: notas.map((n) => ({ id: n.id, texto: n.texto, criadaEm: n.createdAt, autor: n.autorId ? autores.get(n.autorId) ?? '—' : '—' })),
        historico,
        donoDaPlataforma: usuarios.some((u) => u.status === 'ATIVO' && emailsAdminPlataforma().includes(u.email.toLowerCase())),
      };
    });
  });

  // ---------------------------------------------------------------------------
  // Mudar o que o cliente contratou (plano, ramo, extras, desconto, teste, isenção)
  // ---------------------------------------------------------------------------
  const esquemaAjuste = z.object({
    isenta: z.boolean().optional(),
    plano: z.enum(PLANOS).nullable().optional(),
    valorMensal: z.number().min(0).max(100000).optional(),
    estenderTesteDias: z.number().int().min(1).max(90).optional(),
    ramo: z.enum(RAMOS).optional(),
    ramosExtras: z.array(z.enum(RAMOS)).max(3).optional(),
    adicionais: z.array(z.enum(ADICIONAIS)).max(ADICIONAIS.length).optional(),
    usuariosExtras: z.number().int().min(0).max(500).optional(),
    descontoPercentual: z.number().int().min(0).max(100).optional(),
    ciclo: z.enum(['MENSAL', 'ANUAL']).optional(),
    motivo,
  });
  app.patch('/plataforma/empresas/:id/assinatura', opcoes, async (req: any, reply) => {
    const { id } = paramId.parse(req.params);
    const d = esquemaAjuste.parse(req.body);
    return comoSistema('plataforma:ajuste', async () => {
      const a = await prisma.assinatura.findUnique({ where: { empresaId: id }, include: { empresa: { select: { ramo: true } } } });
      if (!a) return reply.status(404).send({ error: 'Empresa sem assinatura.' });
      const base = a.trialFim > new Date() ? a.trialFim : new Date();
      const dados: Record<string, unknown> = {};
      if (d.isenta !== undefined) dados.isenta = d.isenta;
      if (d.plano !== undefined) dados.plano = d.plano;
      if (d.valorMensal !== undefined) dados.valorMensal = d.valorMensal;
      if (d.adicionais !== undefined) dados.adicionais = [...new Set(d.adicionais)];
      if (d.usuariosExtras !== undefined) dados.usuariosExtras = d.usuariosExtras;
      if (d.descontoPercentual !== undefined) dados.descontoPercentual = d.descontoPercentual;
      if (d.ciclo !== undefined) dados.ciclo = d.ciclo;
      const ramo = d.ramo ?? a.empresa.ramo;
      if (d.ramosExtras !== undefined) dados.ramosExtras = [...new Set(d.ramosExtras)].filter((r) => r !== ramo && r !== 'OUTRO');
      else if (d.ramo) dados.ramosExtras = a.ramosExtras.filter((r) => r !== d.ramo);
      if (d.estenderTesteDias) Object.assign(dados, { trialFim: new Date(base.getTime() + d.estenderTesteDias * DIA), ...(a.status === 'EXPIRADA' || a.status === 'TRIAL' ? { status: 'TRIAL' } : {}) });
      if (d.ramo && d.ramo !== a.empresa.ramo) await prisma.empresa.update({ where: { id }, data: { ramo: d.ramo } });
      const novo = await prisma.assinatura.update({ where: { id: a.id }, data: dados as any });
      // Mudou algo que entra no preço? Recalcula (e manda ao Asaas), a menos que o valor tenha sido fixado à mão.
      const mudouPreco = ['plano', 'adicionais', 'usuariosExtras', 'descontoPercentual', 'ramosExtras', 'ciclo'].some((k) => k in dados);
      const cobranca = mudouPreco && d.valorMensal === undefined ? await atualizarMensalidade(id) : null;
      esquecerAcesso(id);
      const resumo = (x: any, r: string | null) => ({ isenta: x.isenta, plano: x.plano, ramo: r, ramosExtras: x.ramosExtras, adicionais: x.adicionais, usuariosExtras: x.usuariosExtras, descontoPercentual: x.descontoPercentual, ciclo: x.ciclo, valorMensal: Number(x.valorMensal), trialFim: x.trialFim.toISOString(), status: x.status });
      await auditar(req, id, 'Assinatura', a.id, resumo(a, a.empresa.ramo), resumo({ ...novo, valorMensal: cobranca?.total ?? novo.valorMensal }, ramo), d.motivo);
      return { ok: true, mensalidade: cobranca?.total ?? Number(novo.valorMensal), asaas: cobranca?.asaas ?? null };
    });
  });

  // ---------------------------------------------------------------------------
  // Bloquear / só leitura / liberar à mão
  // ---------------------------------------------------------------------------
  app.post('/plataforma/empresas/:id/bloqueio', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    const d = z.object({ nivel: z.enum(['BLOQUEADO', 'SOMENTE_LEITURA', 'LIBERADO']), motivo, mensagem: z.string().trim().max(300).optional() }).parse(req.body);
    return comoSistema('plataforma:bloqueio', async () => {
      const a = await prisma.assinatura.findUnique({ where: { empresaId: id } });
      if (!a) throw NaoEncontrado('Empresa sem assinatura.');
      if (d.nivel !== 'LIBERADO') {
        const emails = emailsAdminPlataforma();
        const doDono = emails.length > 0 && (await prisma.usuario.count({ where: { empresaId: id, status: 'ATIVO', email: { in: emails } } })) > 0;
        if (doDono) throw new ErroDeNegocio('Esta é a empresa do dono da plataforma: bloquear tiraria o seu próprio acesso.', 409);
      }
      const dados = d.nivel === 'LIBERADO'
        ? { bloqueioManual: null, bloqueioMotivo: null, bloqueioMensagem: null, bloqueadoEm: null }
        : { bloqueioManual: d.nivel, bloqueioMotivo: d.motivo, bloqueioMensagem: d.mensagem || null, bloqueadoEm: new Date() };
      await prisma.assinatura.update({ where: { id: a.id }, data: dados });
      esquecerAcesso(id);
      await auditar(req, id, 'Assinatura', a.id, { bloqueioManual: a.bloqueioManual }, { bloqueioManual: dados.bloqueioManual }, `${d.nivel === 'LIBERADO' ? 'acesso liberado' : d.nivel === 'BLOQUEADO' ? 'acesso bloqueado' : 'acesso só leitura'} — ${d.motivo}`);
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------------------
  // Suporte: reiniciar o login em duas etapas de um usuário do cliente
  // ---------------------------------------------------------------------------
  app.post('/plataforma/empresas/:id/usuarios/:usuarioId/reiniciar-duas-etapas', opcoes, async (req: any) => {
    const p = z.object({ id: z.string().min(1).max(64), usuarioId: z.string().min(1).max(64) }).parse(req.params);
    const d = z.object({ motivo }).parse(req.body);
    return comoSistema('plataforma:2fa', async () => {
      const u = await prisma.usuario.findFirst({ where: { id: p.usuarioId, empresaId: p.id }, select: { id: true, nome: true, doisFatoresAtivoEm: true } });
      if (!u) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      if (!u.doisFatoresAtivoEm) throw new ErroDeNegocio('Este usuário não tem o login em duas etapas ligado.', 409);
      await prisma.usuario.update({ where: { id: u.id }, data: { doisFatoresSegredo: null, doisFatoresAtivoEm: null, doisFatoresRecuperacao: [], doisFatoresUltimoPasso: null } });
      await auditar(req, p.id, 'Usuario', u.id, { duasEtapas: true }, { duasEtapas: false }, `duas etapas reiniciadas de ${u.nome} — ${d.motivo}`);
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------------------
  // Cobrança: reenviar a 2ª via e reenviar o valor ao Asaas
  // ---------------------------------------------------------------------------
  app.post('/plataforma/empresas/:id/segunda-via', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    return comoSistema('plataforma:segunda-via', async () => {
      const a = await prisma.assinatura.findUnique({ where: { empresaId: id } });
      if (!a) throw NaoEncontrado('Empresa sem assinatura.');
      const p = await prisma.pagamento.findFirst({ where: { assinaturaId: a.id, status: 'PENDENTE', linkPagamento: { not: null } }, orderBy: { vencimento: 'asc' } });
      if (!p?.linkPagamento) throw new ErroDeNegocio('Não há cobrança em aberto com link para reenviar.', 409);
      const dono = await prisma.usuario.findFirst({ where: { empresaId: id, status: 'ATIVO' }, orderBy: { createdAt: 'asc' }, select: { email: true } });
      if (!dono) throw new ErroDeNegocio('A empresa não tem usuário ativo para receber o e-mail.', 409);
      const venc = p.vencimento ? p.vencimento.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '';
      const link = p.linkPagamento.replace(/"/g, '');
      await enviarEmail({
        para: dono.email, assunto: 'NEXUS: 2ª via da mensalidade',
        texto: `Segue a 2ª via da mensalidade do NEXUS${venc ? ` (vencimento ${venc})` : ''}: ${link}`,
        html: `<p>Segue a 2ª via da mensalidade do NEXUS${venc ? ` (vencimento ${venc})` : ''}.</p><p><a href="${link}">Pagar agora</a></p>`,
      });
      await auditar(req, id, 'Pagamento', p.id, null, { reenviado: true }, '2ª via reenviada por e-mail');
      return { ok: true, link: p.linkPagamento };
    });
  });

  app.post('/plataforma/empresas/:id/recalcular', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    const r = await atualizarMensalidade(id);
    await auditar(req, id, 'Assinatura', null, null, r, 'mensalidade recalculada e reenviada ao Asaas');
    return r;
  });

  // ---------------------------------------------------------------------------
  // Anotações internas (o cliente nunca vê)
  // ---------------------------------------------------------------------------
  app.post('/plataforma/empresas/:id/notas', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    const d = z.object({ texto: z.string().trim().min(2).max(2000) }).parse(req.body);
    return comoSistema('plataforma:nota', async () => {
      if (!(await prisma.empresa.findUnique({ where: { id }, select: { id: true } }))) throw NaoEncontrado('Empresa não encontrada.');
      const n = await prisma.notaPlataforma.create({ data: { empresaClienteId: id, texto: d.texto, autorId: req.user.id } });
      return { id: n.id };
    });
  });

  // ---------------------------------------------------------------------------
  // Cobranças de todos os clientes
  // ---------------------------------------------------------------------------
  app.get('/plataforma/cobrancas', opcoes, async (req: any) => {
    const q = z.object({ status: z.enum(['ABERTAS', 'VENCIDAS', 'PAGAS', 'TODAS']).default('ABERTAS') }).parse(req.query);
    return comoSistema('plataforma:cobrancas', async () => {
      const ontem = new Date(Date.now() - DIA);
      const where = q.status === 'ABERTAS' ? { status: 'PENDENTE' as const }
        : q.status === 'VENCIDAS' ? { status: 'PENDENTE' as const, vencimento: { lt: ontem } }
        : q.status === 'PAGAS' ? { status: 'PAGO' as const } : {};
      const lista = await prisma.pagamento.findMany({
        where, orderBy: [{ vencimento: q.status === 'PAGAS' ? 'desc' : 'asc' }], take: 300,
        select: { id: true, valor: true, status: true, vencimento: true, pagoEm: true, linkPagamento: true, assinatura: { select: { empresaId: true, plano: true, empresa: { select: { nome: true } } } } },
      });
      return lista.map((p) => ({
        id: p.id, valor: Number(p.valor), status: p.status, vencimento: p.vencimento, pagoEm: p.pagoEm, linkPagamento: p.linkPagamento,
        empresaId: p.assinatura.empresaId, empresaNome: p.assinatura.empresa.nome, plano: p.assinatura.plano,
        vencida: p.status === 'PENDENTE' && Boolean(p.vencimento && p.vencimento < ontem),
      }));
    });
  });

  // ---------------------------------------------------------------------------
  // Tabela de preços (vale para contratos novos e, ao recalcular, para os atuais)
  // ---------------------------------------------------------------------------
  app.get('/plataforma/precos', opcoes, async () => comoSistema('plataforma:precos-ler', async () => {
    const historico = await prisma.configPlataformaHistorico.findMany({ where: { chave: 'precos' }, orderBy: { createdAt: 'desc' }, take: 20 });
    const nomes = new Map((await prisma.usuario.findMany({ where: { id: { in: [...new Set(historico.map((h) => h.usuarioId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
    return {
      tabela: await tabelaDePrecos(0), padrao: tabelaPadrao(),
      historico: historico.map((h) => ({ id: h.id, criadoEm: h.createdAt, motivo: h.motivo, autor: h.usuarioId ? nomes.get(h.usuarioId) ?? '—' : '—', anterior: h.valorAnterior, novo: h.valorNovo })),
    };
  }));

  app.put('/plataforma/precos', opcoes, async (req: any) => {
    const d = z.object({ tabela: z.record(z.string(), z.any()), motivo, recalcularClientes: z.boolean().default(false) }).parse(req.body);
    const antes = await tabelaDePrecos(0);
    const tabela = await salvarTabelaDePrecos(normalizarTabela(d.tabela), req.user.id, d.motivo);
    await auditar(req, null, 'ConfigPlataforma', 'precos', antes, tabela, `tabela de preços — ${d.motivo}`);
    let recalculadas = 0;
    if (d.recalcularClientes) {
      const ids = await comoSistema('plataforma:precos-recalcular', () => prisma.assinatura.findMany({ where: { plano: { not: null }, isenta: false, status: { in: ['ATIVA', 'ATRASADA', 'TRIAL'] } }, select: { empresaId: true } }));
      for (const { empresaId } of ids) { await atualizarMensalidade(empresaId); recalculadas++; }
    }
    return { tabela, recalculadas };
  });

  // ---------------------------------------------------------------------------
  // 10/12/2026 — Exclusão de dados após cancelamento: o que está feito e o que vem a seguir.
  // Só consulta (não executa nada): serve para conferir antes de ligar EXCLUSAO_AUTOMATICA=1.
  // ---------------------------------------------------------------------------
  app.get('/plataforma/exclusao-dados', opcoes, async () => comoSistema('plataforma:exclusao-dados', async () => {
    const { plano } = await processarExclusoes(new Date(), { executar: false });
    const feitas = await prisma.exclusaoDados.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { empresa: { select: { nome: true } } } });
    return {
      ligada: exclusaoLigada(),
      proximas: plano,
      feitas: feitas.map(({ empresa, ...f }) => ({ ...f, empresaNome: empresa.nome })),
    };
  }));

  // ---------------------------------------------------------------------------
  // Avisos aos clientes (faixa no topo do sistema)
  // ---------------------------------------------------------------------------
  app.get('/plataforma/avisos', opcoes, async () => comoSistema('plataforma:avisos-lista', async () => {
    const lista = await prisma.avisoPlataforma.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { empresaCliente: { select: { nome: true } } } });
    const agora = new Date();
    return lista.map(({ empresaCliente, ...a }) => ({ ...a, empresaNome: empresaCliente?.nome ?? null, vigente: a.ativo && a.inicio <= agora && (!a.fim || a.fim > agora) }));
  }));

  app.post('/plataforma/avisos', opcoes, async (req: any) => {
    const d = z.object({
      empresaClienteId: z.string().min(1).max(64).nullable().default(null),
      titulo: z.string().trim().min(3).max(120), texto: z.string().trim().min(3).max(600),
      nivel: z.enum(['INFO', 'ALERTA']).default('INFO'),
      inicio: zDataReal().optional(), fim: zDataReal().nullable().optional(),
    }).parse(req.body);
    return comoSistema('plataforma:aviso-criar', async () => {
      if (d.empresaClienteId && !(await prisma.empresa.findUnique({ where: { id: d.empresaClienteId }, select: { id: true } }))) throw NaoEncontrado('Empresa não encontrada.');
      const a = await prisma.avisoPlataforma.create({ data: { empresaClienteId: d.empresaClienteId, titulo: d.titulo, texto: d.texto, nivel: d.nivel, inicio: d.inicio ?? new Date(), fim: d.fim ?? null, criadoPor: req.user.id } });
      esquecerAvisos();
      await auditar(req, d.empresaClienteId, 'AvisoPlataforma', a.id, null, { titulo: d.titulo, para: d.empresaClienteId ?? 'todos' }, 'aviso publicado');
      return a;
    });
  });

  app.post('/plataforma/avisos/:id/encerrar', opcoes, async (req: any) => {
    const { id } = paramId.parse(req.params);
    return comoSistema('plataforma:aviso-encerrar', async () => {
      const a = await prisma.avisoPlataforma.findUnique({ where: { id } });
      if (!a) throw NaoEncontrado('Aviso não encontrado.');
      await prisma.avisoPlataforma.update({ where: { id }, data: { ativo: false, fim: a.fim && a.fim < new Date() ? a.fim : new Date() } });
      esquecerAvisos();
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------------------
  // Histórico de tudo que foi feito no Admin
  // ---------------------------------------------------------------------------
  app.get('/plataforma/historico', opcoes, async () => comoSistema('plataforma:historico', async () => {
    const lista = await prisma.auditoria.findMany({
      where: { OR: [{ contexto: { startsWith: CONTEXTO } }, { contexto: { startsWith: 'Painel da plataforma' } }, { contexto: 'Resposta do suporte da plataforma' }] },
      orderBy: { createdAt: 'desc' }, take: 200,
      select: { id: true, createdAt: true, contexto: true, entidade: true, empresaId: true, usuarioId: true },
    });
    const [empresas, usuarios] = await Promise.all([
      prisma.empresa.findMany({ where: { id: { in: [...new Set(lista.map((l) => l.empresaId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, nome: true } }),
      prisma.usuario.findMany({ where: { id: { in: [...new Set(lista.map((l) => l.usuarioId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, nome: true } }),
    ]);
    const en = new Map(empresas.map((e) => [e.id, e.nome]));
    const un = new Map(usuarios.map((u) => [u.id, u.nome]));
    return lista.map((l) => ({ id: l.id, quando: l.createdAt, oQue: (l.contexto ?? '').replace(/^NEXUS Admin: |^Painel da plataforma: /, ''), entidade: l.entidade, empresa: l.empresaId ? en.get(l.empresaId) ?? '—' : 'Todos', quem: l.usuarioId ? un.get(l.usuarioId) ?? '—' : '—' }));
  }));
}
