/**
 * Indicadores por ramo (tela Indicadores › Meu ramo): saúde do negócio, igual para todos, e os
 * números próprios de mercado, roupas e alimentação. Tudo é calculado na leitura, com o que já
 * está gravado. O que não tem dado volta `null` e a tela mostra "—": nada é estimado.
 *
 * Regras:
 *  - faturamento já vem sem trocas e devoluções; itens por venda são contados nas vendas feitas;
 *  - o mês em andamento é comparado com os mesmos dias do mês anterior;
 *  - estoque sem saldo, estoque parado e contas vencidas são sempre a situação de agora.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { dataNoFuso, instanteNaHoraLocal } from '../../lib/fuso.js';
import { devolucoesDoPeriodo, devolvidoPorProduto, totalDevolvido, type DevolucaoApurada } from '../../lib/devolucoes.js';
import { fusoDaEmpresa } from '../parametros/parametros.service.js';
import { planoDaEmpresa } from '../assinatura/acesso.service.js';
import { ehRamo, type Ramo } from '../assinatura/planos.js';
import { apurarDre } from '../gestao/dre.service.js';
import { painelPerdas } from '../mercado/perdas-caixa.service.js';
import { rotatividadeDoPeriodo } from '../rh/rotatividade.service.js';

export type Formato = 'REAIS' | 'REAIS_INTEIRO' | 'PERCENTUAL' | 'NUMERO' | 'MINUTOS' | 'VEZES';
export type Tom = 'BOM' | 'RUIM' | 'NEUTRO';
export interface CartaoIndicador {
  id: string;
  titulo: string;
  /** `null` = não dá para calcular; o motivo vai em `detalhe` ou `nota`. */
  valor: number | null;
  formato: Formato;
  detalhe: string;
  nota: string | null;
  tom: Tom;
}
export interface GraficoIndicador {
  titulo: string;
  detalhe: string;
  formato: Formato;
  vazio: string;
  barras: Array<{ rotulo: string; valor: number }>;
}
export interface SecaoRamo { ramo: Ramo; nome: string; cartoes: CartaoIndicador[]; grafico: GraficoIndicador }

export interface PedidoIndicadores {
  empresaId: string;
  /** AAAA-MM; sem ele, o mês atual da empresa. */
  mes?: string;
  filialId?: string;
  verCustos: boolean;
  /** Quem não vê o Financeiro (ou não vê o Financeiro desta loja) recebe esses cartões vazios. */
  verFinanceiro: boolean;
}

