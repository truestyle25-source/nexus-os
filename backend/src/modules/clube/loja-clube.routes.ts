/**
 * Fase 4 · plano 4 — loja do NEXUS CLUB (rotas). Regras em loja-clube.service.ts.
 *
 * App do cliente (consumidor autenticado, só nos clubes de que participa):
 *  GET  /club/clubes/:clube/loja                    como a loja funciona (retirada, entrega, taxas, PIX)
 *  GET  /club/clubes/:clube/catalogo?filialId&busca produtos com o preço para mim e se tem
 *  POST /club/clubes/:clube/entrega/taxa            taxa de entrega para um endereço (bairro ou distância pela rua)
 *  POST /club/clubes/:clube/pedidos                 fazer pedido (preço calculado aqui)
 *  GET  /club/clubes/:clube/pedidos                 meus pedidos
 *  GET  /club/clubes/:clube/pedidos/:id             um pedido (com o PIX, se estiver aguardando)
 *  POST /club/clubes/:clube/pedidos/:id/pix         consultar o pagamento / gerar novo PIX se venceu
 *  POST /club/clubes/:clube/pedidos/:id/cancelar    cancelar (antes de a loja começar e sem pagamento)
 *
 * Loja (usuário da empresa):
 *  GET  /clientes/clube/loja        configuração da loja do clube (clientes:visualizar)
 *  PUT  /clientes/clube/loja        salvar (clientes:administrar)
 *  POST /clientes/clube/loja/simular-taxa  taxa e distância para um endereço de teste (clientes:administrar)
 *  GET  /clientes/clube/pedidos              pedidos (pdv:visualizar ou clientes:visualizar), só da filial do usuário quando limitado
 *  POST /clientes/clube/pedidos/:id/status   separar / pronto / saiu para entrega / cancelar
 *  POST /clientes/clube/pedidos/:id/concluir registra a VENDA no caixa aberto (POST /vendas com pedidoClubeId)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { comEmpresaDoConsumidor, comoSistema } from '../../lib/tenant-context.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { filialDoUsuario, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { consultarPixPdv, pixDisponivel } from '../payments/pix-dinamico.js';
import { autenticarConsumidor, exigirClube, type ConsumidorAutenticado } from './consumidor-auth.routes.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { calcularTaxaEntrega, configTaxaDe, localizarOrigem, provedorMapas } from './taxa-entrega.js';
import { clubeVisivel, exigirMembro } from './area-cliente.routes.js';
import {
  STATUS_ABERTOS, STATUS_PARA_VENDA, atualizarPedidosPendentes, avancarPedido, cancelarPeloCliente, criarPedido, gerarPixDoPedido,
  lojaDoClube, normalizarBairro, pedidoParaCliente, precificar, produtoTaxaEntrega, quantidadeLivre, rotuloStatus,
} from './loja-clube.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const quem = (req: FastifyRequest) => ((req as any).consumidor as ConsumidorAutenticado).id;
const baseUrlPublica = () => {
  const env = (process.env.API_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/\S+$/.test(env) ? env : null;
};
const imagemPublica = (url: string | null) => (url && /^(https:\/\/|\/)/.test(url) ? url : null);

const auditarCliente = (d: { empresaId: string; pedidoId: string; contexto: string; ip?: string }) =>
  comoSistema('club:auditoria', () => registrarAuditoria({
    empresaId: d.empresaId, acao: 'EDITAR', entidade: 'PedidoClube', entidadeId: d.pedidoId, origem: 'NEXUS_CLUB', ip: d.ip, contexto: d.contexto,
  })).catch(falhaIgnorada('clube/loja-clube.routes'));

/** Carteirinha ATIVA e ligada a um cadastro de cliente da loja: só assim dá para pedir. */
async function membroQuePede(consumidorId: string, empresaId: string) {
  const m = await exigirMembro(consumidorId, empresaId);
  if (m.status !== 'ATIVO' || !m.clienteId) throw new ErroDeNegocio('A loja ainda está confirmando o seu cadastro. Tente mais tarde.', 409);
  return m as typeof m & { clienteId: string };
}

