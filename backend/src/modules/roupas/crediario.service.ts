/**
 * Fase 4 · 4.1 — crediário próprio da loja.
 *
 * Venda: o PDV manda um pagamento `OUTRO` com referência `CRED-<parcelas>` (como o vale-troca usa
 * `VT-…`), sempre com cliente. Na MESMA transação da venda: confere cadastro, limite e atraso, cria o
 * contrato e as parcelas (tabela Price quando há juros) e uma conta a receber por parcela no
 * Financeiro. Cancelar a venda cancela o contrato (se nada foi pago).
 *
 * Recebimento: no caixa (dinheiro entra na gaveta como RECEBIMENTO) ou fora dele (PIX, cartão...),
 * com multa e juros de mora dos parâmetros (multa limitada a 2% pelo CDC), parcial ou total,
 * idempotente pela chave e com estorno. Tudo fica no histórico do lançamento (FinanceiroMovimento).
 *
 * Análise de crédito: só dados financeiros objetivos (renda informada, compras pagas, pontualidade e
 * tempo de relacionamento). NUNCA usa idade, sexo, raça, religião, estado civil, endereço, CEP ou
 * bairro. O resultado é uma SUGESTÃO: quem aprova o limite é o gestor, e fica registrado quem aprovou.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { gerarPdf } from '../../lib/pdf.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { parametroNumero } from '../parametros/parametros.service.js';
import { registrarMovimento } from '../financeiro/financeiro-avancado.service.js';
import { falhaIgnorada } from '../../lib/logger.js';
import { CATEGORIA_ABATIMENTO, FORMA_ABATIMENTO } from '../../lib/crediario-no-caixa.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const DIA = 86_400_000;
const PREFIXO_BAIXA = 'FIN:';
export const REF_CREDIARIO = /^CRED-(\d{1,2})$/i;

/** Data (AAAA-MM-DD) em Brasília. */
const diaBr = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

/** Parcelas pela tabela Price (sem juros: divisão simples). A última absorve o arredondamento. */
export function tabelaPrice(valor: number, n: number, jurosMensalPct: number): number[] {
  const i = jurosMensalPct / 100;
  const parcela = i > 0 ? r2((valor * i) / (1 - (1 + i) ** -n)) : r2(valor / n);
  const total = i > 0 ? r2(parcela * n) : valor;
  const lista = Array.from({ length: n }, () => parcela);
  lista[n - 1] = r2(total - parcela * (n - 1));
  return lista;
}

/** Vencimentos: o primeiro em N dias, os seguintes no mesmo dia dos meses seguintes (meio-dia UTC). */
export function vencimentos(base: Date, n: number, primeiroEmDias: number): Date[] {
  const p = new Date(`${diaBr(new Date(base.getTime() + primeiroEmDias * DIA))}T15:00:00Z`);
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(p);
    const dia = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + k);
    const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(dia, ultimo));
    return d;
  });
}

/** Multa (uma vez) e juros de mora pro rata die sobre o saldo em aberto da parcela. */
export function encargos(saldo: number, vencimento: Date, hoje: Date, multaPct: number, moraMensalPct: number) {
  const dias = Math.max(0, Math.round((Date.parse(`${diaBr(hoje)}T00:00:00Z`) - Date.parse(`${diaBr(vencimento)}T00:00:00Z`)) / DIA));
  if (dias <= 0 || saldo <= 0) return { diasAtraso: 0, multa: 0, juros: 0 };
  return { diasAtraso: dias, multa: r2(saldo * Math.min(multaPct, 2) / 100), juros: r2(saldo * (moraMensalPct / 100 / 30) * dias) };
}

type RecebimentoDaParcela = { forma?: string; principal: unknown; multa: unknown; juros: unknown; estornadoEm: Date | null; createdAt: Date };
/**
 * Multa e juros que a parcela ainda deve hoje. O pagamento cobre primeiro os encargos, então um
 * pagamento que abateu principal deixou a multa e os juros quitados até aquele dia (ou eles foram
 * dispensados): dali em diante corre só o juro sobre o que sobrou. Sem isso, cada pagamento
 * parcial cobrava a multa e os juros inteiros de novo. O abatimento por devolução só diminui o
 * saldo: não é pagamento, então não quita encargo nenhum.
 */