interface Janela { de: Date; ate: Date }
interface Contexto extends PedidoIndicadores {
  fuso: string;
  agora: Date;
  mesAtual: boolean;
  janela: Janela;
  antes: Janela;
  /** "em novembro" ou, com o mês em andamento, "em novembro até o dia 26". */
  rotuloAntes: string;
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const NOME_RAMO: Record<Ramo, string> = { MERCADO: 'Mercado', ROUPAS: 'Roupas', ALIMENTACAO: 'Alimentação', OUTRO: 'Varejo' };
const SEM_CUSTO = 'Exige a permissão de ver custos.';
const SEM_FINANCEIRO = 'Exige a permissão de ver o Financeiro.';
/** Pedido esquecido aberto na cozinha não é tempo de preparo. */
const LIMITE_PREPARO_MIN = 240;
const DIAS_PARADO = 90;
/** Pedaço vendido por peso ou medida conta como um item, não como 0,350. */
const UNIDADES_DE_MEDIDA = ['KG', 'G', 'GR', 'L', 'LT', 'ML', 'M', 'MT', 'CM'];

const arred = (n: number, casas = 1) => { const f = 10 ** casas; return Math.round((n + Number.EPSILON) * f) / f; };
const divide = (a: number, b: number) => (b > 0 ? a / b : null);
const num = (n: number, casas = 0) => n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const reais = (n: number, casas = 0) => `R$ ${num(n, casas)}`;
const pct = (n: number) => `${num(n, 1)}%`;

/** Compara com o mês anterior: "+0,6 que em novembro". */
function comparar(c: Contexto, atual: number | null, antes: number | null, texto: (diferenca: number) => string, maiorEhMelhor = true): Pick<CartaoIndicador, 'nota' | 'tom'> {
  if (atual == null) return { nota: null, tom: 'NEUTRO' };
  if (antes == null) return { nota: `sem dados ${c.rotuloAntes}`, tom: 'NEUTRO' };
  const d = atual - antes;
  const semSinal = texto(Math.abs(d));
  if (!/[1-9]/.test(semSinal)) return { nota: `igual ${c.rotuloAntes.replace(/^em /, 'a ')}`, tom: 'NEUTRO' };
  return { nota: `${d > 0 ? '+' : '-'}${semSinal} que ${c.rotuloAntes}`, tom: (d > 0) === maiorEhMelhor ? 'BOM' : 'RUIM' };
}

const daFilial = (coluna: Prisma.Sql, filialId?: string) => (filialId ? Prisma.sql`AND ${coluna} = ${filialId}` : Prisma.empty);
/** Coluna gravada em UTC lida no relógio da empresa. */
const local = (coluna: Prisma.Sql, fuso: string) => Prisma.sql`(${coluna} AT TIME ZONE 'UTC' AT TIME ZONE ${fuso})`;

// ---------------------------------------------------------------- vendas

interface ResumoVendas { vendas: number; vendido: number; faturamento: number; custo: number; itens: number; devolucoes: DevolucaoApurada[] }

async function resumoVendas(c: Contexto, j: Janela): Promise<ResumoVendas> {
  const [linhas, devolucoes] = await Promise.all([
    prisma.$queryRaw<Array<{ vendas: number; total: number; custo: number; itens: number }>>(Prisma.sql`
      WITH v AS (
        SELECT "id", "total" FROM "Venda"
        WHERE "empresaId" = ${c.empresaId} AND "status" = 'FINALIZADA' AND "createdAt" >= ${j.de} AND "createdAt" < ${j.ate} ${daFilial(Prisma.sql`"filialId"`, c.filialId)}
      )
      SELECT (SELECT COUNT(*)::int FROM v) AS vendas, (SELECT COALESCE(SUM("total"), 0)::float8 FROM v) AS total,
        COALESCE(SUM(vi."custoUnitario" * vi."quantidade"), 0)::float8 AS custo,
        COALESCE(SUM(CASE WHEN p."sku" LIKE 'NXC-%' THEN 0
          WHEN p."vendaFracionada" OR p."controlaBalanca" OR UPPER(p."unidade") IN (${Prisma.join(UNIDADES_DE_MEDIDA)}) THEN 1
          ELSE vi."quantidade" END), 0)::float8 AS itens
      FROM "VendaItem" vi JOIN v ON v."id" = vi."vendaId" JOIN "Produto" p ON p."id" = vi."produtoId"`),
    devolucoesDoPeriodo(c.empresaId, { gte: j.de, lt: j.ate }, c.filialId ? { filialId: c.filialId } : {}),
  ]);
  const l = linhas[0];
  const volta = totalDevolvido(devolucoes);
  const vendido = Number(l?.total ?? 0);
  return { vendas: l?.vendas ?? 0, vendido, faturamento: vendido - volta.valor, custo: Number(l?.custo ?? 0) - volta.custo, itens: Number(l?.itens ?? 0), devolucoes };
}

// ---------------------------------------------------------------- saúde do negócio

async function pontoDeEquilibrio(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'pontoEquilibrio', titulo: 'Ponto de equilíbrio', formato: 'REAIS_INTEIRO' as const, tom: 'NEUTRO' as const };
  if (!c.verFinanceiro) return { ...base, valor: null, detalhe: SEM_FINANCEIRO, nota: null };
  // O mês inteiro: a conta que vence no dia 30 também precisa ser paga pelas vendas do mês.
  const { detalhes: d } = await apurarDre(c.empresaId, { inicio: c.janela.de, fim: new Date(fimDoMes(c).getTime() - 1), filialId: c.filialId });
  if (!(d.despesas > 0)) return { ...base, valor: null, detalhe: 'despesas ÷ margem', nota: 'sem despesas lançadas no mês' };
  if (d.margemBruta == null) return { ...base, valor: null, detalhe: 'despesas ÷ margem', nota: 'sem vendas no mês' };
  const detalhe = `despesas ${c.filialId ? 'da loja ' : ''}${reais(d.despesas)} ÷ margem de ${pct(d.margemBruta)}`;
  if (d.margemBruta <= 0) return { ...base, valor: null, detalhe, nota: 'a margem não cobre as despesas', tom: 'RUIM' };
  const valor = d.despesas / (d.margemBruta / 100);
  const dia = await diaEmQueVendeu(c, valor);
  if (dia) return { ...base, valor: arred(valor, 2), detalhe, nota: `atingido no dia ${dia}`, tom: 'BOM' };
  const falta = valor - d.receitaLiquida;
  // As outras receitas do Financeiro também pagam as contas: com elas a meta pode já ter sido batida.
  if (falta <= 0) return { ...base, valor: arred(valor, 2), detalhe, nota: 'atingido no mês', tom: 'BOM' };
  return { ...base, valor: arred(valor, 2), detalhe, nota: c.mesAtual ? `faltam ${reais(falta)}` : `faltaram ${reais(falta)}`, tom: 'RUIM' };
}

/** Primeiro dia do mês em que as vendas somadas (sem devoluções) chegaram ao valor. */
async function diaEmQueVendeu(c: Contexto, valor: number): Promise<number | null> {
  const [vendas, devolucoes] = await Promise.all([
    prisma.$queryRaw<Array<{ dia: number; total: number }>>(Prisma.sql`
      SELECT EXTRACT(DAY FROM ${local(Prisma.sql`"createdAt"`, c.fuso)})::int AS dia, SUM("total")::float8 AS total FROM "Venda"
      WHERE "empresaId" = ${c.empresaId} AND "status" = 'FINALIZADA' AND "createdAt" >= ${c.janela.de} AND "createdAt" < ${c.janela.ate} ${daFilial(Prisma.sql`"filialId"`, c.filialId)}
      GROUP BY 1`),
    devolucoesDoPeriodo(c.empresaId, { gte: c.janela.de, lt: c.janela.ate }, c.filialId ? { filialId: c.filialId } : {}),
  ]);
  const porDia = new Map(vendas.map((v) => [v.dia, Number(v.total)]));
  for (const d of devolucoes) {
    const dia = Number(dataNoFuso(d.createdAt, c.fuso).slice(8, 10));
    porDia.set(dia, (porDia.get(dia) ?? 0) - d.valor);
  }
  let soma = 0;
  for (const dia of [...porDia.keys()].sort((a, b) => a - b)) {
    soma += porDia.get(dia)!;
    if (soma >= valor) return dia;
  }
  return null;
}

