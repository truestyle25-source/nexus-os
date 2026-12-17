/**
 * Fase 8 — painel do dono (+ envio agendado), RH (jornadas, escala, banco de
 * horas, exportação para a folha) e modelo completo por ramo.
 *
 * RH fica sob /rh/* (barrado pelo plano no módulo `rh`); painel do dono sob
 * /painel-dono (dados financeiros: permissão de financeiro; filial limitada
 * vê só a sua); modelo por ramo sob /parametros/modelos/:ramo/{simular,aplicar}
 * (permissão de empresa, como o botão antigo).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { filialDoUsuario, filtroDeFilial, GESTAO_FINANCEIRO } from '../../lib/escopo-filial.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { painelDoDono, salvarEnvio, enviarPainel } from './painel-dono.service.js';
import {
  salvarJornada, listarJornadas, atribuirJornada, gerarEscala, ajustarDia, escalaDoPeriodo, lancarFerias, listarFerias, cancelarFerias,
  apurarBancoHoras, lancarBanco, saldosBanco, exportacaoFolha, csvFolha,
} from '../rh/escala-banco.service.js';
import { solicitarFerias, aprovarFerias, recusarFerias, desistirDoPedido, listarPedidos, funcionarioDoUsuario } from '../rh/ferias-pedido.service.js';
import { simularModelo, aplicarModelo } from '../parametros/modelo-ramo.service.js';
import { zDia } from '../../lib/data-calendario.js';

const DATA = zDia('Data em AAAA-MM-DD.');
const PERIODO = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Período em AAAA-MM.');
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora em HH:MM.');

const jornadaSchema = z.object({
  nome: z.string().trim().min(2).max(60),
  tipo: z.enum(['SEMANAL', 'DOZE_TRINTA_SEIS']),
  dias: z.array(z.object({ dia: z.number().int().min(0).max(6), entrada: HHMM, saida: HHMM, intervaloMin: z.number().int().min(0).max(240).default(0), saidaIntervalo: HHMM.nullish(), voltaIntervalo: HHMM.nullish() })).max(7).default([]),
  entrada: HHMM.nullish(), saida: HHMM.nullish(), saidaIntervalo: HHMM.nullish(), voltaIntervalo: HHMM.nullish(),
  intervaloMin: z.number().int().min(0).max(240).optional(),
  toleranciaMin: z.number().int().min(0).max(10).optional(),
  ativo: z.boolean().optional(),
});

const envioSchema = z.object({
  canal: z.enum(['EMAIL', 'WHATSAPP']),
  destino: z.string().trim().min(5).max(120),
  frequencia: z.enum(['DIARIA', 'SEMANAL', 'MENSAL']),
  hora: HHMM,
  diaSemana: z.number().int().min(0).max(6).nullish(),
  filialId: z.string().nullish(),
  ativo: z.boolean().optional(),
});

export async function fase8Routes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const rhVer = { preHandler: [auth, await permissaoMiddleware('rh', 'visualizar')] };
  const rhEditar = { preHandler: [auth, await permissaoMiddleware('rh', 'editar')] };
  const finVer = { preHandler: [auth, await permissaoMiddleware('financeiro', 'visualizar')] };
  const empVer = { preHandler: [auth, await permissaoMiddleware('empresa', 'visualizar')] };
  const empEditar = { preHandler: [auth, await permissaoMiddleware('empresa', 'editar')] };

  // ---------------- RH: jornadas e escala ----------------
  app.get('/rh/jornadas', rhVer, async (req: any) => listarJornadas(req.user.empresaId));
  app.post('/rh/jornadas', rhEditar, async (req: any) => salvarJornada(req.user.empresaId, req.user.id, jornadaSchema.parse(req.body) as any));
  app.put('/rh/jornadas/:id', rhEditar, async (req: any) =>
    salvarJornada(req.user.empresaId, req.user.id, jornadaSchema.parse(req.body) as any, z.string().parse(req.params.id)));
  app.post('/rh/jornadas/atribuir', rhEditar, async (req: any) => {
    const d = z.object({ jornadaId: z.string().nullable(), funcionarioIds: z.array(z.string()).min(1).max(500) }).parse(req.body);
    return atribuirJornada(req.user.empresaId, req.user.id, d.jornadaId, d.funcionarioIds);
  });
  app.post('/rh/escala/gerar', rhEditar, async (req: any) => {
    const d = z.object({ de: DATA, ate: DATA, funcionarioIds: z.array(z.string()).max(500).optional(), inicio12x36: DATA.optional() }).parse(req.body);
    return gerarEscala({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d });
  });
  app.put('/rh/escala/dia', rhEditar, async (req: any) => {
    const d = z.object({ funcionarioId: z.string(), data: DATA, entrada: HHMM.nullable(), saida: HHMM.nullable(), intervaloMin: z.number().int().min(0).max(240).default(0), saidaIntervalo: HHMM.nullish(), voltaIntervalo: HHMM.nullish(), folga: z.boolean() }).parse(req.body);
    return ajustarDia({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d });
  });
  app.get('/rh/escala', rhVer, async (req: any) => {
    const q = z.object({ de: DATA, ate: DATA, funcionarioId: z.string().optional() }).parse(req.query);
    return escalaDoPeriodo(req.user.empresaId, q.de, q.ate, q.funcionarioId);
  });

  app.get('/rh/escala/ferias', rhVer, async (req: any) => {
    const q = z.object({ de: DATA, ate: DATA }).parse(req.query);
    return listarFerias(req.user.empresaId, q.de, q.ate);
  });
  app.post('/rh/escala/ferias', rhEditar, async (req: any) => {
    const d = z.object({ funcionarioId: z.string(), de: DATA, ate: DATA }).parse(req.body);
    return lancarFerias({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d });
  });
  app.delete('/rh/escala/ferias/:id', rhEditar, async (req: any) => cancelarFerias(req.user.empresaId, req.user.id, z.string().parse(req.params.id)));

  // ---------------- RH: pedido, aprovação e recusa de férias (17/12) ----------------
  const PEDIDO = z.object({ de: DATA, ate: DATA, observacao: z.string().trim().max(300).optional() });
  const idParam = (req: any) => z.object({ id: z.string().min(1) }).parse(req.params).id;
  app.get('/rh/ferias/pedidos', rhVer, async (req: any) => {
    const q = z.object({ status: z.enum(['SOLICITADA', 'AGENDADA', 'EM_ANDAMENTO', 'CONCLUIDA', 'RECUSADA', 'CANCELADA']).optional(), funcionarioId: z.string().optional() }).parse(req.query);
    return listarPedidos(req.user.empresaId, q);
  });
  app.post('/rh/ferias/pedidos', rhEditar, async (req: any, reply: any) => {
    const d = PEDIDO.extend({ funcionarioId: z.string().min(1) }).parse(req.body);
    return reply.status(201).send(await solicitarFerias({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d }));
  });
  app.post('/rh/ferias/pedidos/:id/aprovar', rhEditar, async (req: any) => aprovarFerias(req.user.empresaId, req.user.id, idParam(req)));
  app.post('/rh/ferias/pedidos/:id/recusar', rhEditar, async (req: any) => {
    const { motivo } = z.object({ motivo: z.string().max(300) }).parse(req.body ?? {});
    return recusarFerias(req.user.empresaId, req.user.id, idParam(req), motivo);
  });
  // O próprio funcionário (usuário ligado ao cadastro): pede, acompanha e desiste. Não depende do módulo RH.
  const logado = { preHandler: [auth] };
  const meuCadastro = async (req: any) => {
    const f = await funcionarioDoUsuario(req.user.empresaId, req.user.id);
    if (!f) throw new ErroDeNegocio('Seu usuário não está ligado a um cadastro de funcionário. Peça ao RH.', 404);
    return f;
  };
  app.get('/ferias/meus-pedidos', logado, async (req: any) => {
    // Sem cadastro ligado: a tela de Ponto não mostra o bloco "Minhas férias".
    const f = await funcionarioDoUsuario(req.user.empresaId, req.user.id);
    return { funcionario: f ? { id: f.id, nome: f.nome } : null, pedidos: f ? await listarPedidos(req.user.empresaId, { funcionarioId: f.id }) : [] };
  });
  app.post('/ferias/meus-pedidos', logado, async (req: any, reply: any) => {
    const d = PEDIDO.parse(req.body);
    const f = await meuCadastro(req);
    return reply.status(201).send(await solicitarFerias({ empresaId: req.user.empresaId, usuarioId: req.user.id, funcionarioId: f.id, ...d }));
  });
  app.post('/ferias/meus-pedidos/:id/desistir', logado, async (req: any) => desistirDoPedido(req.user.empresaId, req.user.id, idParam(req)));

  // ---------------- RH: banco de horas e folha ----------------
  app.post('/rh/banco-horas/apurar', rhEditar, async (req: any) => {
    const d = z.object({ periodo: PERIODO, funcionarioIds: z.array(z.string()).max(500).optional() }).parse(req.body);
    return apurarBancoHoras({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d });
  });
  app.post('/rh/banco-horas/lancamentos', rhEditar, async (req: any) => {
    const d = z.object({ funcionarioId: z.string(), data: DATA, minutos: z.number().int().min(-60 * 200).max(60 * 200).refine((m) => m !== 0, 'Informe as horas.'), tipo: z.enum(['COMPENSACAO', 'PAGAMENTO', 'AJUSTE']), observacao: z.string().trim().min(3).max(300) }).parse(req.body);
    return lancarBanco({ empresaId: req.user.empresaId, usuarioId: req.user.id, ...d });
  });
  app.get('/rh/banco-horas/saldos', rhVer, async (req: any) => {
    const q = z.object({ validadeMeses: z.coerce.number().int().min(1).max(12).optional() }).parse(req.query);
    return saldosBanco(req.user.empresaId, q.validadeMeses ?? 6);
  });
  app.get('/rh/folha-exportacao', rhVer, async (req: any, reply: any) => {
    const q = z.object({ periodo: PERIODO, formato: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    const linhas = await exportacaoFolha(req.user.empresaId, q.periodo);
    if (q.formato === 'json') return linhas;
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="folha-${q.periodo}.csv"`);
    return csvFolha(q.periodo, linhas);
  });

  // ---------------- Painel do dono ----------------
  app.get('/painel-dono', finVer, async (req: any) => {
    const q = z.object({ de: DATA, ate: DATA, filialId: z.string().optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_FINANCEIRO);
    const filialId = filtroDeFilial(limite, q.filialId) ?? null;
    const de = new Date(`${q.de}T03:00:00Z`);
    const ate = new Date(new Date(`${q.ate}T03:00:00Z`).getTime() + 86_400_000);
    if (ate.getTime() - de.getTime() > 400 * 86_400_000) throw new ErroDeNegocio('Período de até 400 dias.', 422);
    return painelDoDono(req.user.empresaId, { de, ate, filialId });
  });
  app.get('/painel-dono/envios', empVer, async (req: any) =>
    prisma.painelEnvio.findMany({ where: { empresaId: req.user.empresaId }, orderBy: { createdAt: 'asc' } }));
  app.post('/painel-dono/envios', empEditar, async (req: any) => salvarEnvio(req.user.empresaId, req.user.id, envioSchema.parse(req.body)));
  app.put('/painel-dono/envios/:id', empEditar, async (req: any) =>
    salvarEnvio(req.user.empresaId, req.user.id, envioSchema.parse(req.body), z.string().parse(req.params.id)));
  app.post('/painel-dono/envios/:id/enviar-agora', empEditar, async (req: any) =>
    enviarPainel(z.string().parse(req.params.id), req.user.empresaId));

  // ---------------- Modelo completo por ramo (sem sobrescrever) ----------------
  app.get('/parametros/modelos/:ramo/simular', empVer, async (req: any) =>
    simularModelo(req.user.empresaId, z.string().parse(req.params.ramo)));
  app.post('/parametros/modelos/:ramo/aplicar', empEditar, async (req: any) =>
    aplicarModelo(req.user.empresaId, z.string().parse(req.params.ramo), { usuarioId: req.user.id, usuarioNome: req.user.nome, ip: req.ip }));
}