export function encargosDaParcela(p: { valor: unknown; valorPago: unknown; vencimento: Date; recebimentos: RecebimentoDaParcela[] }, hoje: Date, multaPct: number, moraMensalPct: number) {
  const saldo = r2(Number(p.valor) - Number(p.valorPago));
  const cheio = encargos(saldo, p.vencimento, hoje, multaPct, moraMensalPct);
  if (!cheio.diasAtraso) return cheio;
  const aposVencer = p.recebimentos.filter((r) => !r.estornadoEm && r.forma !== FORMA_ABATIMENTO && diaBr(r.createdAt) > diaBr(p.vencimento)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const ultimo = aposVencer.reduce((u, r, i) => (Number(r.principal) > 0 ? i : u), -1);
  const desdeOUltimo = ultimo >= 0 ? encargos(saldo, aposVencer[ultimo].createdAt, hoje, 0, moraMensalPct) : cheio;
  const so = aposVencer.slice(ultimo + 1);
  const pago = (campo: 'multa' | 'juros') => so.reduce((t, r) => t + Number(r[campo]), 0);
  return { diasAtraso: cheio.diasAtraso, multa: r2(Math.max(0, desdeOUltimo.multa - pago('multa'))), juros: r2(Math.max(0, desdeOUltimo.juros - pago('juros'))) };
}

async function params(empresaId: string) {
  const [juros, maxParcelas, primeiro, multa, mora, diasBloqueio, pctRenda] = await Promise.all([
    parametroNumero(empresaId, 'crediario.jurosMensalPct'), parametroNumero(empresaId, 'crediario.maxParcelas'),
    parametroNumero(empresaId, 'crediario.primeiroVencimentoDias'), parametroNumero(empresaId, 'crediario.multaAtrasoPct'),
    parametroNumero(empresaId, 'crediario.jurosMoraMensalPct'), parametroNumero(empresaId, 'crediario.diasAtrasoBloqueio'),
    parametroNumero(empresaId, 'crediario.limitePctRenda'),
  ]);
  return { juros, maxParcelas, primeiro, multa, mora, diasBloqueio, pctRenda };
}

/** Saldo devedor e maior atraso do cliente (parcelas em aberto). */
export async function situacaoDoCliente(db: Db, empresaId: string, clienteId: string, hoje = new Date()) {
  const abertas = await db.crediarioParcela.findMany({ where: { empresaId, status: 'ABERTA', contrato: { clienteId, status: 'ABERTO' } }, select: { valor: true, valorPago: true, vencimento: true } });
  let saldo = 0; let maiorAtraso = 0;
  for (const p of abertas) {
    saldo += Number(p.valor) - Number(p.valorPago);
    maiorAtraso = Math.max(maiorAtraso, Math.round((Date.parse(`${diaBr(hoje)}T00:00:00Z`) - Date.parse(`${diaBr(p.vencimento)}T00:00:00Z`)) / DIA));
  }
  return { saldoDevedor: r2(saldo), maiorAtrasoDias: Math.max(0, maiorAtraso), parcelasAbertas: abertas.length };
}

/**
 * Chamado por POST /vendas dentro da transação, depois de gravar a venda e os pagamentos.
 * Devolve o valor financiado (que NÃO entra como recebido no Financeiro da venda).
 */
export async function criarCrediarioDaVenda(tx: Tx, p: { empresaId: string; filialId: string; vendaId: string; clienteId?: string | null; usuarioId: string; pagamentos: Array<{ forma: string; valor: number; referencia?: string | null }> }): Promise<number> {
  const cred = p.pagamentos.filter((x) => x.forma === 'OUTRO' && x.referencia && REF_CREDIARIO.test(x.referencia.trim()));
  if (!cred.length) return 0;
  if (cred.length > 1) throw new ErroDeNegocio('Use uma só parcela de crediário por venda.', 422);
  if (!p.clienteId) throw new ErroDeNegocio('Venda no crediário precisa do cliente.', 422);
  const n = Number(REF_CREDIARIO.exec(cred[0].referencia!.trim())![1]);
  const valor = r2(cred[0].valor);
  const cfg = await params(p.empresaId);
  if (n < 1 || n > cfg.maxParcelas) throw new ErroDeNegocio(`Crediário em até ${cfg.maxParcelas} parcelas.`, 422);
  // Trava o cadastro do cliente: duas vendas ao mesmo tempo não passam juntas do limite.
  const trava = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CrediarioCliente" WHERE "empresaId" = ${p.empresaId} AND "clienteId" = ${p.clienteId} FOR UPDATE`;
  const cad = trava.length ? await tx.crediarioCliente.findUnique({ where: { id: trava[0].id } }) : null;
  if (!cad) throw new ErroDeNegocio('Cliente sem crediário aprovado. Faça a análise e aprove o limite antes.', 422);
  if (cad.status !== 'ATIVO') throw Conflito(`Crediário do cliente bloqueado${cad.motivoBloqueio ? `: ${cad.motivoBloqueio}` : ''}.`);
  const sit = await situacaoDoCliente(tx, p.empresaId, p.clienteId);
  if (sit.maiorAtrasoDias > cfg.diasBloqueio) throw Conflito(`Cliente com parcela atrasada há ${sit.maiorAtrasoDias} dias. Receba o atraso antes de vender no crediário.`);
  const disponivel = r2(Number(cad.limite) - sit.saldoDevedor);
  if (valor > disponivel + 0.001) throw Conflito(`Limite do crediário insuficiente: disponível R$ ${disponivel.toFixed(2)}, pedido R$ ${valor.toFixed(2)}.`);

  const valores = tabelaPrice(valor, n, cfg.juros);
  const datas = vencimentos(new Date(), n, cfg.primeiro);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`crediario:${p.empresaId}`}, 0)) IS NULL AS "ok"`;
  const ult = await tx.crediarioContrato.findFirst({ where: { empresaId: p.empresaId }, orderBy: { numero: 'desc' }, select: { numero: true } });
  const contrato = await tx.crediarioContrato.create({
    data: { empresaId: p.empresaId, filialId: p.filialId, clienteId: p.clienteId, vendaId: p.vendaId, numero: (ult?.numero ?? 0) + 1, valorFinanciado: valor, valorTotal: r2(valores.reduce((t, v) => t + v, 0)), parcelas: n, jurosMensalPct: cfg.juros, criadoPorId: p.usuarioId },
  });
  for (let k = 0; k < n; k++) {
    const fin = await tx.financeiro.create({ data: {
      empresaId: p.empresaId, filialId: p.filialId, tipo: 'RECEITA', categoria: 'crediario', descricao: `Crediário ${contrato.numero} · parcela ${k + 1}/${n} (venda ${p.vendaId})`,
      valor: valores[k], vencimento: datas[k], status: 'PENDENTE', vendaId: p.vendaId, origem: 'PDV',
    } });
    await tx.crediarioParcela.create({ data: { empresaId: p.empresaId, contratoId: contrato.id, numero: k + 1, vencimento: datas[k], valor: valores[k], financeiroId: fin.id } });
  }
  return valor;
}

/** Cancelamento da venda: cancela o contrato. Se já houve recebimento, o gestor estorna antes. */
export async function cancelarCrediarioDaVenda(tx: Tx, empresaId: string, vendaId: string) {
  const c = await tx.crediarioContrato.findFirst({ where: { empresaId, vendaId }, include: { itens: { include: { recebimentos: { where: { estornadoEm: null }, select: { id: true } } } } } });
  if (!c || c.status === 'CANCELADO') return;
  if (c.itens.some((p) => p.recebimentos.length)) throw Conflito(`O crediário ${c.numero} desta venda já tem parcela recebida. Estorne os recebimentos antes de cancelar a venda.`);
  await tx.crediarioContrato.update({ where: { id: c.id }, data: { status: 'CANCELADO', canceladoEm: new Date() } });
  await tx.crediarioParcela.updateMany({ where: { contratoId: c.id }, data: { status: 'CANCELADA' } });
  await tx.financeiro.updateMany({ where: { empresaId, id: { in: c.itens.map((p) => p.financeiroId).filter((x): x is string => !!x) } }, data: { status: 'CANCELADO' } });
}

export interface AbatimentoCrediario {
  /** Quanto saiu da dívida do cliente (com os juros do parcelamento). */
  valor: number;
  /** Quanto da mercadoria devolvida foi coberto pelo abatimento. */
  coberto: number;
  /** O que o cliente ainda deve deste contrato. */
  saldoRestante: number;
  contrato: number;
  /** Parcela abatida com boleto ou link ainda aberto no provedor: o valor de lá não muda sozinho. */
  cobrancaEmAberto: boolean;
}

/**
 * Devolução de mercadoria comprada no crediário: o valor devolvido abate primeiro o que o cliente
 * ainda deve desta venda, da parcela mais antiga para a mais nova. Com juros no parcelamento, a
 * dívida cai na mesma proporção (devolver tudo zera a dívida, juros incluídos). O abatimento fica no
 * histórico da parcela e no Financeiro como dedução da receita; não entra nem sai dinheiro.
 * Chamar com a linha da venda travada. Devolve null quando não há nada em aberto.
 */
export async function abaterCrediarioDaVenda(tx: Tx, p: { empresaId: string; vendaId: string; valor: number; devolveuTudo: boolean; usuarioId: string; chave: string }): Promise<AbatimentoCrediario | null> {
  const c = await tx.crediarioContrato.findFirst({ where: { empresaId: p.empresaId, vendaId: p.vendaId, status: 'ABERTO' } });
  if (!c) return null;
  await tx.$queryRaw`SELECT "id" FROM "CrediarioParcela" WHERE "contratoId" = ${c.id} AND "empresaId" = ${p.empresaId} ORDER BY "numero" FOR UPDATE`;
  const parcelas = await tx.crediarioParcela.findMany({ where: { contratoId: c.id, status: 'ABERTA' }, orderBy: { numero: 'asc' } });
  const aberto = r2(parcelas.reduce((t, x) => t + Number(x.valor) - Number(x.valorPago), 0));
  if (!(aberto > 0)) return null;
  const comJuros = Number(c.valorFinanciado) > 0 ? Number(c.valorTotal) / Number(c.valorFinanciado) : 1;
  let valor = Math.min(aberto, r2(p.valor * comJuros));
  // Tudo devolvido: não sobra centavo de arredondamento como dívida.
  if (p.devolveuTudo && aberto - valor < 0.05) valor = aberto;
  const coberto = valor >= r2(p.valor * comJuros) ? p.valor : Math.min(p.valor, r2(aberto / comJuros));

  let falta = valor;
  let cobrancaEmAberto = false;
  const agora = new Date();
  for (const parcela of parcelas) {
    if (falta <= 0) break;
    const parte = Math.min(falta, r2(Number(parcela.valor) - Number(parcela.valorPago)));
    if (parte <= 0) continue;
    falta = r2(falta - parte);
    const rec = await tx.crediarioRecebimento.create({ data: { empresaId: p.empresaId, parcelaId: parcela.id, principal: parte, total: parte, forma: FORMA_ABATIMENTO, usuarioId: p.usuarioId, chave: `${p.chave}:${parcela.id}`.slice(0, 200), createdAt: agora } });
    const pago = r2(Number(parcela.valorPago) + parte);
    const quitou = pago >= Number(parcela.valor) - 0.001;
    await tx.crediarioParcela.update({ where: { id: parcela.id }, data: { valorPago: pago, ...(quitou ? { status: 'PAGA', pagoEm: agora } : {}) } });
    if (!parcela.financeiroId) continue;
    await registrarMovimento(tx, { empresaId: p.empresaId, financeiroId: parcela.financeiroId, tipo: 'BAIXA', valor: parte, origem: 'MANUAL', chave: `CRED:${rec.id}:BAIXA`, motivo: 'Abatido por devolução de mercadoria (sem entrada de dinheiro).', usuarioId: p.usuarioId });
    const titulo = await tx.financeiro.findUnique({ where: { id: parcela.financeiroId }, select: { cobrancaId: true, cobrancaStatus: true } });
    if (titulo?.cobrancaId && titulo.cobrancaStatus !== 'CANCELADA') cobrancaEmAberto = true;
    if (quitou) await tx.financeiro.update({ where: { id: parcela.financeiroId }, data: { status: 'PAGO', pagoEm: agora } });
  }
  if (!(await tx.crediarioParcela.count({ where: { contratoId: c.id, status: 'ABERTA' } }))) await tx.crediarioContrato.update({ where: { id: c.id }, data: { status: 'QUITADO' } });
  await tx.financeiro.create({ data: {
    empresaId: p.empresaId, filialId: c.filialId, tipo: 'DESPESA', categoria: CATEGORIA_ABATIMENTO, descricao: `Devolução da venda ${p.vendaId} abatida do crediário ${c.numero}`,
    valor, status: 'PAGO', vendaId: p.vendaId, origem: 'MANUAL', pagoEm: agora,
  } });
  return { valor, coberto, saldoRestante: r2(aberto - valor), contrato: c.numero, cobrancaEmAberto };
}

/** Análise de crédito com critérios financeiros objetivos e explicados. */
export async function analisarCredito(empresaId: string, clienteId: string, rendaInformada: number | null) {
  const cliente = await prisma.cliente.findFirst({ where: { id: clienteId, empresaId }, select: { id: true, createdAt: true } });
  if (!cliente) throw NaoEncontrado('Cliente não encontrado.');
  const cfg = await params(empresaId);
  const umAno = new Date(Date.now() - 365 * DIA);
  const compras = await prisma.venda.aggregate({ where: { empresaId, clienteId, status: 'FINALIZADA', createdAt: { gte: umAno } }, _sum: { total: true }, _count: true });
  const pagas = await prisma.crediarioParcela.findMany({ where: { empresaId, status: 'PAGA', contrato: { clienteId }, recebimentos: { some: { estornadoEm: null, forma: { not: FORMA_ABATIMENTO } } } }, select: { vencimento: true, pagoEm: true } });
  const emDia = pagas.filter((p) => p.pagoEm && diaBr(p.pagoEm) <= diaBr(p.vencimento)).length;
  const sit = await situacaoDoCliente(prisma, empresaId, clienteId);
  const meses = Math.floor((Date.now() - cliente.createdAt.getTime()) / (30 * DIA));
  const criterios = [
    { criterio: 'Renda informada pelo cliente', valor: rendaInformada, efeito: rendaInformada ? `base: ${cfg.pctRenda}% da renda` : 'sem renda informada: base zero' },
    { criterio: 'Compras pagas nos últimos 12 meses', valor: r2(Number(compras._sum.total ?? 0)), efeito: '+10% do valor comprado' },
    { criterio: 'Parcelas de crediário pagas em dia', valor: `${emDia} de ${pagas.length}`, efeito: pagas.length ? (emDia === pagas.length ? '+10% do limite' : `-${Math.round((1 - emDia / pagas.length) * 50)}% do limite`) : 'sem histórico' },
    { criterio: 'Tempo de cadastro (meses)', valor: meses, efeito: meses >= 6 ? '+5% do limite' : 'sem efeito' },
    { criterio: 'Atraso atual (dias)', valor: sit.maiorAtrasoDias, efeito: sit.maiorAtrasoDias > cfg.diasBloqueio ? 'limite sugerido zero até pagar' : 'sem efeito' },
  ];
  let sugerido = (rendaInformada ?? 0) * cfg.pctRenda / 100 + Number(compras._sum.total ?? 0) * 0.1;
  if (pagas.length) sugerido *= emDia === pagas.length ? 1.1 : 1 - (1 - emDia / pagas.length) * 0.5;
  if (meses >= 6) sugerido *= 1.05;
  if (sit.maiorAtrasoDias > cfg.diasBloqueio) sugerido = 0;
  return {
    clienteId, limiteSugerido: Math.floor(sugerido / 10) * 10, saldoDevedor: sit.saldoDevedor, criterios,
    aviso: 'Sugestão baseada só em dados financeiros. Não usa idade, sexo, raça, religião, estado civil, endereço, CEP ou bairro. Quem aprova é o gestor.',
    analisadoEm: new Date(),
  };
}

export async function salvarCadastro(empresaId: string, usuarioId: string, clienteId: string, d: { limite: number; rendaInformada?: number | null; aceitaAvisos?: boolean; bloquear?: boolean; motivoBloqueio?: string | null }) {
  const analise = await analisarCredito(empresaId, clienteId, d.rendaInformada ?? null);
  const status = d.bloquear ? 'BLOQUEADO' : 'ATIVO';
  if (d.bloquear && !(d.motivoBloqueio && d.motivoBloqueio.trim().length >= 5)) throw new ErroDeNegocio('Informe o motivo do bloqueio.', 422);
  const dados = { limite: d.limite, rendaInformada: d.rendaInformada ?? null, aceitaAvisos: Boolean(d.aceitaAvisos), status, bloqueioManual: Boolean(d.bloquear), motivoBloqueio: d.bloquear ? d.motivoBloqueio!.trim() : null, analise: JSON.parse(JSON.stringify(analise)), aprovadoPorId: usuarioId };
  return prisma.crediarioCliente.upsert({ where: { empresaId_clienteId: { empresaId, clienteId } }, create: { empresaId, clienteId, ...dados }, update: dados });
}

/**
 * Recebe uma parcela (no todo ou em parte). O valor pago cobre primeiro multa e juros, depois o
 * principal. Em dinheiro, exige o caixa aberto do operador e entra na gaveta. Mesma chave = mesma resposta.
 */
export async function receberParcela(empresaId: string, usuarioId: string, parcelaId: string, d: { valor: number; forma: 'DINHEIRO' | 'PIX' | 'CARTAO_DEBITO' | 'CARTAO_CREDITO' | 'TRANSFERENCIA'; chave: string; dispensarEncargos?: boolean }, hoje = new Date()) {
  const ja = await prisma.crediarioRecebimento.findUnique({ where: { empresaId_chave: { empresaId, chave: d.chave } } });
  if (ja) return { recebimento: ja, duplicado: true };
  const cfg = await params(empresaId);
  return prisma.$transaction(async (tx) => {
    const trava = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CrediarioParcela" WHERE "id" = ${parcelaId} AND "empresaId" = ${empresaId} FOR UPDATE`;
    if (!trava.length) throw NaoEncontrado('Parcela não encontrada.');
    // Quem esperou a trava com a MESMA chave recebe o recebimento que acabou de ser gravado.
    const repetido = await tx.crediarioRecebimento.findUnique({ where: { empresaId_chave: { empresaId, chave: d.chave } } });
    if (repetido) return { recebimento: repetido, duplicado: true };
    const p = await tx.crediarioParcela.findUniqueOrThrow({ where: { id: parcelaId }, include: { recebimentos: true, contrato: { select: { id: true, numero: true, filialId: true, status: true, clienteId: true } } } });
    if (p.status !== 'ABERTA' || p.contrato.status !== 'ABERTO') throw Conflito('Esta parcela não está em aberto.');
    const saldo = r2(Number(p.valor) - Number(p.valorPago));
    const enc = d.dispensarEncargos ? { diasAtraso: 0, multa: 0, juros: 0 } : encargosDaParcela(p, hoje, cfg.multa, cfg.mora);
    const valor = r2(d.valor);
    const devido = r2(saldo + enc.multa + enc.juros);
    if (valor > devido + 0.001) throw new ErroDeNegocio(`Valor acima do devido (R$ ${devido.toFixed(2)}).`, 422);
    const multa = Math.min(valor, enc.multa); const juros = Math.min(r2(valor - multa), enc.juros); const principal = r2(valor - multa - juros);
    let caixaId: string | null = null;
    if (d.forma === 'DINHEIRO') {
      const cx = await tx.caixa.findFirst({ where: { empresaId, usuarioId, status: 'ABERTO' }, select: { id: true } });
      if (!cx) throw new ErroDeNegocio('Abra o caixa para receber em dinheiro.', 422);
      caixaId = cx.id;
      await tx.caixa.update({ where: { id: cx.id }, data: { saldo: { increment: valor } } });
      await tx.movimentacaoCaixa.create({ data: { caixaId: cx.id, tipo: 'RECEBIMENTO', valor, motivo: `Crediário ${p.contrato.numero} · parcela ${p.numero}`, usuarioId, origem: 'MANUAL' } });
    }
    const encargosFin = multa + juros > 0 ? await tx.financeiro.create({ data: { empresaId, filialId: p.contrato.filialId, tipo: 'RECEITA', categoria: 'crediario-encargos', descricao: `Multa e juros · crediário ${p.contrato.numero} parcela ${p.numero}`, valor: r2(multa + juros), status: 'PAGO', pagoEm: hoje, origem: 'MANUAL' } }) : null;
    const rec = await tx.crediarioRecebimento.create({ data: { empresaId, parcelaId, principal, juros, multa, total: valor, forma: d.forma, caixaId, usuarioId, chave: d.chave, encargosFinanceiroId: encargosFin?.id ?? null, createdAt: hoje } });
    const pagoAgora = r2(Number(p.valorPago) + principal);
    const quitou = pagoAgora >= Number(p.valor) - 0.001;
    await tx.crediarioParcela.update({ where: { id: p.id }, data: { valorPago: pagoAgora, ...(quitou ? { status: 'PAGA', pagoEm: hoje } : {}) } });
    if (p.financeiroId) {
      await registrarMovimento(tx, { empresaId, financeiroId: p.financeiroId, tipo: 'BAIXA', valor: principal, origem: 'MANUAL', chave: `CRED:${rec.id}:BAIXA`, motivo: `Recebimento ${d.forma}${multa + juros > 0 ? ` (+ R$ ${(multa + juros).toFixed(2)} de multa/juros)` : ''}`, usuarioId });
      if (quitou) await tx.financeiro.update({ where: { id: p.financeiroId }, data: { status: 'PAGO', pagoEm: hoje } });
    }
    if (quitou) {
      const abertas = await tx.crediarioParcela.count({ where: { contratoId: p.contrato.id, status: 'ABERTA' } });
      if (!abertas) await tx.crediarioContrato.update({ where: { id: p.contrato.id }, data: { status: 'QUITADO' } });
    }
    return { recebimento: rec, duplicado: false, quitou, encargos: enc };
  });
}