async function inadimplencia(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'inadimplencia', titulo: 'Inadimplência', formato: 'PERCENTUAL' as const, tom: 'NEUTRO' as const };
  if (!c.verFinanceiro) return { ...base, valor: null, detalhe: SEM_FINANCEIRO, nota: null };
  const hoje0 = instanteNaHoraLocal(dataNoFuso(c.agora, c.fuso), '00:00', c.fuso);
  // Parcela do crediário paga em parte: só o que falta continua a receber.
  const [r] = await prisma.$queryRaw<Array<{ aberto: number; vencido: number; contas: number }>>(Prisma.sql`
    SELECT COALESCE(SUM(s.saldo), 0)::float8 AS aberto,
      COALESCE(SUM(s.saldo) FILTER (WHERE s."vencimento" < ${hoje0}), 0)::float8 AS vencido,
      COUNT(*) FILTER (WHERE s."vencimento" < ${hoje0})::int AS contas
    FROM (
      SELECT f."vencimento", f."valor" - COALESCE(cp."valorPago", 0) AS saldo
      FROM "Financeiro" f LEFT JOIN "CrediarioParcela" cp ON cp."financeiroId" = f."id"
      WHERE f."empresaId" = ${c.empresaId} AND f."tipo" = 'RECEITA' AND f."status" IN ('PENDENTE', 'VENCIDO') ${daFilial(Prisma.sql`f."filialId"`, c.filialId)}
    ) s WHERE s.saldo > 0`);
  const aberto = Number(r?.aberto ?? 0);
  if (!(aberto > 0)) return { ...base, valor: null, detalhe: 'vencido ÷ a receber', nota: 'nada a receber hoje' };
  const vencido = Number(r.vencido);
  return {
    ...base, valor: arred((vencido / aberto) * 100), detalhe: `${reais(vencido)} vencidos ÷ ${reais(aberto)} a receber`,
    nota: r.contas === 0 ? 'nenhuma conta em atraso hoje' : r.contas === 1 ? '1 conta em atraso hoje' : `${num(r.contas)} contas em atraso hoje`, tom: r.contas ? 'RUIM' : 'BOM',
  };
}

async function produtividade(c: Contexto, atual: ResumoVendas, antes: ResumoVendas): Promise<CartaoIndicador> {
  const base = { id: 'produtividade', titulo: 'Produtividade', formato: 'REAIS_INTEIRO' as const };
  const [equipe, equipeAntes] = await Promise.all([c.janela, c.antes].map((j) => rotatividadeDoPeriodo(c.empresaId, { inicio: j.de, fim: new Date(j.ate.getTime() - 1) }, c.filialId)));
  if (!equipe.quadroFim) return { ...base, valor: null, detalhe: 'vendas ÷ pessoas na equipe', nota: 'sem funcionários cadastrados no RH', tom: 'NEUTRO' };
  const valor = atual.faturamento / equipe.quadroFim;
  const anterior = antes.vendas ? divide(antes.faturamento, equipeAntes.quadroFim) : null;
  const variacao = anterior && anterior > 0 ? ((valor - anterior) / anterior) * 100 : null;
  return { ...base, valor: arred(valor, 2), detalhe: `vendidos por pessoa (${num(equipe.quadroFim)} na equipe)`, ...comparar(c, variacao, variacao == null ? null : 0, (d) => `${num(d)}%`) };
}

const taxaDeConversao: CartaoIndicador = {
  id: 'conversao', titulo: 'Taxa de conversão', valor: null, formato: 'PERCENTUAL', detalhe: 'vendas ÷ orçamentos feitos', nota: 'começa quando houver orçamentos', tom: 'NEUTRO',
};

// ---------------------------------------------------------------- mercado (e outros varejos)

function itensPorVenda(c: Contexto, id: string, titulo: string, detalhe: string, atual: ResumoVendas, antes: ResumoVendas): CartaoIndicador {
  const valor = divide(atual.itens, atual.vendas);
  if (valor == null) return { id, titulo, valor: null, formato: 'NUMERO', detalhe, nota: 'sem vendas no mês', tom: 'NEUTRO' };
  return { id, titulo, valor: arred(valor), formato: 'NUMERO', detalhe, ...comparar(c, arred(valor), antes.vendas ? arred(antes.itens / antes.vendas) : null, (d) => num(d, 1)) };
}

async function perdas(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'perdas', titulo: 'Perdas', formato: 'PERCENTUAL' as const, tom: 'NEUTRO' as const };
  if (!c.verCustos) return { ...base, valor: null, detalhe: SEM_CUSTO, nota: null };
  const p = await painelPerdas(c.empresaId, { ...c.janela, filialId: c.filialId });
  const detalhe = `${reais(p.total)} perdidos ÷ ${reais(p.faturamento)} vendidos`;
  if (p.percentual == null) return { ...base, valor: null, detalhe, nota: 'sem vendas no mês' };
  if (p.metaPercentual == null) return { ...base, valor: p.percentual, detalhe, nota: 'sem meta de perda cadastrada' };
  return { ...base, valor: p.percentual, detalhe, nota: `meta: até ${pct(p.metaPercentual)}`, tom: p.acimaDaMeta ? 'RUIM' : 'BOM' };
}