const enderecoSchema = z.object({
  logradouro: z.string().trim().min(2, 'Informe a rua.').max(120),
  numero: z.string().trim().min(1, 'Informe o número.').max(20),
  complemento: z.string().trim().max(60).optional(),
  bairro: z.string().trim().min(2, 'Informe o bairro.').max(60),
  cidade: z.string().trim().max(60).optional(),
  referencia: z.string().trim().max(120).optional(),
});

export async function lojaClubeRoutes(app: FastifyInstance): Promise<void> {
  const autenticado = [exigirClube, autenticarConsumidor];

  // ───────────── app do cliente ─────────────

  app.get('/club/clubes/:clube/loja', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const clube = await clubeVisivel((req.params as { clube: string }).clube, id);
    await exigirMembro(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      const { cfg, filiais, bairros } = await lojaDoClube(clube.empresaId);
      const ativa = !!cfg?.lojaAtiva;
      const porDistancia = cfg?.taxaEntregaModo === 'DISTANCIA';
      return {
        ativa,
        retirada: { ativa: ativa && !!cfg?.retiradaAtiva, lojas: cfg?.retiradaAtiva ? filiais : [] },
        entrega: {
          ativa: ativa && !!cfg?.entregaAtiva && !!cfg?.filialEntregaId,
          bairros: cfg?.entregaAtiva && !porDistancia ? bairros.map((b) => ({ bairro: b.bairro, taxa: b.taxa })) : [],
          taxaPadrao: cfg?.entregaAtiva && !porDistancia && cfg.taxaEntregaPadrao != null ? Number(cfg.taxaEntregaPadrao) : null,
          filialId: cfg?.entregaAtiva ? cfg.filialEntregaId : null,
          // Por distância: o app pede a taxa ao servidor (POST .../entrega/taxa) com o endereço completo.
          modo: porDistancia ? 'DISTANCIA' : 'BAIRRO',
          distancia: porDistancia && cfg ? { fixa: Number(cfg.taxaKmFixa ?? 0), porKm: Number(cfg.taxaKmValor ?? 0), raioMaxKm: cfg.taxaKmRaioMax == null ? null : Number(cfg.taxaKmRaioMax) } : null,
          cidade: cfg?.entregaAtiva ? filiais.find((f) => f.id === cfg.filialEntregaId)?.cidade ?? null : null,
        },
        pix: ativa ? await pixDisponivel(clube.empresaId) : false,
        reservaHoras: cfg?.reservaHoras ?? 24,
      };
    });
  });

  app.get('/club/clubes/:clube/catalogo', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const clube = await clubeVisivel((req.params as { clube: string }).clube, id);
    const q = z.object({ filialId: z.string().max(40).optional(), busca: z.string().trim().max(80).optional() }).parse(req.query);
    const m = await membroQuePede(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      const { cfg, filiais } = await lojaDoClube(clube.empresaId);
      if (!cfg?.lojaAtiva) return { ativa: false, filialId: null, produtos: [] };
      const filialId = q.filialId && filiais.some((f) => f.id === q.filialId) ? q.filialId : (cfg.filialEntregaId ?? filiais[0]?.id);
      if (!filialId) return { ativa: true, filialId: null, produtos: [] };
      const produtos = await prisma.produto.findMany({
        where: { empresaId: clube.empresaId, status: 'ATIVO', mostrarNoClube: true, ...(q.busca ? { nome: { contains: q.busca, mode: 'insensitive' } } : {}) },
        select: { id: true, nome: true, unidade: true, descricaoResumida: true, imagem: true, vendaFracionada: true, categoria: { select: { nome: true } } },
        orderBy: { nome: 'asc' }, take: 300,
      });
      const indisponiveis = new Set((await prisma.produtoFilial.findMany({
        where: { filialId, produtoId: { in: produtos.map((p) => p.id) }, OR: [{ ativo: false }, { disponivelVenda: false }] }, select: { produtoId: true },
      })).map((x) => x.produtoId));
      const visiveis = produtos.filter((p) => !indisponiveis.has(p.id));
      const agora = new Date();
      const [livre, preco] = await prisma.$transaction(async (tx) => {
        await atualizarPedidosPendentes(tx, clube.empresaId, agora);
        return Promise.all([
          quantidadeLivre(tx, clube.empresaId, filialId, visiveis.map((p) => p.id), agora),
          // Preço de UMA unidade de cada produto para este membro (o limite por compra é aplicado no pedido).
          Promise.all(visiveis.map((p) => precificar(tx, { empresaId: clube.empresaId, filialId, clienteId: m.clienteId, itens: [{ produtoId: p.id, quantidade: 1 }], agora }).catch(falhaIgnorada('clube/loja-clube.routes', null)))),
        ]);
      });
      return {
        ativa: true, filialId,
        produtos: visiveis.map((p, k) => {
          const pr = preco[k];
          const l = pr?.linhas[0];
          const semClube = l ? l.preco : null;
          return pr && l ? {
            id: p.id, nome: p.nome, unidade: p.unidade, descricao: p.descricaoResumida, imagem: imagemPublica(p.imagem), categoria: p.categoria?.nome ?? null,
            fracionado: p.vendaFracionada,
            preco: semClube, precoFinal: pr.totalItens, precoDoClube: !!l.promocaoId,
            disponivel: livre.get(p.id) === null || (livre.get(p.id) ?? 0) > 0,
          } : null;
        }).filter(Boolean),
      };
    });
  });

  // Cada consulta nova ao mapa custa: 40 por hora por cliente (o mesmo endereço fica guardado 24 h e não conta no Google).
  const limiteCotacao = createRateLimiter(40, 60 * 60 * 1000, { nome: 'club:entrega-taxa', chaveExtra: (req) => `c:${quem(req)}` });
  app.post('/club/clubes/:clube/entrega/taxa', { preHandler: [...autenticado, limiteCotacao] }, async (req) => {
    const id = quem(req);
    const clube = await clubeVisivel((req.params as { clube: string }).clube, id);
    const { endereco } = z.object({ endereco: enderecoSchema }).parse(req.body);
    await membroQuePede(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      const { cfg, filiais, bairros } = await lojaDoClube(clube.empresaId);
      if (!cfg?.lojaAtiva || !cfg.entregaAtiva) throw new ErroDeNegocio('Esta loja não está fazendo entregas.', 422);
      const filial = filiais.find((f) => f.id === cfg.filialEntregaId);
      if (!filial) throw new ErroDeNegocio('A loja ainda não definiu de onde saem as entregas.', 409);
      const t = await calcularTaxaEntrega(clube.empresaId, configTaxaDe(cfg, bairros), endereco, filial);
      return { taxa: t.taxa, distanciaKm: t.distanciaKm, modo: t.modo, aviso: t.aviso ?? null };
    });
  });

  app.post('/club/clubes/:clube/pedidos', { preHandler: autenticado }, async (req, reply) => {
    const id = quem(req);
    const clube = await clubeVisivel((req.params as { clube: string }).clube, id);
    const d = z.object({
      modalidade: z.enum(['RETIRADA', 'ENTREGA']),
      filialId: z.string().max(40).optional(),
      pagamento: z.enum(['PIX', 'DINHEIRO']),
      trocoPara: z.number().positive().max(100000).nullable().optional(),
      endereco: enderecoSchema.nullable().optional(),
      telefone: z.string().trim().regex(/^[0-9()+\-\s]{8,20}$/, 'Telefone inválido.').nullable().optional(),
      observacao: z.string().trim().max(300).nullable().optional(),
      itens: z.array(z.object({ produtoId: z.string().max(40), quantidade: z.number().positive().max(9999) })).min(1, 'O carrinho está vazio.').max(60),
    }).parse(req.body);
    const m = await membroQuePede(id, clube.empresaId);
    const conta = await prisma.contaConsumidor.findUniqueOrThrow({ where: { id }, select: { email: true } });
    const r = await comEmpresaDoConsumidor(id, clube.empresaId, () => criarPedido({
      empresaId: clube.empresaId, consumidorId: id, membroId: m.id, clienteId: m.clienteId, emailConsumidor: conta.email,
      modalidade: d.modalidade, filialId: d.filialId, pagamento: d.pagamento, trocoPara: d.trocoPara ?? null,
      endereco: d.endereco ?? null, telefone: d.telefone ?? null, observacao: d.observacao ?? null, itens: d.itens, baseUrlPublica: baseUrlPublica(),
    }));
    await auditarCliente({ empresaId: clube.empresaId, pedidoId: r.pedido.id, ip: req.ip, contexto: `NEXUS CLUB: pedido ${r.pedido.numero} feito pelo app (${d.modalidade === 'ENTREGA' ? 'entrega' : 'retirada'}, ${d.pagamento === 'PIX' ? 'PIX' : 'dinheiro'}, R$ ${Number(r.pedido.total).toFixed(2)})` });
    return reply.status(201).send({
      pedido: pedidoParaCliente(r.pedido),
      pix: r.pix ? { copiaECola: r.pix.copiaECola, qrCodeBase64: r.pix.qrCodeBase64, expiraEm: r.pix.expiraEm, valor: r.pix.valor } : null,
    });
  });

  app.get('/club/clubes/:clube/pedidos', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const clube = await clubeVisivel((req.params as { clube: string }).clube, id);
    await exigirMembro(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      await prisma.$transaction((tx) => atualizarPedidosPendentes(tx, clube.empresaId));
      const lista = await prisma.pedidoClube.findMany({ where: { empresaId: clube.empresaId, consumidorId: id }, include: { itens: true }, orderBy: { createdAt: 'desc' }, take: 30 });
      const filiais = new Map((await prisma.filial.findMany({ where: { empresaId: clube.empresaId, id: { in: lista.map((p) => p.filialId) } }, select: { id: true, nome: true } })).map((f) => [f.id, f.nome]));
      return { pedidos: lista.map((p) => pedidoParaCliente(p, filiais.get(p.filialId))) };
    });
  });

  async function pedidoDoCliente(consumidorId: string, empresaId: string, pedidoId: string) {
    const p = await prisma.pedidoClube.findFirst({ where: { id: pedidoId, empresaId, consumidorId }, include: { itens: true } });
    if (!p) throw NaoEncontrado('Pedido não encontrado.');
    return p;
  }
  async function pixAberto(empresaId: string, txid: string | null) {
    if (!txid) return null;
    const c = await prisma.pixCobranca.findFirst({ where: { empresaId, txid }, select: { payload: true, valor: true, expiraEm: true, status: true } });
    if (!c || c.status !== 'PENDENTE' || c.expiraEm < new Date()) return null;
    return { copiaECola: c.payload, qrCodeBase64: null as string | null, expiraEm: c.expiraEm.toISOString(), valor: Number(c.valor) };
  }

  app.get('/club/clubes/:clube/pedidos/:id', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const { clube: clubeId, id: pedidoId } = req.params as { clube: string; id: string };
    const clube = await clubeVisivel(clubeId, id);
    await exigirMembro(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      await prisma.$transaction((tx) => atualizarPedidosPendentes(tx, clube.empresaId));
      const p = await pedidoDoCliente(id, clube.empresaId, pedidoId);
      const filial = await prisma.filial.findFirst({ where: { id: p.filialId, empresaId: clube.empresaId }, select: { nome: true } });
      return { pedido: pedidoParaCliente(p, filial?.nome), pix: p.status === 'AGUARDANDO_PAGAMENTO' ? await pixAberto(clube.empresaId, p.pixTxid) : null };
    });
  });

  app.post('/club/clubes/:clube/pedidos/:id/pix', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const { clube: clubeId, id: pedidoId } = req.params as { clube: string; id: string };
    const { novo } = z.object({ novo: z.boolean().optional() }).parse(req.body ?? {});
    const clube = await clubeVisivel(clubeId, id);
    await exigirMembro(id, clube.empresaId);
    return comEmpresaDoConsumidor(id, clube.empresaId, async () => {
      let p = await pedidoDoCliente(id, clube.empresaId, pedidoId);
      if (p.pagamento !== 'PIX') throw new ErroDeNegocio('Este pedido não é pago por PIX.', 422);
      if (p.pixTxid && p.status === 'AGUARDANDO_PAGAMENTO') await consultarPixPdv(clube.empresaId, p.pixTxid, null).catch(falhaIgnorada('clube/loja-clube.routes'));
      await prisma.$transaction((tx) => atualizarPedidosPendentes(tx, clube.empresaId));
      p = await pedidoDoCliente(id, clube.empresaId, pedidoId);
      let pix = p.status === 'AGUARDANDO_PAGAMENTO' ? await pixAberto(clube.empresaId, p.pixTxid) : null;
      if (novo && p.status === 'AGUARDANDO_PAGAMENTO' && !pix) {
        const conta = await prisma.contaConsumidor.findUniqueOrThrow({ where: { id }, select: { email: true } });
        const g = await gerarPixDoPedido(p, clube.nome, conta.email, baseUrlPublica(), false);
        pix = { copiaECola: g.copiaECola, qrCodeBase64: g.qrCodeBase64, expiraEm: g.expiraEm, valor: g.valor };
      }
      return { pedido: pedidoParaCliente(p), pix };
    });
  });

  app.post('/club/clubes/:clube/pedidos/:id/cancelar', { preHandler: autenticado }, async (req) => {
    const id = quem(req);
    const { clube: clubeId, id: pedidoId } = req.params as { clube: string; id: string };
    const clube = await clubeVisivel(clubeId, id);
    await exigirMembro(id, clube.empresaId);
    const r = await comEmpresaDoConsumidor(id, clube.empresaId, () => cancelarPeloCliente({ empresaId: clube.empresaId, consumidorId: id, pedidoId }));
    await auditarCliente({ empresaId: clube.empresaId, pedidoId, ip: req.ip, contexto: `NEXUS CLUB: pedido ${r.numero} cancelado pelo cliente` });
    return { ok: true };
  });

  // ───────────── loja ─────────────

  const verConfig = [app.authenticate, await permissaoMiddleware('clientes', 'visualizar')];
  const administrar = [app.authenticate, await permissaoMiddleware('clientes', 'administrar')];
  const verPedidos = [app.authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'clientes', acao: 'visualizar' }])];
  const moverPedidos = [app.authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'criar' }, { modulo: 'clientes', acao: 'editar' }])];

  const configLoja = async (empresaId: string) => {
    const { cfg, filiais, bairros } = await lojaDoClube(empresaId);
    return {
      clubeCriado: !!cfg,
      lojaAtiva: !!cfg?.lojaAtiva, retiradaAtiva: cfg?.retiradaAtiva ?? true, entregaAtiva: !!cfg?.entregaAtiva,
      taxaEntregaPadrao: cfg?.taxaEntregaPadrao == null ? null : Number(cfg.taxaEntregaPadrao),
      taxaEntregaModo: cfg?.taxaEntregaModo === 'DISTANCIA' ? 'DISTANCIA' : 'BAIRRO',
      taxaKmFixa: cfg?.taxaKmFixa == null ? null : Number(cfg.taxaKmFixa),
      taxaKmValor: cfg?.taxaKmValor == null ? null : Number(cfg.taxaKmValor),
      taxaKmRaioMax: cfg?.taxaKmRaioMax == null ? null : Number(cfg.taxaKmRaioMax),
      entregaOrigemEndereco: cfg?.entregaOrigemEndereco ?? null,
      entregaOrigemLocalizada: cfg?.entregaOrigemLat != null && cfg?.entregaOrigemLng != null,
      entregaOrigemLat: cfg?.entregaOrigemLat ?? null, entregaOrigemLng: cfg?.entregaOrigemLng ?? null,
      mapasConectado: !!(await provedorMapas(empresaId)),
      filialEntregaId: cfg?.filialEntregaId ?? null, reservaHoras: cfg?.reservaHoras ?? 24,
      bairros, filiais, pixDisponivel: await pixDisponivel(empresaId),
      produtosNaLoja: await prisma.produto.count({ where: { empresaId, status: 'ATIVO', mostrarNoClube: true } }),
    };
  };

  app.get('/clientes/clube/loja', { preHandler: verConfig }, async (req) => configLoja(req.user.empresaId));

  app.put('/clientes/clube/loja', { preHandler: administrar }, async (req) => {
    const empresaId = req.user.empresaId;
    const d = z.object({
      lojaAtiva: z.boolean(), retiradaAtiva: z.boolean(), entregaAtiva: z.boolean(),
      taxaEntregaPadrao: z.number().min(0).max(1000).nullable(),
      filialEntregaId: z.string().max(40).nullable(),
      reservaHoras: z.number().int().min(1).max(168),
      bairros: z.array(z.object({ bairro: z.string().trim().min(2, 'Nome de bairro curto demais.').max(60), taxa: z.number().min(0).max(1000) })).max(300),
      // Taxa por distância pela rua (opcional: quem não manda continua por bairro).
      taxaEntregaModo: z.enum(['BAIRRO', 'DISTANCIA']).default('BAIRRO'),
      taxaKmFixa: z.number().min(0).max(1000).nullable().optional(),
      taxaKmValor: z.number().min(0).max(1000).nullable().optional(),
      taxaKmRaioMax: z.number().positive('O raio precisa ser maior que zero.').max(200).nullable().optional(),
      entregaOrigemEndereco: z.string().trim().max(200).nullable().optional(),
    }).parse(req.body);
    const cfg = await prisma.clubeConfig.findUnique({ where: { empresaId } });
    if (!cfg) throw new ErroDeNegocio('Crie o clube antes de abrir a loja.', 409);
    if (d.lojaAtiva && !d.retiradaAtiva && !d.entregaAtiva) throw new ErroDeNegocio('Ligue a retirada, a entrega ou as duas.', 422);
    if (d.entregaAtiva) {
      if (!d.filialEntregaId) throw new ErroDeNegocio('Escolha a filial de onde saem as entregas.', 422);
      const f = await prisma.filial.findFirst({ where: { id: d.filialEntregaId, empresaId, status: 'ATIVO' }, select: { id: true } });
      if (!f) throw new ErroDeNegocio('Filial das entregas inválida.', 422);
      if (d.taxaEntregaModo === 'BAIRRO' && !d.bairros.length && d.taxaEntregaPadrao == null) throw new ErroDeNegocio('Informe os bairros atendidos ou uma taxa padrão.', 422);
    }
    const porDistancia = d.taxaEntregaModo === 'DISTANCIA';
    const origemTexto = d.entregaOrigemEndereco?.trim() || null;
    if (porDistancia && d.entregaAtiva) {
      if (d.taxaKmValor == null) throw new ErroDeNegocio('Informe o valor por km.', 422);
      if (d.taxaKmRaioMax == null) throw new ErroDeNegocio('Informe até quantos km a loja entrega.', 422);
      if (!origemTexto || origemTexto.length < 8) throw new ErroDeNegocio('Informe o endereço de onde saem as entregas (rua, número, bairro e cidade).', 422);
    }
    // Localiza o endereço de saída no mapa só quando ele muda (ou ainda não foi localizado).
    let origem: { lat: number | null; lng: number | null; texto: string | null } = { lat: cfg.entregaOrigemLat, lng: cfg.entregaOrigemLng, texto: cfg.entregaOrigemEndereco };
    if (origemTexto !== cfg.entregaOrigemEndereco || (porDistancia && origemTexto && cfg.entregaOrigemLat == null)) {
      if (origemTexto && porDistancia) {
        const p = await localizarOrigem(empresaId, origemTexto);
        origem = { lat: p.lat, lng: p.lng, texto: origemTexto };
      } else origem = { lat: null, lng: null, texto: origemTexto };
    }
    const norm = d.bairros.map((b) => ({ ...b, bairroNorm: normalizarBairro(b.bairro) }));
    if (new Set(norm.map((b) => b.bairroNorm)).size !== norm.length) throw new ErroDeNegocio('Há bairro repetido na lista.', 422);
    const antes = await configLoja(empresaId);
    await prisma.$transaction(async (tx) => {
      await tx.clubeConfig.update({
        where: { empresaId },
        data: {
          lojaAtiva: d.lojaAtiva, retiradaAtiva: d.retiradaAtiva, entregaAtiva: d.entregaAtiva, taxaEntregaPadrao: d.taxaEntregaPadrao, filialEntregaId: d.filialEntregaId, reservaHoras: d.reservaHoras,
          taxaEntregaModo: d.taxaEntregaModo, taxaKmFixa: d.taxaKmFixa ?? null, taxaKmValor: d.taxaKmValor ?? null, taxaKmRaioMax: d.taxaKmRaioMax ?? null,
          entregaOrigemEndereco: origem.texto, entregaOrigemLat: origem.lat, entregaOrigemLng: origem.lng,
        },
      });
      await tx.clubeTaxaEntrega.deleteMany({ where: { empresaId } });
      if (norm.length) await tx.clubeTaxaEntrega.createMany({ data: norm.map((b) => ({ empresaId, bairro: b.bairro, bairroNorm: b.bairroNorm, taxa: b.taxa })) });
    });
    const depois = await configLoja(empresaId);
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'ClubeConfig', entidadeId: cfg.id, origem: 'MANUAL', ip: req.ip,
      contexto: 'NEXUS CLUB: loja do clube alterada', valorAnterior: { ...antes, filiais: undefined } as any, valorNovo: { ...depois, filiais: undefined } as any,
    });
    return depois;
  });

  // Simulação na tela de configuração: mesma conta do app, com a configuração SALVA.
  const limiteSimulacao = createRateLimiter(60, 60 * 60 * 1000, { nome: 'clube:simular-taxa' });
  app.post('/clientes/clube/loja/simular-taxa', { preHandler: [...administrar, limiteSimulacao] }, async (req) => {
    const empresaId = req.user.empresaId;
    const { endereco } = z.object({ endereco: enderecoSchema }).parse(req.body);
    const { cfg, filiais, bairros } = await lojaDoClube(empresaId);
    if (!cfg?.entregaAtiva) throw new ErroDeNegocio('Ligue a entrega e salve antes de simular.', 422);
    const filial = filiais.find((f) => f.id === cfg.filialEntregaId);
    if (!filial) throw new ErroDeNegocio('Escolha e salve a filial que faz as entregas.', 422);
    const t = await calcularTaxaEntrega(empresaId, configTaxaDe(cfg, bairros), endereco, filial);
    return { taxa: t.taxa, distanciaKm: t.distanciaKm, modo: t.modo, aviso: t.aviso ?? null };
  });

  app.get('/clientes/clube/pedidos', { preHandler: verPedidos }, async (req) => {
    const empresaId = req.user.empresaId;
    const q = z.object({ situacao: z.enum(['abertos', 'todos']).default('abertos') }).parse(req.query);
    const limite = await filialDoUsuario(req.user.id, empresaId, GESTAO_PDV_VENDAS);
    await prisma.$transaction((tx) => atualizarPedidosPendentes(tx, empresaId));
    const lista = await prisma.pedidoClube.findMany({
      where: { empresaId, ...(limite ? { filialId: limite } : {}), ...(q.situacao === 'abertos' ? { status: { in: [...STATUS_ABERTOS] } } : {}) },
      include: { itens: true }, orderBy: { createdAt: q.situacao === 'abertos' ? 'asc' : 'desc' }, take: 100,
    });
    const [clientes, filiais] = await Promise.all([
      prisma.cliente.findMany({ where: { empresaId, id: { in: lista.map((p) => p.clienteId) } }, select: { id: true, nome: true } }),
      prisma.filial.findMany({ where: { empresaId, id: { in: lista.map((p) => p.filialId) } }, select: { id: true, nome: true } }),
    ]);
    const nomeCliente = new Map(clientes.map((c) => [c.id, c.nome]));
    const nomeFilial = new Map(filiais.map((f) => [f.id, f.nome]));
    return {
      pedidos: lista.map((p) => ({
        ...pedidoParaCliente(p, nomeFilial.get(p.filialId)), filialId: p.filialId,
        cliente: nomeCliente.get(p.clienteId) ?? 'Cliente', clienteId: p.clienteId, telefone: p.telefone,
        podeVender: (STATUS_PARA_VENDA as readonly string[]).includes(p.status) && (p.pagamento !== 'PIX' || !!p.pagoEm),
      })),
    };
  });

  app.post('/clientes/clube/pedidos/:id/status', { preHandler: moverPedidos }, async (req) => {
    const empresaId = req.user.empresaId;
    const { id } = req.params as { id: string };
    const d = z.object({ para: z.enum(['SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA', 'CANCELADO']), motivo: z.string().trim().max(300).optional() }).parse(req.body);
    const limite = await filialDoUsuario(req.user.id, empresaId, GESTAO_PDV_VENDAS);
    const r = await avancarPedido({ empresaId, pedidoId: id, para: d.para, motivo: d.motivo, limiteFilial: limite });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'PedidoClube', entidadeId: id, origem: 'MANUAL', ip: req.ip,
      contexto: `NEXUS CLUB: pedido ${r.numero}: ${rotuloStatus(r.de)} → ${rotuloStatus(r.para)}${d.motivo ? ` (${d.motivo})` : ''}${r.pixPagoADevolver ? '. PIX já pago: devolver pelo provedor.' : ''}`,
    });
    return r;
  });

  app.post('/clientes/clube/pedidos/:id/concluir', { preHandler: moverPedidos }, async (req, reply) => {
    const empresaId = req.user.empresaId;
    const { id } = req.params as { id: string };
    // Próxima fase · item 4 — pedido "pagar na loja/entrega" pode ser recebido em dinheiro ou no cartão
    // (maquininha): o cartão chega com o código da cobrança já APROVADA, conferido pela rota de vendas.
    const d = z.object({
      caixaId: z.string().max(40),
      valorRecebido: z.number().positive().max(100000).optional(),
      forma: z.enum(['DINHEIRO', 'CARTAO_CREDITO', 'CARTAO_DEBITO']).optional(),
      referenciaCartao: z.string().trim().min(1).max(80).optional(),
    }).parse(req.body);
    const limite = await filialDoUsuario(req.user.id, empresaId, GESTAO_PDV_VENDAS);
    await prisma.$transaction((tx) => atualizarPedidosPendentes(tx, empresaId));
    const p = await prisma.pedidoClube.findFirst({ where: { id, empresaId }, include: { itens: true } });
    if (!p || (limite && p.filialId !== limite)) throw NaoEncontrado('Pedido não encontrado.');
    if (!(STATUS_PARA_VENDA as readonly string[]).includes(p.status)) throw new ErroDeNegocio(`O pedido está ${rotuloStatus(p.status).toLowerCase()}.`, 409);
    if (p.pagamento === 'PIX' && !p.pagoEm) throw new ErroDeNegocio('O PIX deste pedido ainda não foi pago.', 409);
    const total = Number(p.total);
    if (p.pagamento === 'DINHEIRO' && !(d.forma && d.forma !== 'DINHEIRO') && d.valorRecebido != null && d.valorRecebido < total) throw new ErroDeNegocio('Valor recebido menor que o total do pedido.', 422);
    const porProduto = new Map<string, number>();
    for (const i of p.itens) porProduto.set(i.produtoId, Math.round(((porProduto.get(i.produtoId) ?? 0) + Number(i.quantidade)) * 1000) / 1000);
    const itens = [...porProduto].map(([produtoId, quantidade]) => ({ produtoId, quantidade, desconto: 0 }));
    if (Number(p.taxaEntrega) > 0) itens.push({ produtoId: await produtoTaxaEntrega(empresaId), quantidade: 1, desconto: 0 });
    const cartao = d.forma === 'CARTAO_CREDITO' || d.forma === 'CARTAO_DEBITO';
    if (cartao && p.pagamento === 'PIX') throw new ErroDeNegocio('Este pedido já foi pago por PIX no app.', 422);
    if (cartao && !d.referenciaCartao) throw new ErroDeNegocio('Passe o cartão na maquininha antes de registrar a venda.', 422);
    const forma = p.pagamento === 'PIX' ? 'PIX' : cartao ? d.forma! : 'DINHEIRO';
    // Mesma rota do caixa (estoque, caixa, PIX conferido, NFC-e, auditoria). A chave é nova a cada tentativa:
    // o pedido só conclui uma vez porque a venda "toma" o pedido dentro da própria transação.
    const r = await app.inject({
      method: 'POST', url: '/vendas',
      headers: { authorization: String(req.headers.authorization ?? ''), 'x-idempotency-key': `clube-${id}-${randomUUID()}`, 'content-type': 'application/json' },
      payload: {
        filialId: p.filialId, clienteId: p.clienteId, formaPagamento: forma, caixaId: d.caixaId, origem: 'PDV', pedidoClubeId: p.id, itens,
        pagamentos: [{ forma, valor: total, ...(forma === 'PIX' ? { referencia: p.pixTxid } : cartao ? { referencia: d.referenciaCartao } : d.valorRecebido != null ? { valorRecebido: d.valorRecebido } : {}) }],
      },
    });
    return reply.status(r.statusCode).send(r.json());
  });
}
