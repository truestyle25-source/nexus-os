/**
 * Fase 4 — rotas do crediário e da venda condicional (ramo Moda).
 * A venda no crediário em si é o POST /vendas com pagamento OUTRO e referência CRED-n.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, GESTAO_FINANCEIRO, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { analisarCredito, carneDoContrato, carteira, estornarRecebimento, extratoDoCliente, receberParcela, salvarCadastro } from './crediario.service.js';
import { CondicionalEntrada, abrirCondicional, concluirCompra, devolverPecas, listarCondicionais, prepararCompra } from './condicional.service.js';
import { zDia } from '../../lib/data-calendario.js';

const dia = zDia();
const idParam = z.object({ id: z.string().min(1) });

export async function crediarioCondicionalRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const verCliente = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'clientes', acao: 'visualizar' }, { modulo: 'pdv', acao: 'criar' }])] };
  const aprovar = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'financeiro', acao: 'administrar' }, { modulo: 'clientes', acao: 'administrar' }])] };
  const receber = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'criar' }, { modulo: 'financeiro', acao: 'editar' }])] };
  const estornar = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'financeiro', acao: 'administrar' }, { modulo: 'pdv', acao: 'supervisor' }])] };
  const verFinanceiro = { preHandler: [auth, await permissaoMiddleware('financeiro', 'visualizar')] };
  const vender = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'criar' }, { modulo: 'vendas', acao: 'criar' }])] };

  // ------------------------------------------------------------ crediário
  app.post('/crediario/clientes/:id/analise', aprovar, async (req: any) => {
    const d = z.object({ rendaInformada: z.number().min(0).max(10_000_000).nullable().optional() }).parse(req.body ?? {});
    return analisarCredito(req.user.empresaId, idParam.parse(req.params).id, d.rendaInformada ?? null);
  });
  app.put('/crediario/clientes/:id', aprovar, async (req: any) => {
    const clienteId = idParam.parse(req.params).id;
    const d = z.object({ limite: z.number().min(0).max(1_000_000), rendaInformada: z.number().min(0).max(10_000_000).nullable().optional(), aceitaAvisos: z.boolean().optional(), bloquear: z.boolean().optional(), motivoBloqueio: z.string().trim().max(200).nullable().optional() }).parse(req.body);
    const antes = await prisma.crediarioCliente.findUnique({ where: { empresaId_clienteId: { empresaId: req.user.empresaId, clienteId } } });
    const r = await salvarCadastro(req.user.empresaId, req.user.id, clienteId, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: antes ? 'EDITAR' : 'CRIAR', entidade: 'CrediarioCliente', entidadeId: r.id, valorAnterior: antes ?? undefined, valorNovo: { limite: d.limite, status: r.status, motivoBloqueio: r.motivoBloqueio, aceitaAvisos: r.aceitaAvisos }, origem: 'MANUAL', ip: req.ip, contexto: 'Crediário: limite/situação do cliente' });
    return r;
  });
  app.get('/crediario/clientes/:id', verCliente, async (req: any) => extratoDoCliente(req.user.empresaId, idParam.parse(req.params).id, undefined, await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS)));
  app.get('/crediario/contratos/:id/carne', verCliente, async (req: any) => {
    const id = idParam.parse(req.params).id;
    const c = await prisma.crediarioContrato.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!c) throw NaoEncontrado('Contrato não encontrado.');
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), c.filialId);
    return carneDoContrato(req.user.empresaId, id);
  });
  app.post('/crediario/parcelas/:id/receber', receber, async (req: any) => {
    const d = z.object({ valor: z.number().positive().max(1_000_000), forma: z.enum(['DINHEIRO', 'PIX', 'CARTAO_DEBITO', 'CARTAO_CREDITO', 'TRANSFERENCIA']), dispensarEncargos: z.boolean().optional() }).parse(req.body);
    const chave = String(req.headers['x-idempotency-key'] ?? '').trim();
    if (!chave || chave.length > 120) throw new ErroDeNegocio('Envie o cabeçalho x-idempotency-key no recebimento.', 400);
    if (d.dispensarEncargos && !(await prisma.permissao.findFirst({ where: { usuarioId: req.user.id, permitido: true, OR: [{ modulo: 'financeiro', acao: 'administrar' }, { modulo: 'pdv', acao: 'supervisor' }] } }))) throw new ErroDeNegocio('Dispensar multa e juros exige supervisor ou gestor do financeiro.', 403);
    const id = idParam.parse(req.params).id;
    const parcela = await prisma.crediarioParcela.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { contrato: { select: { filialId: true } } } });
    if (!parcela) throw NaoEncontrado('Parcela não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), parcela.contrato.filialId);
    const r = await receberParcela(req.user.empresaId, req.user.id, id, { ...d, chave });
    if (!r.duplicado) await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'CrediarioRecebimento', entidadeId: r.recebimento.id, valorNovo: r.recebimento, origem: 'MANUAL', ip: req.ip, contexto: `Crediário: parcela recebida em ${d.forma}${d.dispensarEncargos ? ' (encargos dispensados)' : ''}` });
    return r;
  });
  app.post('/crediario/recebimentos/:id/estornar', estornar, async (req: any) => {
    const id = idParam.parse(req.params).id;
    const { motivo } = z.object({ motivo: z.string().trim().min(5).max(200) }).parse(req.body);
    const rec = await prisma.crediarioRecebimento.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { parcela: { select: { contrato: { select: { filialId: true } } } } } });
    if (!rec) throw NaoEncontrado('Recebimento não encontrado.');
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), rec.parcela.contrato.filialId);
    const r = await estornarRecebimento(req.user.empresaId, req.user.id, id, motivo);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'CrediarioRecebimento', entidadeId: id, valorNovo: { estornado: true, motivo }, origem: 'MANUAL', ip: req.ip, contexto: 'Crediário: recebimento estornado' });
    return r;
  });
  app.get('/crediario/carteira', verFinanceiro, async (req: any) => {
    const q = z.object({ filialId: z.string().optional(), de: dia.optional(), ate: dia.optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_FINANCEIRO);
    if (limite && q.filialId) exigirFilialPermitida(limite, q.filialId);
    const agora = new Date();
    const de = q.de ? new Date(`${q.de}T00:00:00-03:00`) : new Date(`${agora.toISOString().slice(0, 7)}-01T00:00:00-03:00`);
    const ate = q.ate ? new Date(new Date(`${q.ate}T00:00:00-03:00`).getTime() + 86_400_000) : agora;
    return carteira(req.user.empresaId, { filialId: limite ?? q.filialId ?? null, de, ate });
  });

  // ------------------------------------------------------------ condicional
  app.get('/condicionais', vender, async (req: any) => {
    const q = z.object({ status: z.enum(['ABERTA', 'ENCERRADA']).optional(), vencidas: z.coerce.boolean().optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS);
    return listarCondicionais(req.user.empresaId, { ...q, filialId: limite });
  });
  app.post('/condicionais', vender, async (req: any, reply) => {
    const d = CondicionalEntrada.parse(req.body);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), d.filialId);
    const c = await abrirCondicional(req.user.empresaId, req.user.id, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Condicional', entidadeId: c.id, valorNovo: { numero: c.numero, itens: c.itens.length, prazo: c.prazo }, origem: 'MANUAL', ip: req.ip, contexto: 'Condicional aberta (peças com o cliente)' });
    return reply.status(201).send(c);
  });
  const naFilial = async (req: any, id: string) => {
    const c = await prisma.condicional.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialId: true } });
    if (!c) throw NaoEncontrado('Condicional não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), c.filialId);
  };
  app.post('/condicionais/:id/devolver', vender, async (req: any) => {
    const id = idParam.parse(req.params).id;
    await naFilial(req, id);
    const d = z.object({ devolver: z.array(z.object({ itemId: z.string().min(1), quantidade: z.number().positive().max(1000) })).max(50).default([]), incluir: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().positive().max(1000) })).max(50).default([]) }).parse(req.body);
    if (!d.devolver.length && !d.incluir.length) throw new ErroDeNegocio('Informe as peças devolvidas ou incluídas.', 422);
    const r = await devolverPecas(req.user.empresaId, req.user.id, id, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Condicional', entidadeId: id, valorNovo: d, origem: 'MANUAL', ip: req.ip, contexto: d.incluir.length ? 'Condicional: troca de peças' : 'Condicional: peças devolvidas' });
    return r;
  });
  /**
   * O cliente ficou com peças: elas voltam ao estoque e a venda é feita pelo POST /vendas de sempre
   * (com o caixa, pagamentos e nota do operador). Se a venda falhar, as peças seguem com o cliente.
   */
  app.post('/condicionais/:id/comprar', vender, async (req: any, reply) => {
    const id = idParam.parse(req.params).id;
    await naFilial(req, id);
    const d = z.object({
      itens: z.array(z.object({ itemId: z.string().min(1), quantidade: z.number().positive().max(1000) })).min(1).max(50),
      caixaId: z.string().min(1).optional(), formaPagamento: z.string().min(1), pagamentos: z.array(z.any()).min(1).max(10), parcelas: z.number().int().min(1).max(24).optional(), vendedorId: z.string().optional().nullable(),
    }).parse(req.body);
    const chave = String(req.headers['x-idempotency-key'] ?? '').trim();
    if (!chave) throw new ErroDeNegocio('Envie o cabeçalho x-idempotency-key.', 400);
    // Reenvio da MESMA compra (queda de rede, clique duplo): não mexe de novo no estoque nem na
    // condicional; devolve a resposta da venda já feita.
    const ja = await prisma.idempotencyKey.findUnique({ where: { empresaId_key: { empresaId: req.user.empresaId, key: `cond-${chave}` } } });
    if (ja && ja.status === 'CONFIRMADA') {
      const corpo = (ja.responseBody ?? null) as Record<string, unknown> | null;
      const venda = !corpo && ja.vendaId ? await prisma.venda.findFirst({ where: { id: ja.vendaId, empresaId: req.user.empresaId }, include: { itens: true } }) : null;
      return reply.status(ja.responseStatus ?? 201).send({ ...(corpo ?? { venda }), condicionalId: id, duplicada: true });
    }
    if (ja && ja.status === 'PROCESSANDO') throw new ErroDeNegocio('Esta compra ainda está sendo registrada. Aguarde alguns segundos e confira a venda.', 409);
    const { condicional, linhas } = await prepararCompra(req.user.empresaId, req.user.id, id, d.itens);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-idempotency-key': `cond-${chave}` };
    for (const h of ['authorization', 'cookie', 'x-nexus-app']) if (req.headers[h]) headers[h] = String(req.headers[h]);
    const venda = await app.inject({ method: 'POST', url: '/vendas', headers, payload: {
      filialId: condicional.filialId, caixaId: d.caixaId, clienteId: condicional.clienteId, vendedorId: d.vendedorId ?? condicional.responsavelId ?? undefined, origem: 'PDV',
      formaPagamento: d.formaPagamento, parcelas: d.parcelas, pagamentos: d.pagamentos, itens: linhas.map((l) => ({ produtoId: l.produtoId, quantidade: l.quantidade, desconto: 0 })),
    } });
    const corpo = venda.json();
    const vendaId = venda.statusCode < 300 ? (corpo.id ?? corpo.venda?.id ?? null) : null;
    await concluirCompra(req.user.empresaId, req.user.id, id, linhas, vendaId);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Condicional', entidadeId: id, valorNovo: { vendaId, itens: d.itens }, origem: 'MANUAL', ip: req.ip, contexto: vendaId ? 'Condicional virou venda' : 'Venda da condicional recusada; peças seguem com o cliente' });
    return reply.status(venda.statusCode).send(vendaId ? { ...corpo, condicionalId: id } : corpo);
  });
}