async function ruptura(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'ruptura', titulo: 'Ruptura', formato: 'PERCENTUAL' as const, tom: 'NEUTRO' as const };
  const [r] = await prisma.$queryRaw<Array<{ total: number; sem: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE e."quantidade" <= 0)::int AS sem
    FROM "Estoque" e JOIN "Produto" p ON p."id" = e."produtoId"
    WHERE e."empresaId" = ${c.empresaId} AND p."status" = 'ATIVO' AND p."controlaEstoque" ${daFilial(Prisma.sql`e."filialId"`, c.filialId)}`);
  const total = r?.total ?? 0;
  if (!total) return { ...base, valor: null, detalhe: 'produtos sem saldo ÷ produtos à venda', nota: 'sem produtos com controle de estoque' };
  const lojas = c.filialId ? 1 : await prisma.estoque.findMany({ where: { empresaId: c.empresaId }, distinct: ['filialId'], select: { filialId: true } }).then((l) => l.length);
  const detalhe = `${num(r.sem)} de ${num(total)} produtos sem saldo${lojas > 1 ? ', somando as lojas' : ''}`;
  // A foto do estoque de uma semana atrás (tirada todo dia); sem ela, não há com o que comparar.
  const antes = await rupturaHaUmaSemana(c);
  const d = antes == null ? null : r.sem - antes;
  const nota = d == null ? 'situação de hoje' : d === 0 ? 'igual à semana passada' : `${d > 0 ? '+' : '-'}${num(Math.abs(d))} ${Math.abs(d) === 1 ? 'produto' : 'produtos'} na semana`;
  return { ...base, valor: arred((r.sem / total) * 100), detalhe, nota, tom: !d ? 'NEUTRO' : d > 0 ? 'RUIM' : 'BOM' };
}

async function rupturaHaUmaSemana(c: Contexto): Promise<number | null> {
  const foto = await prisma.estoqueSnapshotDiario.findFirst({
    where: { empresaId: c.empresaId, ...(c.filialId ? { filialId: c.filialId } : {}), data: { gte: new Date(c.agora.getTime() - 9 * 86_400_000), lte: new Date(c.agora.getTime() - 6 * 86_400_000) } },
    orderBy: { data: 'desc' }, select: { data: true },
  });
  if (!foto) return null;
  return prisma.estoqueSnapshotDiario.count({
    where: { empresaId: c.empresaId, ...(c.filialId ? { filialId: c.filialId } : {}), data: foto.data, quantidade: { lte: 0 }, produto: { status: 'ATIVO', controlaEstoque: true } },
  });
}

async function vendaPorHora(c: Contexto, atual: ResumoVendas): Promise<CartaoIndicador> {
  const base = { id: 'vendaPorHora', titulo: 'Venda por hora aberta', formato: 'REAIS_INTEIRO' as const, tom: 'NEUTRO' as const };
  // Horas abertas = da primeira à última venda de cada dia. O turno do caixa não serve de
  // relógio: caixa esquecido aberto somaria a madrugada inteira.
  const horas = await prisma.$queryRaw<Array<{ filialId: string; dia: string; hora: number; semana: number; total: number }>>(Prisma.sql`
    SELECT x."filialId", x.dia, x.hora, x.semana, SUM(x."total")::float8 AS total FROM (
      SELECT "filialId", "total", TO_CHAR(l, 'YYYY-MM-DD') AS dia, EXTRACT(HOUR FROM l)::int AS hora, EXTRACT(DOW FROM l)::int AS semana
      FROM (SELECT "filialId", "total", ${local(Prisma.sql`"createdAt"`, c.fuso)} AS l FROM "Venda"
        WHERE "empresaId" = ${c.empresaId} AND "status" = 'FINALIZADA' AND "createdAt" >= ${c.janela.de} AND "createdAt" < ${c.janela.ate} ${daFilial(Prisma.sql`"filialId"`, c.filialId)}) y
    ) x GROUP BY 1, 2, 3, 4`);
  if (!horas.length) return { ...base, valor: null, detalhe: 'vendas ÷ horas abertas', nota: 'sem vendas no mês' };
  const dias = new Map<string, { de: number; ate: number }>();
  const pico = new Map<string, number>();
  for (const h of horas) {
    const chave = `${h.filialId}|${h.dia}`;
    const d = dias.get(chave) ?? { de: h.hora, ate: h.hora };
    dias.set(chave, { de: Math.min(d.de, h.hora), ate: Math.max(d.ate, h.hora) });
    const p = `${h.semana}|${h.hora}`;
    pico.set(p, (pico.get(p) ?? 0) + Number(h.total));
  }
  const abertas = [...dias.values()].reduce((t, d) => t + d.ate - d.de + 1, 0);
  const [semana, hora] = [...pico].sort((a, b) => b[1] - a[1])[0][0].split('|').map(Number);
  return { ...base, valor: arred(atual.faturamento / abertas, 2), detalhe: `${reais(atual.faturamento)} ÷ ${num(abertas)} horas com o caixa vendendo`, nota: `pico: ${DIAS[semana]}, ${hora}h às ${hora + 1}h` };
}

/** Setor = o grupo do produto (o nível mais alto da categoria). */
async function margemPorSetor(c: Contexto, atual: ResumoVendas): Promise<GraficoIndicador> {
  const grafico = { titulo: 'Margem por setor', detalhe: 'Lucro bruto ÷ venda de cada setor', formato: 'PERCENTUAL' as const, vazio: c.verCustos ? 'Sem vendas no mês.' : SEM_CUSTO, barras: [] };
  if (!c.verCustos) return grafico;
  const [linhas, categorias] = await Promise.all([
    // O desconto dado na venda inteira é repartido entre os itens dela.
    prisma.$queryRaw<Array<{ produtoId: string; categoriaId: string | null; total: number; custo: number }>>(Prisma.sql`
      WITH v AS (
        SELECT "id", "total" FROM "Venda"
        WHERE "empresaId" = ${c.empresaId} AND "status" = 'FINALIZADA' AND "createdAt" >= ${c.janela.de} AND "createdAt" < ${c.janela.ate} ${daFilial(Prisma.sql`"filialId"`, c.filialId)}
      ), soma AS (SELECT vi."vendaId", SUM(vi."total") AS total FROM "VendaItem" vi JOIN v ON v."id" = vi."vendaId" GROUP BY 1)
      SELECT vi."produtoId", p."categoriaId", SUM(vi."total" * CASE WHEN s.total > 0 THEN v."total" / s.total ELSE 1 END)::float8 AS total, SUM(vi."custoUnitario" * vi."quantidade")::float8 AS custo
      FROM "VendaItem" vi JOIN v ON v."id" = vi."vendaId" JOIN soma s ON s."vendaId" = v."id" JOIN "Produto" p ON p."id" = vi."produtoId"
      WHERE COALESCE(p."sku", '') NOT LIKE 'NXC-%' GROUP BY 1, 2`),
    prisma.categoria.findMany({ where: { empresaId: c.empresaId }, select: { id: true, nome: true, categoriaPaiId: true } }),
  ]);
  const cat = new Map(categorias.map((x) => [x.id, x]));
  const setorDe = (id: string | null) => {
    let atualCat = id ? cat.get(id) : undefined;
    for (let i = 0; i < 10 && atualCat?.categoriaPaiId && cat.has(atualCat.categoriaPaiId); i++) atualCat = cat.get(atualCat.categoriaPaiId);
    return atualCat?.nome ?? 'Sem grupo';
  };
  const setorDoProduto = new Map(linhas.map((l) => [l.produtoId, setorDe(l.categoriaId)]));
  const devolvidos = devolvidoPorProduto(atual.devolucoes);
  // Devolvido neste mês, mas vendido em outro: o produto não está nas linhas acima.
  const faltam = [...devolvidos.keys()].filter((id) => !setorDoProduto.has(id));
  if (faltam.length) {
    for (const p of await prisma.produto.findMany({ where: { empresaId: c.empresaId, id: { in: faltam } }, select: { id: true, categoriaId: true } })) setorDoProduto.set(p.id, setorDe(p.categoriaId));
  }
  const setores = new Map<string, { total: number; custo: number }>();
  const somar = (produtoId: string, total: number, custo: number) => {
    const nome = setorDoProduto.get(produtoId) ?? 'Sem grupo';
    const s = setores.get(nome) ?? { total: 0, custo: 0 };
    setores.set(nome, { total: s.total + total, custo: s.custo + custo });
  };
  for (const l of linhas) somar(l.produtoId, Number(l.total), Number(l.custo));
  for (const [id, d] of devolvidos) somar(id, -d.valor, -d.custo);
  return {
    ...grafico,
    barras: [...setores].filter(([, s]) => s.total > 0.005).sort((a, b) => b[1].total - a[1].total).slice(0, 10)
      .map(([rotulo, s]) => ({ rotulo, valor: arred(((s.total - s.custo) / s.total) * 100) })),
  };
}

// ---------------------------------------------------------------- roupas

interface PecasColecao { colecao: string | null; vendidas: number; saldo: number }

/**
 * Peças vendidas na janela (devolução volta para a prateleira) e peças que restavam no fim dela,
 * por coleção. O saldo do fim da janela é o de hoje menos o que se movimentou depois.
 */
async function pecas(c: Contexto, j: { de: Date | null; ate: Date }): Promise<PecasColecao[]> {
  const f = daFilial(Prisma.sql`m."filialId"`, c.filialId);
  return prisma.$queryRaw<PecasColecao[]>(Prisma.sql`
    WITH mov AS (
      SELECT m."produtoId",
        COALESCE(-SUM(m."quantidade") FILTER (WHERE m."tipo" IN ('VENDA', 'DEVOLUCAO') AND m."createdAt" < ${j.ate} ${j.de ? Prisma.sql`AND m."createdAt" >= ${j.de}` : Prisma.empty}), 0) AS vendidas,
        COALESCE(SUM(m."quantidade") FILTER (WHERE m."createdAt" >= ${j.ate}), 0) AS depois
      FROM "EstoqueMovimentacao" m WHERE m."empresaId" = ${c.empresaId} ${j.de ? Prisma.sql`AND m."createdAt" >= ${j.de}` : Prisma.empty} ${f} GROUP BY 1
    ), saldo AS (
      SELECT m."produtoId", SUM(m."quantidade") AS hoje FROM "Estoque" m WHERE m."empresaId" = ${c.empresaId} ${f} GROUP BY 1
    )
    SELECT NULLIF(TRIM(COALESCE(p."colecao", pai."colecao")), '') AS colecao,
      SUM(COALESCE(mov.vendidas, 0))::float8 AS vendidas, SUM(GREATEST(COALESCE(saldo.hoje, 0) - COALESCE(mov.depois, 0), 0))::float8 AS saldo
    FROM "Produto" p LEFT JOIN "Produto" pai ON pai."id" = p."gradePaiId" LEFT JOIN mov ON mov."produtoId" = p."id" LEFT JOIN saldo ON saldo."produtoId" = p."id"
    WHERE p."empresaId" = ${c.empresaId} AND p."controlaEstoque" AND (mov."produtoId" IS NOT NULL OR saldo."produtoId" IS NOT NULL) GROUP BY 1`);
}

const taxaVendida = (l: PecasColecao[]) => {
  const vendidas = Math.max(0, l.reduce((t, x) => t + Number(x.vendidas), 0));
  const total = vendidas + l.reduce((t, x) => t + Number(x.saldo), 0);
  return { vendidas, total, pct: total > 0 ? (vendidas / total) * 100 : null };
};

async function sellThrough(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'sellThrough', titulo: 'Sell-through', formato: 'PERCENTUAL' as const };
  const [atual, antes] = (await Promise.all([pecas(c, c.janela), pecas(c, c.antes)])).map(taxaVendida);
  if (atual.pct == null) return { ...base, valor: null, detalhe: 'peças vendidas ÷ peças na loja no mês', nota: 'sem peças em estoque', tom: 'NEUTRO' };
  return {
    ...base, valor: arred(atual.pct), detalhe: `${num(atual.vendidas)} vendidas ÷ ${num(atual.total)} na loja no mês`,
    ...comparar(c, arred(atual.pct), antes.vendidas > 0 ? arred(antes.pct!) : null, (d) => `${num(d, 1)} p.p.`),
  };
}

async function trocas(c: Contexto, atual: ResumoVendas): Promise<CartaoIndicador> {
  const base = { id: 'trocas', titulo: 'Trocas e devoluções', formato: 'PERCENTUAL' as const, tom: 'NEUTRO' as const };
  const valor = totalDevolvido(atual.devolucoes).valor;
  const detalhe = `${reais(valor)} devolvidos ÷ ${reais(atual.vendido)}`;
  if (!(atual.vendido > 0)) return { ...base, valor: null, detalhe, nota: 'sem vendas no mês' };
  if (!atual.devolucoes.length) return { ...base, valor: 0, detalhe, nota: 'nenhuma troca no mês', tom: 'BOM' };
  // O motivo é texto livre: maiúscula, acento e ponto final não separam o mesmo motivo.
  const motivos = new Map<string, { texto: string; vezes: number }>();
  for (const d of atual.devolucoes) {
    const texto = d.motivo.trim().replace(/[.!]+$/, '');
    const chave = texto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (chave) motivos.set(chave, { texto: motivos.get(chave)?.texto ?? texto, vezes: (motivos.get(chave)?.vezes ?? 0) + 1 });
  }
  const comum = [...motivos.values()].sort((a, b) => b.vezes - a.vezes)[0];
  return { ...base, valor: arred((valor / atual.vendido) * 100), detalhe, nota: comum ? `motivo mais comum: ${comum.texto.toLowerCase().slice(0, 40)}` : null };
}

async function estoqueParado(c: Contexto): Promise<CartaoIndicador> {
  const base = { id: 'estoqueParado', titulo: 'Estoque parado', formato: 'REAIS_INTEIRO' as const, tom: 'NEUTRO' as const };
  if (!c.verCustos) return { ...base, valor: null, detalhe: SEM_CUSTO, nota: null };
  const desde = new Date(c.agora.getTime() - DIAS_PARADO * 86_400_000);
  // Produto cadastrado há menos de 90 dias ainda não teve tempo de ficar parado.
  const [r] = await prisma.$queryRaw<Array<{ total: number; parado: number }>>(Prisma.sql`
    SELECT COALESCE(SUM(x.valor), 0)::float8 AS total, COALESCE(SUM(x.valor) FILTER (WHERE x."createdAt" < ${desde} AND NOT x.vendeu), 0)::float8 AS parado FROM (
      SELECT p."createdAt", e."quantidade" * p."custo" AS valor,
        EXISTS (SELECT 1 FROM "EstoqueMovimentacao" m WHERE m."empresaId" = ${c.empresaId} AND m."produtoId" = p."id" AND m."tipo" IN ('SAIDA', 'VENDA', 'CONSUMO_INSUMO') AND m."createdAt" >= ${desde} ${daFilial(Prisma.sql`m."filialId"`, c.filialId)}) AS vendeu
      FROM "Estoque" e JOIN "Produto" p ON p."id" = e."produtoId"
      WHERE e."empresaId" = ${c.empresaId} AND e."quantidade" > 0 AND p."controlaEstoque" ${daFilial(Prisma.sql`e."filialId"`, c.filialId)}
    ) x`);
  const total = Number(r?.total ?? 0);
  const parado = Number(r?.parado ?? 0);
  const detalhe = `sem venda há mais de ${DIAS_PARADO} dias`;
  if (!(total > 0)) return { ...base, valor: null, detalhe, nota: 'sem estoque com custo' };
  return { ...base, valor: arred(parado, 2), detalhe, nota: `${num((parado / total) * 100)}% do estoque de hoje`, tom: parado > 0 ? 'RUIM' : 'BOM' };
}

async function sellThroughPorColecao(c: Contexto): Promise<GraficoIndicador> {
  const linhas = (await pecas(c, { de: null, ate: c.janela.ate })).filter((l) => l.colecao);
  return {
    titulo: 'Sell-through por coleção', detalhe: 'Peças vendidas ÷ peças recebidas, desde a chegada da coleção', formato: 'PERCENTUAL', vazio: 'Nenhum produto com coleção preenchida.',
    barras: linhas.map((l) => ({ rotulo: l.colecao!, ...taxaVendida([l]) })).filter((l) => l.pct != null)
      .sort((a, b) => b.total - a.total).slice(0, 10).map((l) => ({ rotulo: l.rotulo, valor: arred(l.pct!) })),
  };
}

// ---------------------------------------------------------------- alimentação

async function preparoPorHora(c: Contexto, j: Janela) {
  const horas = await prisma.$queryRaw<Array<{ hora: number; itens: number; minutos: number }>>(Prisma.sql`
    SELECT EXTRACT(HOUR FROM ${local(Prisma.sql`i."lancadoEm"`, c.fuso)})::int AS hora, COUNT(*)::int AS itens, SUM(EXTRACT(EPOCH FROM i."prontoEm" - i."lancadoEm") / 60)::float8 AS minutos
    FROM "ComandaItem" i JOIN "Comanda" co ON co."id" = i."comandaId"
    WHERE i."empresaId" = ${c.empresaId} AND i."prontoEm" IS NOT NULL AND i."canceladoEm" IS NULL AND i."lancadoEm" >= ${j.de} AND i."lancadoEm" < ${j.ate}
      AND i."prontoEm" >= i."lancadoEm" AND i."prontoEm" - i."lancadoEm" <= ${LIMITE_PREPARO_MIN} * INTERVAL '1 minute' ${daFilial(Prisma.sql`co."filialId"`, c.filialId)}
    GROUP BY 1 ORDER BY 1`);
  return { horas, media: divide(horas.reduce((t, h) => t + Number(h.minutos), 0), horas.reduce((t, h) => t + h.itens, 0)) };
}

async function mesas(c: Contexto, j: Janela) {
  const [porLoja, [pessoas]] = await Promise.all([
    prisma.$queryRaw<Array<{ contas: number; mesas: number; dias: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS contas, COUNT(DISTINCT "identificacao")::int AS mesas, COUNT(DISTINCT ${local(Prisma.sql`"fechadaEm"`, c.fuso)}::date)::int AS dias FROM "Comanda"
      WHERE "empresaId" = ${c.empresaId} AND "tipo" = 'MESA' AND "status" = 'PAGA' AND "fechadaEm" >= ${j.de} AND "fechadaEm" < ${j.ate} ${daFilial(Prisma.sql`"filialId"`, c.filialId)}
      GROUP BY "filialId"`),
    // Conta = itens + taxa de serviço (couvert, consumação e entrega não pagam taxa).
    prisma.$queryRaw<Array<{ total: number; pessoas: number }>>(Prisma.sql`
      SELECT COALESCE(SUM(t.total), 0)::float8 AS total, COALESCE(SUM(t."pessoas"), 0)::int AS pessoas FROM (
        SELECT co."id", co."pessoas", SUM(i."quantidade" * i."precoUnit" * CASE WHEN i."acrescimo" IS NULL THEN 1 + co."taxaServicoPct" / 100 ELSE 1 END) AS total
        FROM "Comanda" co JOIN "ComandaItem" i ON i."comandaId" = co."id" AND i."canceladoEm" IS NULL
        WHERE co."empresaId" = ${c.empresaId} AND co."status" = 'PAGA' AND co."pessoas" > 0 AND co."fechadaEm" >= ${j.de} AND co."fechadaEm" < ${j.ate} ${daFilial(Prisma.sql`co."filialId"`, c.filialId)}
        GROUP BY 1, 2) t`),
  ]);
  return {
    giro: divide(porLoja.reduce((t, l) => t + l.contas, 0), porLoja.reduce((t, l) => t + l.mesas * l.dias, 0)),
    gasto: divide(Number(pessoas?.total ?? 0), pessoas?.pessoas ?? 0),
  };
}

