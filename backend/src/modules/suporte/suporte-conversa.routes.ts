/**
 * Suporte (16/12/2026): conversa do chamado e acesso do suporte à conta do cliente.
 *
 * Conversa: cliente e equipe trocam texto, foto e áudio dentro do chamado. O anexo
 * fica no banco (até 5 MB), confere o conteúdo de verdade (não só o nome) e só sai
 * por rota com login: nunca por link público.
 *
 * Acesso à conta: o GESTOR do cliente autoriza, com prazo (1 h a 3 dias), nível
 * (só ver / ver e mexer) e motivo, e pode cancelar a qualquer hora. A equipe entra
 * como o usuário "Suporte NEXUS" da própria empresa do cliente, então tudo passa
 * pelas mesmas travas (RLS, plano, permissões) e fica na auditoria dele. Fora do
 * prazo ou cancelado: o usuário é desativado e as sessões dele caem na hora.
 */
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { hashSenha } from '../../lib/auth.js';
import { enviarEmail } from '../../lib/email.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { permissoesDoCargo } from '../../lib/permissoes-catalogo.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { emailsAdminPlataforma, emailsEquipeSuporte, papelNaPlataforma } from '../assinatura/acesso.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

export const CARGO_SUPORTE = 'SUPORTE_NEXUS';
const NOME_SUPORTE = 'Suporte NEXUS';
const ANEXO_MAXIMO = 5 * 1024 * 1024;
const HORA = 3_600_000;
/** Sessão de cada entrada da equipe: no máximo 2 horas (e nunca além do prazo dado pelo cliente). */
const SESSAO_MAXIMA_S = 2 * 3600;

