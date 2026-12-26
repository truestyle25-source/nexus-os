import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { temPermissao } from '../../lib/permissoes.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { filialDoUsuario, exigirFilialPermitida, filtroDeFilial, GESTAO_ESTOQUE } from '../../lib/escopo-filial.js';
import { emitirAposTransferencia } from '../fiscal/notas-avulsas.service.js';
import { aplicarMovimento, transferirEstoque, receberTransferencia, cancelarTransferencia } from './estoque.service.js';
import { calcularGiroPorProduto, gerarSnapshotDoDia } from './estoque-indicadores.service.js';
import { produtosDoFiltro, intervaloDeDatas } from './filtro-produto.js';
import { parametroBooleano } from '../parametros/parametros.service.js';
import { zDia } from '../../lib/data-calendario.js';
/** Movimentos manuais que tiram ou corrigem saldo: são os que pedem motivo quando a regra está ligada. */
const TIPOS_QUE_PEDEM_MOTIVO = new Set(['SAIDA', 'AJUSTE', 'INVENTARIO', 'PERDA', 'AVARIA', 'DESCARTE']);

const dataISO = zDia('Data no formato AAAA-MM-DD.');
/** Filtros comuns às abas Movimentações, Transferências e Curva ABC. */
const filtrosComuns = {
  de: dataISO.optional(),
  ate: dataISO.optional(),
  grupoId: z.string().min(1).optional(),
  tipoProdutoId: z.string().min(1).optional(),
};

const origemMovimento = z.enum(['MANUAL', 'IMPORTADO', 'API', 'AUTOMATICO', 'PDV', 'PONTO', 'INTEGRACAO', 'IA']);
const tipoMovimento = z.enum(['ENTRADA', 'SAIDA', 'AJUSTE', 'INVENTARIO', 'PERDA', 'AVARIA', 'DESCARTE', 'TRANSFERENCIA', 'DEVOLUCAO', 'VENDA', 'COMPRA']);

