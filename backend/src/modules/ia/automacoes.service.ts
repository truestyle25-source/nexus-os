/**
 * Motor SE/ENTÃO das automações (aba Alertas). Saiu de `ia.routes.ts` no plano 6 da Fase 4
 * para ser usado também pelo agendador (`automacoes-agendador.ts`); a rota continua igual.
 */
import { prisma } from '../../lib/prisma.js';
import { metasComVendas } from '../../lib/metas-vendas.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { CATEGORIA_ABATIMENTO } from '../../lib/crediario-no-caixa.js';
import { GESTAO_ESTOQUE, GESTAO_FINANCEIRO, GESTAO_RELATORIOS } from '../../lib/escopo-filial.js';

/* ========================================================================= *
 * Motor SE/ENTÃO — regras cadastradas da aba Alertas (Seção 29)
 *
 * Correção de comportamento simulado: POST /automacao/executar rodava cinco
 * verificações fixas e NUNCA lia a tabela RegraAutomacao. A regra criada na
 * tela era só um registro de catálogo — `condicao.param` e a severidade
 * escolhidas não influenciavam nada e a ação `notificar_gestor` nunca gerava
 * notificação. As funções deste bloco executam de fato as regras ativas; o
 * handler as chama ANTES das verificações fixas, para que quando os dois
 * enxergarem o mesmo fato o alerta nasça com a severidade que o usuário
 * escolheu e a checagem fixa apenas deduplique em cima dele.
 * ========================================================================= */

/** Subconjunto do enum TipoAlerta que este motor sabe gerar. */
type TipoAlertaLocal =
  | 'ESTOQUE_BAIXO'
  | 'ESTOQUE_ZERADO'
  | 'VALIDADE'
  | 'META_BAIXA'
  | 'DESPESA_ALTA'
  | 'COMPRA_PENDENTE';

type Prioridade = 'BAIXA' | 'MEDIA' | 'ALTA' | 'CRITICA';

const PRIORIDADES_VALIDAS: Prioridade[] = ['BAIXA', 'MEDIA', 'ALTA', 'CRITICA'];
const PESO_PRIORIDADE: Record<Prioridade, number> = { BAIXA: 0, MEDIA: 1, ALTA: 2, CRITICA: 3 };

/** As cinco condições do construtor -> tipo real do enum TipoAlerta. */
const TIPO_DA_CONDICAO: Record<string, TipoAlertaLocal> = {
  estoque_min: 'ESTOQUE_BAIXO', // com saldo 0 o alerta vira ESTOQUE_ZERADO
  validade: 'VALIDADE',
  meta_70: 'META_BAIXA',
  despesa_up: 'DESPESA_ALTA',
  compra_parada: 'COMPRA_PENDENTE',
};

/** Link canônico da aba de destino — nada de link quebrado na notificação. */
const LINK_DA_ENTIDADE: Record<string, string> = {
  Produto: '/produtos',
  Meta: '/metas',
  Compra: '/compras',
};

interface RegraLida {
  se: string;
  param: number;
  tipo: TipoAlertaLocal;
  severidade: Prioridade;
}

/**
 * Lê a coluna `condicao` (JSON gravado pelo modal). Texto livre legado ou JSON
 * fora do formato devolve `null`: a regra é pulada e contada como ignorada,
 * jamais derruba a execução do motor por causa de um registro antigo.
 */
function lerCondicaoDaRegra(condicao: string): RegraLida | null {
  let dados: { se?: unknown; param?: unknown; severidade?: unknown };
  try {
    dados = JSON.parse(condicao);
  } catch {
    return null;
  }
  if (!dados || typeof dados !== 'object') return null;
  const se = typeof dados.se === 'string' ? dados.se : '';
  const tipo = TIPO_DA_CONDICAO[se];
  if (!tipo) return null;
  const param = Number(dados.param);
  if (!Number.isFinite(param) || param < 0) return null;
  const bruto = typeof dados.severidade === 'string' ? dados.severidade.toUpperCase() : 'ALTA';
  const severidade = PRIORIDADES_VALIDAS.find((p) => p === bruto) ?? 'ALTA';
  return { se, param, tipo, severidade };
}

