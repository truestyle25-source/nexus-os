import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { filialDoUsuario, exigirFilialPermitida, GESTAO_ESTOQUE } from '../../lib/escopo-filial.js';
import {
  aceitaContagem, podeMudarStatus, classificarDivergencia,
  resumirSessao, validarContagem, validarAbertura,
  expandirGrupos, grupoRaiz, SEM_GRUPO, SEM_TIPO, saldoAposAjuste, type CategoriaArvore,
} from './inventario.js';
import { aplicarMovimento, travarEstoquesEmOrdem } from '../estoque/estoque.service.js';
import { parametroNumero } from '../parametros/parametros.service.js';
import { divergenciaPct } from '../parametros/catalogo.js';

/**
 * ROTAS — SESSÃO DE INVENTÁRIO (Ciclo 6)
 * ========================================
 *
 * O QUE ESTAS ROTAS FAZEM
 * ----------------------
 * 1. abrem uma folha, congelando o saldo do sistema daquele instante;
 * 2. guardam a contagem item a item, com QUEM e QUANDO;
 * 3. permitem retomar uma folha aberta em outro dia;
 * 4. fecham a folha, recusando se sobrar item sem contar;
 * 5. ao CONCLUIR, gravam a diferença no estoque como movimento de inventário
 *    (pedido do samuel em 03/12/2026: concluir a contagem reajusta o estoque).
 *    Quem conclui precisa de `estoque:administrar`, a folha pode ser revista
 *    antes com "Mostrar o saldo do sistema", e cada ajuste fica no histórico
 *    de movimentações com o documento INV-xxxx e na auditoria;
 * 6. listam o histórico, com autor e data de cada uma.
 *
 * MULTI-TENANT
 * ------------
 * `empresaDoRequisicao(req)` na primeira linha e `empresaId` em toda consulta.
 *
 * PERMISSÃO
 * ---------
 * Ler: `estoque:visualizar`. Abrir e contar: `estoque:criar`. Fechar ou
 * cancelar: `estoque:administrar` — encerrar uma folha muda o histórico e não
 * é a mesma coisa que preenchê-la.
 */

function empresaDoRequisicao(req: FastifyRequest): string {
  const empresaId = (req as any).user?.empresaId;
  if (!empresaId) throw new ErroDeNegocio('Empresa não identificada.', 401);
  return empresaId;
}

const criarSchema = z.object({
  nome: z.string().min(2, 'Dê um nome à contagem.').max(160),
  filialId: z.string().min(1, 'Escolha a filial.'),
  cegas: z.boolean().default(true),
  observacoes: z.string().max(2000).optional().nullable(),
  /**
   * Contagem parcial: só os produtos destes grupos (e dos subgrupos deles).
   * Vazio ou ausente = a filial inteira, como antes. `SEM_GRUPO` pega os
   * produtos sem categoria.
   */
  grupoIds: z.array(z.string().min(1)).max(200).optional().default([]),
  /** Só produtos destes tipos (Mercadoria, Insumo…). `SEM_TIPO` = sem tipo. */
  tipoIds: z.array(z.string().min(1)).max(50).optional().default([]),
});

/** Categorias da empresa, para descer e subir a árvore de grupos. */
async function categoriasDaEmpresa(empresaId: string): Promise<CategoriaArvore[]> {
  return prisma.categoria.findMany({
    where: { empresaId },
    select: { id: true, nome: true, categoriaPaiId: true },
  });
}

const contarSchema = z.object({
  contagens: z.array(z.object({
    estoqueId: z.string().min(1),
    quantidade: z.number().finite().nullable(),
    observacoes: z.string().max(500).optional().nullable(),
  })).min(1, 'Envie ao menos um item.'),
});

const fecharSchema = z.object({
  status: z.enum(['CONCLUIDA', 'CANCELADA']),
  observacoes: z.string().max(2000).optional().nullable(),
});

