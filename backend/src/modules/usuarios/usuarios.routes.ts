import { exigirLimiteDoPlano } from '../assinatura/acesso.service.js';
import { valorExtraConfirmado } from '../assinatura/licenca.service.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { hashSenha } from '../../lib/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { MODULOS, ACOES } from '../../lib/permissoes.js';
import { PERMISSOES_ESPECIAIS, ehPermissaoEspecial, CARGOS, permissoesDoCargo, ROTULO_CARGO } from '../../lib/permissoes-catalogo.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { protegerParaAuditoria } from '../../lib/dados-sensiveis.js';
import { comoSistema, esquecerPermissoesDaRequisicao } from '../../lib/tenant-context.js';
import { exigirPoderConceder } from './acesso.routes.js';
import { parametroNumero } from '../parametros/parametros.service.js';

const origemSchema = z.enum(['MANUAL', 'IMPORTADO', 'API', 'AUTOMATICO']);
// Valida modulo/acao contra o catálogo central (lib/permissoes.ts) em vez de
// aceitar qualquer string: evita permissões "fantasma" por erro de digitação
// que nunca vão bater com nenhuma checagem real de permissaoMiddleware.
const especialSchema = z.object({ modulo: z.string(), acao: z.string(), permitido: z.boolean() })
  .refine((p) => ehPermissaoEspecial(p.modulo, p.acao), 'Permissão inexistente no catálogo.');
const permissaoSchema = z.union([
  z.object({ modulo: z.enum(MODULOS), acao: z.enum(ACOES), permitido: z.boolean() }),
  especialSchema,
]);
type PermissaoMarcada = { modulo: string; acao: string; permitido: boolean };
/** Só o que está sendo concedido agora: manter o que a pessoa já tinha não é dar acesso novo. */
const soAsNovas = (pedidas: PermissaoMarcada[], atuais: PermissaoMarcada[]) =>
  pedidas.filter((p) => p.permitido && !atuais.some((a) => a.permitido && a.modulo === p.modulo && a.acao === p.acao));
const filtroEspeciais = PERMISSOES_ESPECIAIS.map((p) => ({ modulo: p.modulo, acao: p.acao }));

