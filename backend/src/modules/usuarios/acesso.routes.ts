/**
 * Configurações › Segurança e Usuários (nível ERP):
 *  - Perfis de acesso: a empresa cria perfis próprios (além dos 4 cargos) marcando
 *    módulo por módulo o que cada um pode fazer, e aplica a um usuário.
 *  - Sessões abertas: cada pessoa vê onde está conectada e encerra; o gestor vê as da empresa.
 *
 * Trava contra escalada: ninguém cria/edita um perfil com permissão que ele mesmo não tem,
 * e ninguém aplica perfil a si mesmo.
 */
import type { FastifyInstance } from 'fastify';
import { esquecerPermissoesDaRequisicao } from '../../lib/tenant-context.js';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { ACOES, CARGOS, MODULOS, PERMISSOES_ESCOPO, PERMISSOES_ESPECIAIS, ROTULO_CARGO, permissoesDoCargo } from '../../lib/permissoes-catalogo.js';

type Perm = { modulo: string; acao: string };
const chave = (p: Perm) => `${p.modulo}:${p.acao}`;
const VALIDAS = new Set([...MODULOS.flatMap((m) => ACOES.map((a) => `${m}:${a}`)), ...PERMISSOES_ESPECIAIS.map(chave)]);

const corpoPerfil = z.object({
  nome: z.string().trim().min(2).max(60),
  descricao: z.string().trim().max(200).nullable().optional(),
  permissoes: z.array(z.object({ modulo: z.string().max(40), acao: z.string().max(40) })).max(400),
});

/** Remove repetidas e recusa o que não existe no catálogo. */
export function normalizarPermissoes(lista: Perm[]): Perm[] {
  const vistas = new Set<string>();
  const out: Perm[] = [];
  for (const p of lista) {
    const k = chave(p);
    if (!VALIDAS.has(k)) throw new ErroDeNegocio(`Permissão desconhecida: ${k}.`, 422);
    if (vistas.has(k)) continue;
    vistas.add(k);
    out.push({ modulo: p.modulo, acao: p.acao });
  }
  return out;
}

/** O que está em `pedidas` e falta em `minhas` (escalada de privilégio). */
export function permissoesQueFaltam(pedidas: Perm[], minhas: Perm[]): string[] {
  const tenho = new Set(minhas.map(chave));
  return pedidas.map(chave).filter((k) => !tenho.has(k));
}

async function minhasPermissoes(usuarioId: string): Promise<Perm[]> {
  return prisma.permissao.findMany({ where: { usuarioId, permitido: true }, select: { modulo: true, acao: true } });
}

/** Escopos restritos ("só o próprio", "minha equipe") estão contidos em ver o módulo inteiro. */
const ESCOPO_RESTRITO = new Set(PERMISSOES_ESCOPO.map(chave));

/** Conta antiga do dono, de antes de existir cargo: administra a empresa inteira. */
const DONO_SEM_CARGO = ['empresa', 'usuarios', 'assinatura', 'financeiro'];

/**
 * Ninguém dá a outra pessoa um acesso que não tem. Vale para lista avulsa, cargo e
 * alçada; os perfis de acesso seguem com a conferência própria, permissão por permissão.
 * O Gestor é o dono do acesso da empresa e pode conceder tudo, inclusive módulos novos; quem
 * administra um módulo pode conceder tudo o que é daquele módulo (alçadas incluídas).
 */
export async function exigirPoderConceder(usuarioId: string, pedidas: Perm[]): Promise<void> {
  const eu = await prisma.usuario.findUnique({ where: { id: usuarioId }, select: { cargo: true, perfilAcessoId: true } });
  const minhas = await minhasPermissoes(usuarioId);
  const administro = new Set(minhas.filter((p) => p.acao === 'administrar').map((p) => p.modulo));
  if (!eu?.perfilAcessoId && (eu?.cargo === 'GESTOR' || (!eu?.cargo && DONO_SEM_CARGO.every((m) => administro.has(m))))) return;
  const vejo = new Set(minhas.filter((p) => p.acao === 'visualizar').map((p) => p.modulo));
  const exigidas = pedidas.filter((p) => !administro.has(p.modulo) && !(ESCOPO_RESTRITO.has(chave(p)) && vejo.has(p.modulo)));
  const faltam = permissoesQueFaltam(exigidas, minhas);
  if (faltam.length) throw new ErroDeNegocio(`Você não pode dar permissões que não tem: ${faltam.slice(0, 5).join(', ')}${faltam.length > 5 ? '…' : ''}.`, 403);
}

async function aplicarPerfil(tx: Prisma.TransactionClient, usuarioId: string, perfilId: string, permissoes: Perm[]) {
  esquecerPermissoesDaRequisicao(); // permissões mudaram: checagens seguintes desta requisição voltam ao banco
  await tx.permissao.deleteMany({ where: { usuarioId } });
  if (permissoes.length) {
    await tx.permissao.createMany({ data: permissoes.map((p) => ({ usuarioId, modulo: p.modulo, acao: p.acao, permitido: true, origem: 'MANUAL' as const })) });
  }
  await tx.usuario.update({ where: { id: usuarioId }, data: { perfilAcessoId: perfilId } });
}

