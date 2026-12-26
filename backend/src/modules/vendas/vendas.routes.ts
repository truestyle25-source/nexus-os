import { devolverValesDaVenda, usarValesNaVenda } from '../roupas/roupas.service.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import type { FormaPagamento } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { emitirNfceAposVenda, cancelarDocumento } from '../fiscal/nfce.service.js';
import { cancelarCrediarioDaVenda, criarCrediarioDaVenda } from '../roupas/crediario.service.js';
import { calcularPromocoesMercado } from '../mercado/promocoes-mercado.js';
import { carregarRegrasPromocionais } from '../mercado/promocoes-mercado.service.js';
import { carregarPromocoesClube, dividirLinhaPeloClube, valorBeneficioClube, distribuirBeneficio } from '../clube/preco-clube-pdv.js';
import { temPermissao } from '../../lib/permissoes.js';
import { aplicarMovimento, baixarVendaEmLote, travarEstoquesEmOrdem } from '../estoque/estoque.service.js';
import { converterParaUnidadeBaseVenda } from '../estoque/conversao.service.js';
import { NaoEncontrado, Conflito, ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { adquirirIdempotencia, concluirIdempotencia, liberarIdempotenciaParaReenvio, ehRejeicaoNaoDefinitiva, IdempotenciaJaConcluida } from '../../lib/idempotencia.js';
import { comRetryDeConcorrencia } from '../../lib/retry-concorrencia.js';
import { classificarErro } from '../../lib/resposta-erro.js';
import { filialDoUsuario, exigirFilialPermitida, filtroDeFilial, GESTAO_PDV_VENDAS } from '../../lib/escopo-filial.js';
import { lerAutorizacaoSupervisor, consumirAutorizacao, supervisorAindaPode, ehSupervisorDeCaixa } from '../pdv/autorizacao-supervisor.js';
import { dataNoFuso, dataOperacionalDate } from '../../lib/fuso.js';
import { devolucoesDoPeriodo, devolvidoPor } from '../../lib/devolucoes.js';
import { cartaoDisponivel, mensagemCartaoSemProvedor, mensagemPixProviderIndisponivel, pixDisponivel, verificarCartaoParaVenda, verificarPagamentoPix } from '../payments/pixProvider.js';
import { expandirKitParaVenda, produtoEhTipoKit } from '../produtos/kit.service.js';
import { reservadoPeloClube } from '../clube/loja-clube.service.js';
import { devolverPixDaVenda, situacaoPixDaVenda, type ResultadoDevolucaoPix } from '../payments/pix-devolucao.js';
import { linhasDaComanda, produtoTaxaServico, totaisDaConta, type EscolhaFeita } from '../comandas/comandas.service.js';
import { conferirPagamentoDaVenda } from '../comandas/monitor-mesa.service.js';
import { parametroNumero } from '../parametros/parametros.service.js';

// ============================================================================
// ARREDONDAMENTO MONETÁRIO (integridade financeira — Regra 4.3).
//
// Cálculos em ponto flutuante puro (preço * qtd, soma de itens) acumulam ruído
// binário: 0.1*3 = 0.30000000000000004, 29.9*3 = 89.69999999999999. Esse ruído
// (a) distorce o total/subtotal gravados e (b) pode reprovar uma venda legítima
// na conferência do pagamento. Toda grandeza monetária é normalizada para 2
// casas DECIMAIS antes de comparar ou persistir.
// ============================================================================
const EPSILON_MONETARIO = 1e-9;
function arred2(n: number): number {
  return Math.round((n + (n >= 0 ? EPSILON_MONETARIO : -EPSILON_MONETARIO)) * 100) / 100;
}
function difere(a: number, b: number): boolean {
  return Math.abs(a - b) > EPSILON_MONETARIO;
}

// ============================================================================
// FASE 2 PDV PRO — Alçadas de desconto (regra de negócio NO BACKEND).
//
// Os limites NÃO ficam no frontend. O PDV pode exibir as faixas, mas quem
// decide é esta tabela, aplicada na transação da venda. Um desconto acima da
// alçada do operador é rejeitado com 403 antes de gravar qualquer coisa.
//
// percentual é sobre o SUBTOTAL (soma dos itens). O valor exige a permissão
// listada; a primeira faixa casada é a aplicada. `qualquer` = perfil de
// terminal (vendas/pdv criar) já passa — é o operador de caixa comum.
//
// Ajuste aqui para refletir a política da empresa; isto é fonte única.
// ============================================================================
/** Motivo mínimo exigido do operador de PDV ao cancelar uma venda. */
export const MOTIVO_MINIMO_CANCELAMENTO = 10;

export const ALCADAS_DESCONTO: Array<{ ate: number; permissoes: Array<{ modulo: string; acao: string }>; rotulo: string }> = [
  { ate: 10, permissoes: [{ modulo: 'vendas', acao: 'criar' }, { modulo: 'pdv', acao: 'criar' }], rotulo: 'operador' },
  // `pdv:editar` NÃO entra aqui: é a permissão que todo operador de caixa
  // precisa para sangria e fechamento, e por isso dava a qualquer caixa a
  // alçada de gerente (até 100% de desconto). As faixas usam permissões
  // próprias; quem tem a do gerente também cobre a faixa do supervisor.
  { ate: 30, permissoes: [{ modulo: 'vendas', acao: 'desconto_supervisor' }, { modulo: 'vendas', acao: 'desconto_gerente' }, { modulo: 'vendas', acao: 'desconto' }, { modulo: 'vendas', acao: 'editar' }, { modulo: 'vendas', acao: 'gerente' }], rotulo: 'supervisor' },
  { ate: 100, permissoes: [{ modulo: 'vendas', acao: 'desconto_gerente' }, { modulo: 'vendas', acao: 'desconto' }, { modulo: 'vendas', acao: 'gerente' }], rotulo: 'gerente' },
];

/**
 * Faixas de alçada da empresa/filial: os limites do operador e do supervisor
 * vêm de Configurações › PDV (padrão 10% e 30%, os valores de antes).
 */
export async function alcadasDaEmpresa(empresaId: string, filialId?: string | null) {
  const [operador, supervisor] = await Promise.all([
    parametroNumero(empresaId, 'pdv.descontoMaxOperadorPct', filialId),
    parametroNumero(empresaId, 'pdv.descontoMaxSupervisorPct', filialId),
  ]);
  return faixasComLimites(operador, Math.max(operador, supervisor));
}

export function faixasComLimites(operador: number, supervisor: number): typeof ALCADAS_DESCONTO {
  return [
    { ...ALCADAS_DESCONTO[0], ate: operador },
    { ...ALCADAS_DESCONTO[1], ate: supervisor },
    ALCADAS_DESCONTO[2],
  ];
}

/** Descobre a alçada necessária e valida se o usuário a possui. */
async function validarAlcadaDesconto(
  usuarioId: string,
  desconto: number,
  subtotal: number,
  db: Prisma.TransactionClient | typeof prisma = prisma,
  supervisorId?: string | null,
  faixas: typeof ALCADAS_DESCONTO = ALCADAS_DESCONTO,
): Promise<string | null> {
  if (subtotal <= 0 || desconto <= 0) return null;
  const pct = (desconto / subtotal) * 100;
  const faixa = faixas.find((f) => pct <= f.ate);
  const necessarias = faixa?.permissoes ?? faixas[faixas.length - 1].permissoes;
  const rotulo = faixa?.rotulo ?? 'gerente';
  const concedida = await db.permissao.findFirst({
    where: { usuarioId, permitido: true, OR: necessarias },
    select: { id: true },
  });
  if (concedida) return null;
  // Autorização do supervisor no balcão: a alçada é conferida nas permissões
  // DELE, agora (não no momento em que a autorização foi emitida).
  if (supervisorId) {
    const doSupervisor = await db.permissao.findFirst({
      where: { usuarioId: supervisorId, permitido: true, OR: necessarias },
      select: { id: true },
    });
    if (doSupervisor) return supervisorId;
    throw new ErroDeNegocio(`O supervisor que autorizou não tem alçada de ${rotulo} para ${pct.toFixed(1)}% de desconto.`, 403);
  }
  throw new ErroDeNegocio(
    `Desconto de ${pct.toFixed(1)}% exige autorização de ${rotulo}. Solicite a um responsável.`,
    403,
  );
}
import {
  FORMAS_PAGAMENTO,
  STATUS_VENDA,
  contarCanceladasEstornos,
  montarWhereVendas,
  normalizarContagemPorStatus,
  variacaoPercentual,
} from './vendas.filtros.js';
import { zDataOuInstante } from '../../lib/data-calendario.js';


const origemSchema = z.enum(['MANUAL', 'IMPORTADO', 'API', 'AUTOMATICO', 'PDV', 'PONTO', 'INTEGRACAO', 'IA']);
const formaPagamentoSchema = z.enum(FORMAS_PAGAMENTO);

// Seção 6: "pode acessar vendas sem ver custos" — VendaItem guarda
// custoUnitario (é dado de custo, igual ao Produto.custo). Sem
// custos.visualizar, o campo some da resposta — mesmo padrão já usado em
// produtos.routes.ts (ocultarCusto), só que nunca tinha sido aplicado
// aqui. Isso fecha um vazamento real: antes desta rodada, qualquer
// usuário com vendas.visualizar via o custo de cada item vendido.
function ocultarCustoDosItens<T extends { itens: Array<Record<string, unknown>> }>(venda: T, podeVerCusto: boolean): T {
  if (podeVerCusto) return venda;
  return {
    ...venda,
    itens: venda.itens.map((item) => {
      const { custoUnitario: _custoUnitario, ...resto } = item;
      return resto;
    }),
  };
}
// `Venda.funcionarioId` é apenas o id do usuário que vendeu (não existe
// relação declarada no schema), então o nome do vendedor é resolvido numa
// consulta extra — mesmo padrão já usado em pdv.routes.ts para os nomes de
// produto. É isso que permite a coluna "Vendedor" e o filtro por vendedor da
// aba Vendas existirem sem inventar nome.
async function nomesDeVendedores(
  empresaId: string,
  ids: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const unicos = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (unicos.length === 0) return new Map<string, string>();
  const usuarios = await prisma.usuario.findMany({
    where: { id: { in: unicos }, empresaId },
    select: { id: true, nome: true },
  });
  return new Map(usuarios.map((u) => [u.id, u.nome]));
}


export async function vendasRoutes(app: FastifyInstance): Promise<void> {
  // Consulta prévia da alçada: o PDV pergunta ANTES de registrar a venda se o
  // desconto cabe na alçada do operador, e abre a janela do supervisor se não
  // couber. Não decide nada: POST /vendas continua validando de novo.
  app.get(
    '/vendas/alcada-desconto',
    { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'vendas', acao: 'criar' }, { modulo: 'pdv', acao: 'criar' }])] },
    async (req: FastifyRequest) => {
      const user = (req as any).user;
      const { desconto, subtotal, filialId } = z.object({ desconto: z.coerce.number().min(0), subtotal: z.coerce.number().positive(), filialId: z.string().max(60).optional() }).parse(req.query);
      try {
        await validarAlcadaDesconto(user.id, desconto, subtotal, prisma, null, await alcadasDaEmpresa(user.empresaId, filialId));
        return { permitido: true };
      } catch (e) {
        if (e instanceof ErroDeNegocio) return { permitido: false, mensagem: e.message };
        throw e;
      }
    },
  );

  app.get(
    '/vendas',
    { preHandler: [app.authenticate, await permissaoMiddleware('vendas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const user = (req as any).user;
      const query = z
        .object({
          filialId: z.string().optional(),
          clienteId: z.string().optional(),
          funcionarioId: z.string().optional(),
          status: z.enum(STATUS_VENDA).optional(),
          formaPagamento: formaPagamentoSchema.optional(),
          busca: z.string().trim().min(1).max(120).optional(),
          de: zDataOuInstante().optional(),
          ate: zDataOuInstante().optional(),
          take: z.coerce.number().int().min(1).max(1000).default(50),
          skip: z.coerce.number().int().min(0).default(0),
        })
        .parse(req.query);
      // P3 — usuário limitado à filial só lista a própria filial.
      query.filialId = filtroDeFilial(await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS), query.filialId);
      // Regra de filtro vive em vendas.filtros.ts (pura e testada).
      const where = montarWhereVendas(user.empresaId, query);
      const podeVerCusto = await temPermissao(user.id, 'custos', 'visualizar');
      const [vendas, total] = await Promise.all([
        prisma.venda.findMany({ where, include: { itens: true, cliente: true }, orderBy: { createdAt: 'desc' }, take: query.take, skip: query.skip }),
        prisma.venda.count({ where }),
      ]);
      const vendedores = await nomesDeVendedores(user.empresaId, vendas.map((v) => v.funcionarioId));
      return {
        vendas: vendas.map((v) => ({
          ...ocultarCustoDosItens(v, podeVerCusto),
          vendedorNome: v.funcionarioId ? vendedores.get(v.funcionarioId) ?? null : null,
        })),
        total,
        take: query.take,
        skip: query.skip,
      };
    },
  );

  app.get(
    '/vendas/idempotencia/:key',
    { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'vendas', acao: 'visualizar' }, { modulo: 'pdv', acao: 'criar' }])] },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { key } = req.params as { key: string };
      const user = (req as any).user;
      const registro = await prisma.idempotencyKey.findFirst({
        where: { empresaId: user.empresaId, operadorId: user.id, key },
        select: { status: true, vendaId: true, responseStatus: true, updatedAt: true },
      });
      if (!registro) return reply.status(404).send({ error: 'Chave de idempotência não encontrada.' });
      // P2 — rejeição 5xx gravada por versões anteriores não é desfecho
      // definitivo: o PDV deve reenviar com a mesma chave, não desistir da venda.
      if (ehRejeicaoNaoDefinitiva(registro)) return { status: 'PROCESSANDO', vendaId: registro.vendaId, responseStatus: null, updatedAt: registro.updatedAt };
      return registro;
    },
  );

  app.get(
    '/vendas/:id',
    { preHandler: [(app as any).authenticate, await permissaoMiddleware('vendas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      const limiteFilial = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
      const venda = await prisma.venda.findFirst({ where: { id, empresaId: user.empresaId, ...(limiteFilial ? { filialId: limiteFilial } : {}) }, include: { itens: true, cliente: true } });
      if (!venda) throw NaoEncontrado('Venda não encontrada nesta empresa.');
      const podeVerCusto = await temPermissao(user.id, 'custos', 'visualizar');
      // Mesmo enriquecimento do GET /vendas: o detalhe da venda (drawer) mostra
      // o vendedor, e `funcionarioId` sozinho não é legível para o usuário.
      const vendedores = await nomesDeVendedores(user.empresaId, [venda.funcionarioId]);
      return {
        ...ocultarCustoDosItens(venda, podeVerCusto),
        vendedorNome: venda.funcionarioId ? vendedores.get(venda.funcionarioId) ?? null : null,
      };
    },
  );

  // P2 — tetos das colunas (Decimal) da venda. Acima deles o banco estourava
  // com erro 500 ("numeric field overflow"); agora a venda é recusada com 422.
  const LIMITE_QUANTIDADE_ITEM = 99_999_999; // VendaItem/EstoqueMovimentacao.quantidade Decimal(14,3), com folga para o saldo
  const LIMITE_DESCONTO_ITEM = 99_999_999.99; // VendaItem.desconto Decimal(10,2)
  const LIMITE_VALOR_VENDA = 9_999_999_999.99; // Venda.total/subtotal, VendaItem.total, VendaPagamento.valor Decimal(12,2)
  const itensSchema = z
    .array(z.object({ produtoId: z.string(), quantidade: z.number().positive().max(LIMITE_QUANTIDADE_ITEM, { message: 'Quantidade acima do limite permitido.' }).refine((q) => Math.abs(q * 1000 - Math.round(q * 1000)) < 1e-6, { message: "Quantidade com no máximo 3 casas decimais." }), desconto: z.number().min(0).max(LIMITE_DESCONTO_ITEM, { message: 'Desconto do item acima do limite permitido.' }).default(0) }))
    .min(1);

  app.post(
    '/vendas',
    // `pdv:criar` entra na lista porque o PDV é um TERMINAL DE VENDA: quem
    // opera o balcão precisa registrar a venda, e é isso que esta rota faz.
    // Antes ela exigia só `vendas:criar`, então o perfil correto do PDV — o
    // caixa, que recebe permissões granulares de `pdv:*` — recebia 403 em
    // toda venda: o módulo inteiro era inútil para quem deveria usá-lo.
    //
    // Isto NÃO amplia poder: `pdv:criar` já permite vender pelo PDV, e esta
    // rota é exatamente o que o PDV chama. A diferença é só que agora o
    // caminho existe para quem tem a permissão do terminal, em vez de exigir
    // também a do módulo de vendas.
    { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'vendas', acao: 'criar' }, { modulo: 'pdv', acao: 'criar' }])] },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const user = (req as any).user;
      const data = z
        .object({
          filialId: z.string(),
          setorId: z.string().optional(),
          clienteId: z.string().optional(),
          formaPagamento: formaPagamentoSchema.default('DINHEIRO'),
          // Quantas parcelas o cliente combinou. O PDV oferece 1x a 6x no
          // cartão de crédito e o cupom impresso já mostrava "3x" — mas o
          // número nunca era enviado nem gravado, então o comprovando do
          // cliente afirmava um parcelamento inexistente. Limitado a 1..12
          // porque acima disso é sempre erro de digitação.
          parcelas: z.number().int().min(1).max(12).default(1),
          desconto: z.number().min(0).max(LIMITE_VALOR_VENDA, { message: 'Desconto acima do limite permitido.' }).default(0),
          itens: itensSchema,
          origem: origemSchema.default('MANUAL'),
          pdvId: z.string().optional(),
          caixaId: z.string().optional(), // PDV: turno de caixa que fecha a venda
          // Fase 4 · plano 4 — venda de um pedido do NEXUS CLUB: cobra os preços gravados no pedido.
          pedidoClubeId: z.string().max(40).optional(),
          // D2/D3 (SIM-C) — venda da conta de uma mesa/comanda: confere os itens com a conta, cobra a
          // taxa de serviço da conta (se o cliente aceitou) e dá a mesa como paga na mesma transação.
          comandaId: z.string().max(40).optional(),
          // 10/12 — divisão da conta por item: só estes itens da mesa (a mesa continua aberta
          // até todos os itens serem pagos). Ausente = a conta inteira (o que falta pagar).
          comandaItemIds: z.array(z.string().min(1).max(40)).min(1).max(300).optional(),
          cobrarTaxaServico: z.boolean().default(true),
          // 26/12 — venda de uma conta paga com PIX no monitor da mesa (Mesas › Garçom › Registrar venda).
          pagamentoMesaId: z.string().max(40).optional(),
          // Etapa E (roupas): quem atendeu (comissão). Ausente = quem operou o caixa.
          vendedorId: z.string().max(40).optional(),
          // FASE 2 — pagamento misto (ex.: parte dinheiro + parte PIX). Quando
          // ausente, a venda segue com forma única (compatível com o PDV atual
          // e com a aba Vendas). A soma precisa bater EXATAMENTE com o total.
          pagamentos: z
            .array(z.object({ forma: formaPagamentoSchema, valor: z.number().positive().max(LIMITE_VALOR_VENDA, { message: 'Valor de pagamento acima do limite permitido.' }), referencia: z.string().optional(), valorRecebido: z.number().positive().max(LIMITE_VALOR_VENDA, { message: 'Valor recebido acima do limite permitido.' }).optional() }))
            .min(1)
            .optional(),
        })
        .parse(req.body);

      // P3 — usuário limitado à filial só vende na própria filial.
      // Desempenho: as três leituras abaixo são independentes e saem juntas
      // (antes, uma depois da outra). As conferências continuam na mesma
      // ordem: um erro de filial não permitida aparece antes de qualquer outro.
      const [escopoFilial, filialDepositoLida, faixasLidas] = await Promise.allSettled([
        filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS),
        prisma.filial.findFirst({ where: { id: data.filialId, empresaId: user.empresaId }, select: { deposito: true } }),
        alcadasDaEmpresa(user.empresaId, data.filialId),
      ]);
      const valorOuErro = <T,>(r: PromiseSettledResult<T>): T => { if (r.status === 'rejected') throw r.reason; return r.value; };
      exigirFilialPermitida(valorOuErro(escopoFilial), data.filialId);
      // 04/12 — depósito não é cobrado como loja, então não vende.
      if (valorOuErro(filialDepositoLida)?.deposito) {
        throw new ErroDeNegocio('Esta filial está marcada como depósito e não vende. Desmarque "depósito" em Configurações › Empresa e filiais.', 409);
      }
      // Configurações › PDV: limites de desconto desta filial (lidos fora da transação da venda).
      const faixasDaVenda = valorOuErro(faixasLidas);

      // I1 — autorização do supervisor no balcão (opcional; só pesa quando o
      // desconto passa da alçada do próprio operador).
      const autorizacaoDesconto = lerAutorizacaoSupervisor(app, req, 'DESCONTO');
      let descontoAutorizadoPor: string | null = null;
      // Plano 5a — quanto o cliente deixou de economizar porque o caixa cobrou o preço normal.
      let diferencaClubeNaoAplicada = 0;
      let beneficioClubeAplicado = 0;
      let diferencaPromocaoMercado = 0;
      let descontoPromocaoMercado = 0;
      let descontoHorarioEspecial = 0;
      let diferencaHorarioEspecial = 0;
      let pedidoClube: { id: string; numero: number } | null = null;

      // D3 — produto de serviço da taxa (criado fora da transação, uma vez por empresa).
      const produtoTaxaServicoId = data.comandaId ? await produtoTaxaServico(user.empresaId) : null;
      let comandaDaVenda: { id: string; identificacao: string; taxa: number; pct: number; itemIds: string[]; parcial: boolean } | null = null;

      if (data.vendedorId) {
        const vendedor = await prisma.usuario.findFirst({ where: { id: data.vendedorId, empresaId: user.empresaId, status: 'ATIVO' }, select: { id: true } });
        if (!vendedor) throw new ErroDeNegocio('Vendedor inválido para esta empresa.', 422);
      }
      const formasPagamentoSolicitadas = data.pagamentos?.map((pagamento) => pagamento.forma) ?? [data.formaPagamento];
      // Fase 4 · plano 1: PIX ligado por empresa (Asaas ou Mercado Pago conectado).
      if (formasPagamentoSolicitadas.includes('PIX') && !(await pixDisponivel(user.empresaId))) {
        throw new FuncionalidadeNaoConfigurada(mensagemPixProviderIndisponivel);
      }
      // PIX só entra com o código (txid) de cada pagamento, conferido no
      // provedor (pago e com o valor certo) e nunca repetido na mesma venda.
      const pixDaVenda = (data.pagamentos ?? []).filter((p) => p.forma === 'PIX');
      if (formasPagamentoSolicitadas.includes('PIX')) {
        if (!data.pagamentos || pixDaVenda.some((p) => !p.referencia?.trim())) {
          throw new ErroDeNegocio('Cada pagamento PIX precisa do código de confirmação do provedor.', 422);
        }
        const codigos = pixDaVenda.map((p) => p.referencia!.trim());
        if (new Set(codigos).size !== codigos.length) {
          throw new ErroDeNegocio('O mesmo PIX foi informado duas vezes nesta venda.', 422);
        }
        for (const p of pixDaVenda) {
          await verificarPagamentoPix({ txid: p.referencia!.trim(), valor: arred2(p.valor), empresaId: user.empresaId });
        }
      }
      // Fase 4 · plano 2: cartão ligado por empresa (maquininha Mercado Pago Point) e conferido
      // no Mercado Pago, como o PIX: cada pagamento em cartão traz o código da cobrança do caixa.
      const ehCartao = (forma: string) => forma === 'CARTAO_CREDITO' || forma === 'CARTAO_DEBITO';
      const cartaoDaVenda = (data.pagamentos ?? []).filter((p) => ehCartao(p.forma));
      if (formasPagamentoSolicitadas.some(ehCartao)) {
        if (!(await cartaoDisponivel(user.empresaId))) throw new FuncionalidadeNaoConfigurada(mensagemCartaoSemProvedor);
        if (!data.pagamentos || cartaoDaVenda.some((p) => !p.referencia?.trim())) {
          throw new ErroDeNegocio('Cada pagamento em cartão precisa do código da cobrança aprovada na maquininha.', 422);
        }
        const codigos = cartaoDaVenda.map((p) => p.referencia!.trim());
        if (new Set(codigos).size !== codigos.length) throw new ErroDeNegocio('O mesmo pagamento em cartão foi informado duas vezes nesta venda.', 422);
        for (const p of cartaoDaVenda) {
          await verificarCartaoParaVenda({ id: p.referencia!.trim(), valor: arred2(p.valor), forma: p.forma as 'CARTAO_CREDITO' | 'CARTAO_DEBITO', empresaId: user.empresaId });
        }
        // Próxima fase · item 5 — o parcelamento gravado na venda é o que a maquininha cobrou
        // (crédito aprovado), não o que a tela mandou: o cupom e o relatório mostram o real.
        const creditos = await prisma.cartaoCobranca.findMany({ where: { empresaId: user.empresaId, id: { in: codigos }, tipo: 'CREDITO' }, select: { parcelas: true } });
        if (creditos.length) data.parcelas = Math.max(...creditos.map((c) => c.parcelas));
        else if (cartaoDaVenda.length === (data.pagamentos?.length ?? 0)) data.parcelas = 1;
      }

      // FASA 2 — Idempotência. A chave é criada UMA vez no cliente e mantida
      // em todos os retries (offline → sync). Mesma chave = mesma operação:
      // um retry devolve o resultado original, nunca uma segunda venda.
      const idemKey = (req.headers['x-idempotency-key'] as string | undefined) ?? (req.body as any)?.idempotencyKey;
      let idemId: string | null = null;
      if (idemKey) {
        const aquisicao = await adquirirIdempotencia({
          key: idemKey,
          empresaId: user.empresaId,
          filialId: data.filialId,
          caixaId: data.caixaId ?? null,
          operadorId: user.id,
        });
        if (aquisicao.duplicada) {
          // Já processada: devolve o desfecho registrado sem regravar nada.
          // FASE 1 PDV PRO — replay fiel: reproduz o status HTTP ORIGINAL.
          // Sem isso, uma rejeição 422/403 era reexibida como 200 e o
          // consumidor tratava erro como sucesso.
          const statusOriginal = aquisicao.responseStatus ?? (aquisicao.status === 'CONFIRMADA' ? 201 : 409);
          return reply.status(statusOriginal).send(aquisicao.responseBody ?? { duplicada: true, status: aquisicao.status });
        }
        idemId = aquisicao.id;
      }

      let result: any;
      let transacaoConfirmada = false;
      try {
      // P1 — deadlock/serialização (40P01/40001): o PostgreSQL desfaz a transação
      // inteira; ela é repetida do zero até 3 vezes antes de responder 503.
      const transacao = await comRetryDeConcorrencia(() => prisma.$transaction(async (tx) => {
        const filial = await tx.filial.findFirst({ where: { id: data.filialId, empresaId: user.empresaId } });
        if (!filial) throw NaoEncontrado('Filial inválida para esta empresa.');
        // O instante UTC vem do PostgreSQL; o dia operacional é derivado
        // desse mesmo instante e do fuso configurado para a filial.
        const [{ agoraUtc }] = await tx.$queryRaw<Array<{ agoraUtc: Date }>>`SELECT CURRENT_TIMESTAMP AS "agoraUtc"`;
        const diaOperacional = dataNoFuso(agoraUtc, filial.fusoHorario);
        const dataOperacional = dataOperacionalDate(agoraUtc, filial.fusoHorario);
        if (data.setorId) {
          const setor = await tx.setor.findFirst({ where: { id: data.setorId, empresaId: user.empresaId } });
          if (!setor) throw NaoEncontrado('Setor inválido para esta empresa.');
        }
        if (data.clienteId) {
          const cliente = await tx.cliente.findFirst({ where: { id: data.clienteId, empresaId: user.empresaId } });
          if (!cliente) throw NaoEncontrado('Cliente inválido para esta empresa.');
        }

        // Um PIX paga UMA venda só: bloqueia o código (contra duas vendas
        // simultâneas) e recusa se ele já está gravado em outra venda.
        if (pixDaVenda.length > 0) {
          const codigos = pixDaVenda.map((p) => p.referencia!.trim());
          for (const codigo of [...codigos].sort()) {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pix:${user.empresaId}:${codigo}`}, 0)) IS NULL AS "ok"`;
          }
          const jaUsado = await tx.vendaPagamento.findFirst({
            where: { empresaId: user.empresaId, forma: 'PIX', referencia: { in: codigos } },
            select: { vendaId: true, referencia: true },
          });
          if (jaUsado) throw Conflito(`Este PIX (${jaUsado.referencia}) já foi usado na venda ${jaUsado.vendaId}.`);
          const jaLigado = await tx.pixCobranca.findFirst({ where: { empresaId: user.empresaId, txid: { in: codigos }, vendaId: { not: null } }, select: { txid: true, vendaId: true } });
          if (jaLigado) throw Conflito(`Este PIX (${jaLigado.txid}) já foi usado na venda ${jaLigado.vendaId}.`);
        }

        let caixaTurno: { id: string } | null = null;
        if (data.caixaId) {
          // Serializa a venda do PDV com POST /pdv/caixa/fechar. O bloqueio
          // precisa ser adquirido antes de gravar a venda; se o fechamento
          // vencer, a condição status='ABERTO' deixa de casar e a transação
          // inteira da venda é revertida.
          const caixas = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Caixa"
            WHERE "id" = ${data.caixaId}
              AND "empresaId" = ${user.empresaId}
              AND "usuarioId" = ${user.id}
              AND "filialId" = ${data.filialId}
              AND "status" = 'ABERTO'::"StatusCaixa"
            FOR UPDATE
          `;
          caixaTurno = caixas[0] ?? null;
          // P3 — o caixa precisa ser da MESMA filial da venda.
          if (!caixaTurno) throw new ErroDeNegocio('Caixa informado não está aberto para este usuário nesta filial.', 422);
        }

        let reservaClube = new Map<string, number>();
        // P1 (deadlock no PDV) — trava ANTES de ler/validar saldo todas as linhas
        // de estoque que esta venda pode baixar (itens e componentes de kit), numa
        // ordem fixa. Duas vendas simultâneas com os mesmos produtos em ordem
        // diferente deixam de formar ciclo de bloqueio, e a validação de saldo
        // abaixo passa a ler o saldo já travado.
        {
          const idsVenda = [...new Set(data.itens.map((i) => i.produtoId))];
          const componentesKit = await tx.composicaoKit.findMany({
            where: { empresaId: user.empresaId, kitProdutoId: { in: idsVenda } },
            select: { ingredienteProdutoId: true },
          });
          await travarEstoquesEmOrdem(tx, [...idsVenda, ...componentesKit.map((c) => c.ingredienteProdutoId)].map((produtoId) => ({ filialId: data.filialId, produtoId })));
          // Próxima fase · item 2 — o que os pedidos do Clube (app) seguram nesta filial não está livre
          // para o balcão. Lido depois da trava: um pedido novo no app trava as mesmas linhas.
          reservaClube = await reservadoPeloClube(tx, user.empresaId, data.filialId, [...idsVenda, ...componentesKit.map((c) => c.ingredienteProdutoId)], agoraUtc, data.pedidoClubeId ?? null);
        }

        const itensCalculados: Array<{
          produto: {
            id: string;
            nome: string;
            custo: Prisma.Decimal;
            unidade: string;
            precoVenda: Prisma.Decimal;
            precoPromocional: Prisma.Decimal | null;
            promocaoInicio: Date | null;
            promocaoFim: Date | null;
          };
          quantidade: number;
          preco: number;
          desconto: number;
          total: number;
          promocaoId: string | null;
          /** Fase 4 · 5b — esta linha entra no desconto geral do membro. */
          elegivelBeneficio?: boolean;
          /** Fase 3 — regra de promoção do mercado aplicada nesta linha. */
          regraPromocionalId?: string | null;
        }> = [];
        // Plano 5a — a mesma linha sem o preço do Clube, para o caso em que o caixa cobrou
        // o preço normal (venda offline ou tela sem os preços do Clube): ver abaixo.
        const itensSemClube: typeof itensCalculados = [];
        let subtotalBrutoSemClube = 0;
        let subtotalSemClube = 0;
        let subtotal = 0;
        // Base BRUTA (sem descontos) e total de desconto aplicado (itens + venda).
        // A alçada é calculada sobre esta base e sobre este desconto TOTAL: sem
        // isso, um desconto por item escapava de qualquer autorização (bypass) e
        // o percentual da alçada era medido sobre base já líquida.
        let subtotalBruto = 0;
        let descontoTotal = 0;
        // I9 — carrega produtos, configuração da filial e estoques de TODOS os
        // itens em 3 consultas, em vez de 3+ consultas por item. Carrinho de
        // 30 itens deixava a transação (e o bloqueio do caixa) aberta por
        // segundos no banco remoto.
        const idsItens = [...new Set(data.itens.map((i) => i.produtoId))];
        const [produtosLote, configsLote, estoquesLote] = await Promise.all([
          tx.produto.findMany({ where: { id: { in: idsItens }, empresaId: user.empresaId, status: 'ATIVO' }, select: { id: true, nome: true, unidade: true, custo: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true, controlaEstoque: true, permiteEstoqueNegativo: true, tipoProdutoId: true, vendaFracionada: true, clubeSomaPromocao: true, categoriaId: true, marca: true } }),
          tx.produtoFilial.findMany({ where: { produtoId: { in: idsItens }, filialId: data.filialId } }),
          tx.estoque.findMany({ where: { produtoId: { in: idsItens }, filialId: data.filialId } }),
        ]);
        const produtoPorId = new Map(produtosLote.map((p) => [p.id, p]));
        const configPorProduto = new Map(configsLote.map((c) => [c.produtoId, c]));
        const estoquePorProduto = new Map(estoquesLote.map((e) => [e.produtoId, e]));
        const kitPorTipo = new Map<string | null, boolean>();
        // Plano 5a — promoções do NEXUS CLUB (regra única de preco-clube.ts): as "para todos"
        // valem para qualquer venda; as "só membros", só com cliente membro ativo.
        const clube = await carregarPromocoesClube(tx, { empresaId: user.empresaId, filialId: data.filialId, clienteId: data.clienteId, produtoIds: idsItens, agora: agoraUtc });
        const usadoNoClube = new Map<string, number>();
        // Quantidade pedida somada por produto: o mesmo produto em duas linhas
        // precisa caber no estoque somado (a checagem por linha deixava passar).
        const pedidoPorProduto = new Map<string, number>();
        for (const item of data.itens) pedidoPorProduto.set(item.produtoId, (pedidoPorProduto.get(item.produtoId) ?? 0) + item.quantidade);
        for (const item of data.itens) {
          const produto = produtoPorId.get(item.produtoId);
          if (!produto) throw NaoEncontrado(`Produto ${item.produtoId} não encontrado.`);
          if (!kitPorTipo.has(produto.tipoProdutoId)) kitPorTipo.set(produto.tipoProdutoId, await produtoEhTipoKit(tx, user.empresaId, produto.tipoProdutoId));
          const vendaDeKit = kitPorTipo.get(produto.tipoProdutoId)!;
          // Configuração do produto NESTA filial (aba Filial do cadastro): vínculo, disponibilidade e preço próprio.
          const configFilial = configPorProduto.get(item.produtoId) ?? null;
          if (configFilial && (!configFilial.ativo || !configFilial.disponivelVenda)) {
            throw new ErroDeNegocio(`${produto.nome} não está disponível para venda nesta filial.`, 422);
          }
          // Venda fracionada (kg, metro…): só para produto marcado no cadastro.
          // Kit sempre em unidades inteiras.
          if (!Number.isInteger(item.quantidade) && (!produto.vendaFracionada || vendaDeKit)) {
            throw new ErroDeNegocio(`${produto.nome} só pode ser vendido em quantidade inteira.`, 422);
          }
          if (vendaDeKit) {
            // KIT: o saldo que importa é o dos componentes na filial (o kit não tem estoque próprio).
            const { componentes } = await expandirKitParaVenda(tx, user.empresaId, produto, item.quantidade);
            for (const comp of componentes) {
              const cfg = await tx.produto.findFirst({ where: { id: comp.produtoId, empresaId: user.empresaId }, select: { controlaEstoque: true, permiteEstoqueNegativo: true } });
              if (!cfg || !cfg.controlaEstoque || cfg.permiteEstoqueNegativo) continue;
              const est = await tx.estoque.findUnique({ where: { filialId_produtoId: { filialId: data.filialId, produtoId: comp.produtoId } } });
              const reservadoComp = reservaClube.get(comp.produtoId) ?? 0;
              const tem = Number(est?.quantidade ?? 0) - reservadoComp;
              if (tem < comp.quantidadeBaixa) {
                throw new ErroDeNegocio(`Estoque insuficiente do componente ${comp.nome} para o kit ${produto.nome}: tem ${Math.max(0, tem)} ${comp.unidadeBase}${reservadoComp > 0 ? ` livre (${reservadoComp} reservado para pedidos do Clube)` : ''}, precisa ${comp.quantidadeBaixa} ${comp.unidadeBase}.`, 422);
              }
            }
          } else if (produto.controlaEstoque && !produto.permiteEstoqueNegativo) {
            // Sem controle de estoque (ex.: serviço) ou com estoque negativo permitido: não bloqueia por saldo.
            const reservado = reservaClube.get(item.produtoId) ?? 0;
            const qtdAtual = Number(estoquePorProduto.get(item.produtoId)?.quantidade ?? 0);
            const livre = Math.round((qtdAtual - reservado) * 1000) / 1000;
            const pedido = pedidoPorProduto.get(item.produtoId) ?? item.quantidade;
            if (livre < pedido) {
              throw new ErroDeNegocio(reservado > 0
                ? `Estoque insuficiente para ${produto.nome}: tem ${qtdAtual}, mas ${reservado} está reservado para pedidos do Clube (app). Livre: ${Math.max(0, livre)}, precisa ${pedido}.`
                : `Estoque insuficiente para ${produto.nome}: tem ${qtdAtual}, precisa ${pedido}.`, 422);
            }
          }
          const promocaoDentroDaJanela = produto.precoPromocional != null
            && (!produto.promocaoInicio || produto.promocaoInicio <= agoraUtc)
            && (!produto.promocaoFim || produto.promocaoFim >= agoraUtc);
          // Preço: promoção vigente > preço desta filial > preço do produto.
          const precoBase = configFilial?.precoVenda != null ? configFilial.precoVenda : produto.precoVenda;
          const preco = arred2(Number(promocaoDentroDaJanela ? produto.precoPromocional : precoBase));
          const descontoItem = arred2(item.desconto);
          const brutoItem = arred2(preco * item.quantidade);
          const totalItem = arred2(brutoItem - descontoItem);
          if (totalItem < 0) throw new ErroDeNegocio('Desconto do item não pode superar o valor do item.', 422);
          if (brutoItem > LIMITE_VALOR_VENDA) throw new ErroDeNegocio(`Valor do item ${produto.nome} acima do limite permitido para uma venda.`, 422);
          subtotalBrutoSemClube = arred2(subtotalBrutoSemClube + brutoItem);
          subtotalSemClube = arred2(subtotalSemClube + totalItem);
          descontoTotal = arred2(descontoTotal + descontoItem);
          itensSemClube.push({ produto, quantidade: item.quantidade, preco, desconto: descontoItem, total: totalItem, promocaoId: null });

          // Plano 5a — preço do Clube: até o limite por compra no preço da promoção, o resto no
          // preço normal (duas linhas). O desconto do item cai primeiro na parte de preço normal.
          const partes = dividirLinhaPeloClube({ produtoId: produto.id, quantidade: item.quantidade, precoBase: arred2(Number(precoBase)), precoSemClube: preco }, clube.promocoes, { filialId: data.filialId, membro: clube.membro, agora: agoraUtc }, usadoNoClube);
          const brutosPartes = partes.map((pt) => arred2(pt.preco * pt.quantidade));
          if (arred2(brutosPartes.reduce((a, b) => a + b, 0)) < descontoItem) throw new ErroDeNegocio('Desconto do item não pode superar o valor do item.', 422);
          let descontoRestante = descontoItem;
          const linhasDoItem: typeof itensCalculados = [];
          for (let k = partes.length - 1; k >= 0; k--) {
            const descontoParte = k === 0 ? descontoRestante : Math.min(descontoRestante, brutosPartes[k]);
            descontoRestante = arred2(descontoRestante - descontoParte);
            const totalParte = arred2(brutosPartes[k] - descontoParte);
            subtotalBruto = arred2(subtotalBruto + brutosPartes[k]);
            subtotal = arred2(subtotal + totalParte);
            // 5b: sem promoção nenhuma, ou produto marcado "soma com promoção".
            const elegivelBeneficio = (partes[k].promocaoId == null && !promocaoDentroDaJanela) || produto.clubeSomaPromocao === true;
            linhasDoItem.unshift({ produto, quantidade: partes[k].quantidade, preco: partes[k].preco, desconto: arred2(descontoParte), total: totalParte, promocaoId: partes[k].promocaoId, elegivelBeneficio });
          }
          itensCalculados.push(...linhasDoItem);
        }
        // Plano 5a — o caixa cobrou o preço normal e não o do Clube (venda feita offline ou
        // tela que não tinha os preços do Clube): o pagamento bate com o total SEM o Clube.
        // Mantém o valor já recebido (o dinheiro está na gaveta) e registra a diferença na
        // auditoria para o gestor, em vez de recusar a venda.
        diferencaClubeNaoAplicada = 0;
        // Fase 4 · 5b — desconto geral do membro, por compra, até o limite do clube. Entra no
        // desconto das linhas elegíveis; não conta na alçada do operador (é regra do clube).
        beneficioClubeAplicado = 0;
        const elegiveis = itensCalculados.filter((i) => i.elegivelBeneficio && i.total > 0);
        const beneficio = valorBeneficioClube(arred2(elegiveis.reduce((a, i) => a + i.total, 0)), clube.beneficio);
        if (beneficio > 0) {
          const antes = itensCalculados.map((i) => ({ ...i }));
          const fatias = distribuirBeneficio(elegiveis.map((i) => i.total), beneficio);
          elegiveis.forEach((linha, k) => { linha.desconto = arred2(linha.desconto + fatias[k]); linha.total = arred2(linha.total - fatias[k]); });
          const subtotalSemBeneficio = subtotal;
          subtotal = arred2(subtotal - beneficio);
          beneficioClubeAplicado = beneficio;
          // O caixa cobrou sem o desconto do membro (offline ou tela desatualizada): mantém o valor
          // recebido e registra a diferença, como no preço do Clube (plano 5a).
          if (data.pagamentos) {
            const somaPaga = arred2(data.pagamentos.reduce((s, p) => s + p.valor, 0));
            if (difere(somaPaga, arred2(subtotal - data.desconto)) && !difere(somaPaga, arred2(subtotalSemBeneficio - data.desconto))) {
              itensCalculados.splice(0, itensCalculados.length, ...antes);
              subtotal = subtotalSemBeneficio;
              beneficioClubeAplicado = 0;
              diferencaClubeNaoAplicada = beneficio;
            }
          }
        }
        if (data.pagamentos && difere(subtotal, subtotalSemClube)) {
          const somaPaga = arred2(data.pagamentos.reduce((s, p) => s + p.valor, 0));
          const totalComClube = arred2(subtotal - data.desconto);
          const totalSemClube = arred2(subtotalSemClube - data.desconto);
          if (difere(somaPaga, totalComClube) && !difere(somaPaga, totalSemClube)) {
            diferencaClubeNaoAplicada = arred2(diferencaClubeNaoAplicada + totalSemClube - totalComClube);
            beneficioClubeAplicado = 0;
            itensCalculados.splice(0, itensCalculados.length, ...itensSemClube);
            subtotal = subtotalSemClube;
            subtotalBruto = subtotalBrutoSemClube;
          }
        }
        // Fase 3 · 3.1 — promoções do mercado (leve X pague Y, atacado, grupo/marca, oferta) com
        // agenda por filial. Entram como desconto da linha, uma regra por linha, sem somar com o
        // preço do Clube ou a oferta do cadastro (a não ser que a regra acumule). Não contam na alçada
        // do operador (são regra da loja). Se o caixa cobrou sem elas (offline), mantém o valor recebido.
        diferencaPromocaoMercado = 0;
        descontoPromocaoMercado = 0;
        {
          // Pedido do Clube e conta de mesa já chegam com preço fechado (o cliente aceitou/viu esse valor).
          const regras = data.pedidoClubeId || data.comandaId ? [] : await carregarRegrasPromocionais(tx, user.empresaId, agoraUtc);
          if (regras.length) {
            const linhasPromo = itensCalculados.map((l, idx) => {
              const pr = l.produto as typeof l.produto & { categoriaId?: string | null; marca?: string | null; precoPromocional?: unknown; promocaoInicio?: Date | null; promocaoFim?: Date | null };
              const ofertaCadastro = pr.precoPromocional != null && (!pr.promocaoInicio || pr.promocaoInicio <= agoraUtc) && (!pr.promocaoFim || pr.promocaoFim >= agoraUtc);
              return { idx, produtoId: l.produto.id, categoriaId: pr.categoriaId ?? null, marca: pr.marca ?? null, quantidade: l.quantidade, precoUnitario: l.preco, total: l.total, jaTemPromocao: l.promocaoId != null || ofertaCadastro };
            });
            const descontos = calcularPromocoesMercado(linhasPromo, regras, { filialId: data.filialId, agora: agoraUtc });
            const totalDesc = arred2(descontos.reduce((t, d) => t + d.desconto, 0));
            if (totalDesc > 0) {
              const pago = data.pagamentos ? arred2(data.pagamentos.reduce((t, p) => t + p.valor, 0)) : null;
              const semPromo = arred2(subtotal - data.desconto);
              if (pago != null && !difere(pago, semPromo) && difere(pago, arred2(semPromo - totalDesc))) {
                diferencaPromocaoMercado = totalDesc;
              } else {
                for (const d of descontos) {
                  const l = itensCalculados[d.idx];
                  l.desconto = arred2(l.desconto + d.desconto);
                  l.total = arred2(l.total - d.desconto);
                  l.regraPromocionalId = d.regraId;
                }
                subtotal = arred2(subtotal - totalDesc);
                descontoPromocaoMercado = totalDesc;
              }
            }
          }
        }
        // Fase 4 · plano 4 — pedido do NEXUS CLUB: o cliente já aceitou o preço do dia do pedido
        // (com preço e desconto de membro). A venda cobra exatamente o que está gravado nele, mais a
        // taxa de entrega, e não reaplica regra de clube nem alçada (os descontos são do clube).
        pedidoClube = null;
        if (data.pedidoClubeId) {
          const pedido = await tx.pedidoClube.findFirst({ where: { id: data.pedidoClubeId, empresaId: user.empresaId }, include: { itens: true } });
          if (!pedido) throw NaoEncontrado('Pedido do clube não encontrado.');
          if (pedido.vendaId || !['RECEBIDO', 'SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA'].includes(pedido.status)) throw Conflito(`O pedido ${pedido.numero} do clube não está aberto para venda.`);
          if (pedido.filialId !== data.filialId) throw new ErroDeNegocio('Este pedido do clube é de outra filial.', 422);
          if (pedido.pagamento === 'PIX' && !pedido.pagoEm) throw new ErroDeNegocio('O PIX deste pedido do clube ainda não foi pago.', 422);
          if (data.clienteId !== pedido.clienteId) throw new ErroDeNegocio('O cliente da venda é diferente do cliente do pedido.', 422);
          if (data.desconto > 0 || data.itens.some((i) => i.desconto > 0)) throw new ErroDeNegocio('O pedido do clube já vem com os descontos. Não aplique outro desconto.', 422);
          const taxa = arred2(Number(pedido.taxaEntrega));
          const produtoTaxa = taxa > 0 ? await tx.produto.findFirst({ where: { empresaId: user.empresaId, sku: 'NXC-TAXA-ENTREGA' }, select: { id: true } }) : null;
          if (taxa > 0 && !produtoTaxa) throw new ErroDeNegocio('Produto da taxa de entrega não encontrado.', 422);
          const esperado = new Map<string, number>();
          for (const i of pedido.itens) esperado.set(i.produtoId, Math.round(((esperado.get(i.produtoId) ?? 0) + Number(i.quantidade)) * 1000) / 1000);
          if (produtoTaxa) esperado.set(produtoTaxa.id, (esperado.get(produtoTaxa.id) ?? 0) + 1);
          const iguais = esperado.size === pedidoPorProduto.size && [...esperado].every(([id, q]) => Math.abs((pedidoPorProduto.get(id) ?? -1) - q) < 1e-6);
          if (!iguais) throw new ErroDeNegocio('Os itens da venda não conferem com o pedido do clube.', 422);
          const linhas: typeof itensCalculados = pedido.itens.map((i) => ({
            produto: produtoPorId.get(i.produtoId)!, quantidade: Number(i.quantidade), preco: Number(i.preco), desconto: Number(i.desconto), total: Number(i.total), promocaoId: i.promocaoId,
          }));
          if (produtoTaxa) linhas.push({ produto: produtoPorId.get(produtoTaxa.id)!, quantidade: 1, preco: taxa, desconto: 0, total: taxa, promocaoId: null });
          itensCalculados.splice(0, itensCalculados.length, ...linhas);
          subtotal = arred2(linhas.reduce((a, l) => a + l.total, 0));
          subtotalBruto = arred2(linhas.reduce((a, l) => a + l.preco * l.quantidade, 0));
          descontoTotal = 0;
          beneficioClubeAplicado = 0;
          diferencaClubeNaoAplicada = 0;
          if (difere(subtotal, arred2(Number(pedido.total)))) throw new ErroDeNegocio('O total do pedido do clube não confere. Fale com o suporte.', 422);
          pedidoClube = { id: pedido.id, numero: pedido.numero };
        }
        // D2/D3 (SIM-C) — conta de mesa/comanda: os itens precisam ser os da conta, e a taxa de
        // serviço da conta entra como linha de serviço (sem estoque; fora da NFC-e).
        comandaDaVenda = null;
        let pagamentoMesa: Awaited<ReturnType<typeof conferirPagamentoDaVenda>> = null;
        let descontoMonitor = 0;
        if (data.pagamentoMesaId && !data.comandaId) throw new ErroDeNegocio('Informe a conta da mesa deste pagamento.', 422);
        if (data.comandaId) {
          if (data.pedidoClubeId) throw new ErroDeNegocio('Uma venda não pode ser de mesa e de pedido do clube ao mesmo tempo.', 422);
          const travaComanda = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Comanda" WHERE "id" = ${data.comandaId} AND "empresaId" = ${user.empresaId} FOR UPDATE`;
          if (!travaComanda.length) throw NaoEncontrado('Mesa/comanda não encontrada.');
          const comanda = await tx.comanda.findFirst({ where: { id: data.comandaId, empresaId: user.empresaId }, include: { itens: true } });
          if (!comanda) throw NaoEncontrado('Mesa/comanda não encontrada.');
          const parcial = Boolean(data.comandaItemIds?.length);
          if (comanda.status === 'PAGA') throw Conflito(`A conta ${comanda.identificacao} já foi paga.`);
          if (parcial ? !['ABERTA', 'FECHANDO'].includes(comanda.status) : comanda.status !== 'FECHANDO') {
            throw Conflito(`A conta ${comanda.identificacao} não está fechada para pagamento. Feche a conta na tela de Mesas.`);
          }
          if (comanda.filialId !== data.filialId) throw new ErroDeNegocio('Esta mesa/comanda é de outra filial.', 422);
          if (produtoTaxaServicoId && pedidoPorProduto.has(produtoTaxaServicoId)) throw new ErroDeNegocio('A taxa de serviço é calculada pelo sistema; não lance a taxa como item.', 422);
          // Só o que ainda não foi pago (itens pagos em parte da conta ficam de fora).
          const naoPagos = comanda.itens.filter((i) => !i.canceladoEm && !i.vendaId);
          let alvo = naoPagos;
          if (parcial) {
            const ids = new Set(data.comandaItemIds);
            alvo = naoPagos.filter((i) => ids.has(i.id));
            if (alvo.length !== ids.size) throw Conflito(`Algum item desta parte da conta ${comanda.identificacao} já foi pago, cancelado ou mudou de mesa. Separe os itens de novo na tela de Mesas.`);
          }
          if (!alvo.length) throw new ErroDeNegocio(`A conta ${comanda.identificacao} não tem itens a pagar.`, 422);
          const esperado = linhasDaComanda(alvo);
          const iguais = esperado.size === pedidoPorProduto.size && [...esperado].every(([pid, q]) => Math.abs((pedidoPorProduto.get(pid) ?? -1) - q) < 1e-6);
          if (!iguais) throw new ErroDeNegocio(`Os itens da venda não conferem com a conta ${comanda.identificacao}. Reabra a conta na tela de Mesas para mudar os pedidos.`, 422);
          const contas = totaisDaConta(alvo, Number(comanda.taxaServicoPct), null);
          // 26/12 — monitor da mesa: itens já pagos (ou sendo pagos) lá só entram na venda desse pagamento.
          pagamentoMesa = await conferirPagamentoDaVenda(tx, { empresaId: user.empresaId, comandaId: comanda.id, itemIds: alvo.map((i) => i.id), pagamentoMesaId: data.pagamentoMesaId, txids: pixDaVenda.map((p) => p.referencia!.trim()) });
          const taxa = pagamentoMesa ? Number(pagamentoMesa.taxaServico) : data.cobrarTaxaServico ? contas.taxaServico : 0;
          if (pagamentoMesa) {
            // O cliente já pagou: a venda cobra os preços gravados na conta, mesmo que o cadastro,
            // uma promoção ou o happy hour tenham mudado desde o pedido.
            if (data.desconto > 0 || data.itens.some((i) => i.desconto > 0)) throw new ErroDeNegocio('Esta conta já foi paga no monitor. Não aplique desconto.', 422);
            const linhas: typeof itensCalculados = [];
            for (const i of alvo.filter((x) => !x.acrescimo)) {
              const q = Number(i.quantidade);
              const adicionais = ((Array.isArray(i.escolhas) ? i.escolhas : []) as unknown as EscolhaFeita[]).filter((e) => e.produtoId);
              for (const e of adicionais) linhas.push({ produto: produtoPorId.get(e.produtoId!)!, quantidade: q, preco: e.preco, desconto: 0, total: arred2(q * e.preco), promocaoId: null });
              const total = arred2(arred2(q * Number(i.precoUnit)) - adicionais.reduce((t, e) => t + arred2(q * e.preco), 0));
              const desconto = arred2(q * Number(i.descontoUnit));
              const preco = arred2(Number(i.precoUnit) + Number(i.descontoUnit) - adicionais.reduce((t, e) => t + e.preco, 0));
              linhas.push({ produto: produtoPorId.get(i.produtoId)!, quantidade: q, preco, desconto, total, promocaoId: null });
              descontoMonitor = arred2(descontoMonitor + desconto);
            }
            itensCalculados.splice(0, itensCalculados.length, ...linhas);
            subtotal = arred2(linhas.reduce((t, l) => t + l.total, 0));
            subtotalBruto = arred2(linhas.reduce((t, l) => t + l.preco * l.quantidade, 0));
            descontoTotal = 0;
            beneficioClubeAplicado = 0;
            diferencaClubeNaoAplicada = 0;
            diferencaPromocaoMercado = 0;
            descontoPromocaoMercado = 0;
            descontoHorarioEspecial = descontoMonitor;
          }
          // Fase 7: acréscimos lançados pelo sistema (couvert, consumação mínima, taxa de entrega)
          // entram como linhas de serviço com o valor da conta (o carrinho do caixa não os envia).
          for (const a of alvo.filter((i) => i.acrescimo)) {
            const prodA = await tx.produto.findFirst({ where: { id: a.produtoId, empresaId: user.empresaId }, select: { id: true, nome: true, unidade: true, custo: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true } });
            if (!prodA) throw new ErroDeNegocio('Produto do acréscimo da conta não encontrado.', 422);
            const valorA = arred2(Number(a.quantidade) * Number(a.precoUnit));
            if (pedidoPorProduto.has(prodA.id)) throw new ErroDeNegocio(`${a.nome} é calculado pelo sistema; não lance como item.`, 422);
            itensCalculados.push({ produto: prodA, quantidade: Number(a.quantidade), preco: Number(a.precoUnit), desconto: 0, total: valorA, promocaoId: null });
            subtotal = arred2(subtotal + valorA);
            subtotalBruto = arred2(subtotalBruto + valorA);
          }
          if (taxa > 0 && produtoTaxaServicoId) {
            const prodTaxa = await tx.produto.findFirst({ where: { id: produtoTaxaServicoId, empresaId: user.empresaId }, select: { id: true, nome: true, unidade: true, custo: true, precoVenda: true, precoPromocional: true, promocaoInicio: true, promocaoFim: true } });
            if (!prodTaxa) throw new ErroDeNegocio('Produto da taxa de serviço não encontrado.', 422);
            itensCalculados.push({ produto: prodTaxa, quantidade: 1, preco: taxa, desconto: 0, total: taxa, promocaoId: null });
            subtotal = arred2(subtotal + taxa);
            subtotalBruto = arred2(subtotalBruto + taxa);
          }
          // Fase 7: horário especial (happy hour) gravado no lançamento: desconto da linha (regra da
          // loja, fora da alçada do operador). Se o caixa cobrou sem ele, mantém o valor recebido.
          const descHorario = new Map<string, number>();
          if (!pagamentoMesa) for (const i of alvo) if (!i.acrescimo && Number(i.descontoUnit) > 0) descHorario.set(i.produtoId, arred2((descHorario.get(i.produtoId) ?? 0) + Number(i.quantidade) * Number(i.descontoUnit)));
          const totalHorario = arred2([...descHorario.values()].reduce((a, b) => a + b, 0));
          if (totalHorario > 0) {
            const pago = data.pagamentos ? arred2(data.pagamentos.reduce((t, p) => t + p.valor, 0)) : null;
            const semHorario = arred2(subtotal - data.desconto); // subtotal já tem a taxa de serviço
            if (pago != null && !difere(pago, semHorario) && difere(pago, arred2(semHorario - totalHorario))) {
              diferencaHorarioEspecial = totalHorario;
            } else {
              for (const [pid, d] of descHorario) {
                let resta = d;
                for (const l of itensCalculados.filter((x) => x.produto.id === pid)) {
                  const parte = Math.min(resta, l.total);
                  l.desconto = arred2(l.desconto + parte); l.total = arred2(l.total - parte); resta = arred2(resta - parte);
                  if (resta <= 0) break;
                }
              }
              subtotal = arred2(subtotal - totalHorario);
              descontoHorarioEspecial = totalHorario;
            }
          }
          comandaDaVenda = { id: comanda.id, identificacao: comanda.identificacao, taxa, pct: Number(comanda.taxaServicoPct), itemIds: alvo.map((i) => i.id), parcial };
        }
        const total = arred2(subtotal - data.desconto);
        if (total < 0) throw new ErroDeNegocio('Desconto da venda não pode superar o subtotal.', 422);
        if (subtotalBruto > LIMITE_VALOR_VENDA) throw new ErroDeNegocio('Valor da venda acima do limite permitido.', 422);

        // FASA 2 — alçada de desconto validada NO BACKEND (não confia no front).
        // Avalia o desconto TOTAL (itens + venda) sobre a base BRUTA: impede que
        // um desconto por item contorne a alçada e mede o percentual correto.
        descontoAutorizadoPor = await validarAlcadaDesconto(user.id, arred2(descontoTotal + data.desconto), subtotalBruto, tx, autorizacaoDesconto?.supervisorId, faixasDaVenda);
        // Autorização usada de fato: vale uma vez só.
        if (descontoAutorizadoPor && autorizacaoDesconto) await consumirAutorizacao(tx, autorizacaoDesconto);

        // FASA 2 — pagamento misto: a soma precisa bater EXATAMENTE com o total.
        if (data.pagamentos) {
          const somaPagamentos = arred2(data.pagamentos.reduce((s, p) => s + p.valor, 0));
          if (difere(somaPagamentos, total)) {
            throw new ErroDeNegocio(
              `Soma dos pagamentos (R$ ${somaPagamentos.toFixed(2)}) não confere com o total da venda (R$ ${total.toFixed(2)}).`,
              422,
            );
          }
        }

        // N1: cada linha recebe o id do seu VendaItem antes da criacao, para que o
        // registro da conversao de unidade (abaixo) atualize exatamente o item criado,
        // sem comparar valores decimais (comparar Decimal com float falhava em certos
        // totais, como 83,60 e 89,90, e a venda inteira caia com erro 500).
        const idsDosItens = itensCalculados.map(() => randomUUID());

        const venda = await tx.venda.create({
          data: {
            empresaId: user.empresaId,
            filialId: data.filialId,
            setorId: data.setorId,
            clienteId: data.clienteId,
            funcionarioId: user.id,
            vendedorId: data.vendedorId ?? null,
            formaPagamento: data.formaPagamento,
            parcelas: data.parcelas,
            subtotal,
            desconto: data.desconto,
            total,
            origem: data.origem,
            pdvId: data.pdvId,
            caixaId: caixaTurno?.id,
            idempotencyKey: idemKey,
            status: 'FINALIZADA',
            createdAt: agoraUtc,
            dataOperacional,
            itens: { create: itensCalculados.map((i, indice) => ({ id: idsDosItens[indice], produtoId: i.produto.id, quantidade: i.quantidade, preco: i.preco, custoUnitario: Number(i.produto.custo), desconto: i.desconto, total: i.total, promocaoId: i.promocaoId, regraPromocionalId: i.regraPromocionalId ?? null })) },
          },
          include: { itens: true },
        });
        // D2 — a mesa fica paga por ESTA venda (uma vez só).
        if (comandaDaVenda) {
          // 10/12 — cada item fica pago por esta venda (uma vez só); a mesa fica PAGA quando
          // não sobra item a pagar.
          const itensPagos = await tx.comandaItem.updateMany({ where: { id: { in: comandaDaVenda.itemIds }, empresaId: user.empresaId, comandaId: comandaDaVenda.id, vendaId: null, canceladoEm: null }, data: { vendaId: venda.id, pagoEm: agoraUtc } });
          if (itensPagos.count !== comandaDaVenda.itemIds.length) throw Conflito(`Parte da conta ${comandaDaVenda.identificacao} já foi paga.`);
          const faltam = await tx.comandaItem.count({ where: { comandaId: comandaDaVenda.id, empresaId: user.empresaId, vendaId: null, canceladoEm: null } });
          if (faltam === 0) {
            const pagou = await tx.comanda.updateMany({ where: { id: comandaDaVenda.id, empresaId: user.empresaId, status: comandaDaVenda.parcial ? { in: ['ABERTA', 'FECHANDO'] } : 'FECHANDO' }, data: { status: 'PAGA', vendaId: venda.id, fechadaEm: agoraUtc } });
            if (!pagou.count) throw Conflito(`A conta ${comandaDaVenda.identificacao} já foi paga.`);
          }
        }
        if (pagamentoMesa) {
          const ligou = await tx.pagamentoMesa.updateMany({ where: { id: pagamentoMesa.id, empresaId: user.empresaId, vendaId: null }, data: { vendaId: venda.id, status: 'PAGO' } });
          if (!ligou.count) throw Conflito(`O pagamento da mesa ${pagamentoMesa.mesa} já virou venda.`);
        }
        // Plano 4: o pedido do clube fica ligado a esta venda (concluído uma vez só).
        if (pedidoClube) {
          const tomou = await tx.pedidoClube.updateMany({ where: { id: pedidoClube.id, empresaId: user.empresaId, vendaId: null, status: { in: ['RECEBIDO', 'SEPARANDO', 'PRONTO', 'SAIU_PARA_ENTREGA'] } }, data: { status: 'CONCLUIDO', vendaId: venda.id } });
          if (!tomou.count) throw Conflito(`O pedido ${pedidoClube.numero} do clube já virou venda.`);
        }

        // FASA 2 — pagamento misto: registra cada parcela. A primeira linha
        // espelha a forma principal (compatibilidade), as demais só entram
        // quando o PDV envia `pagamentos`. `total` grava o valor recebido.
        const linhasPagamento: Array<{ forma: FormaPagamento; valor: number; ordem: number; referencia: string | null }> = [];
        let valorCrediario = 0;
        if (data.pagamentos) {
          data.pagamentos.forEach((p, i) => linhasPagamento.push({ forma: p.forma, valor: arred2(p.valor), ordem: i + 1, referencia: p.referencia ?? null }));
        }
        // Valor efetivamente recebido em DINHEIRO — só isso entra na gaveta.
        const dinheiroRecebido = data.pagamentos
          ? data.pagamentos.filter((p) => p.forma === 'DINHEIRO').reduce((s, p) => s + arred2(p.valor), 0)
          : data.formaPagamento === 'DINHEIRO' ? total : 0;

        // PDV: venda em dinheiro entra na gaveta do turno na hora
        if (caixaTurno && dinheiroRecebido > 0) {
          await tx.caixa.update({ where: { id: caixaTurno.id }, data: { saldo: { increment: dinheiroRecebido } } });
        }

        if (linhasPagamento.length > 0) {
          await tx.vendaPagamento.createMany({
            data: linhasPagamento.map((lp) => ({ vendaId: venda.id, empresaId: user.empresaId, forma: lp.forma, valor: lp.valor, ordem: lp.ordem, referencia: lp.referencia })),
          });
          // Etapa E: vale-troca (forma OUTRO com referência VT-…) é conferido e baixado aqui, na mesma transação.
          await usarValesNaVenda(tx, user.empresaId, linhasPagamento);
          // Fase 4: crediário (forma OUTRO com referência CRED-n): contrato, parcelas e contas a receber.
          valorCrediario = await criarCrediarioDaVenda(tx, { empresaId: user.empresaId, filialId: data.filialId, vendaId: venda.id, clienteId: data.clienteId, usuarioId: user.id, pagamentos: linhasPagamento });
          // Plano 1: a cobrança PIX do caixa fica ligada a esta venda (não paga outra).
          if (cartaoDaVenda.length > 0) {
            const ligadosCartao = await tx.cartaoCobranca.updateMany({ where: { empresaId: user.empresaId, id: { in: cartaoDaVenda.map((p) => p.referencia!.trim()) }, status: 'APROVADO', vendaId: null }, data: { vendaId: venda.id } });
            if (ligadosCartao.count !== cartaoDaVenda.length) throw Conflito('Um dos pagamentos em cartão desta venda já foi usado em outra venda.');
          }
          if (pixDaVenda.length > 0) {
            const ligados = await tx.pixCobranca.updateMany({ where: { empresaId: user.empresaId, txid: { in: pixDaVenda.map((p) => p.referencia!.trim()) }, status: 'PAGO', vendaId: null }, data: { vendaId: venda.id } });
            if (ligados.count !== pixDaVenda.length) throw Conflito('Um dos PIX desta venda já foi usado em outra venda.');
          }
          // Troco gravado (antes só existia na tela): valor recebido em
          // dinheiro e troco devolvido, por linha de pagamento.
          for (const [i, p] of (data.pagamentos ?? []).entries()) {
            if (p.forma !== 'DINHEIRO' || p.valorRecebido == null) continue;
            const recebido = arred2(p.valorRecebido);
            if (recebido < arred2(p.valor)) throw new ErroDeNegocio('Valor recebido em dinheiro menor que a parte em dinheiro.', 422);
            await tx.$executeRaw`
              UPDATE "VendaPagamento" SET "valorRecebido" = ${recebido}, "troco" = ${arred2(recebido - p.valor)}
              WHERE "vendaId" = ${venda.id} AND "ordem" = ${i + 1}
            `;
          }
        }
        // Baixa de estoque via service compartilhado (Fase 3): a mesma
        // lógica de concorrência segura já vive em estoque.service.ts e
        // é usada por Estoque/Compras — elimina duplicação que existia
        // aqui antes.

        // Desempenho: o cadastro completo dos produtos da venda é lido UMA vez
        // (antes: uma leitura por item aqui e outra dentro de aplicarMovimento).
        const produtosCompletos = new Map(
          (await tx.produto.findMany({ where: { id: { in: [...new Set(itensCalculados.map((i) => i.produto.id))] }, empresaId: user.empresaId } }))
            .map((p) => [p.id, p]),
        );
        const unidadesBase = new Map<string, { id: string; simbolo: string } | null>();
        for (const p of produtosCompletos.values()) {
          if (!kitPorTipo.has(p.tipoProdutoId)) kitPorTipo.set(p.tipoProdutoId, await produtoEhTipoKit(tx, user.empresaId, p.tipoProdutoId));
        }
        // Venda sem KIT (o caso comum): a baixa de estoque e o registro da
        // unidade de cada item saem em lote, depois do laço, com o mesmo
        // resultado da baixa item a item. Com KIT, segue item a item (os
        // componentes podem ser os mesmos produtos vendidos avulsos).
        const vendaSemKit = [...produtosCompletos.values()].every((p) => !kitPorTipo.get(p.tipoProdutoId));
        const baixasEmLote: Array<{ produto: (typeof produtosCompletos extends Map<string, infer P> ? P : never); quantidade: number }> = [];
        const unidadesEmLote: Array<{ id: string; unidadeVenda: string; fator: Prisma.Decimal; quantidadeBase: Prisma.Decimal }> = [];
        for (const [indice, item] of itensCalculados.entries()) {
          const produto = produtosCompletos.get(item.produto.id);
          if (!produto) throw NaoEncontrado('Produto não encontrado nesta empresa.');

          if (produto.unidadeBaseId && !unidadesBase.has(produto.unidadeBaseId)) {
            unidadesBase.set(produto.unidadeBaseId, await tx.unidade.findFirst({
              where: { id: produto.unidadeBaseId, empresaId: user.empresaId },
              select: { id: true, simbolo: true },
            }));
          }
          const unidadeBase = produto.unidadeBaseId ? unidadesBase.get(produto.unidadeBaseId) ?? null : null;

          if (produto.unidadeBaseId && !unidadeBase) {
            throw NaoEncontrado('Unidade base do produto nao encontrada.');
          }

          const conversao = await converterParaUnidadeBaseVenda({
            empresaId: user.empresaId,
            produtoId: item.produto.id,
            unidadeBaseId: unidadeBase?.id,
            quantidadeVenda: item.quantidade,
            unidadeVendaSimbolo: item.produto.unidade,
            // Mesmo símbolo que a função leria (unidade base ou a unidade do produto).
            simboloUnidadeBaseConhecido: unidadeBase ? unidadeBase.simbolo : produto.unidade,
          });

          // KIT (tipo de produto KIT): não tem estoque próprio. A venda expande a composição e
          // baixa os componentes na filial da venda, na mesma transação (tudo ou nada: se um
          // componente não tiver saldo e não permitir negativo, a venda inteira é recusada).
          // Produto com ficha técnica de PRODUÇÃO (ehKit sem o tipo KIT) baixa só o acabado,
          // porque os ingredientes já saíram na produção. Antes, todo produto com ehKit baixava
          // o próprio produto E os ingredientes (baixa dupla).
          if (!kitPorTipo.has(produto.tipoProdutoId)) kitPorTipo.set(produto.tipoProdutoId, await produtoEhTipoKit(tx, user.empresaId, produto.tipoProdutoId));
          const tipoKit = kitPorTipo.get(produto.tipoProdutoId)!;
          const expansao = tipoKit
            ? await expandirKitParaVenda(tx, user.empresaId, produto, conversao.quantidadeDestino.toNumber())
            : null;

          if (vendaSemKit) {
            unidadesEmLote.push({ id: idsDosItens[indice], unidadeVenda: item.produto.unidade, fator: new Prisma.Decimal(conversao.fator), quantidadeBase: new Prisma.Decimal(conversao.quantidadeDestino) });
            if (produto.controlaEstoque) baixasEmLote.push({ produto, quantidade: conversao.quantidadeDestino.toNumber() });
            continue;
          }

          const snapshotAtualizado = await tx.vendaItem.updateMany({
            where: { id: idsDosItens[indice], vendaId: venda.id },
            data: {
              unidadeVenda: item.produto.unidade,
              fatorAplicado: conversao.fator,
              quantidadeBase: conversao.quantidadeDestino,
              // Custo do kit = custo dos componentes no momento da venda (CMV/DRE), e a
              // composição usada fica gravada: mudar o kit depois não altera vendas passadas.
              ...(expansao ? {
                custoUnitario: arred2(expansao.custoUnitarioKit),
                composicaoKit: { kitId: produto.id, kitNome: produto.nome, quantidadeVendida: conversao.quantidadeDestino.toNumber(), custoUnitarioKit: expansao.custoUnitarioKit, componentes: expansao.componentes } as unknown as Prisma.InputJsonValue,
              } : {}),
            },
          });

          if (snapshotAtualizado.count === 0) {
            throw new ErroDeNegocio(
              'Nao foi possivel registrar a conversao de unidade do item da venda.',
              500,
            );
          }

          if (expansao) {
            for (const comp of expansao.componentes) {
              const componente = await tx.produto.findFirst({ where: { id: comp.produtoId, empresaId: user.empresaId }, select: { controlaEstoque: true } });
              if (!componente) throw NaoEncontrado(`Componente do kit ${produto.nome} não encontrado.`);
              if (!componente.controlaEstoque || comp.quantidadeBaixa <= 0) continue;
              await aplicarMovimento(tx, {
                empresaId: user.empresaId,
                filialId: data.filialId,
                produtoId: comp.produtoId,
                usuarioId: user.id,
                tipo: 'VENDA',
                quantidade: comp.quantidadeBaixa,
                custoUnitario: comp.custoUnitario,
                motivo: `Venda de KIT ${produto.nome} (venda ${venda.id})`,
                documento: venda.id,
                origem: data.origem,
                kitProdutoId: produto.id,
                filialJaConferida: true,
              });
            }
          } else if (produto.controlaEstoque) {
            // Produto sem controle de estoque (ex.: serviço) não gera baixa.
            await aplicarMovimento(tx, {
              empresaId: user.empresaId,
              filialId: data.filialId,
              produtoId: item.produto.id,
              usuarioId: user.id,
              tipo: 'VENDA',
              quantidade: conversao.quantidadeDestino.toNumber(),
              motivo: `Venda ${venda.id}`,
              documento: venda.id,
              origem: data.origem,
              produtoJaLido: produto,
              filialJaConferida: true,
            });
          }
        }

        if (unidadesEmLote.length) {
          const valoresUnidade = unidadesEmLote.map((u) => Prisma.sql`(${u.id}, ${u.unidadeVenda}, ${u.fator.toString()}::numeric, ${u.quantidadeBase.toString()}::numeric)`);
          const registrados = await tx.$executeRaw`
            UPDATE "VendaItem" AS vi
               SET "unidadeVenda" = v.unidade, "fatorAplicado" = v.fator, "quantidadeBase" = v.base
              FROM (VALUES ${Prisma.join(valoresUnidade)}) AS v(id, unidade, fator, base)
             WHERE vi."id" = v.id AND vi."vendaId" = ${venda.id}
          `;
          if (registrados !== unidadesEmLote.length) {
            throw new ErroDeNegocio('Nao foi possivel registrar a conversao de unidade do item da venda.', 500);
          }
        }
        if (baixasEmLote.length) {
          await baixarVendaEmLote(tx, {
            empresaId: user.empresaId,
            filialId: data.filialId,
            usuarioId: user.id,
            motivo: `Venda ${venda.id}`,
            documento: venda.id,
            origem: data.origem,
            linhas: baixasEmLote,
          });
        }

        const hoje = dataOperacional;
        const indicador = await tx.indicadorDiario.upsert({
          where: { empresaId_filialId_data: { empresaId: user.empresaId, filialId: data.filialId, data: hoje } },
          update: { faturamento: { increment: total }, qtdVendas: { increment: 1 } },
          create: { empresaId: user.empresaId, filialId: data.filialId, data: hoje, faturamento: total, qtdVendas: 1, ticketMedio: total },
        });
        await tx.indicadorDiario.update({ where: { id: indicador.id }, data: { ticketMedio: Number(indicador.faturamento) / indicador.qtdVendas } });

        // As metas de venda não são gravadas aqui: o realizado é somado na leitura (lib/metas-vendas.ts).

        // A parte no crediário já virou contas a receber (uma por parcela); aqui entra só o recebido.
        if (arred2(total - valorCrediario) > 0) await tx.financeiro.create({
          data: {
            empresaId: user.empresaId,
            filialId: data.filialId,
            tipo: 'RECEITA',
            categoria: 'vendas',
            centroCusto: data.setorId,
            descricao: `Venda ${venda.id} - ${data.formaPagamento}`,
            valor: arred2(total - valorCrediario),
            status: 'PAGO',
            vendaId: venda.id,
            origem: data.origem,
          },
        });

        if (data.clienteId) {
          const cliente = await tx.cliente.findFirst({ where: { id: data.clienteId, empresaId: user.empresaId } });
          if (cliente) {
            const novoTotal = Number(cliente.valorTotalComprado) + total;
            const novaFreq = cliente.frequencia + 1;
            await tx.cliente.update({ where: { id: cliente.id }, data: { valorTotalComprado: novoTotal, frequencia: novaFreq, ticketMedio: novaFreq ? novoTotal / novaFreq : 0, ultimaCompra: new Date() } });
          }
        }

        const vendaAtualizada = await tx.venda.findUnique({
          where: { id: venda.id },
          include: { itens: true },
        });

        if (!vendaAtualizada) {
          throw NaoEncontrado('Venda nao encontrada apos registrar a conversao.');
        }

        const resultado = {
          venda: vendaAtualizada,
          ticketMedio: Number(indicador.faturamento) / indicador.qtdVendas,
          faturamento: Number(indicador.faturamento),
          qtdVendas: indicador.qtdVendas,
        };
        const permissaoCusto = await tx.permissao.findFirst({ where: { usuarioId: user.id, modulo: 'custos', acao: 'visualizar', permitido: true }, select: { id: true } });
        const resposta = { ...resultado, venda: ocultarCustoDosItens(resultado.venda, Boolean(permissaoCusto)) };
        // Resultado e venda são confirmados no mesmo commit. Uma queda do
        // processo depois do COMMIT não pode deixar chave PROCESSANDO sem
        // vínculo com a venda já gravada.
        if (idemId) {
          // P2 — confirma só se a chave AINDA está PROCESSANDO. Se outro
          // processamento da mesma chave confirmou antes (a linha fica travada
          // até o commit dele e o WHERE é reavaliado), esta venda é desfeita.
          const confirmada = await tx.idempotencyKey.updateMany({
            where: { id: idemId, status: 'PROCESSANDO' },
            data: { status: 'CONFIRMADA', vendaId: venda.id, responseStatus: 201, responseBody: resposta as Prisma.InputJsonValue },
          });
          if (confirmada.count !== 1) throw new IdempotenciaJaConcluida();
        }
        return { resultado, resposta };
      }), { aoRepetir: (tentativa) => req.log.warn({ tentativa }, 'Venda repetida após deadlock/serialização no PostgreSQL.') });
      transacaoConfirmada = true;
      result = transacao.resultado;

      // Atribuído dentro da transação (o TypeScript não acompanha a atribuição no callback).
      const pedidoVendido = pedidoClube as { id: string; numero: number } | null;
      const contextosAuditoria = [
        ...(descontoAutorizadoPor ? [`Desconto autorizado no balcão pelo supervisor ${autorizacaoDesconto?.supervisorNome} (${descontoAutorizadoPor}).`] : []),
        ...(pedidoVendido ? [`NEXUS CLUB: venda do pedido ${pedidoVendido.numero} da loja do clube (preço do dia do pedido).`] : []),
        ...(beneficioClubeAplicado > 0 ? [`NEXUS CLUB: desconto de membro de R$ ${beneficioClubeAplicado.toFixed(2)} aplicado.`] : []),
        ...(diferencaPromocaoMercado > 0 ? [`Promoção do mercado não aplicada no caixa (venda cobrada sem ela, ex.: caixa offline). O cliente deixou de economizar R$ ${diferencaPromocaoMercado.toFixed(2)}.`] : []),
        ...(descontoPromocaoMercado > 0 ? [`Promoções do mercado: R$ ${descontoPromocaoMercado.toFixed(2)} de desconto.`] : []),
        ...(descontoHorarioEspecial > 0 ? [`Horário especial (happy hour): R$ ${descontoHorarioEspecial.toFixed(2)} de desconto.`] : []),
        ...(diferencaHorarioEspecial > 0 ? [`Horário especial não aplicado no caixa (venda cobrada sem ele). O cliente deixou de economizar R$ ${diferencaHorarioEspecial.toFixed(2)}.`] : []),
        ...(diferencaClubeNaoAplicada > 0 ? [`NEXUS CLUB: preço do Clube não aplicado no caixa (cobrado o preço normal). Diferença a favor do cliente: R$ ${diferencaClubeNaoAplicada.toFixed(2)}.`] : []),
      ];
      await registrarAuditoria({ usuarioId: user.id, empresaId: user.empresaId, acao: 'CRIAR', entidade: 'Venda', entidadeId: result.venda.id, valorNovo: result.venda, origem: result.venda.origem, ip: req.ip, ...(contextosAuditoria.length ? { contexto: contextosAuditoria.join(' ') } : {}) });
      // Plano 3: NFC-e automática (se a empresa ligou). Fora da transação e sem esperar: a venda
      // nunca depende da nota; se falhar, fica pendente na tela Fiscal.
      if (result.venda.origem === 'PDV') void emitirNfceAposVenda(user.empresaId, result.venda.id, user.id);
      // FASE 1 PDV PRO — 201 Created na criação. O helper de envio do PDV
      // (enviarOperacaoPdv) valida o corpo e aceita 2xx, então 201 não quebra
      // o terminal nem a aba Vendas.
      return reply.status(201).send(transacao.resposta);
    } catch (e) {
      if (idemId && !transacaoConfirmada) {
        if (e instanceof IdempotenciaJaConcluida) {
          // Outro processamento da MESMA chave já gravou a venda: devolve aquele desfecho.
          const atual = await prisma.idempotencyKey.findUnique({ where: { id: idemId } });
          if (atual?.status === 'CONFIRMADA') {
            return reply.status(atual.responseStatus ?? 201).send(atual.responseBody ?? { duplicada: true, status: atual.status, vendaId: atual.vendaId });
          }
        }
        // P2 — o desfecho gravado na chave é a MESMA resposta pública que o
        // tratador global envia (lib/resposta-erro.ts), nunca `e.message` de
        // erro interno. Só recusa definitiva (4xx) fica REJEITADA; falha interna
        // ou passageira (5xx) libera a chave para o reenvio com a MESMA chave.
        const publica = classificarErro(e, req.id);
        try {
          if (publica.tipo === 'cliente') {
            await concluirIdempotencia(idemId, { status: 'REJEITADA', responseStatus: publica.status, responseBody: publica.corpo });
          } else {
            await liberarIdempotenciaParaReenvio(idemId);
          }
        } catch (falhaAoGravar) {
          // Não mascara o erro original: a chave segue PROCESSANDO e o TTL a libera.
          req.log.error({ err: falhaAoGravar }, 'não foi possível registrar o desfecho da chave de idempotência');
        }
      }
      throw e;
    }
    },
  );

  app.post(
    '/vendas/:id/cancelar',
    { preHandler: [(app as any).authenticate, await permissaoQualquerDas([{ modulo: 'vendas', acao: 'editar' }, { modulo: 'pdv', acao: 'editar' }])] },
    async (req: FastifyRequest) => {
      const { id } = req.params as { id: string };
      const user = (req as any).user;
      // Corpo opcional — é o que o modal de estorno da aba Vendas envia
      // (motivo obrigatório + escolha de estornar estoque/financeiro). Body
      // vazio/ausente continua valendo: é o que o PDV manda hoje, e o
      // comportamento permanece exatamente o de antes (estorna tudo).
      const body = z
        .object({
          motivo: z.string().trim().min(3).max(300).optional(),
          estornarEstoque: z.boolean().default(true),
          estornarFinanceiro: z.boolean().default(true),
          // 10/12 — PIX que não passou pelo provedor: o gestor confirma que devolveu pelo banco.
          pixDevolvidoManualmente: z.boolean().default(false),
        })
        .parse(req.body ?? {});
      // Quem entra só por `pdv:editar` (operador de caixa) tem regras mais
      // estritas: antes ele podia cancelar QUALQUER venda da empresa, sem
      // motivo e escolhendo não devolver o dinheiro à gaveta. Agora: motivo
      // digitado obrigatório, só vendas do próprio turno aberto e estorno
      // completo. Quem tem `vendas:editar` (aba Vendas) segue como antes.
      const gestorVendas = await prisma.permissao.findFirst({
        where: { usuarioId: user.id, modulo: 'vendas', acao: 'editar', permitido: true },
        select: { id: true },
      });
      // Autorização do supervisor no balcão (as permissões dele são reconferidas agora).
      const autorizacaoCancel = lerAutorizacaoSupervisor(app, req, 'CANCELAMENTO');
      if (autorizacaoCancel) await supervisorAindaPode(prisma, autorizacaoCancel);
      const supervisorCancelValido = Boolean(autorizacaoCancel);
      const somenteOperadorPdv = !gestorVendas;
      const limiteFilialCancel = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
      // REGRAS DO PDV (operador de caixa): venda paga só se cancela com
      // autorização do supervisor (ou se o próprio operador for supervisor de
      // caixa), no mesmo dia, devolvendo o dinheiro pela gaveta aberta e o PIX
      // pelo provedor (10/12: devolução de PIX integrada).
      const operadorEhSupervisor = somenteOperadorPdv ? await ehSupervisorDeCaixa(user.id) : false;
      if (somenteOperadorPdv) {
        const motivoMinimo = await parametroNumero(user.empresaId, 'pdv.motivoCancelamentoMinimo', limiteFilialCancel);
        if (!body.motivo || body.motivo.trim().length < motivoMinimo) {
          throw new ErroDeNegocio(`Informe o motivo do cancelamento (mínimo ${motivoMinimo} caracteres).`, 422);
        }
        if (!supervisorCancelValido && !operadorEhSupervisor) {
          throw new ErroDeNegocio('Cancelar venda paga exige autorização do supervisor.', 403);
        }
        body.estornarEstoque = true;
        body.estornarFinanceiro = true;
      }
      let estornoDinheiro = { valor: 0, caixaId: null as string | null };
      const motivoCancelamento = body.motivo ?? `Cancelamento venda ${id}`;

      // N2 — a nota fiscal acompanha a venda. Venda com NFC-e/NF-e autorizada só é cancelada
      // depois que a nota for cancelada na Focus NFe. O pedido à Focus não pode ficar dentro da
      // transação (até 30 s, acima do limite dela), então: (1) a transação roda inteira e é
      // desfeita de propósito, só para validar tudo; (2) a nota é cancelada; (3) a transação roda
      // de verdade. Se a Focus recusar (ex.: fora do prazo), a venda continua FINALIZADA.
      // Se o passo 3 falhar depois da nota cancelada, um novo pedido de cancelamento conclui a
      // venda (a nota já CANCELADA não é enviada de novo).
      const notasDaVenda = await prisma.fiscalDocumento.findMany({
        where: { empresaId: user.empresaId, vendaId: id },
        select: { id: true, modelo: true, status: true },
      });
      const notaEmAndamento = notasDaVenda.find((n) => n.status === 'ENVIANDO' || n.status === 'DESCONHECIDO');
      if (notaEmAndamento) {
        throw new ErroDeNegocio(`A ${notaEmAndamento.modelo === 'NFE' ? 'NF-e' : 'NFC-e'} desta venda ainda está em processamento na Focus NFe. Consulte a nota na tela Fiscal e tente cancelar a venda de novo.`, 409);
      }
      const notasAutorizadas = notasDaVenda.filter((n) => n.status === 'AUTORIZADO');

      // 10/12 — devolução do PIX ao cliente junto com o cancelamento (estorno financeiro).
      // O PIX recebido pelo Asaas/Mercado Pago volta pelo próprio provedor. PIX recebido fora
      // dele (venda antiga) só o gestor resolve: devolve pelo banco e confirma aqui.
      const situacaoPix = body.estornarFinanceiro ? await situacaoPixDaVenda(user.empresaId, id) : null;
      const pixADevolver = situacaoPix ? Math.round((situacaoPix.recebido - situacaoPix.devolvido) * 100) / 100 : 0;
      if (pixADevolver > 0) {
        if (body.pixDevolvidoManualmente && somenteOperadorPdv) {
          throw new ErroDeNegocio('Só o gestor pode registrar que o PIX foi devolvido por fora do sistema.', 403);
        }
        if (!body.pixDevolvidoManualmente && situacaoPix!.semProvedor > 0) {
          throw new ErroDeNegocio(
            somenteOperadorPdv
              ? 'Esta venda tem PIX recebido fora do Asaas/Mercado Pago, que o sistema não consegue devolver. Procure o gestor.'
              : `R$ ${situacaoPix!.semProvedor.toFixed(2)} do PIX desta venda não passou pelo Asaas/Mercado Pago. Devolva pelo app do banco e marque "PIX devolvido por fora" para cancelar.`,
            422,
          );
        }
      }
      let devolucaoPix: ResultadoDevolucaoPix | null = null;

      class ValidacaoConcluida extends Error {}
      const cancelarNaTransacao = async (tx: Prisma.TransactionClient) => {
        const bloqueios = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Venda"
          WHERE "id" = ${id} AND "empresaId" = ${user.empresaId}
          FOR UPDATE
        `;
        if (bloqueios.length === 0) throw NaoEncontrado('Venda não encontrada nesta empresa.');
        const venda = await tx.venda.findUnique({ where: { id }, include: { itens: true, pagamentos: true } });
        if (!venda) throw NaoEncontrado('Venda não encontrada nesta empresa.');
        // P3 — usuário limitado à filial só cancela venda da própria filial.
        if (limiteFilialCancel && venda.filialId !== limiteFilialCancel) throw NaoEncontrado('Venda não encontrada nesta empresa.');
        if (venda.status !== 'FINALIZADA') throw Conflito(`Venda com status ${venda.status} não pode ser estornada novamente.`);
        // D1 (SIM-C) — venda que já teve troca/devolução não pode ser cancelada: as peças já
        // voltaram ao estoque e o cliente já recebeu o vale-troca. Cancelar devolveria as peças
        // de novo e deixaria o vale valendo. (A troca trava a mesma linha da venda: FOR UPDATE.)
        const trocas = await tx.devolucaoVenda.findMany({ where: { empresaId: user.empresaId, vendaId: id }, select: { valeTrocaId: true } });
        if (trocas.length > 0) {
          const idsVale = trocas.map((t) => t.valeTrocaId).filter((v): v is string => Boolean(v));
          const vales = idsVale.length ? (await tx.valeTroca.findMany({ where: { empresaId: user.empresaId, id: { in: idsVale } }, select: { codigo: true } })).map((v) => v.codigo).join(', ') : '';
          throw Conflito(`Esta venda já teve troca ou devolução${vales ? ` (vale-troca ${vales})` : ''} e não pode ser cancelada: as peças já voltaram ao estoque. Para desfazer a troca, procure o gestor.`);
        }
        if (somenteOperadorPdv) {
          // Mesmo dia operacional da venda.
          const filialDaVenda = await tx.filial.findFirst({ where: { id: venda.filialId, empresaId: user.empresaId }, select: { fusoHorario: true } });
          const [{ agoraUtc }] = await tx.$queryRaw<Array<{ agoraUtc: Date }>>`SELECT CURRENT_TIMESTAMP AS "agoraUtc"`;
          const diaVenda = venda.dataOperacional ? venda.dataOperacional.toISOString().slice(0, 10) : dataNoFuso(venda.createdAt, filialDaVenda?.fusoHorario);
          if (diaVenda !== dataNoFuso(agoraUtc, filialDaVenda?.fusoHorario)) {
            throw new ErroDeNegocio('No PDV só é possível cancelar vendas do dia. Para vendas antigas, use a aba Vendas (gestor).', 422);
          }
          if (autorizacaoCancel) await consumirAutorizacao(tx, autorizacaoCancel);
        }

        // O status vira CANCELADA AQUI, antes de qualquer recálculo derivado.
        // Este era um defeito real: o bloco do cliente lá embaixo filtra
        // `status: 'FINALIZADA'` — e como a venda AINDA era FINALIZADA naquele
        // instante, ela continuava contada, e estornar nunca reduzia
        // valorTotalComprado/frequencia/ticketMedio. Como tudo roda numa
        // transação, se algo falhar depois o rollback desfaz esta escrita.
        const vendaJaCancelada = await tx.venda.update({ where: { id }, data: { status: 'CANCELADA' } });

        // 10/12 — itens de mesa pagos por esta venda voltam a ficar "a pagar", e a mesa que tinha
        // ficado paga volta para o caixa (o cliente ainda deve esses itens).
        const itensDaMesa = await tx.comandaItem.findMany({ where: { empresaId: user.empresaId, vendaId: id }, select: { comandaId: true } });
        if (itensDaMesa.length) {
          await tx.comandaItem.updateMany({ where: { empresaId: user.empresaId, vendaId: id }, data: { vendaId: null, pagoEm: null } });
          await tx.comanda.updateMany({ where: { empresaId: user.empresaId, id: { in: [...new Set(itensDaMesa.map((i) => i.comandaId))] }, status: 'PAGA' }, data: { status: 'FECHANDO', vendaId: null, fechadaEm: null } });
        }

        // Estorna EXATAMENTE o que a venda baixou (movimentações VENDA com documento = venda):
        // produto sem controle de estoque não teve baixa e não ganha estoque; componentes de
        // kit baixados na venda voltam junto.
        const baixas = body.estornarEstoque
          ? await tx.estoqueMovimentacao.groupBy({
              by: ['produtoId', 'filialId', 'kitProdutoId'],
              where: { empresaId: venda.empresaId, documento: id, tipo: 'VENDA' },
              _sum: { quantidade: true },
            })
          : [];
        // P1 — estorno trava as linhas na mesma ordem fixa da venda.
        await travarEstoquesEmOrdem(tx, baixas.map((b) => ({ filialId: b.filialId, produtoId: b.produtoId })));
        for (const baixa of baixas) {
          const quantidade = Math.abs(Number(baixa._sum.quantidade ?? 0));
          if (quantidade <= 0) continue;
          await aplicarMovimento(tx, {
            empresaId: venda.empresaId,
            filialId: baixa.filialId,
            produtoId: baixa.produtoId,
            usuarioId: user.id,
            tipo: 'DEVOLUCAO',
            quantidade,
            motivo: baixa.kitProdutoId ? `${motivoCancelamento} (componente de kit)` : motivoCancelamento,
            documento: id,
            origem: 'MANUAL',
            // Componente de kit volta marcado com o kit de origem (rastreio do estorno).
            kitProdutoId: baixa.kitProdutoId,
          });
        }

        if (body.estornarFinanceiro) await tx.financeiro.updateMany({ where: { vendaId: id, empresaId: user.empresaId }, data: { status: 'CANCELADO' } });
        // D5 (SIM-C) — o que foi pago com vale-troca volta para o vale (e o vale volta a valer).
        if (body.estornarFinanceiro) await devolverValesDaVenda(tx, user.empresaId, venda.pagamentos);
        // Fase 4: crediário da venda é cancelado junto (recusa se já houve parcela recebida).
        await cancelarCrediarioDaVenda(tx, user.empresaId, id);

        const filialVenda = await tx.filial.findFirst({
          where: { id: venda.filialId, empresaId: venda.empresaId },
          select: { fusoHorario: true },
        });
        const diaOperacional = venda.dataOperacional
          ? venda.dataOperacional.toISOString().slice(0, 10)
          : dataNoFuso(venda.createdAt, filialVenda?.fusoHorario);
        const hoje = venda.dataOperacional ?? dataOperacionalDate(venda.createdAt, filialVenda?.fusoHorario);
        const indicador = await tx.indicadorDiario.findUnique({ where: { empresaId_filialId_data: { empresaId: venda.empresaId, filialId: venda.filialId, data: hoje } } });
        if (body.estornarFinanceiro && indicador) {
          const faturamento = Math.max(0, Number(indicador.faturamento) - Number(venda.total));
          const qtd = Math.max(0, indicador.qtdVendas - 1);
          await tx.indicadorDiario.update({ where: { id: indicador.id }, data: { faturamento, qtdVendas: qtd, ticketMedio: qtd ? faturamento / qtd : 0 } });
        }

        if (body.estornarFinanceiro && venda.clienteId) {
          // Agregação no banco (antes: TODAS as vendas do cliente eram carregadas na memória a cada cancelamento).
          const agregado = await tx.venda.aggregate({ where: { empresaId: user.empresaId, clienteId: venda.clienteId, status: 'FINALIZADA' }, _sum: { total: true }, _count: { _all: true }, _max: { createdAt: true } });
          const totalCliente = Number(agregado._sum.total ?? 0);
          const freq = agregado._count._all;
          const ultima = agregado._max.createdAt ?? null;
          await tx.cliente.update({ where: { id: venda.clienteId }, data: { valorTotalComprado: totalCliente, frequencia: freq, ticketMedio: freq ? totalCliente / freq : 0, ultimaCompra: ultima } });
        }

        const dinheiroEstornado = venda.pagamentos.length > 0
          ? venda.pagamentos.filter((pagamento) => pagamento.forma === 'DINHEIRO').reduce((soma, pagamento) => soma + Number(pagamento.valor), 0)
          : venda.formaPagamento === 'DINHEIRO' ? Number(venda.total) : 0;
        if (body.estornarFinanceiro && venda.caixaId && dinheiroEstornado > 0) {
          // Estorna apenas a parcela em dinheiro. Em pagamento misto, subtrair
          // o total da venda da gaveta inventaria um valor que não entrou nela.
          // REGRESSÃO: só estorna se o caixa estiver ABERTO. Caixa fechado não
          // deve ter saldo alterado nem receber movimentação de estorno automática.
          const caixaVenda = await tx.caixa.findUnique({ where: { id: venda.caixaId }, select: { status: true } });
          // Caixa da venda ainda aberto: o dinheiro sai dele. Já fechado: no PDV,
          // o dinheiro devolvido ao cliente sai do caixa aberto AGORA pelo operador
          // (senão a gaveta de hoje sobraria sem explicação no fechamento).
          let caixaDoEstorno: string | null = caixaVenda?.status === 'ABERTO' ? venda.caixaId : null;
          if (!caixaDoEstorno && somenteOperadorPdv) {
            const atual = await tx.caixa.findFirst({ where: { empresaId: user.empresaId, usuarioId: user.id, status: 'ABERTO' }, select: { id: true, saldo: true } });
            if (!atual) throw new ErroDeNegocio('Abra o seu caixa para devolver o dinheiro ao cliente.', 422);
            if (Number(atual.saldo) < dinheiroEstornado) throw new ErroDeNegocio(`Não há dinheiro suficiente na gaveta para devolver R$ ${dinheiroEstornado.toFixed(2)}.`, 422);
            caixaDoEstorno = atual.id;
          }
          // P14: a devolução ao cliente é ESTORNO, não SANGRIA (antes gravava
          // SANGRIA e inflava as sangrias de quem consultava por tipo).
          if (caixaDoEstorno) {
            await tx.caixa.update({ where: { id: caixaDoEstorno }, data: { saldo: { decrement: dinheiroEstornado } } });
            await tx.movimentacaoCaixa.create({ data: { caixaId: caixaDoEstorno, vendaId: id, tipo: 'ESTORNO', valor: dinheiroEstornado, motivo: motivoCancelamento, usuarioId: user.id, origem: 'AUTOMATICO', autorizadoPorId: autorizacaoCancel?.supervisorId ?? null } });
            estornoDinheiro = { valor: dinheiroEstornado, caixaId: caixaDoEstorno };
          }
        }

        return vendaJaCancelada;
      };

      if (notasAutorizadas.length || pixADevolver > 0) {
        try {
          await prisma.$transaction(async (tx) => { await cancelarNaTransacao(tx); throw new ValidacaoConcluida(); });
        } catch (e) {
          if (!(e instanceof ValidacaoConcluida)) throw e;
        }
        estornoDinheiro = { valor: 0, caixaId: null };
      }
      if (notasAutorizadas.length) {
        const justificativa = `Venda cancelada: ${motivoCancelamento}`.slice(0, 255);
        for (const nota of notasAutorizadas) {
          try {
            await cancelarDocumento(user.empresaId, nota.id, justificativa, user.id);
          } catch (e) {
            const tipoNota = nota.modelo === 'NFE' ? 'NF-e' : 'NFC-e';
            if (e instanceof ErroDeNegocio) throw new ErroDeNegocio(`A venda não foi cancelada porque a ${tipoNota} não pôde ser cancelada. ${e.message}`, e.status);
            throw e;
          }
        }
      }
      if (pixADevolver > 0) {
        devolucaoPix = await devolverPixDaVenda({
          empresaId: user.empresaId, vendaId: id, valor: pixADevolver, chaveBase: `cancel:${id}`, usuarioId: user.id,
          motivo: motivoCancelamento, autorizadoPorId: autorizacaoCancel?.supervisorId ?? null, manual: body.pixDevolvidoManualmente,
        });
      }
      const vendaCancelada = await prisma.$transaction(cancelarNaTransacao);

      await registrarAuditoria({
        usuarioId: user.id, empresaId: user.empresaId, acao: 'EDITAR', entidade: 'Venda', entidadeId: id,
        valorNovo: vendaCancelada, origem: 'MANUAL', ip: req.ip,
        contexto: `Cancelamento transacional (${motivoCancelamento}).${notasAutorizadas.length ? ` Nota fiscal cancelada junto (${notasAutorizadas.map((n) => n.modelo).join(', ')}).` : ''} ${devolucaoPix ? ` PIX devolvido ao cliente: R$ ${devolucaoPix.valor.toFixed(2)} (${devolucaoPix.modo === 'MANUAL' ? 'por fora, confirmado pelo gestor' : 'pelo provedor'}).` : ''} Estorno de estoque: ${body.estornarEstoque ? 'sim' : 'não'}; estorno financeiro (financeiro, indicadores, metas, cliente e caixa): ${body.estornarFinanceiro ? 'sim' : 'não'}.${supervisorCancelValido ? ` Autorizado no balcão pelo supervisor ${autorizacaoCancel?.supervisorNome} (${autorizacaoCancel?.supervisorId}).` : ''}`,
      });
      // Dados extras para o comprovante de cancelamento impresso no PDV.
      return { ...vendaCancelada, estorno: { dinheiro: estornoDinheiro.valor, caixaId: estornoDinheiro.caixaId, pix: devolucaoPix ? { valor: devolucaoPix.valor, modo: devolucaoPix.modo, emProcessamento: devolucaoPix.partes.some((p) => p.status === 'EM_PROCESSAMENTO') } : null }, autorizadoPor: autorizacaoCancel ? { id: autorizacaoCancel.supervisorId, nome: autorizacaoCancel.supervisorNome } : null, motivo: motivoCancelamento };
    },
  );

  app.get(
    '/vendas/dashboard',
    { preHandler: [app.authenticate, await permissaoMiddleware('vendas', 'visualizar')] },
    async (req: FastifyRequest) => {
      const user = req.usuarioValidado || req.user;
      // `dias` alimenta o seletor Hoje / 7 dias / 30 dias do layout de
      // referência. Os campos antigos (faturamento/qtdVendas/ticketMedio/
      // indicadores/crescimento) continuam vindo exatamente iguais — a
      // resposta só GANHOU campos, nunca perdeu.
      const { dias } = z
        .object({
          dias: z.coerce.number().int().refine((v) => [1, 7, 30].includes(v), 'Use 1, 7 ou 30 dias.').default(30),
        })
        .parse(req.query);

      // P3 — usuário limitado à filial vê só os números da própria filial.
      const limiteFilial = await filialDoUsuario(user.id, user.empresaId, GESTAO_PDV_VENDAS);
      const daFilial = limiteFilial ? { filialId: limiteFilial } : {};
      const gravados = await prisma.indicadorDiario.findMany({ where: { empresaId: user.empresaId, ...daFilial }, orderBy: { data: 'desc' }, take: 30 });
      // IndicadorDiario guarda o que foi vendido. O que voltou sai do faturamento no dia da
      // devolução; quantidade e ticket médio continuam sobre as vendas feitas.
      // 62 dias cobrem as duas janelas de 30 dias comparadas abaixo.
      const desdeDevolucoes = new Date(Math.min(gravados.at(-1)?.data.getTime() ?? Infinity, Date.now() - 62 * 86_400_000));
      const devolucoes = await devolucoesDoPeriodo(user.empresaId, { gte: desdeDevolucoes }, daFilial);
      const devolvidoNoDia = devolvidoPor(devolucoes, (d) => `${d.filialId}|${dataNoFuso(d.createdAt)}`);
      const indicadores = gravados.map((i) => {
        const volta = devolvidoNoDia.get(`${i.filialId}|${i.data.toISOString().slice(0, 10)}`);
        return volta ? { ...i, faturamento: arred2(Number(i.faturamento) - volta) } : i;
      });
      const faturamento = indicadores.reduce((s, i) => s + Number(i.faturamento), 0);
      const qtdVendas = indicadores.reduce((s, i) => s + i.qtdVendas, 0);
      const ticketMedio = qtdVendas ? gravados.reduce((s, i) => s + Number(i.faturamento), 0) / qtdVendas : 0;
      const [ultimo, anterior] = [indicadores[0], indicadores[1]];
      const crescimento = anterior && Number(anterior.faturamento) !== 0
        ? ((Number(ultimo?.faturamento || 0) - Number(anterior.faturamento)) / Number(anterior.faturamento)) * 100
        : 0;

      const hoje = new Date();
      const hojeUtc = new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()));
      const inicioPeriodo = new Date(hojeUtc);
      inicioPeriodo.setUTCDate(inicioPeriodo.getUTCDate() - (dias - 1));
      // Janela anterior de mesmo tamanho: base real para os deltas dos KPIs.
      // A data do indicador é gravada em UTC (meia-noite no banco), então a
      // comparação também precisa usar fronteira UTC — senão o dia local fica
      // deslocado por 3h/4h e o dashboard perde a venda do dia atual.
      const inicioAnterior = new Date(inicioPeriodo);
      inicioAnterior.setUTCDate(inicioAnterior.getUTCDate() - dias);

      const [indicadoresJanela, gruposPeriodo, gruposAnterior] = await Promise.all([
        prisma.indicadorDiario.findMany({ where: { empresaId: user.empresaId, ...daFilial, data: { gte: inicioAnterior } } }),
        prisma.venda.groupBy({
          by: ['status'],
          where: { empresaId: user.empresaId, ...daFilial, createdAt: { gte: inicioPeriodo } },
          _count: { _all: true },
        }),
        prisma.venda.groupBy({
          by: ['status'],
          where: { empresaId: user.empresaId, ...daFilial, createdAt: { gte: inicioAnterior, lt: inicioPeriodo } },
          _count: { _all: true },
        }),
      ]);

      const somarJanela = (de: Date, ate: Date | null) => {
        const linhas = indicadoresJanela.filter((i) => i.data >= de && (!ate || i.data < ate));
        const bruto = linhas.reduce((s, i) => s + Number(i.faturamento), 0);
        const qtd = linhas.reduce((s, i) => s + i.qtdVendas, 0);
        const volta = devolucoes
          .filter((d) => { const dia = new Date(`${dataNoFuso(d.createdAt)}T00:00:00Z`); return dia >= de && (!ate || dia < ate); })
          .reduce((s, d) => s + d.valor, 0);
        return { faturamento: arred2(bruto - volta), qtdVendas: qtd, ticketMedio: qtd ? bruto / qtd : 0 };
      };

      const periodo = somarJanela(inicioPeriodo, null);
      const periodoAnterior = somarJanela(inicioAnterior, inicioPeriodo);
      const porStatus = normalizarContagemPorStatus(gruposPeriodo);
      const porStatusAnterior = normalizarContagemPorStatus(gruposAnterior);
      const canceladasEstornos = contarCanceladasEstornos(porStatus);
      const vendidoHoje = Number(gravados.find((i) => i.data.getTime() === hojeUtc.getTime())?.faturamento ?? 0);
      const devolvidoHoje = devolucoes.filter((d) => dataNoFuso(d.createdAt) === hojeUtc.toISOString().slice(0, 10)).reduce((s, d) => s + d.valor, 0);
      const faturamentoHoje = arred2(vendidoHoje - devolvidoHoje);

      return {
        faturamento,
        qtdVendas,
        ticketMedio,
        indicadores,
        crescimento,
        meta: null,
        dias,
        inicio: inicioPeriodo,
        fim: hojeUtc,
        faturamentoHoje,
        faturamentoPeriodo: periodo.faturamento,
        qtdVendasPeriodo: periodo.qtdVendas,
        ticketMedioPeriodo: periodo.ticketMedio,
        faturamentoAnterior: periodoAnterior.faturamento,
        ticketMedioAnterior: periodoAnterior.ticketMedio,
        crescimentoPeriodo: variacaoPercentual(periodo.faturamento, periodoAnterior.faturamento),
        crescimentoTicketMedio: variacaoPercentual(periodo.ticketMedio, periodoAnterior.ticketMedio),
        porStatus,
        porStatusAnterior,
        canceladasEstornos,
        crescimentoCanceladas: variacaoPercentual(canceladasEstornos, contarCanceladasEstornos(porStatusAnterior)),
      };
    },
  );
}