export async function usuariosRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/usuarios',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'visualizar')] },
    async (req: FastifyRequest) => {
      return prisma.usuario.findMany({
        where: { empresaId: req.user.empresaId },
        select: { id: true, nome: true, email: true, status: true, filialId: true, setorId: true, origem: true, cargo: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
    },
  );

  app.post(
    '/usuarios',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'criar')] },
    async (req: FastifyRequest) => {
      const schema = z.object({
        nome: z.string().min(2),
        email: z.string().email(),
        senha: z.string().min(6),
        filialId: z.string().optional(),
        setorId: z.string().optional(),
        permissoes: z.array(permissaoSchema).optional(),
        // Cargo de referência: quando vem, as permissões são as do cargo
        // (definidas no catálogo) e a lista "permissoes" é ignorada.
        cargo: z.enum(CARGOS).optional(),
        origem: origemSchema.default('MANUAL'),
      });
      const data = schema.parse(req.body);
      // Gerente de filial sem filial veria todas: a filial é obrigatória para esse cargo.
      if (data.cargo === 'GERENTE' && !data.filialId) throw new ErroDeNegocio('Escolha a filial do gerente.', 422);
      const pedidas = data.cargo ? permissoesDoCargo(data.cargo) : (data.permissoes ?? []).filter((p) => p.permitido);
      if (pedidas.length) await exigirPoderConceder(req.user.id, pedidas);
      // D8 (SIM-C), 04/12 — limite de usuários do plano; acima dele, confirma o valor do usuário extra.
      const depoisCobranca = await exigirLimiteDoPlano(req.user.empresaId, 'usuarios', valorExtraConfirmado(req as any));
      if (data.filialId) {
        const filial = await prisma.filial.findFirst({ where: { id: data.filialId, empresaId: req.user.empresaId } });
        if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
      }
      if (data.setorId) {
        const setor = await prisma.setor.findFirst({ where: { id: data.setorId, empresaId: req.user.empresaId } });
        if (!setor) throw NaoEncontrado('Setor inválido para esta empresa.');
      }
      const email = data.email.toLowerCase().trim();
      // E-mail é único no sistema inteiro (login): a checagem precisa enxergar
      // usuários de outras empresas (RLS). Só o id é lido.
      const emailEmUso = await comoSistema('usuarios:email-unico', () =>
        prisma.usuario.findUnique({ where: { email }, select: { id: true } }),
      );
      if (emailEmUso) throw Conflito('E-mail já cadastrado.');
      const minimoSenha = await parametroNumero(req.user.empresaId, 'seguranca.senhaTamanhoMinimo');
      if (data.senha.length < minimoSenha) throw new ErroDeNegocio(`A senha precisa de ao menos ${minimoSenha} caracteres (Configurações › Segurança).`, 422);
      const senhaHash = await hashSenha(data.senha);
      const usuario = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const novo = await tx.usuario.create({
          data: { empresaId: req.user.empresaId, filialId: data.filialId, setorId: data.setorId, nome: data.nome, email, senhaHash, origem: data.origem, cargo: data.cargo ?? null },
        });
        const lista = data.cargo ? permissoesDoCargo(data.cargo).map((p) => ({ ...p, permitido: true })) : data.permissoes;
        if (lista) {
          for (const p of lista) {
            await tx.permissao.create({ data: { usuarioId: novo.id, modulo: p.modulo, acao: p.acao, permitido: p.permitido, origem: data.origem } });
          }
        }
        return novo;
      });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'CRIAR',
        entidade: 'Usuario',
        entidadeId: usuario.id,
        valorNovo: { nome: data.nome, email: data.email, cargo: data.cargo ?? null, filialId: data.filialId ?? null },
        origem: data.origem,
        ip: req.ip,
      });
      await depoisCobranca();
      return { id: usuario.id, nome: usuario.nome, email: usuario.email, cargo: usuario.cargo, filialId: usuario.filialId };
    },
  );

  // Troca o cargo: as permissões passam a ser exatamente as do novo cargo.
  app.put(
    '/usuarios/:id/cargo',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] },
    async (req: FastifyRequest, reply: any) => {
      const { id } = req.params as { id: string };
      const { cargo } = z.object({ cargo: z.enum(CARGOS) }).parse(req.body);
      if (id === req.user.id) return reply.code(403).send({ error: 'Você não pode trocar o próprio cargo. Peça a outro gestor.' });
      const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true, cargo: true, filialId: true } });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      if (cargo === 'GERENTE' && !alvo.filialId) throw new ErroDeNegocio('Defina antes a filial do usuário: o gerente de filial vê só a filial dele.', 422);
      const anterior = await prisma.permissao.findMany({ where: { usuarioId: id }, select: { modulo: true, acao: true, permitido: true } });
      await exigirPoderConceder(req.user.id, permissoesDoCargo(cargo));
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        esquecerPermissoesDaRequisicao(); // permissões mudaram: checagens seguintes desta requisição voltam ao banco
        await tx.permissao.deleteMany({ where: { usuarioId: id } });
        for (const p of permissoesDoCargo(cargo)) {
          await tx.permissao.create({ data: { usuarioId: id, modulo: p.modulo, acao: p.acao, permitido: true, origem: 'MANUAL' } });
        }
        await tx.usuario.update({ where: { id }, data: { cargo, perfilAcessoId: null } });
      });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'ALTERAR_PERMISSAO',
        entidade: 'Usuario',
        entidadeId: id,
        valorAnterior: { cargo: alvo.cargo, permissoes: anterior },
        valorNovo: { cargo },
        origem: 'MANUAL',
        ip: req.ip,
        contexto: `Cargo alterado para ${ROTULO_CARGO[cargo]}`,
      });
      return { ok: true, cargo };
    },
  );

  // P3 — filial do usuário: com filial definida, ele opera e enxerga só ela em
  // PDV, vendas e estoque (exceto quem tem `administrar` no módulo). `null` =
  // "Todas as filiais". Não mexe em permissões.
  app.put(
    '/usuarios/:id/filial',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] },
    async (req: FastifyRequest, reply: any) => {
      const { id } = req.params as { id: string };
      const { filialId } = z.object({ filialId: z.string().min(1).nullable() }).parse(req.body);
      if (id === req.user.id) return reply.code(403).send({ error: 'Você não pode trocar a própria filial. Peça a outro gestor.' });
      const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true, filialId: true, cargo: true } });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      if (!filialId && alvo.cargo === 'GERENTE') throw new ErroDeNegocio('O gerente de filial precisa de uma filial. Para ver todas, troque o cargo para Gestor.', 422);
      if (filialId) {
        const filial = await prisma.filial.findFirst({ where: { id: filialId, empresaId: req.user.empresaId }, select: { id: true } });
        if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
      }
      await prisma.usuario.update({ where: { id }, data: { filialId } });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'EDITAR',
        entidade: 'Usuario',
        entidadeId: id,
        valorAnterior: { filialId: alvo.filialId },
        valorNovo: { filialId },
        origem: 'MANUAL',
        ip: req.ip,
        contexto: filialId ? 'Filial do usuário definida' : 'Usuário liberado para todas as filiais',
      });
      return { ok: true, filialId };
    },
  );

  // 05/12 — Desativar / Reativar / Excluir o login pela tela Configurações › Usuários.
  // Excluir = ARQUIVADO: some da lista (fica no filtro "Mostrar excluídos"), mas o
  // cadastro continua no banco porque vendas, caixas, ponto e auditoria apontam para ele.
  // Restaurar um excluído volta para INATIVO (não ocupa vaga do plano até reativar).
  // Desativar: o login passa a INATIVO e as sessões abertas caem na hora (igual ao
  // desligamento no RH). Reativar: volta a ATIVO, mas conta no limite de usuários
  // do plano (pergunta o valor do usuário extra, como ao criar). Nada é apagado.
  app.put(
    '/usuarios/:id/status',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] },
    async (req: FastifyRequest, reply: any) => {
      const { id } = req.params as { id: string };
      const { status } = z.object({ status: z.enum(['ATIVO', 'INATIVO', 'ARQUIVADO']) }).parse(req.body);
      if (id === req.user.id) return reply.code(403).send({ error: 'Você não pode desativar nem excluir o próprio acesso. Peça a outro gestor.' });
      const alvo = await prisma.usuario.findFirst({
        where: { id, empresaId: req.user.empresaId },
        select: { id: true, nome: true, email: true, status: true, cargo: true },
      });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      if (alvo.status === status) return { ok: true, status };
      if (alvo.status === 'ARQUIVADO' && status === 'ATIVO') throw new ErroDeNegocio('Restaure o usuário excluído antes de reativar o acesso.', 422);

      let depoisCobranca: () => Promise<void> = async () => undefined;
      if (status !== 'ATIVO') {
        // A empresa nunca fica sem um gestor com acesso.
        if (alvo.cargo === 'GESTOR' && alvo.status === 'ATIVO') {
          const outrosGestores = await prisma.usuario.count({
            where: { empresaId: req.user.empresaId, status: 'ATIVO', cargo: 'GESTOR', NOT: { id } },
          });
          if (outrosGestores === 0) throw new ErroDeNegocio('Este é o único gestor ativo da empresa. Ative ou crie outro gestor antes de desativar ou excluir.', 422);
        }
      } else {
        depoisCobranca = await exigirLimiteDoPlano(req.user.empresaId, 'usuarios', valorExtraConfirmado(req as any));
      }

      const agora = new Date();
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.usuario.update({
          where: { id },
          data: status !== 'ATIVO' ? { status, sessoesValidasDesde: agora } : { status },
        });
        if (status !== 'ATIVO') {
          await tx.sessaoLogin.updateMany({ where: { usuarioId: id, encerradaEm: null }, data: { encerradaEm: agora } });
        }
      });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'EDITAR',
        entidade: 'Usuario',
        entidadeId: id,
        valorAnterior: { status: alvo.status },
        valorNovo: { status },
        origem: 'MANUAL',
        ip: req.ip,
        contexto: status === 'ARQUIVADO' ? 'Usuário excluído da lista em Configurações › Usuários (histórico mantido)'
          : status === 'INATIVO' ? (alvo.status === 'ARQUIVADO' ? 'Usuário excluído restaurado (inativo) em Configurações › Usuários' : 'Login desativado em Configurações › Usuários')
          : 'Login reativado em Configurações › Usuários',
      });
      await depoisCobranca();
      return { ok: true, status };
    },
  );

  // Alçadas do caixa (supervisor, descontos): liga/desliga SÓ essas, sem
  // mexer nas demais permissões do usuário.
  app.get(
    '/usuarios/:id/permissoes-especiais',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'visualizar')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true } });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      const atuais = await prisma.permissao.findMany({ where: { usuarioId: id, permitido: true, OR: filtroEspeciais }, select: { modulo: true, acao: true } });
      return { permissoes: PERMISSOES_ESPECIAIS.map((p) => ({ ...p, permitido: atuais.some((a) => a.modulo === p.modulo && a.acao === p.acao) })) };
    },
  );

  app.patch(
    '/usuarios/:id/permissoes-especiais',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] },
    async (req: FastifyRequest, reply: any) => {
      const { id } = req.params as { id: string };
      const { permissoes } = z.object({ permissoes: z.array(especialSchema).min(1) }).parse(req.body);
      // Ninguém concede alçada a si mesmo.
      if (id === req.user.id) return reply.code(403).send({ error: 'Você não pode alterar as próprias alçadas do caixa. Peça a outro administrador.' });
      const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true } });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      const anterior = await prisma.permissao.findMany({ where: { usuarioId: id, OR: filtroEspeciais }, select: { modulo: true, acao: true, permitido: true } });
      await exigirPoderConceder(req.user.id, soAsNovas(permissoes, anterior));
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        for (const p of permissoes) {
          esquecerPermissoesDaRequisicao(); // permissões mudaram: checagens seguintes desta requisição voltam ao banco
          await tx.permissao.deleteMany({ where: { usuarioId: id, modulo: p.modulo, acao: p.acao } });
          if (p.permitido) await tx.permissao.create({ data: { usuarioId: id, modulo: p.modulo, acao: p.acao, permitido: true, origem: 'MANUAL' } });
        }
      });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'ALTERAR_PERMISSAO',
        entidade: 'Permissao',
        entidadeId: id,
        valorAnterior: anterior,
        valorNovo: permissoes,
        origem: 'MANUAL',
        ip: req.ip,
        contexto: `Alteração das alçadas do caixa do usuario ${id}`,
      });
      return { ok: true };
    },
  );

  app.put(
    '/usuarios/:id/permissoes',
    { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const { permissoes } = z.object({ permissoes: z.array(permissaoSchema) }).parse(req.body);
      const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId } });
      if (!alvo) throw NaoEncontrado('Usuário não encontrado nesta empresa.');
      const anterior = await prisma.permissao.findMany({ where: { usuarioId: id } });
      await exigirPoderConceder(req.user.id, soAsNovas(permissoes, anterior));
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        esquecerPermissoesDaRequisicao(); // permissões mudaram: checagens seguintes desta requisição voltam ao banco
        await tx.permissao.deleteMany({ where: { usuarioId: id } });
        for (const p of permissoes) {
          await tx.permissao.create({ data: { usuarioId: id, modulo: p.modulo, acao: p.acao, permitido: p.permitido, origem: 'MANUAL' } });
        }
      });
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'ALTERAR_PERMISSAO',
        entidade: 'Permissao',
        entidadeId: id,
        valorAnterior: anterior,
        valorNovo: permissoes,
        origem: 'MANUAL',
        ip: req.ip,
        contexto: `Alteração permissões usuario ${id}`,
      });
      return { ok: true };
    },
  );

  app.get(
    '/auditoria',
    { preHandler: [app.authenticate, await permissaoMiddleware('auditoria', 'visualizar')] },
    async (req: FastifyRequest) => {
      const lista = await prisma.auditoria.findMany({
        where: { empresaId: req.user.empresaId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { usuario: { select: { nome: true, email: true } } },
      });
      // Registros antigos podem ter dados bancários de fornecedor gravados por inteiro.
      return lista.map((a) => ({ ...a, valorAnterior: protegerParaAuditoria(a.entidade, a.valorAnterior), valorNovo: protegerParaAuditoria(a.entidade, a.valorNovo) }));
    },
  );
}
