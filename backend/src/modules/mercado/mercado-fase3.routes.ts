/**
 * Fase 3 — rotas do mercado: promoções (leve X pague Y, atacado, grupo/marca, agenda por filial),
 * consulta de preço, etiquetas de oferta, rebaixa por validade, cotação de rede, painel de perdas
 * e quebra de caixa por operador. O preço da venda continua sendo calculado SÓ em POST /vendas;
 * a rota do PDV aqui só mostra ao operador o que o servidor vai aplicar.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, GESTAO_ESTOQUE, GESTAO_PDV_VENDAS, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { aplicarRebaixaPorValidade, consultaPreco, etiquetasDeOferta, promocoesDoCarrinho, RegraEntrada, validarRegra } from './promocoes-mercado.service.js';
import { descricaoRegra } from './promocoes-mercado.js';
import { paraRegra } from './promocoes-mercado.service.js';
import { CotacaoEntrada, PropostaEntrada, cancelarCotacao, criarCotacao, distribuirCotacao, enviarCotacao, fecharCotacao, listarCotacoes, quadroComparativo, registrarProposta } from './cotacao.service.js';
import { painelPerdas, quebraPorOperador, salvarMetaPerda } from './perdas-caixa.service.js';
import { zDia } from '../../lib/data-calendario.js';

const dia = zDia('Data no formato AAAA-MM-DD.');
/** Período em horário de Brasília (padrão: mês corrente até agora). */
function periodo(q: { de?: string; ate?: string }) {
  const agora = new Date();
  const de = q.de ? new Date(`${q.de}T00:00:00-03:00`) : new Date(`${agora.toISOString().slice(0, 7)}-01T00:00:00-03:00`);
  const ate = q.ate ? new Date(new Date(`${q.ate}T00:00:00-03:00`).getTime() + 86_400_000) : agora;
  if (ate <= de) throw new ErroDeNegocio('O fim do período precisa ser depois do início.', 422);
  if (ate.getTime() - de.getTime() > 400 * 86_400_000) throw new ErroDeNegocio('Período máximo: 400 dias.', 422);
  return { de, ate };
}

