import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import {
  getEstoque,
  getFinanceiro,
  getVendas,
  type FonteRelatorio,
  type KpiRelatorio,
  type SugestaoGrafico,
  fusoDaEmpresa,
  whereVendasPeriodo,
} from './relatorios.service.js';
import { devolucoesDoPeriodo, devolvidoPorProduto } from '../../lib/devolucoes.js';
import { dataNoFuso } from '../../lib/fuso.js';
import { centavos, filtroCreatedAt, lerPeriodo, STATUS_VENDA_FATURADA } from '../../lib/periodo-relatorio.js';
import { registrarConsumoDaResposta } from '../nexus-ai/consumo.js';

export type FonteInterpretada = 'vendas' | 'financeiro' | 'estoque';
export type AgrupamentoIA = 'porForma' | 'porProduto' | 'porDia';

export interface InterpretacaoPergunta {
  fonte: FonteInterpretada;
  agrupamento: AgrupamentoIA;
  tipoGrafico: 'line' | 'bar' | 'doughnut';
  metricas: string[];
}

export interface DadosRelatorio {
  resumo: string;
  kpis: KpiRelatorio[];
  tabela: Array<Record<string, string | number>>;
  grafico: SugestaoGrafico;
  fonte: FonteInterpretada;
  periodo: { de: string | null; ate: string | null };
  /** true = estrutura montada localmente (Gemini ausente/erro). */
  fallback: boolean;
  /** Filial a que o relatório foi limitado (usuário com filial definida); null = empresa inteira. */
  filialId?: string | null;
}

export interface RelatorioGeradoDTO {
  id: string;
  empresaId: string;
  perguntaOriginal: string;
  titulo: string;
  tipo: string;
  dados: DadosRelatorio;
  insights: string[];
  criadoEm: Date;
}

/**
 * Interpreta a pergunta em linguagem natural (Seção 33):
 * - forma de pagamento/pix/dinheiro/cartão → doughnut porForma;
 * - top/produto/rentabilidade/estoque     → bar porProduto;
 * - por dia/evolução/linha                 → line porDia;
 * - padrão                                 → line porDia.
 * A aba ativa só desempata a FONTE quando não há palavra-chave.
 */
export function interpretarPergunta(pergunta: string, tab?: string): InterpretacaoPergunta {
  const p = pergunta.toLowerCase();
  const tem = (...ks: string[]) => ks.some((k) => p.includes(k));

  const querPagamento = tem(
    'forma de pagamento', 'formas de pagamento', 'pagamento',
    'pix', 'dinheiro', 'cartão', 'cartao',
    'crédito', 'credito', 'débito', 'debito', 'boleto',
    'transferência', 'transferencia',
  );
  const querProduto = tem('top', 'produto', 'produtos', 'rentabilidade', 'mais vendido', 'mais vendidos', 'margem');
  const querEstoque = tem('estoque', 'ruptura');
  const querFinanceiro = tem(
    'financeiro', 'receita', 'receitas', 'despesa', 'despesas',
    'fluxo de caixa', 'resultado', 'lucro', 'prejuízo', 'prejuizo',
  );
  const querPorDia = tem(
    'por dia', 'evolução', 'evolucao', 'linha do tempo',
    'diário', 'diario', 'histórico', 'historico', 'período', 'periodo',
  );

  const metricas: string[] = [];
  if (querPagamento) metricas.push('formaPagamento');
  if (querProduto) metricas.push('produto');
  if (querEstoque) metricas.push('estoque');
  if (querFinanceiro) metricas.push('financeiro');
  if (querPorDia) metricas.push('porDia');

  // Fonte: estoque > financeiro > (aba ativa como hint) > vendas.
  let fonte: FonteInterpretada = 'vendas';
  if (querEstoque) fonte = 'estoque';
  else if (querFinanceiro) fonte = 'financeiro';
  else if (tab && /financeiro|dre/i.test(tab)) fonte = 'financeiro';

  // Gráfico: ordem de prioridade definida na Seção 33.
  if (fonte !== 'estoque' && querPagamento) {
    return { fonte, agrupamento: 'porForma', tipoGrafico: 'doughnut', metricas };
  }
  if (fonte === 'estoque' || querProduto) {
    return { fonte, agrupamento: 'porProduto', tipoGrafico: 'bar', metricas };
  }
  return { fonte, agrupamento: 'porDia', tipoGrafico: 'line', metricas };
}