/**
 * Parcela baixada pelo Financeiro (à mão ou pela cobrança do provedor): registra o recebimento no
 * crediário, na mesma transação, para a parcela não continuar em aberto e ser cobrada de novo.
 * Devolve o principal que faltava, ou null quando o lançamento não é de crediário.
 */
export async function quitarParcelaPelaBaixa(tx: Tx, p: { empresaId: string; financeiroId: string; usuarioId?: string | null; pagoEm: Date; chave: string }): Promise<number | null> {
  const [trava] = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CrediarioParcela" WHERE "financeiroId" = ${p.financeiroId} AND "empresaId" = ${p.empresaId} FOR UPDATE`;
  if (!trava) return null;
  const parcela = await tx.crediarioParcela.findUniqueOrThrow({ where: { id: trava.id } });
  if (parcela.status !== 'ABERTA') return null;
  const principal = r2(Number(parcela.valor) - Number(parcela.valorPago));
  await tx.crediarioRecebimento.create({ data: { empresaId: p.empresaId, parcelaId: parcela.id, principal, total: principal, forma: 'FINANCEIRO', usuarioId: p.usuarioId ?? null, chave: `${PREFIXO_BAIXA}${p.chave}`.slice(0, 200), createdAt: p.pagoEm } });
  await tx.crediarioParcela.update({ where: { id: parcela.id }, data: { valorPago: parcela.valor, status: 'PAGA', pagoEm: p.pagoEm } });
  if (!(await tx.crediarioParcela.count({ where: { contratoId: parcela.contratoId, status: 'ABERTA' } }))) await tx.crediarioContrato.updateMany({ where: { id: parcela.contratoId, status: 'ABERTO' }, data: { status: 'QUITADO' } });
  return principal;
}