export async function mercadoFase3Routes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const verProd = { preHandler: [auth, await permissaoMiddleware('produtos', 'visualizar')] };
  const editarProd = { preHandler: [auth, await permissaoMiddleware('produtos', 'editar')] };
  const pdv = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'criar' }, { modulo: 'produtos', acao: 'visualizar' }])] };
  const verCompras = { preHandler: [auth, await permissaoMiddleware('compras', 'visualizar')] };
  const criarCompras = { preHandler: [auth, await permissaoMiddleware('compras', 'criar')] };
  const editarCompras = { preHandler: [auth, await permissaoMiddleware('compras', 'editar')] };
  const verEstoque = { preHandler: [auth, await permissaoMiddleware('estoque', 'visualizar')] };
  const adminEstoque = { preHandler: [auth, await permissaoMiddleware('estoque', 'administrar')] };
  const verRelatorios = { preHandler: [auth, await permissaoQualquerDas([{ modulo: 'relatorios', acao: 'visualizar' }, { modulo: 'pdv', acao: 'supervisor' }])] };

  // ------------------------------------------------------------ promoções
  app.get('/mercado/promocoes', verProd, async (req: any) => {
    const q = z.object({ status: z.enum(['ATIVA', 'ENCERRADA']).optional(), origem: z.enum(['MANUAL', 'VALIDADE']).optional() }).parse(req.query);
    const lista = await prisma.regraPromocional.findMany({ where: { empresaId: req.user.empresaId, ...(q.status ? { status: q.status } : {}), ...(q.origem ? { origem: q.origem } : {}) }, orderBy: [{ status: 'asc' }, { prioridade: 'desc' }, { inicio: 'desc' }], take: 500 });
    const agora = new Date();
    return lista.map((r) => ({ ...r, descricao: descricaoRegra(paraRegra(r)), vigente: r.status === 'ATIVA' && r.inicio <= agora && r.fim > agora }));
  });

  app.post('/mercado/promocoes', editarProd, async (req: any, reply) => {
    const d = RegraEntrada.parse(req.body);
    await validarRegra(req.user.empresaId, d);
    const r = await prisma.regraPromocional.create({ data: { ...d, empresaId: req.user.empresaId, origem: 'MANUAL', criadoPorId: req.user.id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'RegraPromocional', entidadeId: r.id, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: `Promoção criada: ${descricaoRegra(paraRegra(r))}` });
    return reply.status(201).send(r);
  });

  app.put('/mercado/promocoes/:id', editarProd, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const antes = await prisma.regraPromocional.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!antes) throw NaoEncontrado('Promoção não encontrada.');
    if (antes.origem !== 'MANUAL') throw new ErroDeNegocio('A rebaixa por validade é automática: encerre-a em vez de editar.', 409);
    const d = RegraEntrada.parse(req.body);
    await validarRegra(req.user.empresaId, d);
    const r = await prisma.regraPromocional.update({ where: { id }, data: d });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'RegraPromocional', entidadeId: id, valorAnterior: antes, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: 'Promoção alterada' });
    return r;
  });

  app.post('/mercado/promocoes/:id/encerrar', editarProd, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const r = await prisma.regraPromocional.updateMany({ where: { id, empresaId: req.user.empresaId, status: 'ATIVA' }, data: { status: 'ENCERRADA', fim: new Date() } });
    if (r.count !== 1) throw NaoEncontrado('Promoção ativa não encontrada.');
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'RegraPromocional', entidadeId: id, valorNovo: { status: 'ENCERRADA' }, origem: 'MANUAL', ip: req.ip, contexto: 'Promoção encerrada' });
    return { ok: true };
  });

  /** O PDV mostra o desconto das promoções do mercado no carrinho (a venda recalcula no servidor). */
  app.post('/pdv/promocoes-mercado', pdv, async (req: any) => {
    const d = z.object({
      filialId: z.string().min(1),
      itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().positive().max(1_000_000), precoUnitario: z.number().min(0).max(1e9), desconto: z.number().min(0).optional(), jaTemPromocao: z.boolean().optional() })).max(500),
    }).parse(req.body);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), d.filialId);
    return promocoesDoCarrinho(req.user.empresaId, d.filialId, d.itens);
  });

  app.get('/pdv/consulta-preco', pdv, async (req: any) => {
    const q = z.object({ codigo: z.string().trim().min(1).max(60), filialId: z.string().min(1) }).parse(req.query);
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), q.filialId);
    return consultaPreco(req.user.empresaId, q.filialId, q.codigo);
  });

  app.get('/mercado/etiquetas-oferta', verProd, async (req: any) => {
    const q = z.object({ filialId: z.string().min(1) }).parse(req.query);
    return { itens: await etiquetasDeOferta(req.user.empresaId, q.filialId) };
  });

  app.post('/mercado/rebaixa-validade', editarProd, async (req: any) => {
    const r = await aplicarRebaixaPorValidade(req.user.empresaId);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'RegraPromocional', entidadeId: null as any, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: 'Rebaixa por validade rodada à mão' });
    return r;
  });

  // ------------------------------------------------------------ cotação de rede
  app.get('/compras/cotacoes', verCompras, async (req: any) => {
    const q = z.object({ status: z.enum(['ABERTA', 'ENVIADA', 'FECHADA', 'CANCELADA']).optional() }).parse(req.query);
    return listarCotacoes(req.user.empresaId, q.status);
  });
  app.post('/compras/cotacoes', criarCompras, async (req: any, reply) => {
    const c = await criarCotacao(req.user.empresaId, req.user.id, CotacaoEntrada.parse(req.body));
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Cotacao', entidadeId: c.id, valorNovo: { numero: c.numero, itens: c.itens.length, fornecedores: c.fornecedores.length }, origem: 'MANUAL', ip: req.ip });
    return reply.status(201).send(await quadroComparativo(req.user.empresaId, c.id));
  });
  app.get('/compras/cotacoes/:id', verCompras, async (req: any) => quadroComparativo(req.user.empresaId, z.object({ id: z.string().min(1) }).parse(req.params).id));
  app.post('/compras/cotacoes/:id/enviar', editarCompras, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = z.object({ canal: z.enum(['EMAIL', 'WHATSAPP']), modo: z.enum(['API', 'CONVERSA']).default('API') }).parse(req.body);
    const r = await enviarCotacao(req.user.empresaId, req.user.id, id, d.canal, d.modo);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Cotacao', entidadeId: id, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: `Cotação enviada por ${d.canal}` });
    return r;
  });
  app.put('/compras/cotacoes/:id/fornecedores/:cfId/proposta', editarCompras, async (req: any) => {
    const p = z.object({ id: z.string().min(1), cfId: z.string().min(1) }).parse(req.params);
    const q = await registrarProposta(req.user.empresaId, p.id, p.cfId, PropostaEntrada.parse(req.body));
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Cotacao', entidadeId: p.id, valorNovo: { fornecedor: p.cfId }, origem: 'MANUAL', ip: req.ip, contexto: 'Proposta do fornecedor lançada' });
    return q;
  });
  app.post('/compras/cotacoes/:id/fechar', editarCompras, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const d = z.object({ escolhas: z.record(z.string(), z.string()).default({}) }).parse(req.body ?? {});
    const r = await fecharCotacao(req.user.empresaId, req.user.id, id, d.escolhas);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Cotacao', entidadeId: id, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: `Cotação fechada: ${r.compras.length} pedido(s) de compra gerado(s)` });
    return r;
  });
  app.post('/compras/cotacoes/:id/distribuir', { preHandler: [auth, await permissaoMiddleware('estoque', 'criar')] }, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const cot = await prisma.cotacao.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { filialCompraId: true } });
    if (!cot) throw NaoEncontrado('Cotação não encontrada.');
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), cot.filialCompraId);
    const r = await distribuirCotacao(req.user.empresaId, req.user.id, id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Cotacao', entidadeId: id, valorNovo: r, origem: 'MANUAL', ip: req.ip, contexto: `Distribuição: ${r.feitas.length} transferência(s), ${r.pendentes.length} pendente(s)` });
    return r;
  });
  app.post('/compras/cotacoes/:id/cancelar', editarCompras, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const r = await cancelarCotacao(req.user.empresaId, id);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Cotacao', entidadeId: id, valorNovo: { status: 'CANCELADA' }, origem: 'MANUAL', ip: req.ip, contexto: 'Cotação cancelada' });
    return r;
  });

  // ------------------------------------------------------------ perdas e quebra de caixa
  app.get('/mercado/perdas', verEstoque, async (req: any) => {
    const q = z.object({ de: dia.optional(), ate: dia.optional(), filialId: z.string().optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE);
    const filialId = limite ?? q.filialId ?? null;
    if (limite && q.filialId) exigirFilialPermitida(limite, q.filialId);
    return painelPerdas(req.user.empresaId, { ...periodo(q), filialId });
  });
  app.get('/mercado/metas-perda', verEstoque, async (req: any) => prisma.metaPerda.findMany({ where: { empresaId: req.user.empresaId }, orderBy: { createdAt: 'asc' } }));
  app.put('/mercado/metas-perda', adminEstoque, async (req: any) => {
    const d = z.object({ filialId: z.string().nullable().optional(), categoriaId: z.string().nullable().optional(), percentualMaximo: z.number().min(0).max(100) }).parse(req.body);
    const m = await salvarMetaPerda(req.user.empresaId, d);
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'MetaPerda', entidadeId: m.id, valorNovo: m, origem: 'MANUAL', ip: req.ip, contexto: 'Meta de perda salva' });
    return m;
  });
  app.get('/relatorios/caixa/quebras', verRelatorios, async (req: any) => {
    const q = z.object({ de: dia.optional(), ate: dia.optional(), filialId: z.string().optional() }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_RELATORIOS);
    if (limite && q.filialId) exigirFilialPermitida(limite, q.filialId);
    return quebraPorOperador(req.user.empresaId, { ...periodo(q), filialId: limite ?? q.filialId ?? null });
  });
}