/** Ações do construtor SE/ENTÃO (as mesmas do modal da aba Alertas). */
export const ACOES_DE_REGRA = ['notificar_gestor', 'alerta_critico', 'ordem_compra', 'whatsapp', 'pausar_produto', 'bloquear_categoria'] as const;

/** Lê a coluna `acao` (JSON array de ids). Texto livre legado vira item único. */
function lerAcoesDaRegra(acao: string): string[] {
  if (!acao) return [];
  try {
    const ids = JSON.parse(acao);
    if (Array.isArray(ids)) return ids.map((id) => String(id));
  } catch {
    // legado em texto livre — tratado abaixo
  }
  return [acao];
}

/**
 * Severidade efetiva do alerta: a escolhida no modal, elevada a ALTA quando a
 * ação `alerta_critico` está marcada. Nenhuma ação ABAIXA a severidade.
 */
function prioridadeDaRegra(severidade: Prioridade, acoes: string[]): Prioridade {
  if (acoes.includes('alerta_critico') && PESO_PRIORIDADE.ALTA > PESO_PRIORIDADE[severidade]) {
    return 'ALTA';
  }
  return severidade;
}

/**
 * Valida o corpo de POST /automacao/regras. Antes, o `req.body as any` ia
 * direto para o Prisma: payload sem nome (ou com nome não-string) virava
 * PrismaClientValidationError e o gestor recebia HTTP 500 sem entender nada.
 */
export function validarCorpoDeRegra(body: unknown): { nome: string; condicao: string; acao: string } {
  const bruto = (body ?? {}) as Record<string, unknown>;
  const nome = typeof bruto.nome === 'string' ? bruto.nome.trim() : '';
  const condicao = typeof bruto.condicao === 'string' ? bruto.condicao.trim() : '';
  const acao = typeof bruto.acao === 'string' ? bruto.acao.trim() : '';

  if (nome.length < 3) {
    throw new ErroDeNegocio('Dê um nome com pelo menos 3 caracteres para a regra.');
  }
  if (nome.length > 120) throw new ErroDeNegocio('Nome da regra pode ter no máximo 120 caracteres.');
  if (!condicao) throw new ErroDeNegocio('A condição da regra (SE) é obrigatória.');
  if (condicao.length > 2000) {
    throw new ErroDeNegocio('Condição muito longa (máximo 2000 caracteres).');
  }
  if (!acao) throw new ErroDeNegocio('A ação da regra (ENTÃO) é obrigatória.');
  if (acao.length > 2000) throw new ErroDeNegocio('Ação muito longa (máximo 2000 caracteres).');
  // Uma regra que o motor não sabe ler seria um botão que "cria" mas não faz
  // nada — recusamos na origem, com mensagem que o próprio modal entende.
  if (!lerCondicaoDaRegra(condicao)) {
    throw new ErroDeNegocio(
      'Condição fora do formato aceito. Use uma das cinco condições do construtor SE/ENTÃO, com parâmetro numérico.',
    );
  }
  const acoes = lerAcoesDaRegra(acao);
  if (acoes.length === 0) {
    throw new ErroDeNegocio('Selecione ao menos uma ação em ENTÃO.');
  }
  // Plano 6: ação que o motor não conhece era salva e nunca fazia nada (ex.: "notificar").
  const desconhecidas = acoes.filter((id) => !(ACOES_DE_REGRA as readonly string[]).includes(id));
  if (desconhecidas.length > 0) {
    throw new ErroDeNegocio(
      `Ação desconhecida: ${desconhecidas.slice(0, 3).join(', ')}. Ações válidas: ${ACOES_DE_REGRA.join(', ')}.`,
    );
  }
  return { nome, condicao, acao };
}

/**
 * Executa as regras ativas da empresa.
 *
 * Devolve as regras efetivamente avaliadas, quantas ficaram ignoradas por
 * formato legado e os alertas criados — cada um com notificação quando a ação
 * `notificar_gestor` está marcada. A deduplicação é a mesma das verificações
 * fixas: no máximo um alerta ABERTO por (tipo, entidade, entidadeId), ou por
 * dia no caso de DESPESA_ALTA, então rodar o motor duas vezes nunca duplica.
 */
