/**
 * DRE por período (e por loja), calculada na leitura. Uma conta só para a rota GET /dre e para
 * o ponto de equilíbrio da tela Indicadores.
 */
import { prisma } from '../../lib/prisma.js';
import { devolucoesDoPeriodo, totalDevolvido } from '../../lib/devolucoes.js';
import { CATEGORIA_ABATIMENTO } from '../../lib/crediario-no-caixa.js';

/**
 * Categorias de lançamento que entram como DEDUÇÃO DA RECEITA, e não como
 * despesa operacional.
 *
 * A comparação é feita em minúsculas e sem acento de propósito: a categoria é
 * texto digitado (`POST /financeiro` aceita qualquer string com 2+ caracteres),
 * então "Impostos", "impostos" e "IMPOSTOS" precisam cair na mesma regra. Antes
 * a checagem era `categoria === 'impostos'` — sensível a caixa e a acento, e a
 * mesma lista aparecia repetida em três lugares do cálculo, onde qualquer
 * divergência viraria dedução contada duas vezes (ou nunca contada).
 *
 * Categoria que não for desta lista é despesa operacional — que é o padrão
 * seguro: um erro de digitação vira despesa, não um ajuste na receita bruta.
 */
const CATEGORIAS_DEDUCAO = ['deducoes', 'imposto', 'impostos', 'devolucao', 'devolucoes', CATEGORIA_ABATIMENTO];

/** Normaliza a categoria para comparar (minúsculas, sem acento). */
const chaveCategoria = (c: string): string =>
  c
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Verdadeiro quando o lançamento é dedução da receita. */
const ehDeducao = (categoria: string): boolean =>
  CATEGORIAS_DEDUCAO.includes(chaveCategoria(categoria));