async function secaoAlimentacao(c: Contexto, atual: ResumoVendas): Promise<Omit<SecaoRamo, 'ramo' | 'nome'>> {
  const [preparo, preparoAntes, m, mAntes] = await Promise.all([preparoPorHora(c, c.janela), preparoPorHora(c, c.antes), mesas(c, c.janela), mesas(c, c.antes)]);
  const min = (v: number | null) => (v == null ? null : Math.round(v));
  const custo = atual.faturamento > 0 ? arred((atual.custo / atual.faturamento) * 100) : null;
  const semMesa = 'sem contas de mesa pagas no mês';
  const notaPreparo = ((): Pick<CartaoIndicador, 'nota' | 'tom'> => {
    const [a, b] = [min(preparo.media), min(preparoAntes.media)];
    if (a == null) return { nota: 'sem pedidos marcados como prontos', tom: 'NEUTRO' };
    if (b == null || a === b) return comparar(c, a, b, (d) => num(d));
    return { nota: `${Math.abs(a - b)} min mais ${a < b ? 'rápido' : 'lento'} que ${c.rotuloAntes}`, tom: a < b ? 'BOM' : 'RUIM' };
  })();
  return {
    cartoes: [
      { id: 'tempoPreparo', titulo: 'Tempo de preparo', valor: min(preparo.media), formato: 'MINUTOS', detalhe: 'do pedido até ficar pronto', ...notaPreparo },
      { id: 'giroMesas', titulo: 'Giro de mesas', valor: m.giro == null ? null : arred(m.giro), formato: 'VEZES', detalhe: 'contas fechadas ÷ mesas usadas, por dia', ...(m.giro == null ? { nota: semMesa, tom: 'NEUTRO' as const } : comparar(c, arred(m.giro), mAntes.giro == null ? null : arred(mAntes.giro), (d) => num(d, 1))) },
      { id: 'gastoPorPessoa', titulo: 'Gasto por pessoa', valor: m.gasto == null ? null : arred(m.gasto, 2), formato: 'REAIS', detalhe: 'conta ÷ pessoas na mesa', ...(m.gasto == null ? { nota: 'sem contas com o número de pessoas', tom: 'NEUTRO' as const } : comparar(c, arred(m.gasto, 2), mAntes.gasto == null ? null : arred(mAntes.gasto, 2), (d) => reais(d, 2))) },
      { id: 'custoIngredientes', titulo: 'Custo dos ingredientes', valor: c.verCustos ? custo : null, formato: 'PERCENTUAL', detalhe: c.verCustos ? 'CMV ÷ vendas' : SEM_CUSTO, nota: !c.verCustos ? null : custo == null ? 'sem vendas no mês' : 'faixa comum do ramo: 28% a 35%', tom: 'NEUTRO' },
    ],
    grafico: { titulo: 'Tempo de preparo por horário', detalhe: 'Média em minutos', formato: 'MINUTOS', vazio: 'Nenhum pedido marcado como pronto na Cozinha neste mês.', barras: preparo.horas.map((h) => ({ rotulo: `${h.hora}h`, valor: Math.round(Number(h.minutos) / h.itens) })) },
  };
}