export async function executarRegrasCadastradas(empresaId: string): Promise<{
  regrasExecutadas: number;
  regrasIgnoradas: number;
  alertas: any[];
}> {
  const regras = await prisma.regraAutomacao.findMany({
    where: { empresaId, ativa: true },
    orderBy: { createdAt: 'asc' },
  });

  const regrasValidas: Array<{ regra: (typeof regras)[number]; cond: RegraLida }> = [];
  let regrasIgnoradas = 0;
  for (const regra of regras) {
    const cond = lerCondicaoDaRegra(regra.condicao);
    if (cond) regrasValidas.push({ regra, cond });
    else regrasIgnoradas += 1;
  }

  const alertasCriados: any[] = [];
  if (regrasValidas.length === 0) {
    return { regrasExecutadas: 0, regrasIgnoradas, alertas: alertasCriados };
  }

  const agora = new Date();
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const seteDiasAtras = new Date();
  seteDiasAtras.setDate(seteDiasAtras.getDate() - 7);

  const seAtivas = new Set(regrasValidas.map((item) => item.cond.se));

  // Dados consultados só quando alguma regra os usa — mesmo critério das
  // verificações fixas, para as duas rodadas enxergarem o mesmo mundo.
  const estoques =
    seAtivas.has('estoque_min') || seAtivas.has('validade')
      ? await prisma.estoque.findMany({ where: { empresaId }, include: { produto: true, filial: true } })
      : [];
  const metas = seAtivas.has('meta_70') ? await metasComVendas(empresaId, await prisma.meta.findMany({ where: { empresaId } })) : [];

  let totalDespesasHoje = 0;
  let media7dias = 0;
  if (seAtivas.has('despesa_up')) {
    const despesasHoje = await prisma.financeiro.findMany({
      where: { empresaId, tipo: 'DESPESA', status: { not: 'CANCELADO' }, categoria: { not: CATEGORIA_ABATIMENTO }, createdAt: { gte: hoje } },
    });
    const despesas7dias = await prisma.financeiro.findMany({
      where: { empresaId, tipo: 'DESPESA', status: { not: 'CANCELADO' }, categoria: { not: CATEGORIA_ABATIMENTO }, createdAt: { gte: seteDiasAtras, lt: hoje } },
    });
    totalDespesasHoje = despesasHoje.reduce((s, f) => s + Number(f.valor), 0);
    const diasComDados = new Set(
      despesas7dias.map((f) => new Date(f.createdAt).toISOString().slice(0, 10)),
    ).size;
    media7dias = diasComDados
      ? despesas7dias.reduce((s, f) => s + Number(f.valor), 0) / diasComDados
      : 0;
  }

  const compras = seAtivas.has('compra_parada')
    ? await prisma.compra.findMany({
        where: { empresaId, status: { in: ['SOLICITADA', 'PEDIDO'] } },
        include: { fornecedor: { select: { nome: true } }, filial: { select: { nome: true } } },
      })
    : [];

  interface Candidato {
    tipo: TipoAlertaLocal;
    titulo: string;
    descricao: string;
    entidade?: string;
    entidadeId?: string;
    /** Filial do fato (estoque, meta, compra). Sem filial = fato da empresa toda. */
    filialId?: string | null;
  }

  for (const { regra, cond } of regrasValidas) {
    const acoes = lerAcoesDaRegra(regra.acao);
    const prioridade = prioridadeDaRegra(cond.severidade, acoes);
    const notificar = acoes.includes('notificar_gestor');
    const nomeRegra = regra.nome;
    const candidatos: Candidato[] = [];

    if (cond.se === 'estoque_min') {
      for (const est of estoques) {
        if (Number(est.quantidade) > cond.param) continue;
        const zerado = Number(est.quantidade) === 0;
        candidatos.push({
          tipo: zerado ? 'ESTOQUE_ZERADO' : 'ESTOQUE_BAIXO',
          titulo: `${zerado ? 'Estoque zerado' : 'Estoque baixo'}: ${est.produto.nome}`,
          descricao: `Regra "${nomeRegra}": saldo de ${est.quantidade} un. na filial ${est.filial.nome} (parâmetro: <= ${cond.param}).`,
          entidade: 'Produto',
          entidadeId: est.produtoId,
          filialId: est.filialId,
        });
      }
    } else if (cond.se === 'validade') {
      for (const est of estoques) {
        if (!est.produto.validade) continue;
        const dias = (new Date(est.produto.validade).getTime() - agora.getTime()) / 86_400_000;
        if (dias > cond.param || dias < 0) continue;
        candidatos.push({
          tipo: 'VALIDADE',
          titulo: `Validade próxima: ${est.produto.nome}`,
          descricao: `Regra "${nomeRegra}": vence em aproximadamente ${Math.ceil(dias)} dia(s) (parâmetro: ${cond.param} dias).`,
          entidade: 'Produto',
          entidadeId: est.produtoId,
          filialId: est.filialId,
        });
      }
    } else if (cond.se === 'meta_70') {
      for (const meta of metas) {
        const pct = Number(meta.percentual);
        if (!(pct > 0 && pct < cond.param)) continue;
        candidatos.push({
          tipo: 'META_BAIXA',
          titulo: `Meta abaixo de ${cond.param}%: ${meta.tipo} (${meta.periodo})`,
          descricao: `Regra "${nomeRegra}": meta atingiu apenas ${pct.toFixed(1)}%.`,
          entidade: 'Meta',
          entidadeId: meta.id,
          filialId: meta.filialId,
        });
      }
    } else if (cond.se === 'despesa_up') {
      if (media7dias && totalDespesasHoje > media7dias * (1 + cond.param / 100)) {
        candidatos.push({
          tipo: 'DESPESA_ALTA',
          titulo: 'Aumento expressivo de despesas',
          descricao:
            `Regra "${nomeRegra}": despesas de hoje (R$ ${totalDespesasHoje.toFixed(2)}) acima de ` +
            `${cond.param}% da média dos últimos 7 dias (R$ ${media7dias.toFixed(2)}).`,
        });
      }
    } else if (cond.se === 'compra_parada') {
      const corte = new Date(agora.getTime());
      corte.setDate(corte.getDate() - cond.param);
      for (const compra of compras) {
        if (compra.createdAt.getTime() >= corte.getTime()) continue;
        const fornecedorNome = compra.fornecedor?.nome ? ` do fornecedor ${compra.fornecedor.nome}` : '';
        const filialNome = compra.filial?.nome ? ` para a filial ${compra.filial.nome}` : '';
        candidatos.push({
          tipo: 'COMPRA_PENDENTE',
          titulo: `Compra parada há mais de ${cond.param} dias: Pedido #${compra.id.slice(-6)}`,
          descricao:
            `Regra "${nomeRegra}": pedido em status ${compra.status}${fornecedorNome}${filialNome}, ` +
            `criado em ${compra.createdAt.toLocaleDateString('pt-BR')}, sem confirmação nem recebimento.`,
          entidade: 'Compra',
          entidadeId: compra.id,
          filialId: compra.filialId,
        });
      }
    }

    for (const cand of candidatos) {
      const chaves = { empresaId, tipo: cand.tipo, status: 'ABERTO' as const };
      const existente = cand.entidade
        ? await prisma.alerta.findFirst({
            where: { ...chaves, entidade: cand.entidade, entidadeId: cand.entidadeId ?? null },
          })
        : cand.tipo === 'DESPESA_ALTA'
          ? await prisma.alerta.findFirst({ where: { ...chaves, createdAt: { gte: hoje } } })
          : await prisma.alerta.findFirst({ where: chaves });
      if (existente) continue;

      const alerta = await prisma.alerta.create({
        data: {
          empresaId,
          tipo: cand.tipo,
          prioridade,
          titulo: cand.titulo,
          descricao: cand.descricao,
          entidade: cand.entidade ?? null,
          entidadeId: cand.entidadeId ?? null,
          origem: 'AUTOMATICO',
        },
      });
      alertasCriados.push(alerta);

      if (notificar) {
        await notificarDestinatarios(empresaId, {
          tipo: cand.tipo,
          prioridade,
          titulo: alerta.titulo,
          mensagem: alerta.descricao,
          link: cand.entidade ? (LINK_DA_ENTIDADE[cand.entidade] ?? null) : null,
          filialId: cand.filialId ?? null,
        });
      }
    }
  }

  return { regrasExecutadas: regrasValidas.length, regrasIgnoradas, alertas: alertasCriados };
}