/** `comGerais`: no DRE de uma loja, informa à parte os lançamentos gerais da empresa (sem loja). */
export async function apurarDre(empresaId: string, p: { inicio: Date; fim: Date; filialId?: string; comGerais?: boolean }) {
  const { inicio, fim, filialId, comGerais = false } = p;
  // ── P4: REGIME DE COMPETÊNCIA ────────────────────────────────────────
  // Antes: tudo pelo `createdAt` (data de lançamento) — um aluguel lançado
  // em 29/11 com vencimento em 10/12 entrava em novembro. Agora:
  //   • receita de VENDA entra pela data da venda (a mesma base do CMV);
  //   • demais lançamentos entram pelo VENCIMENTO; sem vencimento, pelo
  //     lançamento.
  const periodo = { gte: inicio, lte: fim };
  const whereFin:any = {
    empresaId,
    status: { not: 'CANCELADO' },
    OR: [
      { vendaId: { not: null }, createdAt: periodo },
      { vendaId: null, vencimento: periodo },
      { vendaId: null, vencimento: null, createdAt: periodo },
    ],
  };
  if (filialId) whereFin.filialId = filialId;

  const financeiros = await prisma.financeiro.findMany({ where: whereFin });
  // P8: no DRE por filial, os lançamentos SEM filial ("Geral da empresa") não
  // são de nenhuma filial e não são rateados. Saem à parte, informativos,
  // para que soma das filiais + geral = DRE da empresa.
  const gerais = filialId && comGerais ? await prisma.financeiro.findMany({ where: { ...whereFin, filialId: null } }) : [];
  const receitas = financeiros.filter((f:any)=>f.tipo==='RECEITA');
  // ── P4: COMPRA DE MERCADORIA NÃO É DESPESA DO DRE ────────────────────
  // A conta a pagar do recebimento de compra (`compraId`) é estoque: vira
  // custo quando a mercadoria é vendida, e isso já entra pelo CMV. Somá-la
  // às despesas contava o custo duas vezes. Ela continua no Financeiro e no
  // Fluxo de Caixa; aqui só aparece como informação (`comprasParaEstoque`).
  const comprasParaEstoque = financeiros.filter((f:any)=>f.tipo==='DESPESA' && f.compraId);
  const despesas = financeiros.filter((f:any)=>f.tipo==='DESPESA' && !f.compraId);
  const somaCentavos = (lista:any[]) => lista.reduce((s:number,f:any)=>s+Math.round(Number(f.valor)*100),0);
  const reais = (centavos:number) => Math.round(centavos) / 100;

  const receitaBrutaC = somaCentavos(receitas);
  // Deduções = impostos sobre vendas e devoluções. Só contam lançamentos de
  // DESPESA: um lançamento de RECEITA com categoria "impostos" (estorno,
  // por exemplo) NÃO reduz a receita — ele já entra em `receitaBruta` pelo
  // próprio tipo, e descontá-lo aqui contaria o mesmo valor duas vezes.
  // Devolução em dinheiro ou PIX já lança a despesa "devolucoes"; a que virou
  // vale-troca não tem lançamento, então entra aqui. Sem ela, a venda nova paga
  // com o vale contava o mesmo dinheiro duas vezes na receita.
  const devolucoesPeriodo = await devolucoesDoPeriodo(empresaId, periodo, filialId ? { filialId } : {});
  // Conta o valor do vale, não o da devolução: a parte abatida do crediário tem lançamento próprio.
  const comVale = devolucoesPeriodo.filter((d) => d.destino === 'VALE_TROCA');
  const idsVale = comVale.map((d) => d.valeTrocaId).filter((v): v is string => Boolean(v));
  const vales = new Map(idsVale.length ? (await prisma.valeTroca.findMany({ where: { empresaId, id: { in: idsVale } }, select: { id: true, valorOriginal: true } })).map((v) => [v.id, Number(v.valorOriginal)]) : []);
  const valesC = comVale.reduce((s, d) => s + Math.round((vales.get(d.valeTrocaId ?? '') ?? d.valor) * 100), 0);
  const deducoesC = somaCentavos(despesas.filter((f:any)=>ehDeducao(f.categoria))) + valesC;
  const receitaLiquidaC = receitaBrutaC - deducoesC;

  // Custos = custo dos produtos vendidos - calcular pelas vendas no período
  const vendasPeriodo = await prisma.venda.findMany({ where: { empresaId, createdAt: { gte: inicio, lte: fim }, status: 'FINALIZADA', ...(filialId?{filialId}:{}) }, include: { itens: true } });
  const custosC = vendasPeriodo.reduce((s,v)=>s+v.itens.reduce((si,item)=>si+Number(item.custoUnitario)*Number(item.quantidade)*100,0),0)
    // A peça devolvida voltou para o estoque: o custo dela não é custo de venda.
    - totalDevolvido(devolucoesPeriodo).custo * 100;

  // P4: a MESMA regra de dedução (sem diferenciar caixa e acento) separa as
  // despesas operacionais — antes "Impostos" entrava nas duas linhas.
  const despesasC = somaCentavos(despesas.filter((f:any)=>!ehDeducao(f.categoria)));
  const receitaBruta = reais(receitaBrutaC);
  const deducoes = reais(deducoesC);
  const receitaLiquida = reais(receitaLiquidaC);
  const custos = reais(custosC);
  const despesasOperacionais = reais(despesasC);
  const resultadoOperacional = reais(receitaLiquidaC - Math.round(custosC) - despesasC);
  const lucroPrejuizo = resultadoOperacional; // simplificado sem IR

  // ── MARGEM SEM RECEITA NÃO É "0%", é "não calculável" ────────────────
  // Antes: `receitaLiquida ? ... : 0`. Uma empresa com R$ 0 de receita e
  // R$ 5.000 de CMV recebia margem bruta de 0,0% — que se lê como
  // "empate", quando na verdade não vendeu nada e perdeu tudo. O valor
  // impossível de calcular volta como `null`, e a interface mostra "—"
  // (padrão que o próprio módulo já usa em `num()`/KpiCard).
  const margemBruta = receitaLiquida > 0 ? ((receitaLiquida - custos) / receitaLiquida) * 100 : null;
  const margemLiquida = receitaBruta > 0 ? (lucroPrejuizo / receitaBruta) * 100 : null;

  // ── GET /dre NÃO GRAVA NADA ───────────────────────────────────────────
  // Esta rota fazia `prisma.dRE.findFirst` + `update`/`create` a CADA
  // leitura. Um GET deve ser seguro e idempotente: abrir a aba, alternar
  // "Comparar" (que consulta o período anterior) ou apenas abrir o Dashboard
  // — que também chama /dre — gravavam linhas na tabela `DRE`. Cada
  // combinação de datas criava um registro novo e nenhuma era consultada de
  // volta: era escrita sem leitor, sem propósito e sem trilha de auditoria.
  //
  // O `dre` devolvido mantém o mesmo formato (a tela lê `dre.origem` no
  // rodapé), mas passa a descrever o período CALCULADO, sem persistir.
  // Quem quiser histórico de DRE fechado precisa de um POST próprio, com
  // nome e data de fechamento — não de um GET que grava por efeito colateral.
  const dre = {
    periodoInicio: inicio.toISOString(),
    periodoFim: fim.toISOString(),
    origem: 'AUTOMATICO',
  };

  return {
    dre,
    detalhes: {
      receitaBruta, deducoes, receitaLiquida, custos, despesas: despesasOperacionais, resultadoOperacional, lucroPrejuizo, margemBruta, margemLiquida, qtdVendas: vendasPeriodo.length,
      // De onde vem a receita bruta: vendas do caixa + outras receitas lançadas à mão no
      // Financeiro. Sem essa divisão, a Receita do DRE parecia "não bater" com a tela Vendas.
      receitaDeVendas: reais(somaCentavos(receitas.filter((f:any)=>f.vendaId))),
      outrasReceitas: reais(somaCentavos(receitas.filter((f:any)=>!f.vendaId))),
    },
    // P4: informativo — não entra no resultado (vira custo pelo CMV quando vendido).
    comprasParaEstoque: reais(somaCentavos(comprasParaEstoque)),
    ...(filialId ? {
      // P8: informativo — lançamentos gerais da empresa no período, fora deste DRE de filial.
      geralDaEmpresa: (() => {
        const desp = gerais.filter((f:any)=>f.tipo==='DESPESA' && !f.compraId);
        return {
          receitas: reais(somaCentavos(gerais.filter((f:any)=>f.tipo==='RECEITA'))),
          deducoes: reais(somaCentavos(desp.filter((f:any)=>ehDeducao(f.categoria)))),
          despesas: reais(somaCentavos(desp.filter((f:any)=>!ehDeducao(f.categoria)))),
        };
      })(),
    } : {}),
    regime: 'competencia: vendas pela data da venda; demais lançamentos pelo vencimento (sem vencimento, pela data de lançamento)',
  };
}
