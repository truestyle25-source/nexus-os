/**
 * 10/12 — devolução do PIX ao cliente, pelo Asaas ou pelo Mercado Pago da própria empresa.
 *
 * Usada no cancelamento da venda (devolve todo o PIX) e na devolução de itens com destino PIX
 * (devolve só o valor dos itens). O pedido ao provedor fica FORA da transação da venda (pode
 * levar segundos), então cada parte vira uma linha de `PixDevolucao` com uma chave única ANTES
 * de chamar o provedor:
 *  - nova tentativa com a mesma chave e devolução já aceita: não pede de novo (sem devolver duas vezes);
 *  - linha que ficou "SOLICITADA" (o servidor caiu no meio do pedido): para e pede conferência
 *    no painel do provedor, em vez de arriscar devolver duas vezes;
 *  - provedor recusou: a linha fica FALHOU e a venda não muda.
 *
 * PIX que não passou pelo provedor (venda antiga, PIX estático) não tem como ser devolvido
 * pelo sistema: só o gestor pode registrar que devolveu pelo banco (modo MANUAL).
 */
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { haProvedorPixDeTeste, ID_GRAVADO_PARA, mensagemPixSemProvedor, provedorPixDaEmpresa } from './pix-dinamico.js';
import { falhaIgnorada } from '../../lib/logger.js';

const arred2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const centavos = (v: unknown) => Math.round(Number(v) * 100);

export interface SituacaoPixDaVenda {
  /** Quanto a venda recebeu em PIX. */
  recebido: number;
  /** Quanto já foi devolvido (ou está sendo devolvido) ao cliente. */
  devolvido: number;
  /** Quanto ainda dá para devolver pelo provedor. */
  devolvivelAutomatico: number;
  /** PIX recebido fora do provedor (só devolução manual, pelo gestor). */
  semProvedor: number;
  cobrancas: Array<{ id: string; provedor: string | null; idProvedor: string | null; pago: number; devolvido: number }>;
}

/** O que a venda recebeu em PIX e quanto ainda pode ser devolvido. */
export async function situacaoPixDaVenda(empresaId: string, vendaId: string): Promise<SituacaoPixDaVenda> {
  const venda = await prisma.venda.findFirst({ where: { id: vendaId, empresaId }, select: { formaPagamento: true, total: true, pagamentos: { select: { forma: true, valor: true, referencia: true } } } });
  if (!venda) return { recebido: 0, devolvido: 0, devolvivelAutomatico: 0, semProvedor: 0, cobrancas: [] };
  const pix = venda.pagamentos.length
    ? venda.pagamentos.filter((p) => p.forma === 'PIX')
    : venda.formaPagamento === 'PIX' ? [{ forma: 'PIX', valor: venda.total, referencia: null }] : [];
  const recebido = arred2(pix.reduce((s, p) => s + Number(p.valor), 0));
  const txids = pix.map((p) => p.referencia?.trim()).filter((t): t is string => Boolean(t));
  const cobrancas = txids.length
    ? await prisma.pixCobranca.findMany({ where: { empresaId, vendaId, txid: { in: txids }, status: 'PAGO', provedor: { not: null }, idProvedor: { not: null } }, orderBy: { createdAt: 'asc' } })
    : [];
  const devolucoes = await prisma.pixDevolucao.findMany({ where: { empresaId, vendaId, status: { not: 'FALHOU' } }, select: { pixCobrancaId: true, valor: true } });
  const devolvidoPor = new Map<string | null, number>();
  for (const d of devolucoes) devolvidoPor.set(d.pixCobrancaId, arred2((devolvidoPor.get(d.pixCobrancaId) ?? 0) + Number(d.valor)));
  const linhas = cobrancas.map((c) => ({ id: c.id, provedor: c.provedor, idProvedor: c.idProvedor, pago: Number(c.valorPago ?? c.valor), devolvido: devolvidoPor.get(c.id) ?? 0 }));
  const comProvedor = arred2(linhas.reduce((s, l) => s + l.pago, 0));
  const devolvido = arred2(devolucoes.reduce((s, d) => s + Number(d.valor), 0));
  const devolvidoManual = devolvidoPor.get(null) ?? 0;
  return {
    recebido,
    devolvido,
    devolvivelAutomatico: arred2(Math.max(0, linhas.reduce((s, l) => s + Math.max(0, l.pago - l.devolvido), 0))),
    semProvedor: arred2(Math.max(0, recebido - comProvedor - devolvidoManual)),
    cobrancas: linhas,
  };
}

export interface ResultadoDevolucaoPix { valor: number; modo: 'AUTOMATICA' | 'MANUAL'; partes: Array<{ id: string; valor: number; status: string; provedor: string | null }> }

/**
 * Devolve `valor` do PIX da venda ao cliente. `chaveBase` identifica a operação (o mesmo
 * cancelamento ou a mesma devolução dá a mesma chave numa nova tentativa).
 */
