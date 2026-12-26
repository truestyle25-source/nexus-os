import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { valorDevolvido } from '../../lib/devolucoes.js';
import { metasComVendas } from '../../lib/metas-vendas.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { temPermissao } from '../../lib/permissoes.js';
import { CATEGORIA_ABATIMENTO } from '../../lib/crediario-no-caixa.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import { consultarIA } from './ia.service.js';
import { filialDoUsuario, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';
import { executarRegrasCadastradas, notificarDestinatarios, validarCorpoDeRegra } from './automacoes.service.js';

export async function iaRoutes(app: FastifyInstance): Promise<void> {
  const iaLimiter = createRateLimiter(20, 60_000); // 20 requests per minute
  
  // Seção 22 a 25 — Assistente de IA com cruzamento de dados e checagem de permissão
  const perguntarHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const { pergunta, message } = (req.body as { pergunta?: string; message?: string }) || {};
    const textoPergunta = (pergunta || message || '').trim();
    if (!textoPergunta) {
      throw new Error('Pergunta obrigatória');
    }

    const user = (req as any).user;
    const usuarioId = user.id;
    const empresaId = user.empresaId;

    const usuario = await prisma.usuario.findFirst({
      where: { id: usuarioId, empresaId },
      include: { permissoes: true },
    });

    const perms = usuario?.permissoes.filter((p: any) => p.permitido) || [];
    const isAdminSeed = perms.length === 0;
    const pode = (modulo: string, acao: string) =>
      isAdminSeed || perms.some((p: any) => p.modulo === modulo && p.acao === acao);

    let contextoDados = '';
    // Gerente de filial (ou usuário preso a uma filial): os números do contexto são só da filial dele.
    const limite = await filialDoUsuario(usuarioId, empresaId, GESTAO_RELATORIOS);
    try {
      if (pode('produtos', 'visualizar')) {
        const criticos = await prisma.produto.count({
          where: {
            empresaId,
            estoques: {
              some: {
                quantidade: { lte: 5 },
                ...(limite ? { filialId: limite } : {}),
              },
            },
          },
        });
        contextoDados += `\n- ESTOQUE: ${criticos} itens com estoque crítico (<= 5)`;
      }
      if (pode('vendas', 'visualizar')) {
        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);
        const vendasHoje = await prisma.venda.count({
          where: { empresaId, createdAt: { gte: hoje }, ...(limite ? { filialId: limite } : {}) },
        });
        contextoDados += `\n- VENDAS HOJE: ${vendasHoje}`;
      }
    } catch (err) {
      req.log.warn({ err }, 'Erro ao montar contexto para IA');
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const msg = `Olá! Sou a IA da NEXUS OS. Configure GEMINI_API_KEY no .env para respostas completas de IA. ${contextoDados}`;
      return reply.send({ resposta: msg, text: msg, fallback: true });
    }

    // A chamada ao modelo vive em `ia.service.ts` — o mesmo serviço que o
    // Radar usa, para não existirem duas copias do fetch/timeout divergentes.
    const systemPrompt = `${contextoDados}`;
    const chamada = await consultarIA(`Dados reais da empresa: ${systemPrompt}\n\nPergunta: ${textoPergunta}`, {
      papel: 'Você é o NEXUS, a IA do NEXUS OS, em português do Brasil, direta, empática e precisa.',
      temperatura: 0.7,
      maxTokens: 400,
    });

    if (!chamada.ok) {
      req.log.error({ motivo: chamada.motivo }, 'Gemini indisponível');
      const fallback = `Olá! Sou a IA da NEXUS OS. Não consegui consultar o Gemini agora (${chamada.motivo}). ${contextoDados || 'Tudo pronto para ajudar com estoque, finanças e vendas.'}`;
      return reply.status(502).send({ error: chamada.motivo, fallback: true, resposta: fallback, text: fallback });
    }
    const resposta = chamada.texto || 'Olá! Como posso ajudar?';

    // Registra histórico na ConversaIA
    try {
      await prisma.conversaIA.create({
        data: {
          empresaId,
          usuarioId,
          pergunta: textoPergunta,
          resposta,
          origem: 'IA',
        },
      });
    } catch (histErr) {
      req.log.warn({ err: histErr }, 'Falha ao salvar histórico ConversaIA (resposta mantida)');
    }

    return reply.send({ resposta, text: resposta, fallback: false });
  };

  app.post(
    '/ia/perguntar',
    { preHandler: [app.authenticate, await permissaoMiddleware('ia', 'visualizar'), iaLimiter] },
    perguntarHandler,
  );

  app.post(
    '/chat',
    { preHandler: [app.authenticate, await permissaoMiddleware('ia', 'visualizar'), iaLimiter] },
    perguntarHandler,
  );

  // Seção 26 — Central de Inteligência / Informação Cruzada
  app.get(
    '/ia/intelligence-center',
    { preHandler: [app.authenticate, await permissaoMiddleware('ia', 'visualizar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId;
      // Gerente de filial (ou usuário preso a uma filial): vendas, estoque e metas só da filial dele;
      // financeiro é da empresa inteira e fica de fora.
      const limite = await filialDoUsuario((req as any).user.id, empresaId, GESTAO_RELATORIOS);
      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);
      const amanha = new Date(hoje);
      amanha.setDate(amanha.getDate() + 1);
      const ontem = new Date(hoje);
      ontem.setDate(ontem.getDate() - 1);

      const doLimite = limite ? { filialId: limite } : {};
      const [vendasHoje, vendasOntem, estoques, financeiroHoje, metas, devolvidoHoje, devolvidoOntem] = await Promise.all([
        prisma.venda.findMany({
          where: { empresaId, createdAt: { gte: hoje, lt: amanha }, status: 'FINALIZADA', ...(limite ? { filialId: limite } : {}) },
          include: { itens: { select: { produtoId: true, quantidade: true } } },
        }),
        prisma.venda.findMany({
          where: { empresaId, createdAt: { gte: ontem, lt: hoje }, status: 'FINALIZADA', ...(limite ? { filialId: limite } : {}) },
        }),
        prisma.estoque.findMany({
          where: { empresaId, ...(limite ? { filialId: limite } : {}) },
          include: { produto: { select: { nome: true, estoqueMinimo: true, estoqueMaximo: true } }, filial: { select: { nome: true } } },
        }),
        limite ? Promise.resolve([]) : prisma.financeiro.findMany({
          where: { empresaId, status: { not: 'CANCELADO' }, createdAt: { gte: hoje, lt: amanha } },
        }),
        prisma.meta.findMany({
          where: { empresaId, ...doLimite },
        }),
        valorDevolvido(empresaId, { gte: hoje, lt: amanha }, doLimite),
        valorDevolvido(empresaId, { gte: ontem, lt: hoje }, doLimite),
      ]);
      const metasBaixas = (await metasComVendas(empresaId, metas)).filter((m) => Number(m.percentual) < 70);

      const baixoReal = estoques.filter((e) => e.quantidade <= e.produto.estoqueMinimo);
      const faturamentoOntem = vendasOntem.reduce((s, v) => s + Number(v.total), 0) - devolvidoOntem;
      const faturamentoHoje = vendasHoje.reduce((s, v) => s + Number(v.total), 0) - devolvidoHoje;
      const receitasHoje = financeiroHoje
        .filter((f) => f.tipo === 'RECEITA')
        .reduce((s, f) => s + Number(f.valor), 0);

      const oQueAconteceu = {
        vendasHoje: vendasHoje.length,
        faturamentoHoje,
        estoqueBaixo: baixoReal.length,
        receitasHoje,
      };

      const problemas = [
        ...baixoReal.map((e) => ({
          tipo: 'ESTOQUE_BAIXO',
          problema: `Produto ${e.produto.nome} abaixo do mínimo (${e.quantidade} <= ${e.produto.estoqueMinimo}) na filial ${e.filial.nome}`,
          possivelCausa: 'Volume recente de vendas ou reposição pendente',
          impacto: 'Risco de ruptura de estoque e perda de vendas',
          recomendacao: `Comprar ${Math.max(1, Number(e.produto.estoqueMaximo) - Number(e.quantidade))} unidades`,
        })),
        ...metasBaixas.map((m) => ({
          tipo: 'META_BAIXA',
          problema: `Meta ${m.tipo} (${m.periodo}) atingiu apenas ${Number(m.percentual).toFixed(1)}%`,
          possivelCausa: 'Ritmo de conversão abaixo do previsto para o período',
          impacto: 'Não cumprimento da meta estipulada',
          recomendacao: 'Analisar produtos mais vendidos e engajar a equipe comercial',
        })),
      ];

      /**
       * Oportunidades: o que os DADOS apontam, e só quando apontam.
       *
       * Antes eram DOIS textos fixos, escritos à mão e devolvidos sempre, para
       * qualquer empresa, sem consultar nada: "Produtos com giro alto" e
       * "Concentrar atendimentos nos períodos de maior faturamento". A tela
       * os listava como se fossem achados da análise cruzada, com contador e
       * tudo — número/insight decorativo é pior do que ausência dele, porque o
       * gestor cite "a IA identificou uma oportunidade" sem base nenhuma.
       *
       * Agora cada oportunidade nasce de um fato observável hoje:
       *   • giro real x cobertura de estoque (produto que VENDEU e está no
       *     mínimo é risco real de perda de venda, não sugestão genérica);
       *   • comparação de faturamento de hoje contra ontem, nos dois sentidos.
       * Sem base, a lista volta VAZIA e a tela já mostra "Nenhuma oportunidade
       * identificada." — que é a resposta honesta.
       */
      const vendidosHoje = new Map<string, number>();
      for (const v of vendasHoje) {
        for (const item of v.itens ?? []) {
          vendidosHoje.set(item.produtoId, (vendidosHoje.get(item.produtoId) ?? 0) + Number(item.quantidade));
        }
      }
      const giroEmRisco = estoques
        .filter((e) => (vendidosHoje.get(e.produtoId) ?? 0) > 0 && e.quantidade <= e.produto.estoqueMinimo)
        .map((e) => ({
          tipo: 'GIRO_EM_RISCO',
          descricao:
            `${e.produto.nome} vendeu ${vendidosHoje.get(e.produtoId)} unidade(s) hoje na filial ` +
            `${e.filial.nome} e está em ${e.quantidade} (mínimo ${e.produto.estoqueMinimo}): ` +
            `risco real de ruptura com demanda comprovada hoje.`,
        }));

      const oportunidades = [
        ...giroEmRisco,
        ...(faturamentoOntem > 0 && faturamentoHoje > faturamentoOntem
          ? [{
            tipo: 'RITMO_POSITIVO',
            descricao:
              `Faturamento de hoje (R$ ${faturamentoHoje.toFixed(2)}) está acima do de ontem ` +
              `(R$ ${faturamentoOntem.toFixed(2)}): o ritmo atual está rendendo e vale preservar ` +
              `a operação que o sustenta.`,
          }]
          : faturamentoOntem > 0
            ? [{
              tipo: 'RESSAO_VENDAS',
              descricao:
                `Faturamento de hoje (R$ ${faturamentoHoje.toFixed(2)}) está abaixo do de ontem ` +
                `(R$ ${faturamentoOntem.toFixed(2)}): vale investigar a causa antes que a queda ` +
                `se consolide.`,
            }]
            : []),
      ];

      const crescimento = faturamentoOntem
        ? ((faturamentoHoje - faturamentoOntem) / faturamentoOntem) * 100
        : 0;

      return {
        oQueAconteceu,
        oQueMudou: { crescimento },
        problemas,
        oportunidades,
        recomendacoes: problemas.map((p) => ({
          problema: p.problema,
          possivelCausa: p.possivelCausa,
          impacto: p.impacto,
          recomendacao: p.recomendacao,
        })),
      };
    },
  );

  // Seção 27 — Alertas
  app.get(
    '/alertas',
    // Permissões vindas do catálogo (permissoes-catalogo.ts): até aqui TODAS
    // as rotas abaixo usavam 'ia.*', deixando os módulos 'alertas',
    // 'notificacoes' e 'automacao' sem efeito — permissão concedida em
    // Usuários não liberava nem barrava nada.
    { preHandler: [app.authenticate, await permissaoMiddleware('alertas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId;
      return prisma.alerta.findMany({
        where: { empresaId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    },
  );

  // Auditoria P1-8 — pendências da operação, calculadas na hora (não viram linhas de alerta,
  // então 100 produtos zerados aparecem como UM aviso com o número e o atalho, e somem
  // sozinhos quando o problema é resolvido). Cada item diz o que está parado e para onde ir.
  app.get(
    '/alertas/pendencias',
    { preHandler: [app.authenticate, await permissaoMiddleware('alertas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId as string;
      const agora = new Date();
      const horasAtras = (h: number) => new Date(agora.getTime() - h * 3_600_000);
      const mesAtual = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}`;

      const [estoque] = await prisma.$queryRaw<Array<{ sem: bigint; baixo: bigint }>>`
        SELECT COUNT(*) FILTER (WHERE e.quantidade <= 0) AS sem,
               COUNT(*) FILTER (WHERE e.quantidade > 0 AND e.quantidade <= p."estoqueMinimo") AS baixo
          FROM "Estoque" e
          JOIN "Produto" p ON p.id = e."produtoId"
         WHERE e."empresaId" = ${empresaId} AND p.status = 'ATIVO' AND p."controlaEstoque"`;
      const [caixas, comandas, inventarios, metas, compras] = await Promise.all([
        prisma.caixa.findMany({
          where: { empresaId, status: 'ABERTO', abertoEm: { lt: horasAtras(16) } },
          select: { abertoEm: true },
          orderBy: { abertoEm: 'asc' },
        }),
        prisma.comanda.findMany({
          where: { empresaId, status: { in: ['ABERTA', 'FECHANDO'] }, abertaEm: { lt: horasAtras(12) } },
          select: { abertaEm: true },
          orderBy: { abertaEm: 'asc' },
        }),
        prisma.sessaoInventario.findMany({
          where: { empresaId, status: 'ABERTA', criadoEm: { lt: horasAtras(72) } },
          select: { criadoEm: true },
          orderBy: { criadoEm: 'asc' },
        }),
        prisma.meta.findMany({
          where: { empresaId, status: { not: 'PAUSADA' } },
        }),
        prisma.compra.findMany({
          where: { empresaId, status: { in: ['SOLICITADA', 'PEDIDO'] }, createdAt: { lt: horasAtras(24 * 7) } },
          select: { createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      const metasVencidas = (await metasComVendas(empresaId, metas)).filter((m) => m.status !== 'ATINGIDA' && Number(m.percentual) < 100 && /^\d{4}-\d{2}$/.test(m.periodo) && m.periodo < mesAtual);
      const dias = (d: Date) => Math.max(1, Math.floor((agora.getTime() - d.getTime()) / 86_400_000));
      const desde = (d: Date | undefined) => (d ? ` O mais antigo está assim há ${dias(d)} dia(s).` : '');

      const itens: Array<{ chave: string; prioridade: 'ALTA' | 'MEDIA'; quantidade: number; titulo: string; descricao: string; acao: string; link: string }> = [];
      const sem = Number(estoque?.sem ?? 0);
      const baixo = Number(estoque?.baixo ?? 0);
      if (sem > 0) itens.push({ chave: 'estoque_zerado', prioridade: 'ALTA', quantidade: sem, titulo: `${sem} produto(s) com estoque zerado`, descricao: 'Esses produtos não podem ser vendidos até receber mercadoria ou ajustar o saldo.', acao: 'Ver produtos zerados', link: '/estoque?status=RUPTURA' });
      if (baixo > 0) itens.push({ chave: 'estoque_baixo', prioridade: 'MEDIA', quantidade: baixo, titulo: `${baixo} produto(s) abaixo do mínimo`, descricao: 'Vale incluir na próxima compra.', acao: 'Ver produtos abaixo do mínimo', link: '/estoque?status=BAIXO' });
      if (caixas.length) itens.push({ chave: 'caixa_aberto', prioridade: 'ALTA', quantidade: caixas.length, titulo: `${caixas.length} caixa(s) aberto(s) há mais de 16 horas`, descricao: `Caixa esquecido aberto mistura o dinheiro de dias diferentes.${desde(caixas[0]?.abertoEm)}`, acao: 'Conferir e fechar o caixa', link: '/fluxo' });
      if (comandas.length) itens.push({ chave: 'mesa_aberta', prioridade: 'ALTA', quantidade: comandas.length, titulo: `${comandas.length} mesa(s) ou comanda(s) aberta(s) há mais de 12 horas`, descricao: `Pode ser conta não cobrada ou esquecida.${desde(comandas[0]?.abertaEm)}`, acao: 'Ver mesas abertas', link: '/mesas' });
      if (inventarios.length) itens.push({ chave: 'inventario_aberto', prioridade: 'MEDIA', quantidade: inventarios.length, titulo: `${inventarios.length} inventário(s) aberto(s) há mais de 3 dias`, descricao: `Enquanto o inventário não é concluído, o estoque não é ajustado.${desde(inventarios[0]?.criadoEm)}`, acao: 'Concluir ou cancelar o inventário', link: '/estoque?aba=inventario' });
      if (metasVencidas.length) itens.push({ chave: 'meta_vencida', prioridade: 'MEDIA', quantidade: metasVencidas.length, titulo: `${metasVencidas.length} meta(s) de meses passados não atingida(s)`, descricao: 'O prazo acabou. Encerre, pause ou crie a meta do mês atual.', acao: 'Revisar metas', link: '/metas' });
      if (compras.length) itens.push({ chave: 'compra_parada', prioridade: 'MEDIA', quantidade: compras.length, titulo: `${compras.length} compra(s) parada(s) há mais de 7 dias`, descricao: `Pedido sem confirmação nem recebimento.${desde(compras[0]?.createdAt)}`, acao: 'Ver compras', link: '/compras' });
      return { geradoEm: agora.toISOString(), itens };
    },
  );

  // Auditoria P1-8 — o alerta agora pode ser resolvido ou dispensado (antes só se lia).
  app.patch(
    '/alertas/:id',
    { preHandler: [app.authenticate, await permissaoMiddleware('alertas', 'editar')] },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { id } = req.params as { id: string };
      const empresaId = (req as any).user.empresaId as string;
      const corpo = (req.body ?? {}) as { status?: string };
      if (corpo.status !== 'LIDO' && corpo.status !== 'RESOLVIDO' && corpo.status !== 'ABERTO') {
        return reply.code(400).send({ error: 'Status inválido. Use RESOLVIDO, LIDO ou ABERTO.' });
      }
      const r = await prisma.alerta.updateMany({ where: { id, empresaId }, data: { status: corpo.status } });
      if (!r.count) return reply.code(404).send({ error: 'Alerta não encontrado.' });
      return prisma.alerta.findFirst({ where: { id, empresaId } });
    },
  );

  // Seção 28 — Central de Notificações
  // N4 — cada usuário sempre vê as notificações endereçadas a ELE (o sininho do topo), mesmo
  // sem a permissão "notificações". Os avisos gerais (sem destinatário) continuam só para quem
  // tem "notificações: visualizar".
  app.get(
    '/notificacoes',
    { preHandler: [app.authenticate] },
    async (req: FastifyRequest) => {
      const user = (req as any).user;
      const veGerais = await temPermissao(user.id, 'notificacoes', 'visualizar');
      return prisma.notificacao.findMany({
        where: {
          empresaId: user.empresaId,
          OR: veGerais ? [{ usuarioId: null }, { usuarioId: user.id }] : [{ usuarioId: user.id }],
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    },
  );

  app.post(
    '/notificacoes/:id/lida',
    { preHandler: [app.authenticate] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      // N4 — a própria notificação qualquer um marca como lida; aviso geral exige "notificações: editar".
      const editaGerais = await temPermissao(user.id, 'notificacoes', 'editar');
      const notificacao = await prisma.notificacao.findFirst({
        where: {
          id,
          empresaId: user.empresaId,
          OR: editaGerais ? [{ usuarioId: null }, { usuarioId: user.id }] : [{ usuarioId: user.id }],
        },
      });
      if (!notificacao) throw new Error('Notificação não encontrada.');
      return prisma.notificacao.update({
        where: { id: notificacao.id },
        data: { lida: true },
      });
    },
  );

  // Seção 29 — Regras de Automação
  app.get(
    '/automacao/regras',
    { preHandler: [app.authenticate, await permissaoMiddleware('automacao', 'visualizar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId;
      // Mesma ordem de /alertas e /notificacoes (mais recente primeiro). Sem
      // orderBy a ordem era a do banco e a regra recém-criada mudava de
      // posição no reload, contradizendo o toast de "Regra criada".
      return prisma.regraAutomacao.findMany({
        where: { empresaId },
        orderBy: { createdAt: 'desc' },
      });
    },
  );

  app.post(
    '/automacao/regras',
    { preHandler: [app.authenticate, await permissaoMiddleware('automacao', 'criar')] },
    async (req: FastifyRequest) => {
      // Payload validado antes do Prisma: antes, `req.body as any` sem nome
      // gerava PrismaClientValidationError e o gestor via HTTP 500.
      const { nome, condicao, acao } = validarCorpoDeRegra(req.body);
      const empresaId = (req as any).user.empresaId;
      // Quem cria é o usuário, não o motor: `origem` aparece no card da regra
      // e `AUTOMATICO` mentia sobre quem mandou.
      return prisma.regraAutomacao.create({
        data: { empresaId, nome, condicao, acao, origem: 'MANUAL' },
      });
    },
  );

  // Motor SE/ENTÃO — Execução de Regras Automáticas
  app.post(
    '/automacao/executar',
    { preHandler: [app.authenticate, await permissaoMiddleware('automacao', 'criar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId;
      const alertasCriados: any[] = [];

      // 1) Regras cadastradas na aba Alertas. Rodam ANTES das verificações
      // fixas: quando as duas enxergam o mesmo fato, o alerta nasce com a
      // severidade/parâmetro que o usuário escolheu e a fixa deduplica.
      const { regrasExecutadas, regrasIgnoradas, alertas: alertasDaRegra } =
        await executarRegrasCadastradas(empresaId);
      alertasCriados.push(...alertasDaRegra);
      if (regrasIgnoradas > 0) {
        req.log.warn(
          { regrasIgnoradas },
          'Regras de automação ignoradas por condição fora do formato aceito',
        );
      }

      // 2) SE estoque < mínimo ENTÃO gerar alerta
      const estoques = await prisma.estoque.findMany({
        where: { empresaId },
        include: { produto: true, filial: true },
      });
      for (const est of estoques) {
        if (Number(est.quantidade) <= Number(est.produto.estoqueMinimo)) {
          const tipoEstoque = Number(est.quantidade) === 0 ? 'ESTOQUE_ZERADO' : 'ESTOQUE_BAIXO';
          const existente = await prisma.alerta.findFirst({
            where: {
              empresaId,
              tipo: tipoEstoque,
              entidade: 'Produto',
              entidadeId: est.produtoId,
              status: 'ABERTO',
            },
          });
          if (!existente) {
            const alerta = await prisma.alerta.create({
              data: {
                empresaId,
                tipo: tipoEstoque,
                prioridade: Number(est.quantidade) === 0 ? 'CRITICA' : 'ALTA',
                titulo: `${Number(est.quantidade) === 0 ? 'Estoque zerado' : 'Estoque baixo'}: ${est.produto.nome}`,
                descricao: `Saldo de ${est.quantidade} un. na filial ${est.filial.nome} (mínimo: ${est.produto.estoqueMinimo})`,
                entidade: 'Produto',
                entidadeId: est.produtoId,
                origem: 'AUTOMATICO',
              },
            });
            alertasCriados.push(alerta);
            await notificarDestinatarios(empresaId, {
              tipo: tipoEstoque,
              prioridade: Number(est.quantidade) === 0 ? 'CRITICA' : 'ALTA',
              titulo: alerta.titulo,
              mensagem: alerta.descricao,
              link: '/produtos',
              filialId: est.filialId,
            });
          }
        }

        // Validade próxima (<= 7 dias)
        if (est.produto.validade) {
          const dias = (new Date(est.produto.validade).getTime() - Date.now()) / (1000 * 60 * 60 * 24);
          if (dias <= 7 && dias >= 0) {
            const existente = await prisma.alerta.findFirst({
              where: {
                empresaId,
                tipo: 'VALIDADE',
                entidade: 'Produto',
                entidadeId: est.produtoId,
                status: 'ABERTO',
              },
            });
            if (!existente) {
              const alerta = await prisma.alerta.create({
                data: {
                  empresaId,
                  tipo: 'VALIDADE',
                  prioridade: 'ALTA',
                  titulo: `Validade próxima: ${est.produto.nome}`,
                  descricao: `Vence em aproximadamente ${Math.ceil(dias)} dia(s)`,
                  entidade: 'Produto',
                  entidadeId: est.produtoId,
                  origem: 'AUTOMATICO',
                },
              });
              alertasCriados.push(alerta);
            }
          }
        }
      }

      // SE meta < 70% ENTÃO gerar alerta
      const metas = await metasComVendas(empresaId, await prisma.meta.findMany({ where: { empresaId } }));
      for (const meta of metas) {
        if (Number(meta.percentual) < 70 && Number(meta.percentual) > 0) {
          const existente = await prisma.alerta.findFirst({
            where: {
              empresaId,
              tipo: 'META_BAIXA',
              entidade: 'Meta',
              entidadeId: meta.id,
              status: 'ABERTO',
            },
          });
          if (!existente) {
            const alerta = await prisma.alerta.create({
              data: {
                empresaId,
                tipo: 'META_BAIXA',
                prioridade: 'MEDIA',
                titulo: `Meta abaixo de 70%: ${meta.tipo} (${meta.periodo})`,
                descricao: `Meta atingiu apenas ${Number(meta.percentual).toFixed(1)}%`,
                entidade: 'Meta',
                entidadeId: meta.id,
                origem: 'AUTOMATICO',
              },
            });
            alertasCriados.push(alerta);
          }
        }
      }

      // SE despesa diária subir > 30% acima da média dos últimos 7 dias
      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);
      const despesasHoje = await prisma.financeiro.findMany({
        where: { empresaId, tipo: 'DESPESA', status: { not: 'CANCELADO' }, categoria: { not: CATEGORIA_ABATIMENTO }, createdAt: { gte: hoje } },
      });
      const totalDespesasHoje = despesasHoje.reduce((s, f) => s + Number(f.valor), 0);

      const seteDiasAtras = new Date();
      seteDiasAtras.setDate(seteDiasAtras.getDate() - 7);
      const despesas7dias = await prisma.financeiro.findMany({
        where: { empresaId, tipo: 'DESPESA', status: { not: 'CANCELADO' }, categoria: { not: CATEGORIA_ABATIMENTO }, createdAt: { gte: seteDiasAtras, lt: hoje } },
      });
      const diasComDados = new Set(despesas7dias.map((f) => new Date(f.createdAt).toISOString().slice(0, 10))).size;
      const media7dias = diasComDados ? despesas7dias.reduce((s, f) => s + Number(f.valor), 0) / diasComDados : 0;

      if (media7dias && totalDespesasHoje > media7dias * 1.3) {
        const existente = await prisma.alerta.findFirst({
          where: {
            empresaId,
            tipo: 'DESPESA_ALTA',
            status: 'ABERTO',
            createdAt: { gte: hoje },
          },
        });
        if (!existente) {
          const alerta = await prisma.alerta.create({
            data: {
              empresaId,
              tipo: 'DESPESA_ALTA',
              prioridade: 'ALTA',
              titulo: 'Aumento expressivo de despesas',
              descricao: `Despesas de hoje (R$ ${totalDespesasHoje.toFixed(2)}) superam em 30% a média dos últimos 7 dias (R$ ${media7dias.toFixed(2)})`,
              origem: 'AUTOMATICO',
            },
          });
          alertasCriados.push(alerta);
        }
      }

      return {
        executado: true,
        alertasCriados: alertasCriados.length,
        alertas: alertasCriados,
        regrasExecutadas,
        regrasIgnoradas,
        motor: 'SE/ENTÃO Seção 29',
      };
    },
  );

  // Seção 29 / Débito Técnico #11 — Alerta para Compras Paradas
  app.post(
    '/automacao/executar-compras-paradas',
    { preHandler: [app.authenticate, await permissaoMiddleware('automacao', 'criar')] },
    async (req: FastifyRequest) => {
      const empresaId = (req as any).user.empresaId;
      const cincoDiasAtras = new Date();
      cincoDiasAtras.setDate(cincoDiasAtras.getDate() - 5);

      const comprasParadas = await prisma.compra.findMany({
        where: {
          empresaId,
          status: { in: ['SOLICITADA', 'PEDIDO'] },
          createdAt: { lt: cincoDiasAtras },
        },
        include: { fornecedor: { select: { nome: true } }, filial: { select: { nome: true } } },
      });

      const alertasCriados: any[] = [];
      for (const compra of comprasParadas) {
        const existente = await prisma.alerta.findFirst({
          where: {
            empresaId,
            tipo: 'COMPRA_PENDENTE',
            entidade: 'Compra',
            entidadeId: compra.id,
            status: 'ABERTO',
          },
        });
        if (!existente) {
          const fornecedorNome = compra.fornecedor?.nome ? ` do fornecedor ${compra.fornecedor.nome}` : '';
          const filialNome = compra.filial?.nome ? ` para a filial ${compra.filial.nome}` : '';
          const alerta = await prisma.alerta.create({
            data: {
              empresaId,
              tipo: 'COMPRA_PENDENTE',
              prioridade: 'ALTA',
              titulo: `Compra parada há mais de 5 dias: Pedido #${compra.id.slice(-6)}`,
              descricao: `Pedido em status ${compra.status}${fornecedorNome}${filialNome}, criado em ${compra.createdAt.toLocaleDateString('pt-BR')}, sem confirmação nem recebimento.`,
              entidade: 'Compra',
              entidadeId: compra.id,
              origem: 'AUTOMATICO',
            },
          });
          alertasCriados.push(alerta);

          await notificarDestinatarios(empresaId, {
            tipo: 'COMPRA_PENDENTE',
            prioridade: 'ALTA',
            titulo: alerta.titulo,
            mensagem: alerta.descricao,
            link: '/compras',
            filialId: compra.filialId,
          });
        }
      }

      return {
        executado: true,
        alertasCriados: alertasCriados.length,
        alertas: alertasCriados,
      };
    },
  );
}