/**
 * Filial de quem está preso a uma (operador/estoquista com filial, gerente de filial): só vê e conta
 * inventários da filial dele. Achado F4-03 (17/12/2026): antes abria e fechava contagem em qualquer filial.
 */
function limiteDoInventario(req: FastifyRequest, empresaId: string): Promise<string | null> {
  return filialDoUsuario((req as any).user.id, empresaId, GESTAO_ESTOQUE);
}
/** Folha de outra filial para quem está preso a uma: responde como se não existisse. */
function exigirSessaoVisivel(limite: string | null, s: { filialId?: string | null } | null): void {
  if (s && limite && s.filialId !== limite) throw new ErroDeNegocio('Contagem nao encontrada nesta empresa.', 404);
}

/** Carrega a sessão com a folha, sempre filtrada pela empresa do token. */
async function carregarSessao(empresaId: string, id: string) {
  return prisma.sessaoInventario.findFirst({
    where: { id, empresaId },
    include: {
      filial: { select: { id: true, nome: true } },
      criadoPor: { select: { id: true, nome: true } },
      concluidoPor: { select: { id: true, nome: true } },
      contagens: { orderBy: { produtoNome: 'asc' }, include: { contadoPor: { select: { id: true, nome: true } } } },
    },
  });
}

/**
 * As quantidades são `Decimal` no banco (migração estoque_quantidades_fracionarias).
 * Converter para número ANTES de comparar: `Decimal` comparado com `>`/`<` é
 * comparado como TEXTO ("9" > "27") e dois `Decimal` iguais nunca são `===`,
 * o que classificava divergências errado (BATEU nunca, SOBROU/FALTOU trocados).
 * O contrato da API (e o tipo do frontend) é número.
 */
function quantidadesNumericas(c: { quantidadeSistema: unknown; quantidadeContada: unknown }) {
  return {
    quantidadeSistema: Number(c.quantidadeSistema),
    quantidadeContada: c.quantidadeContada === null || c.quantidadeContada === undefined ? null : Number(c.quantidadeContada),
  };
}

function paraSessaoDTO(s: any) {
  const contagens = (s.contagens ?? []).map((c: any) => ({
    ...quantidadesNumericas(c),
    id: c.id,
    estoqueId: c.estoqueId,
    produtoId: c.produtoId,
    produtoNome: c.produtoNome,
    unidade: c.unidade,
    local: c.local,
    contadoPor: c.contadoPor?.nome ?? null,
    contadoEm: c.contadoEm ? c.contadoEm.toISOString() : null,
    observacoes: c.observacoes,
    grupo: c.grupo ?? null,
    tipo: c.tipo ?? null,
    codigoBarras: c.codigoBarras ?? null,
    sku: c.sku ?? null,
    divergencia: classificarDivergencia(quantidadesNumericas(c).quantidadeSistema, quantidadesNumericas(c).quantidadeContada),
  }));
  return {
    id: s.id,
    nome: s.nome,
    status: s.status,
    cegas: s.cegas,
    filial: s.filial ?? null,
    criadoPor: s.criadoPor?.nome ?? null,
    criadoEm: s.criadoEm.toISOString(),
    concluidoPor: s.concluidoPor?.nome ?? null,
    concluidoEm: s.concluidoEm ? s.concluidoEm.toISOString() : null,
    observacoes: s.observacoes,
    grupoIds: s.grupoIds ?? [],
    grupoNomes: s.grupoNomes ?? [],
    tipoIds: s.tipoIds ?? [],
    tipoNomes: s.tipoNomes ?? [],
    estoqueAjustado: !!s.estoqueAjustado,
    contagens,
    resumo: resumirSessao((s.contagens ?? []).map(quantidadesNumericas)),
  };
}