// ---------------------------------------------------------------- montagem

async function secao(c: Contexto, ramo: Ramo, atual: ResumoVendas, antes: ResumoVendas): Promise<SecaoRamo> {
  const nome = NOME_RAMO[ramo];
  if (ramo === 'ALIMENTACAO') return { ramo, nome, ...(await secaoAlimentacao(c, atual)) };
  if (ramo === 'ROUPAS') {
    const [vendidas, troca, parado, grafico] = await Promise.all([sellThrough(c), trocas(c, atual), estoqueParado(c), sellThroughPorColecao(c)]);
    return { ramo, nome, cartoes: [vendidas, itensPorVenda(c, 'pecasPorAtendimento', 'Peças por atendimento', 'peças em cada venda, em média', atual, antes), troca, parado], grafico };
  }
  const [perda, falta, hora, grafico] = await Promise.all([perdas(c), ruptura(c), vendaPorHora(c, atual), margemPorSetor(c, atual)]);
  return { ramo, nome, cartoes: [itensPorVenda(c, 'itensPorCupom', 'Itens por cupom', 'itens em cada venda, em média', atual, antes), perda, falta, hora], grafico };
}

const somarMeses = (mes: string, n: number) => {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const inicioDoMes = (mes: string, fuso: string) => instanteNaHoraLocal(`${mes}-01`, '00:00', fuso);
const fimDoMes = (c: Pick<Contexto, 'janela' | 'fuso'>) => inicioDoMes(somarMeses(dataNoFuso(c.janela.de, c.fuso).slice(0, 7), 1), c.fuso);

export async function indicadoresDoRamo(p: PedidoIndicadores, agora = new Date()) {
  const [fuso, plano] = await Promise.all([fusoDaEmpresa(p.empresaId), planoDaEmpresa(p.empresaId)]);
  const mesDeHoje = dataNoFuso(agora, fuso).slice(0, 7);
  const mes = p.mes ?? mesDeHoje;
  if (mes > mesDeHoje) throw new ErroDeNegocio('Este mês ainda não começou.', 422);
  const mesAnterior = somarMeses(mes, -1);
  const de = inicioDoMes(mes, fuso);
  const mesAtual = mes === mesDeHoje;
  const deAntes = inicioDoMes(mesAnterior, fuso);
  // Mês em andamento: compara com os mesmos dias do anterior, e não com o mês inteiro.
  const ateAntes = mesAtual ? new Date(Math.min(deAntes.getTime() + agora.getTime() - de.getTime(), de.getTime())) : de;
  const parcial = ateAntes < de;
  const c: Contexto = {
    ...p, fuso, agora, mesAtual,
    janela: { de, ate: mesAtual ? new Date(agora.getTime() + 1) : inicioDoMes(somarMeses(mes, 1), fuso) },
    antes: { de: deAntes, ate: ateAntes },
    rotuloAntes: `em ${MESES[Number(mesAnterior.slice(5)) - 1]}${parcial ? ` até o dia ${Number(dataNoFuso(ateAntes, fuso).slice(8, 10))}` : ''}`,
  };
  // Complemento de outro ramo contratado: a empresa vê os números dos dois.
  const ramos = [...new Set([plano.ramo ?? 'OUTRO', ...plano.ramosExtras].filter(ehRamo))];
  const [atual, antes] = await Promise.all([resumoVendas(c, c.janela), resumoVendas(c, c.antes)]);
  const [equilibrio, atraso, porPessoa, secoes] = await Promise.all([
    pontoDeEquilibrio(c), inadimplencia(c), produtividade(c, atual, antes), Promise.all(ramos.map((r) => secao(c, r, atual, antes))),
  ]);
  return { mes, filialId: p.filialId ?? null, ramo: plano.ramo, saude: [equilibrio, atraso, porPessoa, taxaDeConversao], secoes };
}