/** Confere os primeiros bytes: foto (png, jpg, webp) ou áudio (webm, ogg, mp4/m4a, mp3, wav). */
export function tipoDoAnexo(b: Buffer): { tipo: 'IMAGEM' | 'AUDIO'; mime: string } | null {
  const ascii = (i: number, s: string) => b.subarray(i, i + s.length).toString('latin1') === s;
  if (b.length < 12) return null;
  if (b[0] === 0x89 && ascii(1, 'PNG')) return { tipo: 'IMAGEM', mime: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { tipo: 'IMAGEM', mime: 'image/jpeg' };
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { tipo: 'IMAGEM', mime: 'image/webp' };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { tipo: 'AUDIO', mime: 'audio/webm' };
  if (ascii(0, 'OggS')) return { tipo: 'AUDIO', mime: 'audio/ogg' };
  if (ascii(4, 'ftyp')) return { tipo: 'AUDIO', mime: 'audio/mp4' };
  if (ascii(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { tipo: 'AUDIO', mime: 'audio/mpeg' };
  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) return { tipo: 'AUDIO', mime: 'audio/wav' };
  return null;
}

const corpoMensagem = z.object({
  texto: z.string().trim().max(4000).optional().nullable(),
  anexoBase64: z.string().max(Math.ceil((ANEXO_MAXIMO * 4) / 3) + 16).optional().nullable(),
}).refine((d) => (d.texto && d.texto.length > 0) || d.anexoBase64, { message: 'Escreva uma mensagem ou anexe uma foto ou áudio.' });

function montarMensagem(d: z.infer<typeof corpoMensagem>) {
  let anexo: { anexoTipo: string; anexoMime: string; anexoTamanho: number; anexoDados: Buffer } | null = null;
  if (d.anexoBase64) {
    const bytes = Buffer.from(d.anexoBase64, 'base64');
    if (bytes.length === 0) throw new ErroDeNegocio('Anexo vazio.');
    if (bytes.length > ANEXO_MAXIMO) throw new ErroDeNegocio('Anexo maior que 5 MB.');
    const t = tipoDoAnexo(bytes);
    if (!t) throw new ErroDeNegocio('Anexo não reconhecido: envie foto (PNG, JPG, WEBP) ou áudio.');
    anexo = { anexoTipo: t.tipo, anexoMime: t.mime, anexoTamanho: bytes.length, anexoDados: bytes };
  }
  return { texto: d.texto?.trim() || null, ...(anexo ?? {}) };
}

const SEM_DADOS = { id: true, autor: true, autorNome: true, texto: true, anexoTipo: true, anexoMime: true, anexoTamanho: true, lidaEm: true, createdAt: true } as const;

/** Prazo vencido ou cancelado: desativa o usuário do suporte e derruba as sessões dele. */
async function encerrarAcessosVencidos(empresaId?: string) {
  const agora = new Date();
  return comoSistema('suporte:acessos-vencidos', async () => {
    const usuarios = await prisma.usuario.findMany({ where: { cargo: CARGO_SUPORTE, status: 'ATIVO', ...(empresaId ? { empresaId } : {}) }, select: { id: true, empresaId: true } });
    for (const u of usuarios) {
      const ativo = await prisma.acessoSuporte.count({ where: { empresaId: u.empresaId, revogadoEm: null, expiraEm: { gt: agora } } });
      if (!ativo) await prisma.usuario.update({ where: { id: u.id }, data: { status: 'INATIVO', sessoesValidasDesde: agora } });
    }
  });
}

function situacao(a: { revogadoEm: Date | null; expiraEm: Date }, agora = Date.now()): 'ATIVO' | 'CANCELADO' | 'VENCIDO' {
  return a.revogadoEm ? 'CANCELADO' : a.expiraEm.getTime() <= agora ? 'VENCIDO' : 'ATIVO';
}

export async function suporteConversaRoutes(app: FastifyInstance) {
  const autenticado = { preHandler: [(app as any).authenticate] };
  const id = z.object({ id: z.string().min(1).max(60) });
  const equipeSo = async (req: any, reply: any) => {
    const r = await papelNaPlataforma(req.user.id);
    if (!r.ok) return reply.status(403).send({ error: r.motivo });
    req.papelPlataforma = r;
  };
  const equipe = { preHandler: [(app as any).authenticate, equipeSo] };
  const nomeDe = async (usuarioId: string) =>
    (await comoSistema('suporte:nome', () => prisma.usuario.findUnique({ where: { id: usuarioId }, select: { nome: true } })))?.nome ?? '—';

  // ======================= Lado do cliente =======================

  /** Chamado da própria pessoa (a conversa pode ter detalhe que só ela deve ver). */
  async function chamadoDoCliente(req: any) {
    const c = await prisma.chamadoSuporte.findFirst({ where: { id: id.parse(req.params).id, empresaId: req.user.empresaId, usuarioId: req.user.id } });
    if (!c) throw NaoEncontrado('Chamado não encontrado.');
    return c;
  }

  app.get('/suporte/chamados/:id/mensagens', autenticado, async (req: any) => {
    const c = await chamadoDoCliente(req);
    await prisma.mensagemChamado.updateMany({ where: { chamadoId: c.id, empresaId: c.empresaId, autor: 'SUPORTE', lidaEm: null }, data: { lidaEm: new Date() } });
    const mensagens = await prisma.mensagemChamado.findMany({ where: { chamadoId: c.id, empresaId: c.empresaId }, orderBy: { createdAt: 'asc' }, select: SEM_DADOS, take: 500 });
    return { chamado: c, mensagens };
  });

  app.post('/suporte/chamados/:id/mensagens', { ...autenticado, bodyLimit: 8 * 1024 * 1024 }, async (req: any, reply) => {
    const c = await chamadoDoCliente(req);
    if (c.status === 'FECHADO') throw new ErroDeNegocio('Este chamado está fechado. Abra um novo se precisar.');
    const dados = montarMensagem(corpoMensagem.parse(req.body));
    const m = await prisma.mensagemChamado.create({
      data: { chamadoId: c.id, empresaId: c.empresaId, autor: 'CLIENTE', usuarioId: req.user.id, autorNome: await nomeDe(req.user.id), ...dados },
      select: SEM_DADOS,
    });
    // Mensagem nova do cliente: volta para a fila da equipe.
    if (c.status !== 'ABERTO') await prisma.chamadoSuporte.update({ where: { id: c.id }, data: { status: 'ABERTO' } });
    return reply.status(201).send(m);
  });

  app.get('/suporte/anexos/:id', autenticado, async (req: any, reply) => {
    const m = await prisma.mensagemChamado.findFirst({
      where: { id: id.parse(req.params).id, empresaId: req.user.empresaId, chamado: { usuarioId: req.user.id } },
      select: { anexoDados: true, anexoMime: true },
    });
    if (!m?.anexoDados) throw NaoEncontrado('Anexo não encontrado.');
    return reply.header('Content-Type', m.anexoMime ?? 'application/octet-stream').header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(m.anexoDados));
  });

  // ---- Permissão de acesso à conta (só o gestor da empresa) ----
  const soGestor = async (req: any, reply: any) => {
    if (String(req.usuarioValidado?.cargo ?? '').toUpperCase() !== 'GESTOR') return reply.status(403).send({ error: 'Só o gestor da empresa pode liberar o acesso do suporte.' });
  };
  const gestor = { preHandler: [(app as any).authenticate, soGestor] };

  app.get('/suporte/acessos', gestor, async (req: any) => {
    await encerrarAcessosVencidos(req.user.empresaId);
    const lista = await prisma.acessoSuporte.findMany({ where: { empresaId: req.user.empresaId }, orderBy: { createdAt: 'desc' }, take: 30 });
    const agora = Date.now();
    return lista.map((a) => ({ ...a, situacao: situacao(a, agora) }));
  });

  app.post('/suporte/acessos', gestor, async (req: any, reply) => {
    const d = z.object({
      horas: z.union([z.literal(1), z.literal(4), z.literal(24), z.literal(72)]),
      nivel: z.enum(['VER', 'COMPLETO']),
      motivo: z.string().trim().min(5).max(300),
      chamadoId: z.string().min(1).max(60).optional().nullable(),
    }).parse(req.body);
    if (d.chamadoId) {
      const c = await prisma.chamadoSuporte.findFirst({ where: { id: d.chamadoId, empresaId: req.user.empresaId }, select: { id: true } });
      if (!c) throw NaoEncontrado('Chamado não encontrado.');
    }
    const ativos = await prisma.acessoSuporte.count({ where: { empresaId: req.user.empresaId, revogadoEm: null, expiraEm: { gt: new Date() } } });
    if (ativos >= 3) throw new ErroDeNegocio('Já há 3 acessos liberados. Cancele um antes de liberar outro.');
    const a = await prisma.acessoSuporte.create({
      data: { empresaId: req.user.empresaId, autorizadoPorId: req.user.id, nivel: d.nivel, motivo: d.motivo, chamadoId: d.chamadoId ?? null, expiraEm: new Date(Date.now() + d.horas * HORA) },
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_PERMISSAO', entidade: 'AcessoSuporte', entidadeId: a.id, valorNovo: { nivel: d.nivel, horas: d.horas }, origem: 'MANUAL', ip: req.ip, contexto: 'Acesso do suporte NEXUS liberado pelo cliente' });
    // Aviso à equipe em segundo plano: empresa, nível e prazo (o motivo fica no painel).
    const destinos = [...new Set([...emailsAdminPlataforma(), ...emailsEquipeSuporte()])];
    if (destinos.length) {
      void prisma.empresa.findUnique({ where: { id: req.user.empresaId }, select: { nome: true } }).then((e) => Promise.all(destinos.map((para) => enviarEmail({
        para, assunto: `[NEXUS] Acesso liberado: ${e?.nome ?? 'cliente'}`.slice(0, 180),
        texto: `Empresa: ${e?.nome ?? '-'}\nNível: ${d.nivel === 'VER' ? 'só ver' : 'ver e mexer'}\nVale por ${d.horas} h.\nEntre pelo NEXUS Admin › Acesso às contas.`,
        html: `<p>Empresa: <b>${(e?.nome ?? '-').replace(/</g, '&lt;')}</b></p><p>Nível: ${d.nivel === 'VER' ? 'só ver' : 'ver e mexer'} · vale por ${d.horas} h.</p><p>Entre pelo NEXUS Admin › Acesso às contas.</p>`,
      })))).catch(falhaIgnorada('suporte/suporte-conversa.routes'));
    }
    return reply.status(201).send({ ...a, situacao: 'ATIVO' });
  });

  app.post('/suporte/acessos/:id/cancelar', gestor, async (req: any) => {
    const aid = id.parse(req.params).id;
    const r = await prisma.acessoSuporte.updateMany({ where: { id: aid, empresaId: req.user.empresaId, revogadoEm: null }, data: { revogadoEm: new Date(), revogadoPor: req.user.id } });
    if (!r.count) throw NaoEncontrado('Acesso não encontrado ou já cancelado.');
    await encerrarAcessosVencidos(req.user.empresaId);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_PERMISSAO', entidade: 'AcessoSuporte', entidadeId: aid, valorNovo: { cancelado: true }, origem: 'MANUAL', ip: req.ip, contexto: 'Acesso do suporte NEXUS cancelado pelo cliente' });
    return { ok: true };
  });

  // ======================= Lado da equipe (NEXUS Admin) =======================

  app.get('/plataforma/chamados/:id/mensagens', equipe, async (req: any) => comoSistema('plataforma:chamado-conversa', async () => {
    const cid = id.parse(req.params).id;
    const c = await prisma.chamadoSuporte.findUnique({ where: { id: cid }, include: { empresa: { select: { nome: true } } } });
    if (!c) throw NaoEncontrado('Chamado não encontrado.');
    await prisma.mensagemChamado.updateMany({ where: { chamadoId: cid, autor: 'CLIENTE', lidaEm: null }, data: { lidaEm: new Date() } });
    const mensagens = await prisma.mensagemChamado.findMany({ where: { chamadoId: cid }, orderBy: { createdAt: 'asc' }, select: SEM_DADOS, take: 500 });
    const agora = Date.now();
    const acessos = (await prisma.acessoSuporte.findMany({ where: { empresaId: c.empresaId }, orderBy: { createdAt: 'desc' }, take: 5 }))
      .map((a) => ({ id: a.id, nivel: a.nivel, expiraEm: a.expiraEm, situacao: situacao(a, agora) }));
    const { empresa, ...resto } = c;
    return { chamado: { ...resto, empresaNome: empresa.nome, usuarioNome: await nomeDe(c.usuarioId) }, mensagens, acessos };
  }));

  app.post('/plataforma/chamados/:id/mensagens', { ...equipe, bodyLimit: 8 * 1024 * 1024 }, async (req: any, reply) => {
    const cid = id.parse(req.params).id;
    const d = corpoMensagem.parse(req.body);
    const fechar = z.object({ fechar: z.boolean().default(false) }).parse({ fechar: (req.body as any)?.fechar ?? false }).fechar;
    const dados = montarMensagem(d);
    const autorNome = `${(await nomeDe(req.user.id)).split(' ')[0]} · Suporte NEXUS`;
    const m = await comoSistema('plataforma:chamado-mensagem', async () => {
      const c = await prisma.chamadoSuporte.findUnique({ where: { id: cid } });
      if (!c) throw NaoEncontrado('Chamado não encontrado.');
      const criada = await prisma.mensagemChamado.create({ data: { chamadoId: cid, empresaId: c.empresaId, autor: 'SUPORTE', usuarioId: req.user.id, autorNome, ...dados }, select: SEM_DADOS });
      await prisma.chamadoSuporte.update({
        where: { id: cid },
        data: { status: fechar ? 'FECHADO' : 'RESPONDIDO', respondidoEm: new Date(), ...(dados.texto ? { resposta: dados.texto } : {}) },
      });
      await registrarAuditoria({ usuarioId: req.user.id, empresaId: c.empresaId, acao: 'EDITAR', entidade: 'ChamadoSuporte', entidadeId: cid, valorNovo: { mensagem: criada.id, status: fechar ? 'FECHADO' : 'RESPONDIDO' }, origem: 'MANUAL', ip: req.ip, contexto: 'Mensagem do suporte da plataforma' });
      return criada;
    });
    return reply.status(201).send(m);
  });

  app.post('/plataforma/chamados/:id/situacao', equipe, async (req: any) => {
    const cid = id.parse(req.params).id;
    const { status } = z.object({ status: z.enum(['ABERTO', 'RESPONDIDO', 'FECHADO']) }).parse(req.body);
    return comoSistema('plataforma:chamado-situacao', async () => {
      const c = await prisma.chamadoSuporte.findUnique({ where: { id: cid }, select: { empresaId: true } });
      if (!c) throw NaoEncontrado('Chamado não encontrado.');
      await prisma.chamadoSuporte.update({ where: { id: cid }, data: { status } });
      await registrarAuditoria({ usuarioId: req.user.id, empresaId: c.empresaId, acao: 'EDITAR', entidade: 'ChamadoSuporte', entidadeId: cid, valorNovo: { status }, origem: 'MANUAL', ip: req.ip, contexto: 'Situação do chamado mudada pelo suporte' });
      return { ok: true };
    });
  });

  app.get('/plataforma/anexos/:id', equipe, async (req: any, reply) => {
    const m = await comoSistema('plataforma:anexo', () => prisma.mensagemChamado.findUnique({ where: { id: id.parse(req.params).id }, select: { anexoDados: true, anexoMime: true } }));
    if (!m?.anexoDados) throw NaoEncontrado('Anexo não encontrado.');
    return reply.header('Content-Type', m.anexoMime ?? 'application/octet-stream').header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(m.anexoDados));
  });

  app.get('/plataforma/acessos', equipe, async () => {
    await encerrarAcessosVencidos();
    return comoSistema('plataforma:acessos', async () => {
      const desde = new Date(Date.now() - 30 * 24 * HORA);
      const lista = await prisma.acessoSuporte.findMany({ where: { createdAt: { gte: desde } }, orderBy: { createdAt: 'desc' }, take: 200, include: { empresa: { select: { nome: true } } } });
      const ids = [...new Set(lista.map((a) => a.autorizadoPorId))];
      const nomes = new Map((await prisma.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
      const agora = Date.now();
      return lista.map(({ empresa, ...a }) => ({ ...a, empresaNome: empresa.nome, autorizadoPorNome: nomes.get(a.autorizadoPorId) ?? '—', situacao: situacao(a, agora) }));
    });
  });

  /**
   * Entrar na conta do cliente: só com o acesso dele ativo. Devolve uma sessão curta do
   * usuário "Suporte NEXUS" daquela empresa (criado na primeira vez, desativado no fim).
   */
  app.post('/plataforma/acessos/:id/entrar', equipe, async (req: any) => {
    const aid = id.parse(req.params).id;
    const quem = await comoSistema('plataforma:quem-entra', () => prisma.usuario.findUnique({ where: { id: req.user.id }, select: { email: true, nome: true } }));
    const r = await comoSistema('plataforma:entrar', async () => {
      const a = await prisma.acessoSuporte.findUnique({ where: { id: aid }, include: { empresa: { select: { nome: true, status: true } } } });
      if (!a) throw NaoEncontrado('Acesso não encontrado.');
      if (situacao(a) !== 'ATIVO') throw new ErroDeNegocio('Este acesso venceu ou foi cancelado pelo cliente. Peça uma nova liberação.', 403);
      if (a.empresa.status !== 'ATIVO') throw new ErroDeNegocio('A empresa deste cliente está inativa.', 403);
      const email = `suporte.${a.empresaId}@suporte.nexusos.app.br`.toLowerCase();
      const agora = new Date();
      let u = await prisma.usuario.findFirst({ where: { empresaId: a.empresaId, cargo: CARGO_SUPORTE } });
      // Senha aleatória que ninguém conhece: este usuário só entra por aqui.
      const senhaHash = await hashSenha(randomBytes(32).toString('base64url'));
      if (!u) {
        u = await prisma.usuario.create({ data: { empresaId: a.empresaId, nome: NOME_SUPORTE, email, senhaHash, cargo: CARGO_SUPORTE, status: 'ATIVO', origem: 'AUTOMATICO', senhaAlteradaEm: agora } });
      } else {
        u = await prisma.usuario.update({ where: { id: u.id }, data: { nome: NOME_SUPORTE, status: 'ATIVO', senhaHash, senhaAlteradaEm: agora } });
      }
      // Permissões refeitas a cada entrada, conforme o nível que o cliente escolheu.
      // "Ver e mexer" = tudo do gestor, menos usuários e assinatura (esses só para ver).
      const todas = permissoesDoCargo('GESTOR');
      const lista = a.nivel === 'VER'
        ? todas.filter((p) => p.acao === 'visualizar')
        : todas.filter((p) => !['usuarios', 'assinatura'].includes(p.modulo) || p.acao === 'visualizar');
      const vistas = new Set<string>();
      const unicas = lista.filter((p) => { const k = `${p.modulo}:${p.acao}`; if (vistas.has(k)) return false; vistas.add(k); return true; });
      await prisma.permissao.deleteMany({ where: { usuarioId: u.id } });
      await prisma.permissao.createMany({ data: unicas.map((p) => ({ usuarioId: u!.id, modulo: p.modulo, acao: p.acao, permitido: true, origem: 'AUTOMATICO' as const })) });
      await prisma.acessoSuporte.update({ where: { id: aid }, data: { usuarioSuporteId: u.id, ultimoUsoEm: agora, ultimoUsoPor: quem?.email ?? req.user.id } });
      if (a.chamadoId) {
        await prisma.mensagemChamado.create({ data: {
          chamadoId: a.chamadoId, empresaId: a.empresaId, autor: 'SUPORTE', usuarioId: req.user.id, autorNome: NOME_SUPORTE,
          texto: `${(quem?.nome ?? 'A equipe').split(' ')[0]}, do suporte NEXUS, entrou na sua conta (${a.nivel === 'VER' ? 'só ver' : 'ver e mexer'}), com a sua permissão.`,
        } });
      }
      await registrarAuditoria({ usuarioId: u.id, empresaId: a.empresaId, acao: 'LOGIN', entidade: 'AcessoSuporte', entidadeId: aid, valorNovo: { nivel: a.nivel, por: quem?.email ?? null }, origem: 'MANUAL', ip: req.ip, contexto: 'Suporte NEXUS entrou na conta com a permissão do cliente' });
      const segundos = Math.max(60, Math.min(SESSAO_MAXIMA_S, Math.floor((a.expiraEm.getTime() - Date.now()) / 1000)));
      return { u, a, segundos };
    });
    const token = (app as any).jwt.sign({ id: r.u.id, empresaId: r.u.empresaId, email: r.u.email, jti: randomUUID(), emitidoEmMs: Date.now() }, { expiresIn: r.segundos });
    return {
      token,
      expiraEm: new Date(Date.now() + r.segundos * 1000).toISOString(),
      empresaNome: r.a.empresa.nome,
      nivel: r.a.nivel,
      usuario: { id: r.u.id, nome: r.u.nome, email: r.u.email, empresaId: r.u.empresaId, cargo: r.u.cargo },
    };
  });
}