export async function devolverPixDaVenda(p: {
  empresaId: string; vendaId: string; valor: number; chaveBase: string; usuarioId: string; motivo: string;
  autorizadoPorId?: string | null; manual?: boolean;
}): Promise<ResultadoDevolucaoPix> {
  const valor = arred2(p.valor);
  if (!(valor > 0)) return { valor: 0, modo: 'AUTOMATICA', partes: [] };
  const base = `${p.empresaId}:${p.chaveBase}`;

  if (p.manual) {
    const chave = `${base}:manual`;
    const ja = await prisma.pixDevolucao.findUnique({ where: { chave } });
    const linha = ja ?? await prisma.pixDevolucao.create({
      data: { empresaId: p.empresaId, vendaId: p.vendaId, chave, valor, modo: 'MANUAL', status: 'CONCLUIDA', motivo: p.motivo.slice(0, 300), usuarioId: p.usuarioId, autorizadoPorId: p.autorizadoPorId ?? null },
    });
    return { valor: Number(linha.valor), modo: 'MANUAL', partes: [{ id: linha.id, valor: Number(linha.valor), status: linha.status, provedor: null }] };
  }

  // Nova tentativa da mesma operação: o que já foi aceito não é pedido de novo.
  const anteriores = await prisma.pixDevolucao.findMany({ where: { empresaId: p.empresaId, chave: { startsWith: `${base}:` } } });
  const pendurada = anteriores.find((a) => a.status === 'SOLICITADA');
  if (pendurada) {
    throw Conflito('Um pedido de devolução deste PIX ficou sem resposta do provedor. Confira no painel do Asaas/Mercado Pago se o dinheiro voltou ao cliente antes de tentar de novo, e fale com o suporte.');
  }
  const jaAceito = arred2(anteriores.filter((a) => a.status === 'CONCLUIDA' || a.status === 'EM_PROCESSAMENTO').reduce((s, a) => s + Number(a.valor), 0));
  if (jaAceito >= valor - 0.001) {
    return { valor: jaAceito, modo: 'AUTOMATICA', partes: anteriores.filter((a) => a.status !== 'FALHOU').map((a) => ({ id: a.id, valor: Number(a.valor), status: a.status, provedor: a.provedor })) };
  }

  const situacao = await situacaoPixDaVenda(p.empresaId, p.vendaId);
  let falta = arred2(valor - jaAceito);
  if (centavos(situacao.devolvivelAutomatico) < centavos(falta)) {
    throw new ErroDeNegocio(
      situacao.semProvedor > 0
        ? `R$ ${situacao.semProvedor.toFixed(2)} deste PIX não passou pelo Asaas/Mercado Pago e não pode ser devolvido pelo sistema. O gestor devolve pelo app do banco e marca "PIX devolvido por fora".`
        : `Só dá para devolver mais R$ ${situacao.devolvivelAutomatico.toFixed(2)} em PIX nesta venda.`,
      422,
    );
  }

  const partes: ResultadoDevolucaoPix['partes'] = anteriores.filter((a) => a.status !== 'FALHOU').map((a) => ({ id: a.id, valor: Number(a.valor), status: a.status, provedor: a.provedor }));
  for (const c of situacao.cobrancas) {
    if (falta <= 0) break;
    const livre = arred2(c.pago - c.devolvido);
    if (livre <= 0) continue;
    const parte = arred2(Math.min(livre, falta));
    const chave = `${base}:${c.id}`;
    const provedor = await provedorPixDaEmpresa(p.empresaId, haProvedorPixDeTeste() ? null : ID_GRAVADO_PARA[c.provedor ?? '']);
    if (!provedor) throw new FuncionalidadeNaoConfigurada(`${mensagemPixSemProvedor} Sem o provedor conectado, o PIX não pode ser devolvido pelo sistema.`);
    if (!provedor.devolver) throw new ErroDeNegocio('Este provedor ainda não devolve PIX pelo NEXUS.', 422);
    const existente = anteriores.find((a) => a.chave === chave);
    const linha = existente
      ? await prisma.pixDevolucao.update({ where: { id: existente.id }, data: { valor: parte, status: 'SOLICITADA', erro: null } })
      : await prisma.pixDevolucao.create({
          data: { empresaId: p.empresaId, vendaId: p.vendaId, pixCobrancaId: c.id, chave, valor: parte, modo: 'AUTOMATICA', status: 'SOLICITADA', provedor: c.provedor, motivo: p.motivo.slice(0, 300), usuarioId: p.usuarioId, autorizadoPorId: p.autorizadoPorId ?? null },
        });
    try {
      const r = await provedor.devolver({ empresaId: p.empresaId, idProvedor: c.idProvedor!, valor: parte, chave: linha.id, descricao: `Devolução NEXUS: ${p.motivo}` });
      await prisma.pixDevolucao.update({ where: { id: linha.id }, data: { status: r.status, idDevolucao: r.idDevolucao, statusProvedor: r.statusProvedor.slice(0, 40) } });
      partes.push({ id: linha.id, valor: parte, status: r.status, provedor: c.provedor });
    } catch (e: any) {
      await prisma.pixDevolucao.update({ where: { id: linha.id }, data: { status: 'FALHOU', erro: String(e?.message ?? e).slice(0, 300) } }).catch(falhaIgnorada('payments/pix-devolucao'));
      throw e;
    }
    falta = arred2(falta - parte);
  }
  return { valor, modo: 'AUTOMATICA', partes };
}

/** Liga as linhas de devolução de PIX de uma operação à devolução de itens registrada. */
export async function ligarDevolucoesPix(tx: { pixDevolucao: typeof prisma.pixDevolucao }, empresaId: string, chaveBase: string, devolucaoVendaId: string) {
  await tx.pixDevolucao.updateMany({ where: { empresaId, chave: { startsWith: `${empresaId}:${chaveBase}:` }, status: { not: 'FALHOU' } }, data: { devolucaoVendaId } });
}