export async function inventarioRoutes(app: FastifyInstance): Promise<void> {
  const leitura = {
    preHandler: [(app as any).authenticate, await permissaoMiddleware('estoque', 'visualizar')],
  };
  const escrita = {
    preHandler: [(app as any).authenticate, await permissaoMiddleware('estoque', 'criar')],
  };
  const fechar = {
    preHandler: [(app as any).authenticate, await permissaoMiddleware('estoque', 'administrar')],
  };

  /** GET /estoque/inventarios — histórico, com as abertas em destaque. */
  app.get('/estoque/inventarios', leitura, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const limite = await limiteDoInventario(req, empresaId);
    const sessoes = await prisma.sessaoInventario.findMany({
      where: { empresaId, ...(limite ? { filialId: limite } : {}) },
      include: {
        filial: { select: { id: true, nome: true } },
        criadoPor: { select: { id: true, nome: true } },
        concluidoPor: { select: { id: true, nome: true } },
        contagens: { select: { quantidadeSistema: true, quantidadeContada: true } },
      },
      orderBy: { criadoEm: 'desc' },
      take: 60,
    });
    return {
      sessoes: sessoes.map((s: any) => ({
        id: s.id,
        nome: s.nome,
        status: s.status,
        cegas: s.cegas,
        filial: s.filial ?? null,
        criadoPor: s.criadoPor?.nome ?? null,
        criadoEm: s.criadoEm.toISOString(),
        concluidoPor: s.concluidoPor?.nome ?? null,
        concluidoEm: s.concluidoEm ? s.concluidoEm.toISOString() : null,
        observacoes: s.observacoes,
        grupoNomes: s.grupoNomes ?? [],
        tipoNomes: s.tipoNomes ?? [],
        estoqueAjustado: !!s.estoqueAjustado,
        resumo: resumirSessao((s.contagens ?? []).map(quantidadesNumericas)),
      })),
      abertas: sessoes.filter((s: any) => s.status === 'ABERTA').length,
    };
  });

  /**
   * POST /estoque/inventarios — abre a folha.
   *
   * O saldo é lido e gravado CONGELADO em `quantidadeSistema`. É o que permite
   * retomar a contagem amanhã: a folha carrega o número daquele dia, e a
   * divergência continua significando a mesma coisa mesmo que o estoque mude
   * no meio do caminho.
   */
  /**
   * GET /estoque/inventarios/grupos?filialId= - os grupos que a tela oferece
   * na abertura, com quantos itens cada um tem na filial e quantos já estão
   * em uma contagem aberta (esses não entram numa folha nova).
   */
  app.get('/estoque/inventarios/grupos', leitura, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const filialId = String(req.query?.filialId ?? '');
    if (!filialId) return { grupos: [] };
    exigirFilialPermitida(await limiteDoInventario(req, empresaId), filialId);
    const filial = await prisma.filial.findFirst({ where: { id: filialId, empresaId }, select: { id: true } });
    if (!filial) throw new ErroDeNegocio('Filial nao encontrada nesta empresa.', 404);
    const categorias = await categoriasDaEmpresa(empresaId);
    const estoques = await prisma.estoque.findMany({
      where: { empresaId, filialId },
      select: { id: true, produto: { select: { categoriaId: true, tipoProduto: { select: { id: true, nome: true } } } } },
    });
    const emAberto = new Set((await prisma.contagemInventario.findMany({
      where: { empresaId, sessao: { filialId, status: 'ABERTA' } },
      select: { estoqueId: true },
    })).map((c) => c.estoqueId));
    const porGrupo = new Map<string, { id: string; nome: string; itens: number; emContagem: number }>();
    const porTipo = new Map<string, { id: string; nome: string; itens: number; emContagem: number }>();
    for (const e of estoques) {
      const tid = e.produto.tipoProduto?.id ?? SEM_TIPO;
      const t = porTipo.get(tid) ?? { id: tid, nome: e.produto.tipoProduto?.nome ?? 'Sem tipo', itens: 0, emContagem: 0 };
      t.itens++;
      if (emAberto.has(e.id)) t.emContagem++;
      porTipo.set(tid, t);
      const raiz = grupoRaiz(categorias, e.produto.categoriaId);
      const id = raiz?.id ?? SEM_GRUPO;
      const g = porGrupo.get(id) ?? { id, nome: raiz?.nome ?? 'Sem grupo', itens: 0, emContagem: 0 };
      g.itens++;
      if (emAberto.has(e.id)) g.emContagem++;
      porGrupo.set(id, g);
    }
    const grupos = [...porGrupo.values()].sort((a, b) =>
      a.id === SEM_GRUPO ? 1 : b.id === SEM_GRUPO ? -1 : a.nome.localeCompare(b.nome, 'pt-BR'));
    const tipos = [...porTipo.values()].sort((a, b) =>
      a.id === SEM_TIPO ? 1 : b.id === SEM_TIPO ? -1 : a.nome.localeCompare(b.nome, 'pt-BR'));
    return { grupos, tipos };
  });

  app.post('/estoque/inventarios', escrita, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const b = criarSchema.parse(req.body ?? {});
    exigirFilialPermitida(await limiteDoInventario(req, empresaId), b.filialId);

    const filial = await prisma.filial.findFirst({
      where: { id: b.filialId, empresaId },
      select: { id: true, nome: true },
    });
    if (!filial) throw new ErroDeNegocio('Filial não encontrada nesta empresa.', 404);

    const categorias = await categoriasDaEmpresa(empresaId);
    const porGrupo = b.grupoIds.length > 0;
    const porTipo = b.tipoIds.length > 0;
    const semGrupo = b.grupoIds.includes(SEM_GRUPO);
    const semTipo = b.tipoIds.includes(SEM_TIPO);
    const tiposEmpresa = porTipo
      ? await prisma.tipoProduto.findMany({ where: { empresaId, id: { in: b.tipoIds } }, select: { id: true, nome: true } })
      : [];
    if (porTipo && tiposEmpresa.length === 0 && !semTipo) {
      throw new ErroDeNegocio('Nenhum dos tipos escolhidos existe nesta empresa.', 422);
    }
    const tiposValidos = new Set(tiposEmpresa.map((t) => t.id));
    const escolhidas = expandirGrupos(categorias, b.grupoIds.filter((id) => id !== SEM_GRUPO));
    if (porGrupo && escolhidas.size === 0 && !semGrupo) {
      throw new ErroDeNegocio('Nenhum dos grupos escolhidos existe nesta empresa.', 422);
    }
    const estoquesFilial = await prisma.estoque.findMany({
      where: { empresaId, filialId: filial.id },
      include: { produto: { select: { id: true, nome: true, unidade: true, categoriaId: true, codigoBarras: true, sku: true, tipoProduto: { select: { id: true, nome: true } } } } },
      orderBy: { produto: { nome: 'asc' } },
    });
    const estoques = estoquesFilial
      .filter((e) => !porGrupo || (e.produto.categoriaId ? escolhidas.has(e.produto.categoriaId) : semGrupo))
      .filter((e) => !porTipo || (e.produto.tipoProduto ? tiposValidos.has(e.produto.tipoProduto.id) : semTipo));
    // A trava é por ITEM: o mesmo item em duas folhas abertas teria o saldo
    // congelado duas vezes. Grupos diferentes podem ser contados juntos.
    const itensEmOutraContagem = estoques.length === 0 ? 0 : await prisma.contagemInventario.count({
      where: {
        empresaId,
        estoqueId: { in: estoques.map((e) => e.id) },
        sessao: { filialId: filial.id, status: 'ABERTA' },
      },
    });
    const erros = validarAbertura({
      nome: b.nome, filialId: b.filialId, itensNaFilial: estoques.length, itensEmOutraContagem, porGrupo: porGrupo || porTipo,
    });
    if (erros.length > 0) throw new ErroDeNegocio(erros[0], 422);

    const agora = new Date();
    const sessao = await prisma.$transaction(async (tx) => {
      const nova = await tx.sessaoInventario.create({
        data: {
          empresaId, nome: b.nome.trim(), filialId: filial.id,
          cegas: b.cegas, criadoPorId: req.user.id, criadoEm: agora,
          observacoes: b.observacoes ?? null,
          grupoIds: porGrupo ? b.grupoIds : [],
          grupoNomes: porGrupo
            ? b.grupoIds.map((id) => id === SEM_GRUPO ? 'Sem grupo' : categorias.find((c) => c.id === id)?.nome).filter((n): n is string => !!n)
            : [],
          tipoIds: porTipo ? b.tipoIds : [],
          tipoNomes: porTipo
            ? b.tipoIds.map((id) => id === SEM_TIPO ? 'Sem tipo' : tiposEmpresa.find((t) => t.id === id)?.nome).filter((n): n is string => !!n)
            : [],
        },
      });
      // createMany e não um create por item: a folha de um depósito grande
      // passa de mil linhas, e abrir transação por linha é lentíssimo.
      if (estoques.length > 0) {
        await tx.contagemInventario.createMany({
          data: estoques.map((e) => ({
            empresaId,
            sessaoId: nova.id,
            estoqueId: e.id,
            produtoId: e.produtoId,
            produtoNome: e.produto.nome,
            unidade: e.produto.unidade ?? null,
            local: e.local ?? null,
            grupo: grupoRaiz(categorias, e.produto.categoriaId)?.nome ?? null,
            tipo: e.produto.tipoProduto?.nome ?? null,
            codigoBarras: e.produto.codigoBarras ?? null,
            sku: e.produto.sku ?? null,
            quantidadeSistema: e.quantidade,
          })),
        });
      }
      return nova;
    });

    await registrarAuditoria({
      usuarioId: req.user.id, empresaId, acao: 'CRIAR', entidade: 'SessaoInventario', entidadeId: sessao.id,
      valorNovo: { nome: sessao.nome, filial: filial.nome, cegas: sessao.cegas, itens: estoques.length, grupos: sessao.grupoNomes, tipos: sessao.tipoNomes },
      origem: 'MANUAL', ip: req.ip,
      contexto: `Inventario "${sessao.nome}" aberto em ${filial.nome} com ${estoques.length} item(ns)${sessao.grupoNomes.length ? ` dos grupos ${sessao.grupoNomes.join(', ')}` : ''}${sessao.tipoNomes.length ? ` dos tipos ${sessao.tipoNomes.join(', ')}` : ''}${sessao.cegas ? ' em visao cega' : ''}.`,
    });

    const completa = await carregarSessao(empresaId, sessao.id);
    return { sessao: paraSessaoDTO(completa) };
  });


  /** GET /estoque/inventarios/:id - retomar uma folha aberta. */
  app.get('/estoque/inventarios/:id', leitura, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const s = await carregarSessao(empresaId, req.params.id);
    if (!s) throw new ErroDeNegocio('Contagem nao encontrada nesta empresa.', 404);
    exigirSessaoVisivel(await limiteDoInventario(req, empresaId), s);
    return { sessao: paraSessaoDTO(s) };
  });

  /**
   * PUT /estoque/inventarios/:id/contagens - grava a contagem dos itens.
   *
   * Aceita `null` de proposito: quem esta no meio da contagem precisa voltar a
   * um item e deixar 'ainda nao contei'. E o que mantem NULL != ZERO.
   */
  app.put('/estoque/inventarios/:id/contagens', escrita, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const b = contarSchema.parse(req.body ?? {});
    const sessao = await prisma.sessaoInventario.findFirst({
      where: { id: req.params.id, empresaId },
      select: { id: true, status: true, nome: true, filialId: true },
    });
    if (!sessao) throw new ErroDeNegocio('Contagem nao encontrada nesta empresa.', 404);
    exigirSessaoVisivel(await limiteDoInventario(req, empresaId), sessao);
    if (!aceitaContagem(sessao.status)) {
      throw new ErroDeNegocio(`Esta contagem esta ${sessao.status === 'CONCLUIDA' ? 'concluida' : 'cancelada'} e nao aceita mais lancamentos.`, 409);
    }

    // Valida ANTES de gravar: uma folha com meia contagem salva e outra recusada
    // deixa o gestor sem saber em quais itens pode confiar.
    const validas: Array<{ estoqueId: string; quantidade: number | null; observacoes: string | null }> = [];
    for (const item of b.contagens) {
      const v = validarContagem(item.quantidade);
      if ('erro' in v) throw new ErroDeNegocio(`${item.estoqueId}: ${v.erro}`, 422);
      validas.push({ estoqueId: item.estoqueId, quantidade: v.valor, observacoes: item.observacoes ?? null });
    }

    const agora = new Date();
    const linhas = await prisma.contagemInventario.findMany({
      where: { empresaId, sessaoId: sessao.id, estoqueId: { in: validas.map((v) => v.estoqueId) } },
      select: { id: true, estoqueId: true },
    });
    const porEstoque = new Map(linhas.map((l) => [l.estoqueId, l.id]));
    for (const v of validas) {
      const id = porEstoque.get(v.estoqueId);
      if (!id) continue; // item que nao esta nesta folha
      await prisma.contagemInventario.update({
        where: { id },
        data: {
          quantidadeContada: v.quantidade,
          // `null` limpa tambem quem contou: um item que voltou para 'nao
          // contado' nao pode continuar exibindo o nome de quem contou antes.
          ...(v.quantidade === null
            ? { contadoPorId: null, contadoEm: null }
            : { contadoPorId: req.user.id, contadoEm: agora }),
          ...(v.observacoes !== null ? { observacoes: v.observacoes } : {}),
        },
      });
    }

    const completa = await carregarSessao(empresaId, sessao.id);
    return { sessao: paraSessaoDTO(completa) };
  });

  /**
   * POST /estoque/inventarios/:id/fechar - encerra a folha.
   *
   * Concluir com item pendente e recusado (409). Fechar com pendencia criaria
   * um registro de inventario que nao cobre o deposito, e e pior que nao
   * fechar: pareceria que a contagem terminou.
   */
  app.post('/estoque/inventarios/:id/fechar', fechar, async (req: any) => {
    const empresaId = empresaDoRequisicao(req);
    const b = fecharSchema.parse(req.body ?? {});
    const s = await prisma.sessaoInventario.findFirst({
      where: { id: req.params.id, empresaId },
      include: { contagens: { select: { quantidadeSistema: true, quantidadeContada: true, produtoId: true, estoqueId: true } } },
    });
    if (!s) throw new ErroDeNegocio('Contagem nao encontrada nesta empresa.', 404);
    exigirSessaoVisivel(await limiteDoInventario(req, empresaId), s);
    if (!podeMudarStatus(s.status, b.status)) {
      throw new ErroDeNegocio(`Esta contagem ja esta ${s.status} e nao muda de estado.`, 409);
    }
    const resumo = resumirSessao(s.contagens.map((contagem) => ({
      quantidadeSistema: Number(contagem.quantidadeSistema),
      quantidadeContada: contagem.quantidadeContada === null
        ? null
        : Number(contagem.quantidadeContada),
    })));
    if (b.status === 'CONCLUIDA' && !resumo.fechavel) {
      throw new ErroDeNegocio(
        resumo.total === 0
          ? 'Esta folha nao tem itens para concluir.'
          : `Faltam ${resumo.pendentes} item(ns) sem contar. Conclua a contagem ou cancele a folha.`,
        409,
      );
    }
    // Configurações › Estoque: divergência acima do limite só quem administra o estoque conclui.
    if (b.status === 'CONCLUIDA') {
      const limite = await parametroNumero(empresaId, 'estoque.divergenciaMaximaInventarioPct', s.filialId);
      if (limite > 0) {
        const pct = divergenciaPct(s.contagens.map((c) => ({ sistema: Number(c.quantidadeSistema), contada: c.quantidadeContada === null ? null : Number(c.quantidadeContada) })));
        if (pct > limite) {
          const adm = await prisma.permissao.findFirst({ where: { usuarioId: req.user.id, modulo: 'estoque', acao: 'administrar', permitido: true }, select: { id: true } });
          if (!adm) throw new ErroDeNegocio(`A contagem tem ${pct.toLocaleString('pt-BR')}% de diferença, acima do limite de ${limite.toLocaleString('pt-BR')}% (Configurações › Estoque). Peça a quem administra o estoque para concluir ou recontar.`, 403);
        }
      }
    }
    // AJUSTE AUTOMÁTICO AO CONCLUIR
    // ----------------------------
    // Concluir grava a diferença no estoque, como movimento de INVENTÁRIO de
    // cada item que não bateu, na mesma transação que fecha a folha: ou a
    // folha fecha com o estoque ajustado, ou nada muda. A diferença é a do
    // saldo congelado na abertura, aplicada sobre o saldo de agora (ver
    // `saldoAposAjuste`), para não apagar vendas feitas durante a contagem.
    const divergentes = b.status === 'CONCLUIDA'
      ? s.contagens.filter((c) => c.estoqueId && c.quantidadeContada !== null
        && Number(c.quantidadeContada) !== Number(c.quantidadeSistema))
      : [];
    const ajustes: Array<{ produtoId: string; de: number; para: number }> = [];
    const salva = await prisma.$transaction(async (tx) => {
      // Fecha só se ainda está ABERTA: dois cliques em "Concluir" não ajustam duas vezes.
      const fechou = await tx.sessaoInventario.updateMany({
        where: { id: s.id, empresaId, status: 'ABERTA' },
        data: {
          status: b.status,
          concluidoPorId: req.user.id,
          concluidoEm: new Date(),
          estoqueAjustado: b.status === 'CONCLUIDA',
          ...(b.observacoes !== undefined ? { observacoes: b.observacoes } : {}),
        },
      });
      if (fechou.count !== 1) throw new ErroDeNegocio('Esta contagem ja foi fechada por outra pessoa.', 409);
      if (divergentes.length) {
        const saldos = await travarEstoquesEmOrdem(tx, divergentes.map((c) => ({ filialId: s.filialId, produtoId: c.produtoId })));
        for (const c of divergentes) {
          const atual = saldos.get(`${s.filialId}:${c.produtoId}`);
          if (atual === undefined) continue; // linha de estoque removida depois da abertura
          const alvo = saldoAposAjuste(atual, Number(c.quantidadeSistema), Number(c.quantidadeContada));
          if (alvo === atual) continue;
          await aplicarMovimento(tx, {
            empresaId, filialId: s.filialId, produtoId: c.produtoId, usuarioId: req.user.id,
            tipo: 'INVENTARIO', quantidade: alvo, origem: 'MANUAL',
            motivo: `Inventário "${s.nome}": contado ${Number(c.quantidadeContada)}, sistema na abertura ${Number(c.quantidadeSistema)}`,
            documento: `INV-${s.id.slice(-8).toUpperCase()}`,
          });
          ajustes.push({ produtoId: c.produtoId, de: atual, para: alvo });
        }
      }
      return tx.sessaoInventario.findFirstOrThrow({ where: { id: s.id } });
    });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'SessaoInventario', entidadeId: salva.id,
      valorAnterior: { status: s.status },
      valorNovo: { status: salva.status, contados: resumo.contados, faltaram: resumo.faltaram, sobraram: resumo.sobraram, ajustes },
      origem: 'MANUAL', ip: req.ip,
      contexto: `Inventario "${s.nome}" ${salva.status === 'CONCLUIDA' ? `concluido; estoque ajustado em ${ajustes.length} item(ns)` : 'cancelado'}: ${resumo.contados}/${resumo.total} contados.`,
    });
    const completa = await carregarSessao(empresaId, s.id);
    return { sessao: paraSessaoDTO(completa), ajustados: ajustes.length };
  });
}