/** O provedor estornou o pagamento que tinha baixado a parcela: ela volta a ficar em aberto. */
export async function reabrirParcelaPelaBaixa(tx: Tx, p: { empresaId: string; financeiroId: string; chave: string; motivo: string }): Promise<void> {
  const rec = await tx.crediarioRecebimento.findUnique({ where: { empresaId_chave: { empresaId: p.empresaId, chave: `${PREFIXO_BAIXA}${p.chave}`.slice(0, 200) } }, include: { parcela: true } });
  if (!rec || rec.estornadoEm || rec.parcela.financeiroId !== p.financeiroId) return;
  await tx.crediarioRecebimento.update({ where: { id: rec.id }, data: { estornadoEm: new Date(), motivoEstorno: p.motivo.slice(0, 200) } });
  await tx.crediarioParcela.update({ where: { id: rec.parcelaId }, data: { valorPago: r2(Math.max(0, Number(rec.parcela.valorPago) - Number(rec.principal))), status: 'ABERTA', pagoEm: null } });
  await tx.crediarioContrato.updateMany({ where: { id: rec.parcela.contratoId, status: 'QUITADO' }, data: { status: 'ABERTO' } });
}

export async function estornarRecebimento(empresaId: string, usuarioId: string, recebimentoId: string, motivo: string) {
  if (!(motivo && motivo.trim().length >= 5)) throw new ErroDeNegocio('Informe o motivo do estorno.', 422);
  return prisma.$transaction(async (tx) => {
    const r = await tx.crediarioRecebimento.findFirst({ where: { id: recebimentoId, empresaId }, include: { parcela: { include: { contrato: { select: { id: true, numero: true } } } } } });
    if (!r) throw NaoEncontrado('Recebimento não encontrado.');
    if (r.forma === FORMA_ABATIMENTO) throw Conflito('Este valor foi abatido por devolução de mercadoria: não é um recebimento e não pode ser estornado.');
    const marcou = await tx.crediarioRecebimento.updateMany({ where: { id: r.id, estornadoEm: null }, data: { estornadoEm: new Date(), estornadoPorId: usuarioId, motivoEstorno: motivo.trim() } });
    if (marcou.count !== 1) throw Conflito('Este recebimento já foi estornado.');
    if (r.parcela.financeiroId && r.chave.startsWith(PREFIXO_BAIXA)) {
      const f = await tx.financeiro.findUnique({ where: { id: r.parcela.financeiroId }, select: { pagamentoExternoId: true } });
      if (f?.pagamentoExternoId) throw Conflito('Pagamento confirmado pelo provedor da cobrança: estorne no provedor e a parcela reabre sozinha.');
      const conciliado = await tx.conciliacaoBancaria.findFirst({ where: { empresaId, financeiroId: r.parcela.financeiroId, desfeitaEm: null }, select: { id: true } });
      if (conciliado) throw Conflito('Lançamento conciliado com o extrato: desfaça a conciliação no Fluxo de Caixa antes.');
    }
    if (r.caixaId) {
      const cx = await tx.caixa.findFirst({ where: { id: r.caixaId, status: 'ABERTO' }, select: { id: true, saldo: true } });
      if (!cx) throw Conflito('O caixa deste recebimento já foi fechado: devolva o dinheiro por uma sangria e registre o estorno com o gestor.');
      await tx.caixa.update({ where: { id: cx.id }, data: { saldo: { decrement: Number(r.total) } } });
      await tx.movimentacaoCaixa.create({ data: { caixaId: cx.id, tipo: 'ESTORNO', valor: Number(r.total), motivo: `Estorno crediário ${r.parcela.contrato.numero} · parcela ${r.parcela.numero}: ${motivo.trim()}`, usuarioId, origem: 'MANUAL' } });
    }
    // Relê sob trava: outro recebimento da mesma parcela pode ter entrado agora.
    await tx.$queryRaw`SELECT "id" FROM "CrediarioParcela" WHERE "id" = ${r.parcelaId} FOR UPDATE`;
    const agora = await tx.crediarioParcela.findUniqueOrThrow({ where: { id: r.parcelaId }, select: { valorPago: true } });
    const valorPago = r2(Math.max(0, Number(agora.valorPago) - Number(r.principal)));
    await tx.crediarioParcela.update({ where: { id: r.parcelaId }, data: { valorPago, status: 'ABERTA', pagoEm: null } });
    await tx.crediarioContrato.updateMany({ where: { id: r.parcela.contrato.id, status: 'QUITADO' }, data: { status: 'ABERTO' } });
    if (r.encargosFinanceiroId) await tx.financeiro.updateMany({ where: { id: r.encargosFinanceiroId, empresaId }, data: { status: 'CANCELADO' } });
    if (r.parcela.financeiroId) {
      await tx.financeiro.update({ where: { id: r.parcela.financeiroId }, data: { status: 'PENDENTE', pagoEm: null } });
      await registrarMovimento(tx, { empresaId, financeiroId: r.parcela.financeiroId, tipo: 'ESTORNO', valor: Number(r.principal), origem: 'MANUAL', chave: `CRED:${r.id}:ESTORNO`, motivo: motivo.trim(), usuarioId });
    }
    return { ok: true };
  });
}

