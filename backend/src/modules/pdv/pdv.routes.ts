
import { clientePelaCarteirinha } from '../clube/carteirinha-qr.js';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { resumoDoCaixa, centavos, reais } from '../../modules/pdv/pdv.service.js';

/** Diferença tolerada no fechamento sem gerar divergência: R$ 5,00. */
export const LIMITE_DIVERGENCIA_CENTAVOS = 500;
/** Tamanho mínimo da justificativa quando a diferença passa do limite. */
export const JUSTIFICATIVA_MINIMA = 10;
import { autorizacaoSupervisorRoutes, lerAutorizacaoSupervisor, supervisorAindaPode, consumirAutorizacao, ehSupervisorDeCaixa } from './autorizacao-supervisor.js';

import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { parametroBooleano } from '../parametros/parametros.service.js';
import { NaoEncontrado, ErroDeNegocio } from '../../lib/erros.js';
import { adquirirIdempotencia, concluirIdempotencia } from '../../lib/idempotencia.js';
import { filialDoUsuario, exigirFilialPermitida, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { carregarPromocoesClube, dividirLinhaPeloClube } from '../clube/preco-clube-pdv.js';
import { DestinoBloqueado, exigirUrlHttpsPublica } from '../../lib/destino-seguro.js';
import { VALIDADE_LINK_PDV_S, inicioJanelaFotos, linksDasFotos } from '../produtos/produto-foto.js';

/** Soma os totais do turno de caixa: vendas por forma de pagamento,
 * sangrias, suprimentos e dinheiro esperado em gaveta.
 *
 * SANGRIA MANUAL x ESTORNO AUTOMÁTICO
 * -----------------------------------
 * O cancelamento de uma venda em dinheiro cria uma `MovimentacaoCaixa` do tipo
 * `ESTORNO` (vendas.routes.ts; até o P14 era `SANGRIA` automática) e reduz `Caixa.saldo` na mesma transação. Isso é
 * correto para o dinheiro — mas a linha "Sangrias" da tela somava as duas
 * coisas, então o operador via "Sangrias: R$ 500" sem nunca ter tirado nada.
 * No fechamento contestado é esse número que cai nele.
 *
 * A conta NÃO pode mudar: o estorno tem que sair do dinheiro esperado, senão o
 * fechamento com certeza diverge. Por isso ele continua sendo subtraído — só
 * que numa linha própria (`estornos`), identificada pela `origem` que o
 * próprio estorno grava (`AUTOMATICO` vs `MANUAL`).
 */


export async function pdvRoutes(app: FastifyInstance) {
  // I1 — autorização do supervisor no balcão (desconto acima da alçada / cancelamento).
  await app.register(autorizacaoSupervisorRoutes);
  // Catálogo mínimo de uma filial para pesquisa local e operação controlada
  // quando a conexão cair. Não retorna custo, margem, fornecedor ou dados pessoais.
  app.get('/pdv/catalogo', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req:any) => {
    const query = z.object({
      filialId: z.string().min(1),
      desde: z.string().datetime().optional(),
      take: z.coerce.number().int().min(1).max(500).default(200),
      skip: z.coerce.number().int().min(0).default(0),
    }).parse(req.query);
    // P3 — usuário limitado à filial só lê o catálogo (preços e estoque) da própria filial.
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), query.filialId);
    const filial = await prisma.filial.findFirst({
      where: { id: query.filialId, empresaId: req.user.empresaId, status: 'ATIVO' },
      select: { id: true },
    });
    if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');

    const desde = query.desde ? new Date(query.desde) : null;
    // Produto com foto enviada volta na sincronização incremental quando a janela de
    // renovação virou (links assinados expiram; o catálogo fica guardado no aparelho).
    const renovarFotos = desde !== null && desde < inicioJanelaFotos();
    const filtroAtualizacao = desde
      ? Prisma.sql`AND (GREATEST(p."updatedAt", COALESCE(e."updatedAt", p."updatedAt"), COALESCE(k."atualizado", p."updatedAt")) >= ${desde}
          OR (${renovarFotos} AND p."imagemChave" IS NOT NULL))`
      : Prisma.empty;
    const [produtos, total] = await Promise.all([
      prisma.$queryRaw<Array<{
        id: string; empresaId: string; filialId: string; nome: string; sku: string | null;
        codigoBarras: string | null; precoVenda: Prisma.Decimal; precoPromocional: Prisma.Decimal | null;
        promocaoInicio: Date | null; promocaoFim: Date | null; categoriaId: string | null;
        unidade: string; imagem: string | null; imagemChave: string | null; status: string; estoqueFilial: number; atualizadoEm: Date;
        disponivelPdv: boolean; posicaoPdv: number | null; vendaFracionada: boolean; controlaEstoque: boolean;
        precoFilial: Prisma.Decimal | null; ativoFilial: boolean | null; disponivelFilial: boolean | null;
        codigosBarras: string[] | null;
        codigosEmbalagem: Array<{ codigo: string; quantidade: number }> | null;
      }>>(Prisma.sql`
        SELECT p."id", p."empresaId", ${filial.id}::text AS "filialId", p."nome", p."sku",
          p."codigoBarras", p."precoVenda", p."precoPromocional", p."promocaoInicio", p."promocaoFim",
          p."categoriaId", p."unidade", p."imagem", p."imagemChave", p."status",
          -- KIT não tem estoque próprio: o disponível é quantos kits os componentes permitem montar
          -- nesta filial (componente sem controle de estoque ou com negativo liberado não limita).
          CASE WHEN tp."codigo" = 'KIT'
            THEN CASE WHEN COALESCE(k."componentes", 0) = 0 THEN 0 ELSE COALESCE(k."disponivel", 999999) END
            ELSE COALESCE(e."quantidade", 0)::float8 END AS "estoqueFilial",
          GREATEST(p."updatedAt", COALESCE(e."updatedAt", p."updatedAt"), COALESCE(pf."updatedAt", p."updatedAt"), COALESCE(k."atualizado", p."updatedAt")) AS "atualizadoEm",
          p."disponivelPdv", p."posicaoPdv", p."vendaFracionada", p."controlaEstoque",
          pf."precoVenda" AS "precoFilial", pf."ativo" AS "ativoFilial", pf."disponivelVenda" AS "disponivelFilial",
          (SELECT array_agg(c."codigo" ORDER BY c."principal" DESC, c."codigo") FROM "ProdutoCodigoBarras" c
            WHERE c."produtoId" = p."id" AND c."empresaId" = p."empresaId") AS "codigosBarras",
          -- Códigos de caixa/fardo: bipar lança a quantidade da embalagem (ex.: GTIN-14 da caixa = 10 un).
          (SELECT json_agg(json_build_object('codigo', c."codigo", 'quantidade', c."quantidade"::float8) ORDER BY c."codigo") FROM "ProdutoCodigoBarras" c
            WHERE c."produtoId" = p."id" AND c."empresaId" = p."empresaId" AND c."quantidade" > 1) AS "codigosEmbalagem"
        FROM "Produto" p
        LEFT JOIN "Estoque" e ON e."produtoId" = p."id" AND e."filialId" = ${filial.id}
        LEFT JOIN "ProdutoFilial" pf ON pf."produtoId" = p."id" AND pf."filialId" = ${filial.id}
        LEFT JOIN "TipoProduto" tp ON tp."id" = p."tipoProdutoId"
        LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS "componentes",
            MIN(CASE WHEN cp."controlaEstoque" AND NOT cp."permiteEstoqueNegativo"
              THEN FLOOR(GREATEST(COALESCE(ce."quantidade", 0), 0) / ck."quantidadePorKit") END)::int AS "disponivel",
            MAX(GREATEST(ck."updatedAt", cp."updatedAt", COALESCE(ce."updatedAt", ck."updatedAt"))) AS "atualizado"
          FROM "ComposicaoKit" ck
          JOIN "Produto" cp ON cp."id" = ck."ingredienteProdutoId"
          LEFT JOIN "Estoque" ce ON ce."produtoId" = ck."ingredienteProdutoId" AND ce."filialId" = ${filial.id}
          WHERE ck."kitProdutoId" = p."id" AND ck."empresaId" = p."empresaId" AND tp."codigo" = 'KIT'
        ) k ON true
        WHERE p."empresaId" = ${req.user.empresaId}
        ${filtroAtualizacao}
        ORDER BY "atualizadoEm" ASC, p."id" ASC
        LIMIT ${query.take} OFFSET ${query.skip}
      `),
      prisma.produto.count({ where: { empresaId: req.user.empresaId } }),
    ]);
    const fotos = await linksDasFotos(req.user.empresaId, produtos.map((p) => p.imagemChave), VALIDADE_LINK_PDV_S);
    return {
      produtos: produtos.map((produto) => ({
        ...produto,
        // Foto enviada (link temporário, 400 px) tem prioridade; sem ela, o link antigo cadastrado.
        imagem: (produto.imagemChave && fotos.get(produto.imagemChave)?.lista) || produto.imagem,
        imagemChave: undefined,
        // Preço desta filial (aba Filial do cadastro) sobrepõe o preço do produto — o mesmo que POST /vendas aplica.
        precoVenda: Number(produto.precoFilial ?? produto.precoVenda),
        precoFilial: undefined,
        precoPromocional: produto.precoPromocional == null ? null : Number(produto.precoPromocional),
        codigosBarras: produto.codigosBarras ?? [],
        codigosEmbalagem: produto.codigosEmbalagem ?? [],
        // Vendável no PDV desta filial: ativo, disponível no PDV e não bloqueado na filial.
        ativo: produto.status === 'ATIVO' && produto.disponivelPdv && produto.ativoFilial !== false && produto.disponivelFilial !== false,
        atualizadoEm: produto.atualizadoEm.toISOString(),
      })),
      total,
      capturadoEm: new Date().toISOString(),
      take: query.take,
      skip: query.skip,
    };
  });

  // Fase 4 · 5c — o caixa lê o QR da carteirinha do NEXUS CLUB e o cliente entra na venda.
  app.post('/pdv/carteirinha', { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'vendas', acao: 'criar' }])] }, async (req: any) => {
    const { codigo } = z.object({ codigo: z.string().trim().min(1).max(64) }).parse(req.body ?? {});
    const r = await clientePelaCarteirinha(req.user.empresaId as string, codigo);
    return { clienteId: r.clienteId, nome: r.nome };
  });

  // Plano 5a — preços do NEXUS CLUB para o caixa mostrar o valor certo antes de finalizar.
  // O cálculo é o MESMO do POST /vendas (preco-clube-pdv.ts); a venda recalcula no servidor.
  app.post('/pdv/precos-clube', { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'vendas', acao: 'criar' }])] }, async (req: any) => {
    const data = z.object({
      filialId: z.string().min(1),
      clienteId: z.string().min(1).optional().nullable(),
      produtoIds: z.array(z.string().min(1)).max(300),
    }).parse(req.body ?? {});
    const empresaId = req.user.empresaId as string;
    exigirFilialPermitida(await filialDoUsuario(req.user.id, empresaId, GESTAO_PDV_VENDAS), data.filialId);
    const filial = await prisma.filial.findFirst({ where: { id: data.filialId, empresaId }, select: { id: true } });
    if (!filial) throw NaoEncontrado('Filial não encontrada.');
    if (data.clienteId) {
      const cliente = await prisma.cliente.findFirst({ where: { id: data.clienteId, empresaId }, select: { id: true } });
      if (!cliente) throw NaoEncontrado('Cliente inválido para esta empresa.');
    }
    const ids = [...new Set(data.produtoIds)];
    if (!ids.length) return { membro: false, precos: [] };
    const agora = new Date();
    return prisma.$transaction(async (tx) => {
      const clube = await carregarPromocoesClube(tx, { empresaId, filialId: data.filialId, clienteId: data.clienteId, produtoIds: ids, agora });
      // Fase 4 · 5b — desconto geral do membro: a tela calcula com estas regras; a venda recalcula no servidor.
      let beneficio: null | { percentual: number; limite: number | null; produtos: Array<{ produtoId: string; emPromocao: boolean; somaComPromocao: boolean }> } = null;
      if (clube.beneficio) {
        const lista = await tx.produto.findMany({ where: { id: { in: ids }, empresaId }, select: { id: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, clubeSomaPromocao: true } });
        beneficio = {
          ...clube.beneficio,
          produtos: lista.map((pr) => ({
            produtoId: pr.id,
            emPromocao: pr.precoPromocional != null && (!pr.promocaoInicio || pr.promocaoInicio <= agora) && (!pr.promocaoFim || pr.promocaoFim >= agora),
            somaComPromocao: pr.clubeSomaPromocao,
          })),
        };
      }
      if (!clube.promocoes.length) return { membro: clube.membro, precos: [], beneficio };
      const comPromo = [...new Set(clube.promocoes.map((x) => x.produtoId))];
      const [produtos, configs] = await Promise.all([
        tx.produto.findMany({ where: { id: { in: comPromo }, empresaId }, select: { id: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true } }),
        tx.produtoFilial.findMany({ where: { produtoId: { in: comPromo }, filialId: data.filialId }, select: { produtoId: true, precoVenda: true } }),
      ]);
      const cfg = new Map(configs.map((c) => [c.produtoId, c]));
      const precos = produtos.flatMap((pr) => {
        const base = Math.round(Number(cfg.get(pr.id)?.precoVenda ?? pr.precoVenda) * 100) / 100;
        const naJanela = pr.precoPromocional != null && (!pr.promocaoInicio || pr.promocaoInicio <= agora) && (!pr.promocaoFim || pr.promocaoFim >= agora);
        const normal = Math.round(Number(naJanela ? pr.precoPromocional : base) * 100) / 100;
        const [parte] = dividirLinhaPeloClube({ produtoId: pr.id, quantidade: 1, precoBase: base, precoSemClube: normal }, clube.promocoes, { filialId: data.filialId, membro: clube.membro, agora }, new Map());
        if (!parte?.promocaoId) return [];
        const promo = clube.promocoes.find((x) => x.id === parte.promocaoId)!;
        return [{ produtoId: pr.id, precoNormal: normal, precoClube: parte.preco, limitePorCliente: promo.limitePorCliente, promocaoId: promo.id, soMembros: promo.tipo === 'MEMBROS' }];
      });
      return { membro: clube.membro, precos, beneficio };
    });
  });

  app.get('/pdv/integracoes', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req:any) => {
    return prisma.integracaoPDV.findMany({ where: { empresaId: req.user.empresaId } });
  });

  // Cadastrar equipamento do PDV é configuração da empresa (Gestor), não do operador.
  app.post('/pdv/integracoes', { preHandler: [(app as any).authenticate, await permissaoMiddleware('empresa', 'editar')] }, async (req:any) => {
    // Antes o corpo vinha como `req.body as any`, sem schema: um `nome`
    // ausente quebrava dentro do Prisma (500 com mensagem interna) e o tipo
    // inválido caía num `throw new Error` cru, que o setErrorHandler não
    // reconhece como erro de cliente e devolve 500 em vez de 422. O usuário
    // mandava "API_OFICIALA" e recebia "erro interno do servidor".
    //
    // `url` é validada como URL real: é o endpoint que o PDV chamaria, e um
    // texto solto ali só apareceria como falha muito depois, na hora da
    // sincronização.
    const body = z.object({
      nome: z.string().trim().min(2, 'Dê um nome à integração.').max(120),
      url: z.string().trim().url('Informe uma URL válida.').max(500),
      // Seção 14: só API oficial, SDK oficial, webhook oficial, banco autorizado.
      // O tipo é o que garante a regra: qualquer valor fora daqui é recusado
      // na borda, com a lista de aceitos na mensagem (Zod 4 usa `error:`).
      tipo: z.enum(['API_OFICIAL', 'SDK_OFICIAL', 'WEBHOOK_OFICIAL', 'BANCO_AUTORIZADO'], {
        error: 'Tipo deve ser um de: API_OFICIAL, SDK_OFICIAL, WEBHOOK_OFICIAL, BANCO_AUTORIZADO - NUNCA inventar endpoint',
      }),
    }).parse(req.body ?? {});
    // P12: mesma regra do WooCommerce — só https:// com host público. Hoje nada
    // conecta nessa URL, mas ela não pode apontar para a rede interna do servidor
    // quando a sincronização existir.
    let urlEquipamento: string;
    try { urlEquipamento = (await exigirUrlHttpsPublica(body.url)).href; }
    catch (e) { if (e instanceof DestinoBloqueado) throw new ErroDeNegocio(`Endereço recusado: ${e.message}`, 422); throw e; }
    const integracao = await prisma.integracaoPDV.create({
      data: { empresaId: req.user.empresaId, nome: body.nome, tipo: body.tipo, url: urlEquipamento, status: 'NAO_CONFIGURADO', origem: 'INTEGRACAO' }
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'IntegracaoPDV', entidadeId: integracao.id, valorNovo: integracao, origem: 'INTEGRACAO', ip: req.ip });
    return integracao;
  });

  app.post('/pdv/sincronizar/:id', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'editar')] }, async (req:any, reply:any) => {
    const { id } = req.params;
    const integracao = await prisma.integracaoPDV.findFirst({ where: { id, empresaId: req.user.empresaId } });
    if (!integracao) return reply.status(404).send({ error: 'Integração não encontrada.' });
    return reply.status(409).send({
      error: 'Sincronização não executada.',
      motivo: 'Nenhum fornecedor de PDV foi configurado com credenciais e método oficial neste projeto. O NEXUS OS não simula uma sincronização.',
      status: integracao.status
    });
  });

  // ===================== Seção 14 PDV — Caixa (turno de balcão) =====================

  /** Fechamento cego ligado e quem pede não é supervisor: não pode ver quanto a gaveta deveria ter. */
  const caixaCego = async (req: any, filialId: string): Promise<boolean> =>
    (await parametroBooleano(req.user.empresaId, 'pdv.fechamentoCego', filialId)) && !(await ehSupervisorDeCaixa(req.user.id));

  app.get('/pdv/caixa/atual', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req:any) => {
    const caixa = await prisma.caixa.findFirst({
      where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' },
      include: { filial: { select: { nome: true } }, usuario: { select: { nome: true } } },
      orderBy: { abertoEm: 'desc' },
    });
    // Fechamento cego: o saldo gravado é o próprio valor esperado na gaveta.
    if (caixa && await caixaCego(req, caixa.filialId)) return { ...caixa, saldo: null };
    return caixa;
  });

  app.post('/pdv/caixa/abrir', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'criar')] }, async (req:any) => {
    const data = z.object({
      filialId: z.string(),
      fundoTroco: z.number().min(0).default(0),
    }).parse(req.body);
    // P3 — usuário limitado à filial só abre caixa na própria filial.
    exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), data.filialId);
    const caixa = await prisma.$transaction(async (tx) => {
      const lockKey = `pdv-caixa:${req.user.empresaId}:${req.user.id}`;
      await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0)) IS NULL AS "locked"
      `;
      const aberto = await tx.caixa.findFirst({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' } });
      if (aberto) throw new ErroDeNegocio('Você já tem um caixa aberto. Feche-o antes de abrir outro.', 409);
      const filial = await tx.filial.findFirst({ where: { id: data.filialId, empresaId: req.user.empresaId } });
      if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
      // 04/12 — depósito não é cobrado como loja, então não vende: não abre caixa.
      if (filial.deposito) throw new ErroDeNegocio('Esta filial está marcada como depósito e não abre caixa. Para vender aqui, desmarque "depósito" em Configurações › Empresa e filiais.', 409);
      // P15 — Número do caixa: sequência por filial (1, 2, 3…), um por turno.
      // Antes nenhum código preenchia `numero`. A trava por filial impede que
      // duas aberturas simultâneas peguem o mesmo número; o UNIQUE
      // (filialId, numero) do banco continua como garantia final.
      const lockFilial = `pdv-caixa-numero:${data.filialId}`;
      await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_advisory_xact_lock(hashtextextended(${lockFilial}, 0)) IS NULL AS "locked"
      `;
      const ultimo = await tx.caixa.aggregate({ where: { filialId: data.filialId }, _max: { numero: true } });
      const numero = (ultimo._max.numero ?? 0) + 1;
      return tx.caixa.create({
        data: {
          empresaId: req.user.empresaId,
          filialId: data.filialId,
          numero,
          usuarioId: req.user.id,
          fundoTroco: data.fundoTroco,
          saldo: data.fundoTroco,
          movimentacoes: data.fundoTroco > 0 ? { create: { tipo: 'ABERTURA', valor: data.fundoTroco, usuarioId: req.user.id, motivo: 'Fundo de troco na abertura', origem: 'MANUAL' } } : undefined,
        },
        include: { movimentacoes: true },
      });
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Caixa', entidadeId: caixa.id, valorNovo: caixa, origem: 'MANUAL', ip: req.ip });
    return caixa;
  });

  app.get('/pdv/caixa/resumo', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req:any, reply:any) => {
    const caixa = await prisma.caixa.findFirst({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' } });
    if (!caixa) return reply.status(404).send({ error: 'Nenhum caixa aberto.' });
    const [vendas, movimentacoes] = await Promise.all([
      prisma.venda.findMany({ where: { empresaId: req.user.empresaId, caixaId: caixa.id }, select: { formaPagamento: true, total: true, status: true, pagamentos: { select: { forma: true, valor: true } } } }),
      prisma.movimentacaoCaixa.findMany({ where: { caixaId: caixa.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    const resumo = resumoDoCaixa(caixa, vendas, movimentacoes);
    // Fase 3 · caixa rápido: fechamento cego (Configurações › PDV). O operador conta a gaveta sem
    // ver o esperado; o supervisor continua vendo. Desligado = resposta igual à de antes.
    if (await caixaCego(req, caixa.filialId)) {
      const { DINHEIRO: _dinheiro, ...porForma } = resumo.porForma;
      return { ...resumo, porForma, dinheiroEsperado: null, saldoRegistrado: null, dinheiroVendas: null, fechamentoCego: true };
    }
    return resumo;
  });

  /**
   * Vendas do turno — liberada para `pdv:visualizar` OU `vendas:visualizar`.
   *
   * Esta é a rota que causava o TRAVAMENTO do PDV. Ela vivia em `pdv.routes.ts`
   * (é dado de caixa) mas exigia `vendas:visualizar`, e o frontend a chama
   * dentro do mesmo `Promise.all` do resumo, com um `catch` único. Um 403 aqui
   * fazia o catch rodar `setCaixa(null)`: a tela passava a dizer "CAIXA FECHADO"
   * mesmo com o caixa aberto, o botão de venda era bloqueado por
   * `if (!caixa)`, e ao tentar abrir de novo o servidor devolvia 409
   * ("Você já tem um caixa aberto"). O operador ficava preso sem nenhuma
   * mensagem — porque o perfil certo (o caixa) é justamente o que tem
   * `pdv:*` e NÃO `vendas:*`.
   */
  app.get('/pdv/caixa/vendas', { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'vendas', acao: 'visualizar' }])] }, async (req:any) => {
    const caixa = await prisma.caixa.findFirst({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' } });
    if (!caixa) return { vendas: [] };
    const vendas = await prisma.venda.findMany({
      where: { empresaId: req.user.empresaId, caixaId: caixa.id },
      // `pagamentos` permite à janela de cancelamento mostrar quanto em
      // dinheiro sai da gaveta (pagamento misto).
      include: { itens: true, cliente: { select: { nome: true } }, pagamentos: { select: { forma: true, valor: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    // VendaItem não tem relação com Produto no schema (só produtoId):
    // resolvo os nomes numa consulta separada para histórico/cupom.
    const produtoIds = [...new Set(vendas.flatMap((v) => v.itens.map((i) => i.produtoId)))];
    const produtos = produtoIds.length ? await prisma.produto.findMany({ where: { id: { in: produtoIds }, empresaId: req.user.empresaId }, select: { id: true, nome: true } }) : [];
    const nomes = new Map(produtos.map((p) => [p.id, p.nome]));
    return { vendas: vendas.map((v) => ({ ...v, itens: v.itens.map((i) => ({ ...i, produtoNome: nomes.get(i.produtoId) ?? 'Produto removido' })) })) };
  });

  app.post('/pdv/caixa/movimentacoes', { preHandler: [(app as any).authenticate, await permissaoMiddleware('pdv', 'editar')] }, async (req:any, reply:any) => {
    const data = z.object({
      tipo: z.enum(['SANGRIA', 'SUPRIMENTO']),
      valor: z.number().positive(),
      motivo: z.string().trim().max(200).optional(),
    }).parse(req.body);
    // SANGRIA: motivo obrigatório e autorização do supervisor (dispensada só
    // quando o próprio operador é supervisor de caixa). Suprimento segue livre.
    let autorizacaoSangria: ReturnType<typeof lerAutorizacaoSupervisor> = null;
    if (data.tipo === 'SANGRIA') {
      if (!data.motivo || data.motivo.length < 3) throw new ErroDeNegocio('Informe o motivo da sangria.', 422);
      autorizacaoSangria = lerAutorizacaoSupervisor(app, req, 'SANGRIA');
      if (autorizacaoSangria) await supervisorAindaPode(prisma, autorizacaoSangria);
      else if (!(await ehSupervisorDeCaixa(req.user.id))) throw new ErroDeNegocio('Sangria exige autorização do supervisor.', 403);
    }

    // IDEMPOTÊNCIA (Módulo 10) — mesma proteção das vendas. Sem isto, um clique
    // duplo, um retry após timeout ou uma reconexão repetiam a sangria/suprimento
    // e mexiam no saldo/gaveta DUAS vezes. A chave é opcional (retrocompatível):
    // sem ela o comportamento é o de antes; com ela, a repetição devolve o
    // resultado original sem criar segunda movimentação. Reusa IdempotencyKey
    // (já existe, único por [empresaId, key]) — nenhuma migração necessária.
    const idemKey = (req.headers['x-idempotency-key'] as string | undefined) ?? undefined;
    let idemId: string | null = null;
    if (idemKey) {
      const aquisicao = await adquirirIdempotencia({
        key: idemKey,
        empresaId: req.user.empresaId,
        caixaId: null,
        operadorId: req.user.id,
      });
      if (aquisicao.duplicada) {
        const statusOriginal = aquisicao.responseStatus ?? (aquisicao.status === 'CONFIRMADA' ? 200 : 409);
        return reply.status(statusOriginal).send(aquisicao.responseBody ?? { duplicada: true, status: aquisicao.status });
      }
      idemId = aquisicao.id;
    }

    const caixa = await prisma.caixa.findFirst({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' } });
    if (!caixa) {
      if (idemId) await concluirIdempotencia(idemId, { status: 'REJEITADA', responseStatus: 422, responseBody: { error: 'Nenhum caixa aberto para movimentar.' } });
      throw new ErroDeNegocio('Nenhum caixa aberto para movimentar.', 422);
    }
    const cego = await caixaCego(req, caixa.filialId);
    if (data.tipo === 'SANGRIA' && data.valor > Number(caixa.saldo)) {
      const corpo = { error: `Sangria de R$ ${data.valor.toFixed(2)} supera o dinheiro em gaveta${cego ? '.' : ` (R$ ${Number(caixa.saldo).toFixed(2)}).`}` };
      if (idemId) await concluirIdempotencia(idemId, { status: 'REJEITADA', responseStatus: 422, responseBody: corpo });
      throw new ErroDeNegocio(corpo.error, 422);
    }
    const movimentacao = await prisma.$transaction(async (tx) => {
      const atualizado = await tx.caixa.updateMany({
        where: {
          id: caixa.id,
          empresaId: req.user.empresaId,
          usuarioId: req.user.id,
          status: 'ABERTO',
          ...(data.tipo === 'SANGRIA' ? { saldo: { gte: data.valor } } : {}),
        },
        data: { saldo: data.tipo === 'SANGRIA' ? { decrement: data.valor } : { increment: data.valor } },
      });
      if (atualizado.count !== 1) {
        const corpo = { error: data.tipo === 'SANGRIA'
            ? 'O saldo da gaveta mudou e não comporta esta sangria. Atualize o caixa e tente novamente.'
            : 'O caixa foi fechado ou alterado. Atualize o turno e tente novamente.' };
        // Conclui a chave DENTRO da transação: se o update do caixa falhou, a
        // chave vira REJEITADA atomicamente — um retry com a mesma chave recebe
        // o 409 original em vez de tentar decrementar de novo.
        if (idemId) await tx.idempotencyKey.update({ where: { id: idemId }, data: { status: 'REJEITADA', responseStatus: 409, responseBody: corpo } });
        throw new ErroDeNegocio(corpo.error, 409);
      }
      if (autorizacaoSangria) await consumirAutorizacao(tx, autorizacaoSangria);
      const criada = await tx.movimentacaoCaixa.create({
        data: { caixaId: caixa.id, tipo: data.tipo, valor: data.valor, motivo: data.motivo, usuarioId: req.user.id, origem: 'MANUAL', autorizadoPorId: autorizacaoSangria?.supervisorId ?? null },
      });
      const saldoDepois = Number((await tx.caixa.findUniqueOrThrow({ where: { id: caixa.id }, select: { saldo: true } })).saldo);
      const operador = await tx.usuario.findUnique({ where: { id: req.user.id }, select: { nome: true } });
      // Dados do comprovante impresso (gaveta antes/depois, quem fez e quem autorizou).
      const mov = {
        ...criada,
        saldoAntes: cego ? null : data.tipo === 'SANGRIA' ? saldoDepois + data.valor : saldoDepois - data.valor,
        saldoDepois: cego ? null : saldoDepois,
        operadorNome: operador?.nome ?? null,
        autorizadoPorNome: autorizacaoSangria?.supervisorNome ?? null,
        caixaNumero: caixa.numero ?? null,
      };
      // Conclui a chave NA MESMA transação da movimentação: antes, se a
      // auditoria falhasse depois do commit, a chave ficava "processando" e
      // o retry recebia 409 até o prazo expirar.
      if (idemId) {
        await tx.idempotencyKey.update({
          where: { id: idemId },
          data: { status: 'CONFIRMADA', responseStatus: 200, responseBody: JSON.parse(JSON.stringify(mov)) },
        });
      }
      return mov;
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'MovimentacaoCaixa', entidadeId: movimentacao.id, valorNovo: movimentacao, origem: 'MANUAL', ip: req.ip });
    return movimentacao;
  });

  app.post('/pdv/caixa/fechar', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'editar')] }, async (req:any) => {
    // Contagem OBRIGATÓRIA: antes dava para fechar sem contar, e a quebra de
    // caixa passava em branco. Diferença acima do limite exige justificativa
    // e vira um registro em DivergenciaCaixa (ABERTA) para o gerente revisar.
    if (typeof req.body?.valorContado !== 'number') {
      throw new ErroDeNegocio('Informe o valor contado na gaveta para fechar o caixa.', 422);
    }
    const data = z.object({
      valorContado: z.number().min(0),
      observacao: z.string().trim().max(300).optional(),
    }).parse(req.body ?? {});
    const supervisor = await ehSupervisorDeCaixa(req.user.id);
    const fechamento = await prisma.$transaction(async (tx) => {
      // O mesmo row lock é usado por POST /vendas quando recebe caixaId:
      // venda primeiro => ela entra no resumo; fechamento primeiro => venda
      // posterior falha ao tentar bloquear um caixa que já está FECHADO.
      const caixas = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Caixa"
        WHERE "empresaId" = ${req.user.empresaId}
          AND "usuarioId" = ${req.user.id}
          AND "status" = 'ABERTO'::"StatusCaixa"
        ORDER BY "abertoEm" DESC
        LIMIT 1
        FOR UPDATE
      `;
      const caixaAberto = caixas[0];
      if (!caixaAberto) throw new ErroDeNegocio('Nenhum caixa aberto para fechar.', 422);

      const caixa = await tx.caixa.findUnique({ where: { id: caixaAberto.id } });
      if (!caixa) throw new ErroDeNegocio('Nenhum caixa aberto para fechar.', 422);
      const [vendas, movimentacoes] = await Promise.all([
        tx.venda.findMany({ where: { empresaId: req.user.empresaId, caixaId: caixa.id }, select: { formaPagamento: true, total: true, status: true, pagamentos: { select: { forma: true, valor: true } } } }),
        tx.movimentacaoCaixa.findMany({ where: { caixaId: caixa.id }, orderBy: { createdAt: 'desc' } }),
      ]);
      const resumo = resumoDoCaixa(caixa, vendas, movimentacoes);
      const diferencaC = centavos(data.valorContado) - centavos(resumo.dinheiroEsperado);
      const diferenca = reais(diferencaC);
      const acimaDoLimite = Math.abs(diferencaC) > LIMITE_DIVERGENCIA_CENTAVOS;
      const justificativa = data.observacao || null;
      if (acimaDoLimite && (!justificativa || justificativa.length < JUSTIFICATIVA_MINIMA)) {
        // No fechamento cego a mensagem não pode dizer o valor: bastaria chutar um número para descobri-lo.
        const cego = !supervisor && await parametroBooleano(req.user.empresaId, 'pdv.fechamentoCego', caixa.filialId);
        throw new ErroDeNegocio(
          `${cego ? 'O valor contado não confere com o esperado.' : `Diferença de R$ ${diferenca.toFixed(2)} entre o contado e o esperado (R$ ${resumo.dinheiroEsperado.toFixed(2)}).`} Escreva uma justificativa (mínimo ${JUSTIFICATIVA_MINIMA} caracteres) para fechar o caixa.`,
          422,
        );
      }
      const caixaFechado = await tx.caixa.update({
        where: { id: caixa.id },
        data: { status: 'FECHADO', fechadoEm: new Date(), valorContado: data.valorContado, diferenca, observacaoFechamento: justificativa },
      });
      const divergencia = acimaDoLimite
        ? await tx.divergenciaCaixa.create({
            data: {
              empresaId: req.user.empresaId,
              caixaId: caixa.id,
              tipo: diferencaC < 0 ? 'FALTA_NO_FECHAMENTO' : 'SOBRA_NO_FECHAMENTO',
              descricao: `Fechamento com ${diferencaC < 0 ? 'falta' : 'sobra'} de R$ ${Math.abs(diferenca).toFixed(2)}.`,
              valorEsperado: resumo.dinheiroEsperado,
              valorInformado: data.valorContado,
              diferenca,
              status: 'ABERTA',
              operadorId: req.user.id,
              justificativa,
            },
          })
        : null;
      return { caixa, caixaFechado, resumo, divergencia };
    });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Caixa', entidadeId: fechamento.caixa.id,
      valorNovo: fechamento.caixaFechado, origem: 'MANUAL', ip: req.ip,
      contexto: `Fechamento de caixa: ${JSON.stringify(fechamento.resumo)}`,
    });
    const relatorio = await relatorioDoCaixa(req.user.empresaId, fechamento.caixa.id);
    return { caixa: fechamento.caixaFechado, resumo: fechamento.resumo, divergencia: fechamento.divergencia, relatorio };
  });

  // ===== Item retirado do carrinho (com autorização) =====
  app.post('/pdv/itens-cancelados', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'criar')] }, async (req: any) => {
    // Um ou vários itens (ex.: "limpar carrinho") com UMA autorização.
    const data = z.object({
      itens: z.array(z.object({ produtoId: z.string().min(1), quantidade: z.number().positive() })).min(1).max(200),
      motivo: z.string().trim().min(3, 'Informe o motivo.').max(200),
    }).parse(req.body ?? {});
    const aut = lerAutorizacaoSupervisor(app, req, 'CANCELAR_ITEM');
    if (aut) await supervisorAindaPode(prisma, aut);
    else if (!(await ehSupervisorDeCaixa(req.user.id))) throw new ErroDeNegocio('Retirar item já lançado exige autorização do supervisor.', 403);
    const registros = await prisma.$transaction(async (tx) => {
      const caixa = await tx.caixa.findFirst({ where: { empresaId: req.user.empresaId, usuarioId: req.user.id, status: 'ABERTO' }, select: { id: true, filialId: true } });
      if (!caixa) throw new ErroDeNegocio('Nenhum caixa aberto.', 422);
      if (aut) await consumirAutorizacao(tx, aut);
      const criados = [];
      for (const item of data.itens) {
        const produto = await tx.produto.findFirst({ where: { id: item.produtoId, empresaId: req.user.empresaId }, select: { id: true, nome: true, precoVenda: true } });
        if (!produto) throw NaoEncontrado('Produto não encontrado nesta empresa.');
        const pf = await tx.produtoFilial.findUnique({ where: { produtoId_filialId: { produtoId: produto.id, filialId: caixa.filialId } }, select: { precoVenda: true } });
        const unit = Number(pf?.precoVenda ?? produto.precoVenda);
        criados.push(await tx.itemCanceladoPdv.create({
          data: {
            empresaId: req.user.empresaId, caixaId: caixa.id, usuarioId: req.user.id, autorizadoPorId: aut?.supervisorId ?? null,
            produtoId: produto.id, produtoNome: produto.nome, quantidade: item.quantidade,
            valorUnitario: unit, valorTotal: reais(Math.round(unit * item.quantidade * 100)), motivo: data.motivo,
          },
        }));
      }
      return criados;
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'ItemCanceladoPdv', entidadeId: registros[0].id, valorNovo: registros as any, origem: 'PDV' as any, ip: req.ip,
      contexto: `Itens retirados do carrinho: ${registros.map((r) => `${r.produtoNome} × ${r.quantidade}`).join(', ')} (${data.motivo})${aut ? `, autorizado por ${aut.supervisorNome}` : ''}.` });
    return { itens: registros, autorizadoPorNome: aut?.supervisorNome ?? null };
  });

  // ===== Relatório de fechamento e histórico de caixas =====
  app.get('/pdv/caixa/historico', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: any) => {
    const supervisor = await ehSupervisorDeCaixa(req.user.id);
    // P3 — supervisor limitado à filial vê só os caixas da própria filial.
    const limiteFilial = supervisor ? await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS) : null;
    const caixas = await prisma.caixa.findMany({
      where: { empresaId: req.user.empresaId, status: 'FECHADO', ...(supervisor ? {} : { usuarioId: req.user.id }), ...(limiteFilial ? { filialId: limiteFilial } : {}) },
      orderBy: { fechadoEm: 'desc' }, take: 30,
      select: { id: true, numero: true, abertoEm: true, fechadoEm: true, valorContado: true, diferenca: true, usuario: { select: { nome: true } }, filial: { select: { nome: true } } },
    });
    return { caixas };
  });

  app.get('/pdv/caixa/:id/relatorio', { preHandler: [app.authenticate, await permissaoMiddleware('pdv', 'visualizar')] }, async (req: any) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const caixa = await prisma.caixa.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { usuarioId: true, filialId: true } });
    if (!caixa) throw NaoEncontrado('Caixa não encontrado.');
    if (caixa.usuarioId !== req.user.id && !(await ehSupervisorDeCaixa(req.user.id))) throw new ErroDeNegocio('Só o operador do caixa ou um supervisor veem este relatório.', 403);
    // P3 — supervisor limitado à filial só vê caixa da própria filial.
    if (caixa.usuarioId !== req.user.id) exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_PDV_VENDAS), caixa.filialId);
    const relatorio = await relatorioDoCaixa(req.user.empresaId, id);
    if (relatorio.status === 'ABERTO' && await caixaCego(req, caixa.filialId)) {
      const { DINHEIRO: _dinheiro, ...porForma } = relatorio.porForma;
      return { ...relatorio, porForma, dinheiroEsperado: null, saldoRegistrado: null, dinheiroVendas: null, fechamentoCego: true };
    }
    return relatorio;
  });
}

/** Relatório completo de um turno de caixa (tela de fechamento, histórico e impressão). */
async function relatorioDoCaixa(empresaId: string, caixaId: string) {
  const caixa = await prisma.caixa.findFirstOrThrow({
    where: { id: caixaId, empresaId },
    include: { usuario: { select: { nome: true } }, filial: { select: { nome: true } } },
  });
  const [vendas, movimentacoes, itensCancelados] = await Promise.all([
    prisma.venda.findMany({ where: { empresaId, caixaId }, select: { formaPagamento: true, total: true, status: true, pagamentos: { select: { forma: true, valor: true } } } }),
    prisma.movimentacaoCaixa.findMany({ where: { caixaId }, orderBy: { createdAt: 'asc' } }),
    prisma.itemCanceladoPdv.findMany({ where: { empresaId, caixaId }, select: { valorTotal: true } }),
  ]);
  const resumo = resumoDoCaixa(caixa, vendas, movimentacoes);
  return {
    caixaId: caixa.id,
    numero: caixa.numero,
    filial: caixa.filial?.nome ?? null,
    operador: caixa.usuario?.nome ?? null,
    status: caixa.status,
    fechadoEm: caixa.fechadoEm,
    ...resumo,
    vendasCanceladas: vendas.filter((v) => v.status === 'CANCELADA').length,
    valorContado: caixa.valorContado == null ? null : Number(caixa.valorContado),
    diferenca: caixa.diferenca == null ? null : Number(caixa.diferenca),
    observacao: caixa.observacaoFechamento,
    itensCancelados: { quantidade: itensCancelados.length, valor: reais(itensCancelados.reduce((s, i) => s + centavos(i.valorTotal), 0)) },
  };
}
