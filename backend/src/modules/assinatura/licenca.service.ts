/**
 * Cobrança por loja, ramo e adicional (04/12/2026) — parte que fala com o banco.
 *
 *  - tabela de preços: ConfigPlataforma "precos" (editada no NEXUS Admin), com cache curto;
 *  - mensalidade de uma empresa: plano + lojas que vendem + extras, item por item;
 *  - crescimento: abrir loja ou usuário além do plano pede confirmação do valor a mais
 *    (409 CONFIRMAR_VALOR_EXTRA) e, confirmado, atualiza a mensalidade (e o Asaas).
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema } from '../../lib/tenant-context.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { CATALOGO_PLANOS, ehPlano } from './planos.js';
import { acrescimoNovaLoja, calcularMensalidade, normalizarTabela, type Mensalidade, type TabelaPrecos } from './precos.js';

const CACHE_MS = 60_000;
let cacheTabela: { ate: number; tabela: TabelaPrecos } | null = null;

export function esquecerTabela() { cacheTabela = null; }

export async function tabelaDePrecos(agora = Date.now()): Promise<TabelaPrecos> {
  if (cacheTabela && cacheTabela.ate > agora) return cacheTabela.tabela;
  const linha = await comoSistema('plataforma:precos', () => prisma.configPlataforma.findUnique({ where: { chave: 'precos' } }));
  const tabela = normalizarTabela(linha?.valor);
  cacheTabela = { ate: agora + CACHE_MS, tabela };
  return tabela;
}

export async function salvarTabelaDePrecos(nova: unknown, usuarioId: string, motivo: string): Promise<TabelaPrecos> {
  const tabela = normalizarTabela(nova);
  await comoSistema('plataforma:precos-salvar', async () => {
    const atual = await prisma.configPlataforma.findUnique({ where: { chave: 'precos' } });
    await prisma.configPlataforma.upsert({
      where: { chave: 'precos' },
      create: { chave: 'precos', valor: tabela as any, atualizadoPor: usuarioId },
      update: { valor: tabela as any, atualizadoPor: usuarioId },
    });
    await prisma.configPlataformaHistorico.create({
      data: { chave: 'precos', valorAnterior: (atual?.valor ?? normalizarTabela(null)) as any, valorNovo: tabela as any, usuarioId, motivo },
    });
  });
  esquecerTabela();
  return tabela;
}

/** Lojas que contam na cobrança: ativas e que vendem (depósito não conta). */
export function contarLojasCobradas(empresaId: string) {
  return prisma.filial.count({ where: { empresaId, status: 'ATIVO', deposito: false } });
}

export async function mensalidadeDaEmpresa(empresaId: string, sobrescrever: Partial<{ plano: string | null; lojas: number; ciclo: string }> = {}): Promise<Mensalidade | null> {
  const [a, lojas, tabela] = await Promise.all([
    prisma.assinatura.findUnique({ where: { empresaId }, select: { plano: true, ramosExtras: true, adicionais: true, usuariosExtras: true, descontoPercentual: true, ciclo: true } }),
    contarLojasCobradas(empresaId),
    tabelaDePrecos(),
  ]);
  if (!a) return null;
  return calcularMensalidade({ ...a, lojas, ...sobrescrever }, tabela);
}

/**
 * Ramo travado: depois de contratar (cobrança criada, ou assinatura em dia/atrasada), só o
 * dono da plataforma troca o ramo. No teste grátis o cliente troca à vontade.
 */
export function ramoTravado(a: { status: string; cobrancaAssinaturaId?: string | null } | null | undefined): boolean {
  if (!a) return false;
  return a.status === 'ATIVA' || a.status === 'ATRASADA' || Boolean(a.cobrancaAssinaturaId);
}