export async function acessoRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('usuarios', 'visualizar')] };
  const editar = { preHandler: [auth, await permissaoMiddleware('usuarios', 'editar')] };
  const autenticado = { preHandler: [auth] };

  // ------------------------------ Perfis ------------------------------
  app.get('/perfis-acesso', ver, async (req: any) => {
    const [perfis, contagem] = await Promise.all([
      prisma.perfilAcesso.findMany({ where: { empresaId: req.user.empresaId }, orderBy: { nome: 'asc' } }),
      prisma.usuario.groupBy({ by: ['perfilAcessoId'], where: { empresaId: req.user.empresaId, perfilAcessoId: { not: null } }, _count: { _all: true } }),
    ]);
    const usam = new Map(contagem.map((c) => [c.perfilAcessoId, c._count._all]));
    return {
      perfis: perfis.map((p) => ({ ...p, usuarios: usam.get(p.id) ?? 0 })),
      catalogo: { modulos: MODULOS, acoes: ACOES, especiais: PERMISSOES_ESPECIAIS },
      cargos: CARGOS.map((c) => ({ cargo: c, rotulo: ROTULO_CARGO[c], permissoes: permissoesDoCargo(c) })),
    };
  });

  app.post('/perfis-acesso', editar, async (req: any, reply: any) => {
    const d = corpoPerfil.parse(req.body);
    const permissoes = normalizarPermissoes(d.permissoes);
    const faltam = permissoesQueFaltam(permissoes, await minhasPermissoes(req.user.id));
    if (faltam.length) throw new ErroDeNegocio(`Você não pode dar permissões que não tem: ${faltam.slice(0, 5).join(', ')}${faltam.length > 5 ? '…' : ''}.`, 403);
    const existe = await prisma.perfilAcesso.findFirst({ where: { empresaId: req.user.empresaId, nome: d.nome }, select: { id: true } });
    if (existe) throw new ErroDeNegocio('Já existe um perfil com esse nome.', 409);
    const p = await prisma.perfilAcesso.create({ data: { empresaId: req.user.empresaId, nome: d.nome, descricao: d.descricao ?? null, permissoes } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_PERMISSAO', entidade: 'PerfilAcesso', entidadeId: p.id, valorNovo: { nome: p.nome, permissoes }, origem: 'MANUAL', ip: req.ip, contexto: `Perfil de acesso criado: ${p.nome}` });
    return reply.status(201).send(p);
  });

  /** Editar o perfil reaplica as permissões a todos que o usam, na mesma transação. */
  app.put('/perfis-acesso/:id', editar, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = corpoPerfil.parse(req.body);
    const atual = await prisma.perfilAcesso.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!atual) throw NaoEncontrado('Perfil não encontrado.');
    const permissoes = normalizarPermissoes(d.permissoes);
    const faltam = permissoesQueFaltam(permissoes, await minhasPermissoes(req.user.id));
    if (faltam.length) throw new ErroDeNegocio(`Você não pode dar permissões que não tem: ${faltam.slice(0, 5).join(', ')}${faltam.length > 5 ? '…' : ''}.`, 403);
    const nomeEmUso = await prisma.perfilAcesso.findFirst({ where: { empresaId: req.user.empresaId, nome: d.nome, NOT: { id } }, select: { id: true } });
    if (nomeEmUso) throw new ErroDeNegocio('Já existe um perfil com esse nome.', 409);
    const usuarios = await prisma.usuario.findMany({ where: { empresaId: req.user.empresaId, perfilAcessoId: id }, select: { id: true } });
    if (usuarios.some((u) => u.id === req.user.id)) throw new ErroDeNegocio('Você usa este perfil: peça a outro gestor para alterá-lo.', 403);
    await prisma.$transaction(async (tx) => {
      await tx.perfilAcesso.update({ where: { id }, data: { nome: d.nome, descricao: d.descricao ?? null, permissoes } });
      for (const u of usuarios) await aplicarPerfil(tx, u.id, id, permissoes);
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_PERMISSAO', entidade: 'PerfilAcesso', entidadeId: id, valorAnterior: { nome: atual.nome, permissoes: atual.permissoes as Prisma.InputJsonValue }, valorNovo: { nome: d.nome, permissoes }, origem: 'MANUAL', ip: req.ip, contexto: `Perfil de acesso alterado (${usuarios.length} usuário(s) atualizados)` });
    return { ok: true, usuariosAtualizados: usuarios.length };
  });

  app.delete('/perfis-acesso/:id', editar, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const atual = await prisma.perfilAcesso.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!atual) throw NaoEncontrado('Perfil não encontrado.');
    const emUso = await prisma.usuario.count({ where: { empresaId: req.user.empresaId, perfilAcessoId: id } });
    if (emUso) throw new ErroDeNegocio(`${emUso} usuário(s) usam este perfil. Troque o perfil deles antes de excluir.`, 409);
    await prisma.perfilAcesso.delete({ where: { id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EXCLUIR', entidade: 'PerfilAcesso', entidadeId: id, valorAnterior: { nome: atual.nome }, origem: 'MANUAL', ip: req.ip });
    return { ok: true };
  });

  /** Aplica um perfil a um usuário (as permissões passam a ser exatamente as do perfil). */
  app.put('/usuarios/:id/perfil-acesso', editar, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const { perfilAcessoId } = z.object({ perfilAcessoId: z.string().min(1) }).parse(req.body);
    if (id === req.user.id) throw new ErroDeNegocio('Você não pode trocar o próprio perfil. Peça a outro gestor.', 403);
    const [alvo, perfil] = await Promise.all([
      prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true, nome: true, perfilAcessoId: true } }),
      prisma.perfilAcesso.findFirst({ where: { id: perfilAcessoId, empresaId: req.user.empresaId } }),
    ]);
    if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
    if (!perfil) throw NaoEncontrado('Perfil não encontrado.');
    const permissoes = (perfil.permissoes as Perm[]) ?? [];
    const faltam = permissoesQueFaltam(permissoes, await minhasPermissoes(req.user.id));
    if (faltam.length) throw new ErroDeNegocio('Este perfil tem permissões que você não tem; peça a quem tem para aplicar.', 403);
    const anterior = await prisma.permissao.findMany({ where: { usuarioId: id }, select: { modulo: true, acao: true, permitido: true } });
    await prisma.$transaction((tx) => aplicarPerfil(tx, id, perfil.id, permissoes));
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_PERMISSAO', entidade: 'Usuario', entidadeId: id, valorAnterior: { perfilAcessoId: alvo.perfilAcessoId, permissoes: anterior }, valorNovo: { perfilAcessoId: perfil.id }, origem: 'MANUAL', ip: req.ip, contexto: `Perfil "${perfil.nome}" aplicado a ${alvo.nome}` });
    return { ok: true };
  });

  // ------------------------------ Sessões ------------------------------
  const ativas = (extra: Prisma.SessaoLoginWhereInput): Prisma.SessaoLoginWhereInput => ({ encerradaEm: null, expiraEm: { gt: new Date() }, ...extra });

  app.get('/sessoes', autenticado, async (req: any) => {
    const lista = await prisma.sessaoLogin.findMany({ where: ativas({ usuarioId: req.user.id }), orderBy: { criadaEm: 'desc' }, take: 50 });
    return lista.map(({ jti, ...s }) => ({ ...s, atual: jti === req.user.jti }));
  });

  app.get('/sessoes/empresa', editar, async (req: any) => {
    const lista = await prisma.sessaoLogin.findMany({ where: ativas({ empresaId: req.user.empresaId }), orderBy: { criadaEm: 'desc' }, take: 300 });
    const nomes = new Map((await prisma.usuario.findMany({ where: { id: { in: [...new Set(lista.map((s) => s.usuarioId))] } }, select: { id: true, nome: true } })).map((u) => [u.id, u.nome]));
    return lista.map(({ jti, ...s }) => ({ ...s, usuarioNome: nomes.get(s.usuarioId) ?? '—', atual: jti === req.user.jti }));
  });

  async function encerrar(sessoes: Array<{ id: string; jti: string; expiraEm: Date }>) {
    const agora = new Date();
    for (const s of sessoes) {
      await prisma.tokenRevogado.upsert({ where: { jti: s.jti }, update: { expiraEm: s.expiraEm }, create: { jti: s.jti, expiraEm: s.expiraEm } });
      await prisma.sessaoLogin.update({ where: { id: s.id }, data: { encerradaEm: agora } });
    }
  }

  /** Encerra uma sessão: a própria pessoa, ou um gestor (usuarios:editar) para qualquer uma da empresa. */
  app.post('/sessoes/:id/encerrar', autenticado, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const s = await prisma.sessaoLogin.findFirst({ where: ativas({ id, empresaId: req.user.empresaId }) });
    if (!s) throw NaoEncontrado('Sessão não encontrada ou já encerrada.');
    if (s.usuarioId !== req.user.id) {
      const pode = await prisma.permissao.findFirst({ where: { usuarioId: req.user.id, modulo: 'usuarios', acao: 'editar', permitido: true }, select: { id: true } });
      if (!pode) throw new ErroDeNegocio('Permissão negada', 403);
    }
    await encerrar([s]);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'LOGOUT', entidade: 'SessaoLogin', entidadeId: s.id, origem: 'MANUAL', ip: req.ip, contexto: s.usuarioId === req.user.id ? 'Sessão própria encerrada em Configurações' : `Sessão de outro usuário encerrada pelo gestor` });
    return { ok: true };
  });

  /** "Sair de todos os outros aparelhos". */
  app.post('/sessoes/encerrar-outras', autenticado, async (req: any) => {
    const outras = await prisma.sessaoLogin.findMany({ where: ativas({ usuarioId: req.user.id, NOT: { jti: req.user.jti ?? '' } }) });
    await encerrar(outras);
    return { ok: true, encerradas: outras.length };
  });
}