export async function estoqueRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/estoque',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'visualizar')] },
    async (req: FastifyRequest) => {
      const query = z
        .object({
          filialId: z.string().optional(),
          diasParado: z.coerce.number().int().min(1).max(365).default(30),
          diasGiro: z.coerce.number().int().min(1).max(365).default(30),
          // `resumo=1`: só os três números do Início (valor, abaixo do mínimo,
          // sem estoque), somados no banco. Mesmas regras de filial e custos.
          resumo: z.enum(['1']).optional(),
        })
        .parse(req.query);

      // A permissão de custos é resolvida ANTES da consulta, porque ela muda
      // o SELECT — não só o que sai na resposta.
      //
      // Antes o endpoint trazia `produto` inteiro (custo E precoVenda dentro)
      // e o `valorTotal` de cada linha, e só omitia o subtotal
      // `indicadores.valorTotal`. O frontend então recalculava o total a
      // partir das linhas e mostrava custo/valor por produto nas colunas e no
      // drawer: o gate de custos não segurava nada. Agora, sem a permissão,
      // os campos de dinheiro não são lidos do banco.
      const podeVerCusto = await temPermissao(req.user.id, 'custos', 'visualizar');

      // P3 — usuário limitado à filial só vê o estoque da própria filial.
      const filialConsultada = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), query.filialId);
      const where: Prisma.EstoqueWhereInput = { empresaId: req.user.empresaId, ...(filialConsultada ? { filialId: filialConsultada } : {}) };

      if (query.resumo) {
        const filtroFilial = filialConsultada ? Prisma.sql`AND e."filialId" = ${filialConsultada}` : Prisma.empty;
        const [r] = await prisma.$queryRaw<Array<{ valor: Prisma.Decimal | null; baixo: bigint; sem: bigint }>>`
          SELECT COALESCE(SUM(e."valorTotal"), 0) AS valor,
                 COUNT(*) FILTER (WHERE p.status = 'ATIVO' AND p."controlaEstoque" AND e.quantidade > 0 AND e.quantidade <= p."estoqueMinimo") AS baixo,
                 COUNT(*) FILTER (WHERE p.status = 'ATIVO' AND p."controlaEstoque" AND e.quantidade <= 0) AS sem
            FROM "Estoque" e
            JOIN "Produto" p ON p.id = e."produtoId"
           WHERE e."empresaId" = ${req.user.empresaId} ${filtroFilial}`;
        return {
          indicadores: {
            podeVerCusto,
            valorTotal: podeVerCusto ? Number(r?.valor ?? 0) : undefined,
            qtdBaixo: Number(r?.baixo ?? 0),
            qtdSemEstoque: Number(r?.sem ?? 0),
          },
        };
      }

      // `select` explícito em vez de `include`: é o que permite desligar
      // `custo`/`precoVenda`/`valorTotal` por permissão. A tela mostra
      // "—" nesses campos quando o usuário não tem custos.
      const estoques = await prisma.estoque.findMany({
        where,
        select: {
          id: true,
          filialId: true,
          produtoId: true,
          quantidade: true,
          local: true,
          lote: true,
          updatedAt: true,
          ...(podeVerCusto ? { valorTotal: true } : { valorTotal: false }),
          filial: { select: { id: true, nome: true } },
          produto: {
            select: {
              id: true,
              nome: true,
              sku: true,
              codigoBarras: true,
              unidade: true,
              estoqueMinimo: true,
              estoqueMaximo: true,
              validade: true,
              status: true,
              controlaEstoque: true,
              ...(podeVerCusto ? { custo: true, precoVenda: true } : { custo: false, precoVenda: false }),
              // Pais até o grupo (nível 0): a tela agrupa e filtra por grupo,
              // e o produto aponta para o subgrupo mais específico.
              tipoProduto: { select: { id: true, nome: true } },
              categoria: { select: { id: true, nome: true, categoriaPai: { select: { id: true, nome: true, categoriaPai: { select: { id: true, nome: true, categoriaPai: { select: { id: true, nome: true } } } } } } } },
              fornecedor: { select: { id: true, nome: true } },
            },
          },
        },
      });

      const valorTotal = podeVerCusto
        ? estoques.reduce((soma: number, e) => soma + Number(e.valorTotal ?? 0), 0)
        : 0;
      // Ruptura e estoque baixo só fazem sentido para produto à venda que controla estoque:
      // serviço e produto inativo ficam fora (a mesma regra do Painel do dono).
      const controlados = estoques.filter((e) => e.produto.status === 'ATIVO' && e.produto.controlaEstoque);
      const baixo = controlados.filter((e) => Number(e.quantidade) > 0 && Number(e.quantidade) <= Number(e.produto.estoqueMinimo));
      const semEstoque = controlados.filter((e) => Number(e.quantidade) <= 0);

      const agora = new Date();

      // Produtos parados (Seção 9): ativos, com estoque > 0 em alguma
      // filial, sem nenhuma saída/venda nos últimos N dias.
      const desdeParado = new Date(agora);
      desdeParado.setDate(desdeParado.getDate() - query.diasParado);
      const movimentadosRecentemente = await prisma.estoqueMovimentacao.findMany({
        where: { empresaId: req.user.empresaId, tipo: { in: ['SAIDA', 'VENDA', 'CONSUMO_INSUMO'] }, createdAt: { gte: desdeParado } },
        select: { produtoId: true },
        distinct: ['produtoId'],
      });
      const idsMovimentados = new Set(movimentadosRecentemente.map((m) => m.produtoId));
      const produtosComEstoque = new Map<string, number>();
      for (const e of estoques) produtosComEstoque.set(e.produtoId, (produtosComEstoque.get(e.produtoId) ?? 0) + Number(e.quantidade));
      const idsParados = [...produtosComEstoque.entries()].filter(([id, qtd]) => qtd > 0 && !idsMovimentados.has(id)).map(([id]) => id);
      const produtosParados = idsParados.length
        ? await prisma.produto.findMany({
            where: { id: { in: idsParados }, empresaId: req.user.empresaId },
            // Só identificação: a tela usa a contagem. Antes vinha o cadastro
            // inteiro (inclusive custo, mesmo sem a permissão de custos).
            select: { id: true, nome: true, sku: true },
          })
        : [];

      // Giro, cobertura e tendência (Seção 9) — usa snapshot diário real
      // quando disponível; cai para aproximação por produto quando o
      // histórico de snapshots daquele produto ainda é curto demais
      // (ver estoque-indicadores.service.ts e DEBITO-TECNICO.md item 8).
      const giroPorProduto = await calcularGiroPorProduto(req.user.empresaId, { filialId: filialConsultada, diasPeriodo: query.diasGiro });

      // Lista de filiais da empresa, INDEPENDENTE de ter estoque.
      //
      // A tela derivava a lista de filiais das linhas de `estoques`, e uma
      // filial sem nenhuma linha não aparecia — nem no filtro (justamente o
      // caso que se quer consultar) nem na lista de destino da transferência
      // (que tornava impossivel transferir para ela). A lista de filiais é um
      // dado cadastral da empresa, e nao do estoque.
      const filiais = await prisma.filial.findMany({
        where: { empresaId: req.user.empresaId, status: { not: 'INATIVO' } },
        select: { id: true, nome: true },
        orderBy: { nome: 'asc' },
      });

      return {
        estoques,
        filiais,
        indicadores: {
          // O frontend NÃO pode inferir isto da existência do valor: sem a
          // permissão o número é omitido, e adivinhar "se veio, pode mostrar"
          // é exatamente o que abria o bypass antes.
          podeVerCusto,
          valorTotal: podeVerCusto ? valorTotal : undefined,
          // Só as CONTAGENS vão na resposta. `baixo` e `semEstoque` iam antes como
          // arrays completos (cada linha com filial, produto, categoria e
          // fornecedor dentro) e a tela nunca os renderizou — ela recalcula
          // os dois números a partir de `estoques`, que já veio inteiro.
          // Eram milhares de linhas de payload duplicadas por request.
          qtdBaixo: baixo.length,
          qtdSemEstoque: semEstoque.length,
          produtosParados,
          giro: { diasConsiderados: query.diasGiro, porProduto: giroPorProduto },
        },
      };
    },
  );

  app.post(
    '/estoque/movimentar',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'criar')] },
    async (req: FastifyRequest) => {
      const data = z
        .object({
          produtoId: z.string(),
          filialId: z.string(),
          quantidade: z.number().finite().min(0).refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-8, 'Use no máximo 3 casas decimais.'),
          tipo: tipoMovimento,
          motivo: z.string().optional(),
          documento: z.string().optional(),
          origem: origemMovimento.default('MANUAL'),
        })
        .superRefine((data, contexto) => {
          if (data.tipo !== 'AJUSTE' && data.tipo !== 'INVENTARIO' && data.quantidade <= 0) {
            contexto.addIssue({ code: z.ZodIssueCode.too_small, origin: 'number', minimum: 1, inclusive: true, path: ['quantidade'], message: 'A quantidade deve ser maior que zero para este tipo de movimentação.' });
          }
        })
        .parse(req.body);
      // P3 — usuário limitado à filial só movimenta o estoque da própria filial.
      exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), data.filialId);
      // Configurações › Estoque: motivo obrigatório em saída/ajuste manual.
      if (TIPOS_QUE_PEDEM_MOTIVO.has(data.tipo) && !(data.motivo ?? '').trim()
        && await parametroBooleano(req.user.empresaId, 'estoque.motivoAjusteObrigatorio', data.filialId)) {
        throw new ErroDeNegocio('Informe o motivo da movimentação (exigido em Configurações › Estoque).', 422);
      }

      const result = await prisma.$transaction((tx: Prisma.TransactionClient) =>
        aplicarMovimento(tx, {
          empresaId: req.user.empresaId,
          filialId: data.filialId,
          produtoId: data.produtoId,
          usuarioId: req.user.id,
          tipo: data.tipo,
          quantidade: data.quantidade,
          motivo: data.motivo,
          documento: data.documento,
          origem: data.origem,
        }),
      );

      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'EDITAR',
        entidade: 'Estoque',
        entidadeId: result.estoque.id,
        valorAnterior: { quantidade: result.qtdAnterior },
        valorNovo: { quantidade: result.qtdNova, tipo: data.tipo },
        origem: data.origem,
        ip: req.ip,
        contexto: `Mov estoque ${data.tipo} ${data.quantidade}`,
      });

      return {
        estoque: result.estoque,
        movimentacao: result.movimentacao,
        alerta: result.qtdNova <= Number(result.estoqueMinimo) ? { tipo: 'ESTOQUE_BAIXO', atual: result.qtdNova, minimo: Number(result.estoqueMinimo) } : null,
      };
    },
  );

  // Seção 9: transferência real entre filiais.
  app.post(
    '/estoque/transferir',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'criar')] },
    async (req: FastifyRequest) => {
      const data = z
        .object({
          produtoId: z.string(),
          filialOrigemId: z.string(),
          filialDestinoId: z.string(),
          quantidade: z.number().finite().positive().refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-8, 'Use no máximo 3 casas decimais.'),
          motivo: z.string().optional(),
          origem: origemMovimento.default('MANUAL'),
          permitirNegativo: z.boolean().optional(),
        })
        .parse(req.body);
      if (data.permitirNegativo && !(await temPermissao(req.user.id, 'estoque', 'administrar'))) {
        throw new ErroDeNegocio('Transferir deixando estoque negativo exige a permissão estoque.administrar.', 403);
      }
      // P3 — usuário limitado à filial só ENVIA da própria filial (o destino pode ser outra).
      exigirFilialPermitida(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), data.filialOrigemId);
      if (!(data.motivo ?? '').trim() && await parametroBooleano(req.user.empresaId, 'estoque.motivoAjusteObrigatorio', data.filialOrigemId)) {
        throw new ErroDeNegocio('Informe o motivo da transferência (exigido em Configurações › Estoque).', 422);
      }

      const result = await prisma.$transaction((tx: Prisma.TransactionClient) =>
        transferirEstoque(tx, {
          autorizadoNegativo: data.permitirNegativo === true,
          empresaId: req.user.empresaId,
          produtoId: data.produtoId,
          filialOrigemId: data.filialOrigemId,
          filialDestinoId: data.filialDestinoId,
          quantidade: data.quantidade,
          usuarioId: req.user.id,
          motivo: data.motivo,
          origem: data.origem,
        }),
      );

      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'EDITAR',
        entidade: 'Estoque',
        entidadeId: result.movOrigem.id,
        valorAnterior: { quantidadeOrigem: result.qtdOrigemAntes },
        valorNovo: { quantidadeOrigem: result.qtdOrigemDepois, enviado: data.quantidade, status: 'ENVIADA' },
        origem: data.origem,
        ip: req.ip,
        contexto: `Transferência enviada ${data.quantidade} un. ${data.filialOrigemId} -> ${data.filialDestinoId} (${result.documento}); entra no destino quando for recebida`,
      });

      await emitirAposTransferencia(req.user.empresaId, result.transferencia.id, req.user.id);
      return result;
    },
  );

  // Fase 4 · 7.4 — transferências em trânsito e o recebimento pelo destino.
  app.get(
    '/estoque/transferencias',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'visualizar')] },
    async (req: FastifyRequest) => {
      const q = z.object({
        status: z.enum(['ENVIADA', 'RECEBIDA', 'CANCELADA']).optional(),
        limite: z.coerce.number().int().min(1).max(200).default(50),
        ...filtrosComuns,
      }).parse(req.query);
      const limite = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE);
      const produtosFiltro = await produtosDoFiltro(req.user.empresaId, q);
      const periodo = intervaloDeDatas(q.de, q.ate);
      const lista = await prisma.transferenciaEstoque.findMany({
        where: {
          empresaId: req.user.empresaId,
          ...(q.status ? { status: q.status } : {}),
          ...(produtosFiltro ? { produtoId: { in: produtosFiltro } } : {}),
          ...(periodo ? { enviadoEm: periodo } : {}),
          ...(limite ? { OR: [{ filialOrigemId: limite }, { filialDestinoId: limite }] } : {}),
        },
        orderBy: { enviadoEm: 'desc' },
        take: q.limite,
      });
      const [produtos, filiais] = await Promise.all([
        prisma.produto.findMany({ where: { empresaId: req.user.empresaId, id: { in: [...new Set(lista.map((t) => t.produtoId))] } }, select: { id: true, nome: true, sku: true, codigoBarras: true, unidade: true } }),
        prisma.filial.findMany({ where: { empresaId: req.user.empresaId }, select: { id: true, nome: true } }),
      ]);
      const produtoPorId = new Map(produtos.map((p) => [p.id, p]));
      const nomeFilial = new Map(filiais.map((f) => [f.id, f.nome]));
      return {
        transferencias: lista.map((t) => ({
          ...t,
          quantidade: Number(t.quantidade),
          quantidadeRecebida: t.quantidadeRecebida === null ? null : Number(t.quantidadeRecebida),
          produto: produtoPorId.get(t.produtoId) ?? null,
          filialOrigemNome: nomeFilial.get(t.filialOrigemId) ?? null,
          filialDestinoNome: nomeFilial.get(t.filialDestinoId) ?? null,
          // O usuário limitado só recebe na própria filial e só cancela o que a própria filial enviou.
          podeReceber: t.status === 'ENVIADA' && (!limite || limite === t.filialDestinoId),
          podeCancelar: t.status === 'ENVIADA' && (!limite || limite === t.filialOrigemId),
        })),
      };
    },
  );

  app.post(
    '/estoque/transferencias/:id/receber',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'criar')] },
    async (req: FastifyRequest) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const data = z.object({
        quantidadeRecebida: z.number().finite().min(0).refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-8, 'Use no máximo 3 casas decimais.'),
        observacao: z.string().max(300).optional(),
      }).parse(req.body);
      const limiteFilial = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE);
      const result = await prisma.$transaction((tx: Prisma.TransactionClient) => receberTransferencia(tx, {
        empresaId: req.user.empresaId, transferenciaId: id, quantidadeRecebida: data.quantidadeRecebida,
        observacao: data.observacao, usuarioId: req.user.id, origem: 'MANUAL', limiteFilial,
      }));
      await registrarAuditoria({
        usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Estoque',
        entidadeId: result.movDestino.id,
        valorAnterior: { status: 'ENVIADA' },
        valorNovo: { status: 'RECEBIDA', recebido: data.quantidadeRecebida, divergencia: result.divergencia },
        origem: 'MANUAL', ip: req.ip,
        contexto: `Transferência recebida (${result.transferencia.documento})${result.divergencia > 0 ? `, faltaram ${result.divergencia}` : ''}`,
      });
      return result;
    },
  );

  app.post(
    '/estoque/transferencias/:id/cancelar',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'criar')] },
    async (req: FastifyRequest) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const data = z.object({ motivo: z.string().max(300).optional() }).parse(req.body ?? {});
      const limiteFilial = await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE);
      const result = await prisma.$transaction((tx: Prisma.TransactionClient) => cancelarTransferencia(tx, {
        empresaId: req.user.empresaId, transferenciaId: id, usuarioId: req.user.id, origem: 'MANUAL', limiteFilial, motivo: data.motivo,
      }));
      await registrarAuditoria({
        usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'EDITAR', entidade: 'Estoque',
        entidadeId: result.movimentacao.id,
        valorAnterior: { status: 'ENVIADA' }, valorNovo: { status: 'CANCELADA' },
        origem: 'MANUAL', ip: req.ip,
        contexto: `Envio de transferência cancelado; quantidade devolvida à origem (${result.transferencia.documento})`,
      });
      return result;
    },
  );

  app.get(
    '/estoque/movimentacoes',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'visualizar')] },
    async (req: FastifyRequest) => {
      const query = z
        .object({
          filialId: z.string().optional(),
          produtoId: z.string().optional(),
          tipo: tipoMovimento.optional(),
          take: z.coerce.number().int().min(1).max(500).default(200),
          skip: z.coerce.number().int().min(0).default(0),
          ...filtrosComuns,
        })
        .parse(req.query);
      const produtosFiltro = await produtosDoFiltro(req.user.empresaId, query);
      const periodo = intervaloDeDatas(query.de, query.ate);
      // P3 — usuário limitado à filial só vê as movimentações da própria filial.
      const filialConsultada = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), query.filialId);
      const where: Prisma.EstoqueMovimentacaoWhereInput = {
        empresaId: req.user.empresaId,
        ...(filialConsultada ? { filialId: filialConsultada } : {}),
        ...(query.produtoId ? { produtoId: query.produtoId } : {}),
        ...(produtosFiltro ? { AND: [{ produtoId: { in: produtosFiltro } }] } : {}),
        ...(query.tipo ? { tipo: query.tipo } : {}),
        ...(periodo ? { createdAt: periodo } : {}),
      };
      const [movimentacoes, total] = await Promise.all([
        prisma.estoqueMovimentacao.findMany({
          where,
          include: { produto: { select: { nome: true, sku: true, codigoBarras: true } }, usuario: { select: { nome: true } }, filial: { select: { nome: true } } },
          orderBy: { createdAt: 'desc' },
          take: query.take,
          skip: query.skip,
        }),
        prisma.estoqueMovimentacao.count({ where }),
      ]);
      return { movimentacoes, total, take: query.take, skip: query.skip };
    },
  );

  /** Listas para os filtros das abas: grupos (nível 0) e tipos de produto. */
  app.get(
    '/estoque/filtros',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'visualizar')] },
    async (req: FastifyRequest) => {
      const [grupos, tipos] = await Promise.all([
        prisma.categoria.findMany({ where: { empresaId: req.user.empresaId, categoriaPaiId: null }, select: { id: true, nome: true }, orderBy: { nome: 'asc' } }),
        prisma.tipoProduto.findMany({ where: { empresaId: req.user.empresaId, ativo: true }, select: { id: true, nome: true }, orderBy: { nome: 'asc' } }),
      ]);
      return { grupos, tipos };
    },
  );

  /**
   * Curva ABC por VENDAS no período (faturamento líquido dos itens de vendas
   * finalizadas). A curva por valor em estoque continua sendo calculada na tela
   * a partir de GET /estoque — é uma foto de hoje e não tem período.
   */
  app.get(
    '/estoque/curva-abc',
    { preHandler: [app.authenticate, await permissaoMiddleware('vendas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const q = z.object({ filialId: z.string().optional(), ...filtrosComuns }).parse(req.query);
      const filialConsultada = filtroDeFilial(await filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_ESTOQUE), q.filialId);
      const produtosFiltro = await produtosDoFiltro(req.user.empresaId, q);
      const periodo = intervaloDeDatas(q.de, q.ate);
      const linhas = await prisma.vendaItem.groupBy({
        by: ['produtoId'],
        where: {
          ...(produtosFiltro ? { produtoId: { in: produtosFiltro } } : {}),
          venda: {
            empresaId: req.user.empresaId,
            status: 'FINALIZADA',
            ...(filialConsultada ? { filialId: filialConsultada } : {}),
            ...(periodo ? { createdAt: periodo } : {}),
          },
        },
        _sum: { total: true, quantidade: true },
      });
      const produtos = await prisma.produto.findMany({
        where: { empresaId: req.user.empresaId, id: { in: linhas.map((l) => l.produtoId) } },
        select: { id: true, nome: true, sku: true, codigoBarras: true, unidade: true },
      });
      const porId = new Map(produtos.map((p) => [p.id, p]));
      return {
        itens: linhas
          .map((l) => ({ produto: porId.get(l.produtoId) ?? null, id: l.produtoId, valor: Number(l._sum.total ?? 0), quantidade: Number(l._sum.quantidade ?? 0) }))
          .filter((i) => i.produto && i.valor > 0)
          .sort((a, b) => b.valor - a.valor),
      };
    },
  );

  // Seção 9 / DEBITO-TECNICO item 8: dispara a captura do snapshot diário
  // usado no giro real. Não roda sozinho — precisa de um agendador externo
  // (ver o comentário em estoque-indicadores.service.ts) chamando isto (ou
  // `npm run estoque:snapshot`) uma vez por dia.
  app.post(
    '/estoque/snapshot/gerar',
    { preHandler: [app.authenticate, await permissaoMiddleware('estoque', 'administrar')] },
    async (req: FastifyRequest) => {
      const resultado = await gerarSnapshotDoDia(req.user.empresaId);
      await registrarAuditoria({
        usuarioId: req.user.id,
        empresaId: req.user.empresaId,
        acao: 'SINCRONIZAR',
        entidade: 'EstoqueSnapshotDiario',
        valorNovo: resultado,
        origem: 'AUTOMATICO',
        ip: req.ip,
        contexto: 'Snapshot diário de estoque gerado manualmente via API',
      });
      return resultado;
    },
  );
}
