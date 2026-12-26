import { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { anonimizarCampos } from '../../lib/dados-sensiveis.js';
import { NaoEncontrado, ErroDeNegocio } from '../../lib/erros.js';

/**
 * LGPD — Seção 38 do prompt mestre.
 *
 * Duas operações por titular de dado (Cliente, Funcionário, e a própria
 * conta do usuário logado): EXPORTAR (devolver tudo que o sistema guarda
 * sobre a pessoa) e ANONIMIZAR (apagar os identificadores pessoais,
 * mantendo o registro transacional/trabalhista que a lei exige guardar
 * para fins fiscais e de auditoria).
 *
 * Decisão importante e deliberada: isto é ANONIMIZAÇÃO, não exclusão
 * física (DELETE). Vendas e recibos de um cliente, ou os registros de
 * ponto/férias de um funcionário, não podem simplesmente desaparecer —
 * são exigidos por legislação fiscal/trabalhista (é o próprio "quando
 * legalmente aplicável" do prompt). O que a LGPD garante é que o dado
 * PESSOAL (nome, documento, contato) pare de identificar a pessoa; o
 * histórico numérico/transacional permanece para obrigações legais e
 * para as métricas do sistema não ficarem incoerentes.
 */
const CLIENTE_PESSOAIS = ['nome', 'documento', 'telefone', 'email', 'endereco', 'inscricaoEstadual', 'cep', 'logradouro', 'numeroEndereco', 'complemento', 'bairro'] as const;
const FUNCIONARIO_PESSOAIS = ['nome', 'cpf', 'rg', 'email', 'telefone', 'dataNascimento', 'cep', 'endereco', 'fotoUrl', 'pis', 're', 'matricula', 'biometriaId', 'idExternoPonto', 'observacoes'] as const;

/** Todos os campos pessoais vazios, menos o nome, que vira a marca de anonimizado. */
const semDados = <C extends string>(campos: readonly C[]) =>
  Object.fromEntries(campos.filter((c) => c !== 'nome').map((c) => [c, null])) as Record<Exclude<C, 'nome'>, null>;

/**
 * A trilha de auditoria continua (quem fez, quando e o quê), mas os dados da pessoa dentro dela
 * também saem: senão o nome e o telefone apagados do cadastro seguiriam legíveis na auditoria.
 */
async function anonimizarTrilha(empresaId: string, entidade: string, entidadeId: string, campos: readonly string[]) {
  const linhas = await prisma.auditoria.findMany({ where: { empresaId, entidade, entidadeId }, select: { id: true, valorAnterior: true, valorNovo: true } });
  for (const l of linhas) {
    await prisma.auditoria.update({
      where: { id: l.id },
      data: {
        ...(l.valorAnterior === null ? {} : { valorAnterior: anonimizarCampos(l.valorAnterior, campos) as Prisma.InputJsonValue }),
        ...(l.valorNovo === null ? {} : { valorNovo: anonimizarCampos(l.valorNovo, campos) as Prisma.InputJsonValue }),
      },
    });
  }
}

export async function lgpdRoutes(app: FastifyInstance): Promise<void> {
  // ------------------------- Cliente -------------------------
  app.get(
    '/lgpd/clientes/:id/exportar',
    // D9 (SIM-C) — o arquivo com TODOS os dados e compras do titular é pedido de LGPD, não consulta
    // de balcão: exige a mesma permissão de apagar o cliente (gestão), e cada exportação vai para a auditoria.
    { preHandler: [(app as any).authenticate, await permissaoMiddleware('clientes', 'excluir')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      const cliente = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId } });
      if (!cliente) throw NaoEncontrado('Cliente não encontrado nesta empresa.');
      const vendas = await prisma.venda.findMany({
        where: { clienteId: id, empresaId: user.empresaId },
        include: { itens: true },
        orderBy: { createdAt: 'desc' },
      });
      await registrarAuditoria({
        usuarioId: user.id, empresaId: user.empresaId, acao: 'EXPORTAR', entidade: 'Cliente', entidadeId: id,
        valorNovo: { vendas: vendas.length }, origem: 'MANUAL', ip: req.ip, contexto: 'LGPD: exportação dos dados do titular',
      });
      return { titular: cliente, vendas, exportadoEm: new Date().toISOString() };
    },
  );

  app.post(
    '/lgpd/clientes/:id/anonimizar',
    { preHandler: [(app as any).authenticate, await permissaoMiddleware('clientes', 'excluir')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      const anterior = await prisma.cliente.findFirst({ where: { id, empresaId: user.empresaId } });
      if (!anterior) throw NaoEncontrado('Cliente não encontrado nesta empresa.');
      if (anterior.nome.startsWith('[Titular anonimizado')) throw new ErroDeNegocio('Este cliente já foi anonimizado.', 409);
      const cliente = await prisma.cliente.update({
        where: { id },
        data: {
          nome: `[Titular anonimizado ${new Date().toISOString().slice(0, 10)}]`,
          ...semDados(CLIENTE_PESSOAIS),
          status: 'ARQUIVADO',
        },
      });
      await anonimizarTrilha(user.empresaId, 'Cliente', id, CLIENTE_PESSOAIS);
      await registrarAuditoria({
        usuarioId: user.id,
        empresaId: user.empresaId,
        acao: 'EXCLUIR',
        entidade: 'Cliente',
        entidadeId: id,
        valorNovo: { anonimizado: true, camposApagados: [...CLIENTE_PESSOAIS] },
        origem: 'MANUAL',
        ip: req.ip,
        contexto: 'Anonimização LGPD — histórico de vendas preservado para obrigações fiscais.',
      });
      return { anonimizado: true, cliente };
    },
  );

  // ----------------------- Funcionário -----------------------
  app.get(
    '/lgpd/funcionarios/:id/exportar',
    { preHandler: [(app as any).authenticate, await permissaoMiddleware('rh', 'visualizar')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const empresaId = (req as any).user.empresaId;
      const funcionario = await prisma.funcionario.findFirst({ where: { id, empresaId } });
      if (!funcionario) throw NaoEncontrado('Funcionário não encontrado nesta empresa.');
      const [pontos, advertencias, ferias] = await Promise.all([
        prisma.ponto.findMany({ where: { funcionarioId: id }, orderBy: { data: 'desc' }, take: 200 }),
        prisma.advertencia.findMany({ where: { funcionarioId: id } }),
        prisma.ferias.findMany({ where: { funcionarioId: id } }),
      ]);
      await registrarAuditoria({
        usuarioId: (req as any).user.id, empresaId, acao: 'EXPORTAR', entidade: 'Funcionario', entidadeId: id,
        valorNovo: { pontos: pontos.length }, origem: 'MANUAL', ip: req.ip, contexto: 'LGPD: exportação dos dados do titular',
      });
      return { titular: funcionario, pontos, advertencias, ferias, exportadoEm: new Date().toISOString() };
    },
  );

  app.post(
    '/lgpd/funcionarios/:id/anonimizar',
    { preHandler: [(app as any).authenticate, await permissaoMiddleware('rh', 'excluir')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      const anterior = await prisma.funcionario.findFirst({ where: { id, empresaId: user.empresaId } });
      if (!anterior) throw NaoEncontrado('Funcionário não encontrado nesta empresa.');
      if (!anterior.dataDesligamento) throw new ErroDeNegocio('Só é possível anonimizar um funcionário já desligado (obrigações trabalhistas exigem manter o vínculo identificável enquanto ativo).', 409);
      if (anterior.nome.startsWith('[Titular anonimizado')) throw new ErroDeNegocio('Este funcionário já foi anonimizado.', 409);
      const funcionario = await prisma.funcionario.update({
        where: { id },
        data: { nome: `[Titular anonimizado ${new Date().toISOString().slice(0, 10)}]`, ...semDados(FUNCIONARIO_PESSOAIS) },
      });
      await anonimizarTrilha(user.empresaId, 'Funcionario', id, FUNCIONARIO_PESSOAIS);
      await registrarAuditoria({
        usuarioId: user.id,
        empresaId: user.empresaId,
        acao: 'EXCLUIR',
        entidade: 'Funcionario',
        entidadeId: id,
        valorNovo: { anonimizado: true, camposApagados: [...FUNCIONARIO_PESSOAIS] },
        origem: 'MANUAL',
        ip: req.ip,
        contexto: 'Anonimização LGPD — pontos/advertências/férias preservados para obrigações trabalhistas.',
      });
      return { anonimizado: true, funcionario };
    },
  );

  // -------------------- Própria conta (usuário logado) --------------------
  app.get('/lgpd/minha-conta/exportar', { preHandler: [(app as any).authenticate] }, async (req: FastifyRequest) => {
    const user = (req as any).user;
    const usuario = await prisma.usuario.findFirst({
      where: { id: user.id, empresaId: user.empresaId },
      select: { id: true, nome: true, email: true, status: true, ultimoLogin: true, createdAt: true, permissoes: true },
    });
    if (!usuario) throw NaoEncontrado('Usuário não encontrado.');
    const auditoria = await prisma.auditoria.findMany({ where: { usuarioId: user.id, empresaId: user.empresaId }, orderBy: { createdAt: 'desc' }, take: 200 });
    return { titular: usuario, auditoria, exportadoEm: new Date().toISOString() };
  });
}