/** O cliente confirmou o valor a mais? (cabeçalho mandado pela tela depois da pergunta.) */
export function valorExtraConfirmado(req: { headers?: Record<string, unknown> }): boolean {
  return String(req.headers?.['x-confirmar-valor-extra'] ?? '') === '1';
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/**
 * Antes de abrir uma loja que vende (criar, reativar ou deixar de ser depósito).
 * Recusa acima do máximo do plano; pede confirmação quando a mensalidade sobe.
 * Devolve o que fazer DEPOIS de gravar (atualizar a mensalidade).
 */
export async function prepararNovaLoja(empresaId: string, confirmado: boolean): Promise<() => Promise<void>> {
  const a = await prisma.assinatura.findUnique({ where: { empresaId }, select: { plano: true, isenta: true, ramosExtras: true, adicionais: true, usuariosExtras: true, descontoPercentual: true, ciclo: true } });
  if (!a || !ehPlano(a.plano)) return async () => undefined; // sem plano (teste sem plano, empresa antiga): sem limite nem cobrança
  const [lojas, tabela] = await Promise.all([contarLojasCobradas(empresaId), tabelaDePrecos()]);
  const pp = tabela.planos[a.plano];
  const nome = CATALOGO_PLANOS[a.plano].nome;
  if (pp.maxLojas != null && lojas >= pp.maxLojas) {
    throw new ErroDeNegocio(`O plano ${nome} permite até ${pp.maxLojas === 1 ? '1 loja' : `${pp.maxLojas} lojas`}. Para abrir mais, mude para o plano Rede na tela Assinatura. Depósito (sem caixa) não conta.`, 403, { codigo: 'LIMITE_DO_PLANO' });
  }
  if (a.isenta) return async () => { await atualizarMensalidade(empresaId); };
  const ac = acrescimoNovaLoja({ ...a, lojas }, tabela);
  if (ac && ac.valor > 0 && !confirmado) {
    throw new ErroDeNegocio(
      `Esta loja passa das ${pp.lojasIncluidas} incluídas no plano ${nome}. A mensalidade sobe ${brl(ac.valor)} e vai de ${brl(ac.totalAtual)} para ${brl(ac.novoTotal)} a partir do próximo vencimento. Confirma?`,
      409, { codigo: 'CONFIRMAR_VALOR_EXTRA', valorExtra: ac.valor, totalAtual: ac.totalAtual, novoTotal: ac.novoTotal },
    );
  }
  return async () => { await atualizarMensalidade(empresaId); };
}

/** Antes de cadastrar um usuário além do limite do plano: confirma R$ x por usuário a mais. */
export async function prepararNovoUsuario(empresaId: string, confirmado: boolean): Promise<() => Promise<void>> {
  const a = await prisma.assinatura.findUnique({ where: { empresaId }, select: { plano: true, isenta: true, usuariosExtras: true, ramosExtras: true, adicionais: true, descontoPercentual: true, ciclo: true } });
  if (!a || !ehPlano(a.plano) || a.isenta) return async () => undefined;
  const tabela = await tabelaDePrecos();
  const base = tabela.planos[a.plano].usuarios;
  if (base == null) return async () => undefined;
  const limite = base + a.usuariosExtras;
  // O usuário "Suporte NEXUS" (acesso do suporte com permissão do cliente) não conta no limite.
  const atual = await prisma.usuario.count({ where: { empresaId, status: 'ATIVO', OR: [{ cargo: null }, { cargo: { not: 'SUPORTE_NEXUS' } }] } });
  if (atual < limite) return async () => undefined;
  const nome = CATALOGO_PLANOS[a.plano].nome;
  if (!confirmado) {
    const lojas = await contarLojasCobradas(empresaId);
    const antes = calcularMensalidade({ ...a, lojas }, tabela)!;
    const depois = calcularMensalidade({ ...a, lojas, usuariosExtras: a.usuariosExtras + 1 }, tabela)!;
    throw new ErroDeNegocio(
      `O plano ${nome} inclui ${base} usuários${a.usuariosExtras ? ` (+${a.usuariosExtras} extra)` : ''}. Cada usuário a mais custa ${brl(tabela.usuarioExtra)} por mês: a mensalidade vai de ${brl(antes.total)} para ${brl(depois.total)}. Confirma?`,
      409, { codigo: 'CONFIRMAR_VALOR_EXTRA', valorExtra: tabela.usuarioExtra, totalAtual: antes.total, novoTotal: depois.total },
    );
  }
  return async () => {
    await prisma.assinatura.update({ where: { empresaId }, data: { usuariosExtras: { increment: 1 } } });
    await atualizarMensalidade(empresaId);
  };
}

/**
 * Recalcula a mensalidade e grava em valorMensal; se já há cobrança no Asaas, atualiza o valor
 * lá também (vale para as cobranças ainda não pagas). Falha no Asaas não desfaz a loja: fica
 * registrada para o dono reenviar pelo Admin.
 */
export async function atualizarMensalidade(empresaId: string): Promise<{ total: number | null; asaas: 'ok' | 'sem-cobranca' | 'falhou' }> {
  return comoSistema('assinatura:mensalidade', async () => {
    const m = await mensalidadeDaEmpresa(empresaId);
    if (!m) return { total: null, asaas: 'sem-cobranca' as const };
    const a = await prisma.assinatura.update({ where: { empresaId }, data: { valorMensal: m.total } });
    if (!a.cobrancaAssinaturaId || a.status === 'CANCELADA') return { total: m.total, asaas: 'sem-cobranca' as const };
    const { atualizarValorAsaas } = await import('./cobranca-plataforma.service.js');
    try {
      await atualizarValorAsaas(a.cobrancaAssinaturaId, m);
      return { total: m.total, asaas: 'ok' as const };
    } catch {
      return { total: m.total, asaas: 'falhou' as const };
    }
  });
}