/* ========================================================================= *
 * Plano 6 — destinatários da notificação
 *
 * Antes a notificação era gravada sem `usuarioId` e aparecia no sininho de TODOS, inclusive
 * de quem não pode ver o módulo e de quem é de outra filial. Agora vai uma por usuário:
 *  - usuário ATIVO com `notificacoes:visualizar` e `<módulo do alerta>:visualizar`;
 *  - fato de uma filial: só quem não tem limite de filial ou é daquela filial (regra do P3);
 *  - fato da empresa toda (ex.: despesa do dia): só quem não tem limite de filial.
 * ========================================================================= */

/** Módulo que precisa ser visível para receber cada tipo de alerta, e quem "administra" a área. */
const AREA_DO_ALERTA: Record<string, { modulo: string; gestao: string[] }> = {
  ESTOQUE_BAIXO: { modulo: 'estoque', gestao: GESTAO_ESTOQUE },
  ESTOQUE_ZERADO: { modulo: 'estoque', gestao: GESTAO_ESTOQUE },
  VALIDADE: { modulo: 'estoque', gestao: GESTAO_ESTOQUE },
  META_BAIXA: { modulo: 'metas', gestao: ['metas', ...GESTAO_RELATORIOS] },
  DESPESA_ALTA: { modulo: 'financeiro', gestao: GESTAO_FINANCEIRO },
  COMPRA_PENDENTE: { modulo: 'compras', gestao: ['compras', ...GESTAO_ESTOQUE] },
};