/** Carteira: a receber, vencido por faixa de atraso, recebido no período e inadimplência. */
export async function carteira(empresaId: string, f: { filialId?: string | null; de: Date; ate: Date }, hoje = new Date()) {
  const abertas = await prisma.crediarioParcela.findMany({ where: { empresaId, status: 'ABERTA', contrato: { status: 'ABERTO', ...(f.filialId ? { filialId: f.filialId } : {}) } }, select: { valor: true, valorPago: true, vencimento: true } });
  const faixas = { aVencer: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  for (const p of abertas) {
    const s = Number(p.valor) - Number(p.valorPago);
    const d = Math.round((Date.parse(`${diaBr(hoje)}T00:00:00Z`) - Date.parse(`${diaBr(p.vencimento)}T00:00:00Z`)) / DIA);
    const k = d <= 0 ? 'aVencer' : d <= 30 ? '1-30' : d <= 60 ? '31-60' : d <= 90 ? '61-90' : '90+';
    faixas[k] += s;
  }
  const recebido = await prisma.crediarioRecebimento.aggregate({ where: { empresaId, estornadoEm: null, forma: { not: FORMA_ABATIMENTO }, createdAt: { gte: f.de, lt: f.ate }, ...(f.filialId ? { parcela: { contrato: { filialId: f.filialId } } } : {}) }, _sum: { total: true, juros: true, multa: true } });
  const aReceber = Object.values(faixas).reduce((t, v) => t + v, 0);
  const vencido = aReceber - faixas.aVencer;
  return {
    aReceber: r2(aReceber), vencido: r2(vencido), inadimplenciaPct: aReceber > 0 ? r2((vencido / aReceber) * 100) : 0,
    faixas: Object.fromEntries(Object.entries(faixas).map(([k, v]) => [k, r2(v)])),
    recebidoNoPeriodo: r2(Number(recebido._sum.total ?? 0)), encargosNoPeriodo: r2(Number(recebido._sum.juros ?? 0) + Number(recebido._sum.multa ?? 0)),
  };
}

export async function extratoDoCliente(empresaId: string, clienteId: string, hoje = new Date(), filialId: string | null = null) {
  const cfg = await params(empresaId);
  const [cad, contratos] = await Promise.all([
    prisma.crediarioCliente.findUnique({ where: { empresaId_clienteId: { empresaId, clienteId } } }),
    prisma.crediarioContrato.findMany({ where: { empresaId, clienteId, ...(filialId ? { filialId } : {}) }, orderBy: { numero: 'desc' }, include: { itens: { orderBy: { numero: 'asc' }, include: { recebimentos: { orderBy: { createdAt: 'asc' } } } } } }),
  ]);
  const sit = await situacaoDoCliente(prisma, empresaId, clienteId, hoje);
  return {
    cadastro: cad, ...sit, disponivel: cad ? r2(Number(cad.limite) - sit.saldoDevedor) : 0,
    contratos: contratos.map((c) => ({ ...c, itens: c.itens.map((p) => { const saldo = r2(Number(p.valor) - Number(p.valorPago)); const e = p.status === 'ABERTA' ? encargosDaParcela(p, hoje, cfg.multa, cfg.mora) : null; return { ...p, saldo, encargosHoje: e, devidoHoje: e ? r2(saldo + e.multa + e.juros) : 0 }; }) })),
  };
}

/** Carnê do contrato em PDF (uma linha por parcela, com o valor e o vencimento). */
export async function carneDoContrato(empresaId: string, contratoId: string) {
  const c = await prisma.crediarioContrato.findFirst({ where: { id: contratoId, empresaId }, include: { itens: { orderBy: { numero: 'asc' } } } });
  if (!c) throw NaoEncontrado('Contrato não encontrado.');
  const [empresa, cliente] = await Promise.all([
    prisma.empresa.findUnique({ where: { id: empresaId }, select: { nome: true, cnpj: true } }),
    prisma.cliente.findFirst({ where: { id: c.clienteId, empresaId }, select: { nome: true, documento: true } }),
  ]);
  const brl = (v: unknown) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const data = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const pdf = gerarPdf({
    titulo: `Carnê do crediário nº ${c.numero}`,
    subtitulo: `${empresa?.nome ?? ''}${empresa?.cnpj ? ` · CNPJ ${empresa.cnpj}` : ''}`,
    blocos: [
      { texto: `Cliente: ${cliente?.nome ?? '—'}${cliente?.documento ? ` · ${cliente.documento}` : ''}`, negrito: true },
      { texto: `Valor financiado: ${brl(c.valorFinanciado)} · Total: ${brl(c.valorTotal)} · ${c.parcelas} parcela(s) · juros ${Number(c.jurosMensalPct)}% ao mês` },
      { texto: 'Parcelas', negrito: true, espacoAntes: 1 },
      ...c.itens.map((p) => ({ texto: `${String(p.numero).padStart(2, '0')}/${String(c.parcelas).padStart(2, '0')}   vence ${data(p.vencimento)}   ${brl(p.valor)}   ${p.status === 'PAGA' ? 'PAGA' : p.status === 'CANCELADA' ? 'CANCELADA' : ''}` })),
      { texto: 'Após o vencimento: multa e juros de mora conforme a política da loja (multa máxima de 2%, CDC art. 52).', espacoAntes: 1, tamanho: 8 },
    ],
  });
  return { nome: `carne-${c.numero}.pdf`, mime: 'application/pdf', base64: pdf.toString('base64') };
}

/**
 * Avisos de parcela pelo WhatsApp (modelo aprovado na Central, campo "Modelo para lembrete de
 * parcela"): 3 dias antes do vencimento e 1 dia depois. Só para quem autorizou no cadastro do
 * crediário e não pediu SAIR. Cada parcela recebe no máximo um aviso de cada tipo.
 * Desligado até CREDIARIO_AVISOS=1 no servidor (mensagem para o cliente final: o dono decide).
 */
export async function enviarAvisosCrediario(hoje = new Date(), enviar?: (empresaId: string, para: string, modelo: { nome: string; idioma: string; parametros: string[] }) => Promise<unknown>) {
  const { credenciaisInternas } = await import('../integracoes/central/central.service.js');
  const { enviarWhatsApp } = await import('../integracoes/central/whatsapp.service.js');
  const envia = enviar ?? ((empresaId: string, para: string, modelo: { nome: string; idioma: string; parametros: string[] }) => enviarWhatsApp(empresaId, null, { para, tipo: 'MODELO', modelo, origem: 'CREDIARIO', consentimento: true }));
  const em3 = new Date(`${diaBr(new Date(hoje.getTime() + 3 * DIA))}T23:59:59-03:00`);
  const ontem = new Date(`${diaBr(new Date(hoje.getTime() - DIA))}T23:59:59-03:00`);
  const parcelas = await prisma.crediarioParcela.findMany({
    where: { status: 'ABERTA', contrato: { status: 'ABERTO' }, OR: [{ avisoEm: null, vencimento: { gte: hoje, lte: em3 } }, { avisoVencidaEm: null, vencimento: { lte: ontem } }] },
    include: { contrato: { select: { empresaId: true, clienteId: true } } }, take: 2000,
  });
  let enviados = 0; let pulados = 0;
  const modelos = new Map<string, { nome: string; idioma: string } | null>();
  for (const p of parcelas) {
    const emp = p.contrato.empresaId;
    if (!modelos.has(emp)) {
      const c = await credenciaisInternas(emp, 'whatsapp').catch(falhaIgnorada('roupas/crediario.service', null));
      const nome = c && c.status === 'CONECTADO' && /^[a-z0-9_]{1,512}$/.test(c.config.modeloCrediario ?? '') ? c.config.modeloCrediario : null;
      modelos.set(emp, nome ? { nome, idioma: c!.config.idiomaModelo || 'pt_BR' } : null);
    }
    const modelo = modelos.get(emp);
    const cad = await prisma.crediarioCliente.findUnique({ where: { empresaId_clienteId: { empresaId: emp, clienteId: p.contrato.clienteId } }, select: { aceitaAvisos: true } });
    const cliente = await prisma.cliente.findFirst({ where: { id: p.contrato.clienteId, empresaId: emp }, select: { nome: true, telefone: true } });
    if (!modelo || !cad?.aceitaAvisos || !cliente?.telefone) { pulados++; continue; }
    const vencida = p.vencimento <= ontem;
    try {
      await envia(emp, cliente.telefone, { ...modelo, parametros: [cliente.nome.split(' ')[0], `R$ ${(Number(p.valor) - Number(p.valorPago)).toFixed(2).replace('.', ',')}`, p.vencimento.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })] });
      await prisma.crediarioParcela.update({ where: { id: p.id }, data: vencida ? { avisoVencidaEm: hoje } : { avisoEm: hoje } });
      enviados++;
    } catch { pulados++; }
  }
  return { enviados, pulados };
}

let timerAvisos: NodeJS.Timeout | null = null;
export function iniciarAvisosCrediario(log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }) {
  if (process.env.CREDIARIO_AVISOS !== '1' || timerAvisos) return;
  const rodar = () => enviarAvisosCrediario().then((r) => r.enviados && log.info(r, 'avisos de crediário enviados')).catch((err) => log.warn({ err: err instanceof Error ? err.message : 'erro' }, 'falha nos avisos do crediário'));
  timerAvisos = setInterval(rodar, 6 * 3600_000);
  timerAvisos.unref();
}
export function pararAvisosCrediario() { if (timerAvisos) clearInterval(timerAvisos); timerAvisos = null; }