function rotuloDia(d: Date): string {
  // Mesmo dia da chave (toISOString), independente do fuso do servidor.
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
}

function agruparPorDia(
  linhas: Array<{ data: Date; valor: number }>,
): { labels: string[]; values: number[] } {
  const mapa = new Map<string, { data: Date; valor: number }>();
  for (const l of linhas) {
    const chave = l.data.toISOString().slice(0, 10);
    const atual = mapa.get(chave) ?? { data: l.data, valor: 0 };
    atual.valor += l.valor;
    mapa.set(chave, atual);
  }
  const dias = [...mapa.values()]
    .sort((a, b) => a.data.getTime() - b.data.getTime())
    .slice(-30);
  return { labels: dias.map((x) => rotuloDia(x.data)), values: dias.map((x) => x.valor) };
}

/**
 * Agrega dados REAIS do Prisma no agrupamento pedido pela interpretação.
 * Todo valor vem do banco filtrado pela empresa — nada de inventar número.
 * (Estoque não passa por aqui: getEstoque já devolve bar porProduto.)
 */
export async function montarGrafico(
  interp: InterpretacaoPergunta,
  args: { empresaId: string; de?: string; ate?: string; filialId?: string },
): Promise<SugestaoGrafico> {
  const { empresaId } = args;

  // line por dia — financeiro (receita - despesa somados por dia).
  // P5: só o período muda aqui (fim do dia no fuso da empresa).
  if (interp.fonte === 'financeiro' && interp.agrupamento !== 'porForma') {
    const p = lerPeriodo(args.de, args.ate);
    const createdAt = filtroCreatedAt(p, p.de || p.ate ? await fusoDaEmpresa(empresaId) : null);
    const lanc = await prisma.financeiro.findMany({
      where: { empresaId, ...(args.filialId ? { filialId: args.filialId } : {}), ...(createdAt ? { createdAt } : {}), status: { not: 'CANCELADO' } } as never,
      select: { createdAt: true, valor: true, tipo: true },
    });
    const dias = agruparPorDia(
      lanc.map((l) => ({
        data: new Date(l.createdAt),
        valor: l.tipo === 'DESPESA' ? -Number(l.valor) : Number(l.valor),
      })),
    );
    return { tipo: 'line', labels: dias.labels, values: dias.values };
  }

  // Vendas: só FINALIZADAS e o período INTEIRO, agregado no banco (antes
  // somava até 2.000 vendas, com canceladas dentro).
  const whereBase = await whereVendasPeriodo(args);
  const where = { AND: [whereBase, { status: STATUS_VENDA_FATURADA }] };
  // Por produto e por dia o devolvido sai da conta; por forma de pagamento fica como foi vendido.
  const devolucoesDoGrafico = async () => {
    const p = lerPeriodo(args.de, args.ate);
    const datas = filtroCreatedAt(p, p.de || p.ate ? await fusoDaEmpresa(empresaId) : null);
    return devolucoesDoPeriodo(empresaId, datas, args.filialId ? { filialId: args.filialId } : {});
  };

  // doughnut por forma de pagamento.
  if (interp.agrupamento === 'porForma') {
    const grupos = await prisma.venda.groupBy({
      by: ['formaPagamento'],
      where: where as never,
      _sum: { total: true },
    });
    const entradas = grupos
      .map((g) => [String(g.formaPagamento), centavos(g._sum.total)] as [string, number])
      .sort((a, b) => b[1] - a[1]);
    return {
      tipo: 'doughnut',
      labels: entradas.map(([k]) => k),
      values: entradas.map(([, v]) => v),
    };
  }

  // bar por produto: soma de VendaItem.total por produto, top 12.
  if (interp.agrupamento === 'porProduto' && interp.fonte === 'vendas') {
    const vendidos = await prisma.vendaItem.groupBy({
      by: ['produtoId'],
      where: { venda: where } as never,
      _sum: { total: true },
    });
    const devolvido = devolvidoPorProduto(await devolucoesDoGrafico());
    const grupos = vendidos
      .map((g) => ({ produtoId: g.produtoId, total: Number(g._sum.total ?? 0) - (devolvido.get(g.produtoId)?.valor ?? 0) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 12);
    const produtos = await prisma.produto.findMany({
      where: { id: { in: grupos.map((g) => g.produtoId) } },
      select: { id: true, nome: true },
    });
    const nomes = new Map(produtos.map((pr) => [pr.id, pr.nome]));
    return {
      tipo: 'bar',
      labels: grupos.map((g) => (nomes.get(g.produtoId) ?? g.produtoId).slice(0, 18)),
      values: grupos.map((g) => centavos(g.total)),
    };
  }

  // line por dia — vendas por dia operacional (últimos 30 dias com dados).
  const porDia = await prisma.venda.groupBy({
    by: ['dataOperacional'],
    where: { AND: [where, { dataOperacional: { not: null } }] } as never,
    _sum: { total: true },
  });
  const linhas = porDia.map((g) => ({ data: new Date(g.dataOperacional as Date), valor: Number(g._sum.total ?? 0) }));
  // Venda antiga sem dia operacional: dia local pelo createdAt.
  const semDia = await prisma.venda.findMany({
    where: { AND: [where, { dataOperacional: null }] } as never,
    select: { createdAt: true, total: true },
    take: 2000,
  });
  for (const v of semDia) {
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(v.createdAt));
    linhas.push({ data: new Date(`${dia}T00:00:00Z`), valor: Number(v.total) });
  }
  for (const d of await devolucoesDoGrafico()) linhas.push({ data: new Date(`${dataNoFuso(d.createdAt, null)}T00:00:00Z`), valor: -d.valor });
  const dias = agruparPorDia(linhas);
  return { tipo: 'line', labels: dias.labels, values: dias.values.map(centavos) };
}

interface EstruturaIA {
  titulo: string;
  resumo: string;
  kpis: KpiRelatorio[];
  insights: string[];
  grafico: SugestaoGrafico;
}

function periodoTexto(de?: string, ate?: string): string {
  if (!de && !ate) return 'todo o histórico disponível';
  const fmt = (s?: string) => (s ? new Date(s).toLocaleDateString('pt-BR') : 'início');
  return `${fmt(de)} a ${fmt(ate)}`;
}

/**
 * Fallback determinístico (sem Gemini): título/resumo/insights calculados
 * localmente a partir dos MESMOS números reais da fonte — nunca inventado.
 */
function estruturaFallback(
  fonte: FonteRelatorio,
  interp: InterpretacaoPergunta,
  grafico: SugestaoGrafico,
  de?: string,
  ate?: string,
): EstruturaIA {
  const periodo = periodoTexto(de, ate);
  const kpis = fonte.kpis.slice(0, 4);
  // O recorte precisa aparecer no texto, não só no rótulo do KPI. Sem esta
  // frase, um relatório gerado sobre 500 de 1.240 registros se lê como se
  // cobrisse o período inteiro — e o número errado continua "certo" para quem
  // não percebe a diferença.
  const truncado = fonte.totalNoPeriodo > fonte.total;
  const avisoRecorte = truncado
    ? ` Atenção: a análise considera os ${fonte.total} registros mais recentes de ${fonte.totalNoPeriodo} existentes no período.`
    : '';
  const resumo =
    `${fonte.titulo}: ${fonte.total} registros em ${periodo}. ` +
    kpis.map((k) => `${k.label}: ${k.valor}`).join(' • ') +
    '.' + avisoRecorte;
  const insights: string[] = [
    `${fonte.titulo} — ${fonte.total} registros analisados (${periodo}).` +
      (truncado ? ` O período tem ${fonte.totalNoPeriodo}; foram usados os ${fonte.total} mais recentes.` : ''),
  ];
  if (kpis[0]) insights.push(`${kpis[0].label}: ${kpis[0].valor} (${kpis[0].delta}).`);
  if (grafico.labels.length > 0) {
    let imax = 0;
    grafico.values.forEach((v, i) => {
      if (v > grafico.values[imax]) imax = i;
    });
    insights.push(
      `Maior valor do gráfico (${interp.tipoGrafico}): ${grafico.labels[imax]} com ${grafico.values[imax].toLocaleString('pt-BR')}.`,
    );
  } else {
    insights.push('Sem lançamentos no período para desenhar o gráfico.');
  }
  return {
    titulo: `Relatório de ${fonte.titulo} — ${periodo}`,
    resumo,
    kpis,
    insights: insights.slice(0, 3),
    grafico,
  };
}

/**
 * Regra de ouro da validação: o valor do KPI precisa existir entre os KPIs
 * REAIS calculados — se o Gemini paraphrasear o número, o KPI é descartado.
 */
function normalizarKpi(candidato: unknown, reais: KpiRelatorio[]): KpiRelatorio | null {
  if (!candidato || typeof candidato !== 'object') return null;
  const o = candidato as Record<string, unknown>;
  if (typeof o.label !== 'string' || typeof o.valor !== 'string') return null;
  const rotulo: string = o.label;
  const valor: string = o.valor;
  const real = reais.find((k) => k.valor.trim() === valor.trim());
  if (!real) return null;
  const delta =
    typeof o.delta === 'string' && o.delta.trim() ? o.delta.trim().slice(0, 60) : real.delta;
  const subiu = typeof o.subiu === 'boolean' ? o.subiu : real.subiu;
  return { label: rotulo.trim().slice(0, 60), valor: real.valor, delta, subiu };
}

/**
 * Estrutura o relatório com o Gemini (mesmo padrão da IA do ia.routes.ts).
 * Retorna null quando não há chave/erro/JSON inválido → fallback local.
 */
async function estruturarComIA(
  pergunta: string,
  fonte: FonteRelatorio,
  grafico: SugestaoGrafico,
  interp: InterpretacaoPergunta,
  fb: EstruturaIA,
): Promise<EstruturaIA | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const modelo = process.env.GEMINI_MODEL || 'gemini-3.6-flash';

  const prompt = `Você é o NEXUS, analista de relatórios da NEXUS OS (pt-BR).
Abaixo estão DADOS REAIS já calculados no banco da empresa. Estruture um relatório executivo.
REGRAS CRÍTICAS:
1. NUNCA invente números. Em "kpis", copie "valor" EXATAMENTE como está nos dados reais.
2. Responda SOMENTE com JSON válido (sem markdown):
{"tituloRelatorio":"...","resumo":"2-3 frases executivas","kpis":[{"label":"...","valor":"...","delta":"...","subiu":true}],"insights":["frase 1","frase 2","frase 3"]}
3. "kpis": exatamente 3 objetos copiados dos KPIs reais (só o label/delta pode mudar).
4. "insights": exatamente 3 frases curtas e acionáveis citando números reais.
5. O gráfico já está definido como ${interp.tipoGrafico}; não é preciso devolvê-lo.

DADOS REAIS:
${JSON.stringify({ kpis: fonte.kpis, totais: { total: fonte.total, totalNoPeriodo: fonte.totalNoPeriodo, truncado: fonte.totalNoPeriodo > fonte.total, faturamento: fonte.faturamento }, grafico, tabela: fonte.tabela.slice(0, 12) })}
${fonte.totalNoPeriodo > fonte.total ? `\nATENÇÃO: os dados acima são um RECORTE — ${fonte.total} registros mais recentes de ${fonte.totalNoPeriodo} no período. Se escrever no resumo, deixe isso explícito.` : ''}

Pergunta do usuário: ${pergunta}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let r: Response;
    try {
      r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: 900,
              responseMimeType: 'application/json',
            },
          }),
          signal: controller.signal,
        },
      );
    } finally {
      clearTimeout(timeout);
    }
    if (!r.ok) return null;
    const data = (await r.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    await registrarConsumoDaResposta(data);
    const texto = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    if (!texto) return null;

    const bruto = texto.replace(/```json/gi, '').replace(/```/g, '').trim();
    const i0 = bruto.indexOf('{');
    const i1 = bruto.lastIndexOf('}');
    const json = JSON.parse(
      i0 >= 0 && i1 > i0 ? bruto.slice(i0, i1 + 1) : bruto,
    ) as Record<string, unknown>;

    const kpisIa = (Array.isArray(json.kpis) ? json.kpis : [])
      .map((k) => normalizarKpi(k, fonte.kpis))
      .filter((k): k is KpiRelatorio => k !== null);
    const insightsIa = (Array.isArray(json.insights) ? json.insights : [])
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim().slice(0, 240))
      .slice(0, 3);

    return {
      titulo:
        typeof json.tituloRelatorio === 'string' && json.tituloRelatorio.trim()
          ? json.tituloRelatorio.trim().slice(0, 140)
          : fb.titulo,
      resumo:
        typeof json.resumo === 'string' && json.resumo.trim()
          ? json.resumo.trim().slice(0, 600)
          : fb.resumo,
      kpis: kpisIa.length >= 3 ? kpisIa.slice(0, 3) : fb.kpis,
      insights: insightsIa.length > 0 ? insightsIa : fb.insights,
      grafico: fb.grafico,
    };
  } catch {
    return null;
  }
}

/**
 * Fluxo completo (Seção 33): fonte real → gráfico agregado → estrutura
 * (Gemini/fallback determinístico) → persistência em RelatorioGerado → DTO.
 */
export async function gerarRelatorioPorIA(args: {
  empresaId: string;
  pergunta: string;
  tab?: string;
  interpretacao: InterpretacaoPergunta;
  de?: string;
  ate?: string;
  filialId?: string;
}): Promise<RelatorioGeradoDTO> {
  const { empresaId, pergunta, interpretacao, de, ate, filialId } = args;

  // 1. Fonte de dados REAL do Prisma (o `tab` já age como hint na interpretação).
  const fonte =
    interpretacao.fonte === 'financeiro'
      ? await getFinanceiro({ empresaId, de, ate, filialId })
      : interpretacao.fonte === 'estoque'
        ? await getEstoque({ empresaId, filialId })
        : await getVendas({ empresaId, de, ate, filialId });

  // 2. Gráfico agregado no agrupamento pedido (estoque já vem pronto na fonte).
  let grafico =
    interpretacao.fonte === 'estoque'
      ? fonte.grafico
      : await montarGrafico(interpretacao, { empresaId, de, ate, filialId });
  if (grafico.values.length === 0) grafico = fonte.grafico;

  // 3. Estrutura: Gemini quando disponível; senão fallback determinístico.
  const fb = estruturaFallback(fonte, interpretacao, grafico, de, ate);
  const ia = await estruturarComIA(pergunta, fonte, grafico, interpretacao, fb);
  const estrutura = ia ?? fb;

  const dados: DadosRelatorio = {
    resumo: estrutura.resumo,
    kpis: estrutura.kpis,
    tabela: fonte.tabela,
    grafico: estrutura.grafico,
    fonte: interpretacao.fonte,
    periodo: { de: de ?? null, ate: ate ?? null },
    fallback: ia === null,
    filialId: filialId ?? null,
  };

  // 4. Persistência (id e criadoEm vêm do banco).
  const salvo = await prisma.relatorioGerado.create({
    data: {
      empresaId,
      perguntaOriginal: pergunta,
      titulo: estrutura.titulo,
      tipo: interpretacao.fonte,
      dados: dados as unknown as Prisma.InputJsonValue,
      insights: estrutura.insights as unknown as Prisma.InputJsonValue,
    },
  });

  return {
    id: salvo.id,
    empresaId,
    perguntaOriginal: pergunta,
    titulo: estrutura.titulo,
    tipo: interpretacao.fonte,
    dados,
    insights: estrutura.insights,
    criadoEm: salvo.criadoEm,
  };
}