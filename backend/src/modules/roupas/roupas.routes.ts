import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { filialDoUsuario, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { temPermissao } from '../../lib/permissoes.js';
import { consumirAutorizacao, ehSupervisorDeCaixa, lerAutorizacaoSupervisor, supervisorAindaPode } from '../pdv/autorizacao-supervisor.js';
import { devolverPixDaVenda } from '../payments/pix-devolucao.js';
import { emitirAposDevolucao } from '../fiscal/notas-avulsas.service.js';
import { consultarVale, devolverItens, gerarGrade, itensDevolviveis, matrizDaGrade, simularDevolucao, type PedidoDevolucao } from './roupas.service.js';
import { comissaoDoPeriodo, intervaloDoMes } from './vendedores.service.js';
import { filtroDeFilial, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';

export async function roupasRoutes(app: FastifyInstance) {
  const id = z.object({ id: z.string().min(1) });

  app.get('/produtos/:id/grade', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'visualizar')] }, async (req: any) => {
    const q = z.object({ filialId: z.string().optional() }).parse(req.query);
    return matrizDaGrade(req.user.empresaId, id.parse(req.params).id, q.filialId);
  });

  app.post('/produtos/:id/grade', { preHandler: [(app as any).authenticate, await permissaoMiddleware('produtos', 'criar')] }, async (req: any, reply) => {
    const d = z.object({
      tamanhos: z.array(z.string().max(20)).min(1).max(20), cores: z.array(z.string().max(20)).max(30).default([]),
      precoVenda: z.number().positive().max(1_000_000).optional().nullable(), gerarCodigos: z.boolean().default(true), colecao: z.string().max(40).optional().nullable(),
    }).parse(req.body);
    const paiId = id.parse(req.params).id;
    const r = await gerarGrade({ empresaId: req.user.empresaId, usuarioId: req.user.id, paiId, ...d });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Produto', entidadeId: paiId, valorNovo: { grade: { tamanhos: d.tamanhos, cores: d.cores }, criados: r.criados }, origem: 'MANUAL', ip: req.ip, contexto: 'Grade de tamanho e cor' });
    return reply.status(201).send(r);
  });

  const trocar = { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'vendas', acao: 'cancelar' }, { modulo: 'pdv', acao: 'cancelar' }])] };
  // D6 (SIM-C) — quem está limitado a uma filial só troca vendas da sua filial (a mesma regra de vendas e estoque).
  const vendaNaFilial = async (req: any, vendaId: string) => {
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
    if (!limite) return;
    const v = await prisma.venda.findFirst({ where: { id: vendaId, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!v || v.filialId !== limite) throw NaoEncontrado('Venda não encontrada.');
  };
  app.get('/vendas/:id/devolvivel', trocar, async (req: any) => {
    const vendaId = id.parse(req.params).id;
    await vendaNaFilial(req, vendaId);
    return itensDevolviveis(req.user.empresaId, vendaId);
  });
  app.post('/vendas/:id/devolucao', trocar, async (req: any, reply) => {
    const d = z.object({
      itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().positive().max(10_000) })).min(1).max(100),
      motivo: z.string().trim().min(3).max(200), validadeDias: z.number().int().min(1).max(730).optional(),
      // 10/12: vale-troca (padrão), dinheiro da gaveta ou PIX devolvido pelo provedor.
      destino: z.enum(['VALE_TROCA', 'DINHEIRO', 'PIX']).default('VALE_TROCA'),
    }).parse(req.body);
    const vendaId = id.parse(req.params).id;
    await vendaNaFilial(req, vendaId);
    const empresaId = req.user.empresaId;

    // Dinheiro ou PIX saindo da loja: o gestor (vendas:editar) faz direto; o operador do caixa
    // precisa da autorização do supervisor no balcão (a mesma do cancelamento) ou ser supervisor.
    let autorizacao: ReturnType<typeof lerAutorizacaoSupervisor> = null;
    if (d.destino !== 'VALE_TROCA' && !(await temPermissao(req.user.id, 'vendas', 'editar'))) {
      autorizacao = lerAutorizacaoSupervisor(app, req, 'CANCELAMENTO');
      if (autorizacao) await supervisorAindaPode(prisma, autorizacao);
      else if (!(await ehSupervisorDeCaixa(req.user.id))) throw new ErroDeNegocio('Devolver em dinheiro ou PIX exige autorização do supervisor.', 403);
    }
    const pedido: PedidoDevolucao = { empresaId, usuarioId: req.user.id, vendaId, ...d, autorizadoPorId: autorizacao?.supervisorId ?? null,
      aoConcluir: autorizacao ? (tx) => consumirAutorizacao(tx, autorizacao!) : undefined };

    let r;
    if (d.destino === 'PIX') {
      // O PIX volta pelo provedor FORA da transação: (1) simula tudo para saber o valor exato,
      // (2) devolve no provedor com uma chave desta devolução, (3) registra de verdade.
      const sim = await simularDevolucao(pedido);
      const chavePix = `dev:${vendaId}:${sim.anteriores + 1}:${Math.round(sim.aEntregar * 100)}`;
      // Tudo abatido do crediário: não há PIX a devolver.
      if (sim.aEntregar > 0) await devolverPixDaVenda({ empresaId, vendaId, valor: sim.aEntregar, chaveBase: chavePix, usuarioId: req.user.id, motivo: d.motivo, autorizadoPorId: pedido.autorizadoPorId });
      r = await devolverItens({ ...pedido, chavePix });
    } else {
      r = await devolverItens(pedido);
    }
    const abatido = r.abatimento ? `R$ ${r.abatimento.valor.toFixed(2)} abatido do crediário ${r.abatimento.contrato}` : '';
    const entregue = r.vale ? `vale ${r.vale.codigo}` : r.destino === 'PIX' ? 'PIX devolvido pelo provedor' : r.estorno ? 'dinheiro da gaveta' : '';
    const comoRecebeu = [abatido, entregue].filter(Boolean).join(' + ');
    await registrarAuditoria({ usuarioId: req.user.id, empresaId, acao: 'CRIAR', entidade: 'DevolucaoVenda', entidadeId: r.devolucaoId, valorNovo: { vendaId, valor: r.valor, entregue: r.entregue, abatidoDoCrediario: r.abatimento?.valor ?? null, destino: r.destino, vale: r.vale?.codigo ?? null }, origem: 'MANUAL', ip: req.ip, contexto: `${d.motivo} (${comoRecebeu}${autorizacao ? `; autorizado por ${autorizacao.supervisorNome}` : ''})` });
    await emitirAposDevolucao(empresaId, r.devolucaoId, req.user.id);
    return reply.status(201).send(r);
  });

  app.get('/vales-troca/:codigo', { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'vendas', acao: 'visualizar' }, { modulo: 'pdv', acao: 'visualizar' }])] }, async (req: any) => {
    const { codigo } = z.object({ codigo: z.string().min(4).max(20) }).parse(req.params);
    return consultarVale(req.user.empresaId, codigo);
  });

  // Lista curta para o caixa escolher quem atendeu (só nome; nada de e-mail ou perfil).
  app.get('/pdv/vendedores', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: any) =>
    prisma.usuario.findMany({ where: { empresaId: req.user.empresaId, status: 'ATIVO' }, select: { id: true, nome: true }, orderBy: { nome: 'asc' }, take: 200 }));

  app.get('/relatorios/comissao', { preHandler: [(app as any).authenticate, await permissaoMiddleware('vendas', 'visualizar')] }, async (req: any) => {
    const q = z.object({ mes: z.string().regex(/^\d{4}-\d{2}$/).optional(), padrao: z.coerce.number().min(0).max(50).default(0), filialId: z.string().optional() }).parse(req.query);
    const mes = q.mes ?? new Date().toISOString().slice(0, 7);
    const { de, ate } = intervaloDoMes(mes);
    // Fase 6: quem está limitado a uma filial vê só a sua (antes via a empresa toda).
    const filialId = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS), q.filialId) ?? null;
    return { mes, padraoPct: q.padrao, vendedores: await comissaoDoPeriodo(req.user.empresaId, de, ate, q.padrao, filialId) };
  });
}