// N4 — alerta de estoque vai para quem REPÕE (estoque: criar, editar ou administrar), sem
// exigir a permissão "notificações": cada usuário sempre vê as próprias notificações
// (GET /notificacoes). Antes ia para todo mundo com "notificações" + "estoque: visualizar",
// o que incluía operadores de caixa e excluía o usuário de estoque montado à mão.
const ALERTAS_PARA_QUEM_REPOE = new Set(['ESTOQUE_BAIXO', 'ESTOQUE_ZERADO', 'VALIDADE']);

export async function destinatariosDoAlerta(empresaId: string, tipo: string, filialId: string | null): Promise<string[]> {
  const area = AREA_DO_ALERTA[tipo] ?? { modulo: 'alertas', gestao: ['alertas'] };
  const quemRepoe = ALERTAS_PARA_QUEM_REPOE.has(tipo);
  const usuarios = await prisma.usuario.findMany({
    where: {
      empresaId,
      status: 'ATIVO',
      AND: quemRepoe
        ? [{ permissoes: { some: { modulo: area.modulo, acao: { in: ['criar', 'editar', 'administrar'] }, permitido: true } } }]
        : [
            { permissoes: { some: { modulo: 'notificacoes', acao: 'visualizar', permitido: true } } },
            { permissoes: { some: { modulo: area.modulo, acao: 'visualizar', permitido: true } } },
          ],
    },
    select: {
      id: true,
      filialId: true,
      permissoes: { where: { permitido: true, acao: 'administrar', modulo: { in: area.gestao } }, select: { id: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  return usuarios
    .filter((u) => {
      const limite = u.permissoes.length > 0 || !u.filialId ? null : u.filialId;
      if (!limite) return true;
      return !!filialId && filialId === limite;
    })
    .map((u) => u.id);
}

/** Grava uma notificação para cada destinatário do alerta. Devolve quantas gravou. */
export async function notificarDestinatarios(
  empresaId: string,
  n: { tipo: string; prioridade: Prioridade; titulo: string; mensagem: string; link: string | null; filialId: string | null },
): Promise<number> {
  const ids = await destinatariosDoAlerta(empresaId, n.tipo, n.filialId);
  if (ids.length === 0) return 0;
  const r = await prisma.notificacao.createMany({
    data: ids.map((usuarioId) => ({
      empresaId,
      usuarioId,
      tipo: n.tipo,
      prioridade: n.prioridade,
      titulo: n.titulo,
      mensagem: n.mensagem,
      origem: 'AUTOMATICO',
      link: n.link,
    })),
  });
  return r.count;
}
