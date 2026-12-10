/**
 * 10/12/2026 — Exclusão/anonimização automática depois do cancelamento
 * (Política de Privacidade, item 9; Termos, item 13; DPA, item 13).
 *
 * Linha do tempo, contada de Assinatura.canceladaEm (só empresas CANCELADAS e não isentas):
 *   dia 30 → AVISO_FIM_EXPORTACAO: e-mail aos gestores: "o prazo para exportar terminou;
 *            os dados pessoais serão anonimizados em DD/MM; reative para manter".
 *   dia 83 → AVISO_FINAL: último aviso, 7 dias antes.
 *   dia 90 → ANONIMIZADA: apaga os dados pessoais dos ambientes ativos (ver anonimizarEmpresa).
 *
 * Segurança:
 *  - Só roda com EXCLUSAO_AUTOMATICA=1 no servidor (desligado por padrão).
 *  - Empresa reativada (status diferente de CANCELADA) nunca é tocada.
 *  - Cada etapa grava uma linha em ExclusaoDados (única por empresa, etapa e cancelamento):
 *    rodar duas vezes, ou em duas instâncias, não repete nada. A linha guarda o que foi feito.
 *  - Cada etapa exige a anterior: sem os dois avisos, não anonimiza.
 *  - O que a lei manda guardar fica (vendas, notas fiscais, financeiro, ponto e folha dos
 *    funcionários): só os identificadores pessoais de clientes e usuários são apagados.
 */
import { randomBytes } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { hashSenha } from '../../lib/auth.js';
import { enviarEmail } from '../../lib/email.js';
import { logDe } from '../../lib/logger.js';

const log = logDe('exclusao-dados');
const DIA = 86_400_000;

export const DIAS_EXPORTACAO = 30;
export const DIAS_AVISO_FINAL = 83;
export const DIAS_ANONIMIZACAO = 90;

export type Etapa = 'AVISO_FIM_EXPORTACAO' | 'AVISO_FINAL' | 'ANONIMIZADA';
const ORDEM: Etapa[] = ['AVISO_FIM_EXPORTACAO', 'AVISO_FINAL', 'ANONIMIZADA'];
const DIA_DA_ETAPA: Record<Etapa, number> = { AVISO_FIM_EXPORTACAO: DIAS_EXPORTACAO, AVISO_FINAL: DIAS_AVISO_FINAL, ANONIMIZADA: DIAS_ANONIMIZACAO };

export function exclusaoLigada(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EXCLUSAO_AUTOMATICA === '1';
}

export function dataDaAnonimizacao(canceladaEm: Date): Date {
  return new Date(canceladaEm.getTime() + DIAS_ANONIMIZACAO * DIA);
}

/**
 * Próxima etapa devida (ou null). Pura: recebe as etapas já feitas para ESTE cancelamento.
 * Faz uma etapa por vez, na ordem, e só quando o dia dela chegou.
 */
export function proximaEtapa(canceladaEm: Date, feitas: readonly string[], agora: Date = new Date()): Etapa | null {
  const dias = (agora.getTime() - canceladaEm.getTime()) / DIA;
  for (const etapa of ORDEM) {
    if (feitas.includes(etapa)) continue;
    return dias >= DIA_DA_ETAPA[etapa] ? etapa : null;
  }
  return null;
}

const fmt = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

function textoAviso(etapa: 'AVISO_FIM_EXPORTACAO' | 'AVISO_FINAL', nomeEmpresa: string, quando: Date) {
  const assunto = etapa === 'AVISO_FINAL'
    ? `Último aviso: os dados de ${nomeEmpresa} serão anonimizados em ${fmt(quando)}`
    : `O prazo para exportar os dados de ${nomeEmpresa} terminou`;
  const texto = [
    'Olá,',
    '',
    `A assinatura do NEXUS OS da empresa ${nomeEmpresa} foi cancelada.`,
    etapa === 'AVISO_FINAL'
      ? `Em ${fmt(quando)} os dados pessoais de clientes e usuários serão anonimizados, como diz a nossa Política de Privacidade.`
      : `O prazo de 30 dias para exportar os dados terminou. Em ${fmt(quando)} os dados pessoais de clientes e usuários serão anonimizados, como diz a nossa Política de Privacidade.`,
    'Vendas, notas fiscais e registros que a lei manda guardar continuam guardados.',
    '',
    'Para manter tudo, basta reativar a assinatura antes dessa data, entrando no NEXUS (https://app.nexusos.app.br) e abrindo a tela Assinatura.',
    'Dúvidas: nexusos.app.br@gmail.com',
    '',
    'Equipe NEXUS OS',
  ].join('\n');
  return { assunto, texto };
}

/** Apaga os identificadores pessoais de clientes e usuários da empresa. Devolve o que fez. */
export async function anonimizarEmpresa(empresaId: string, agora: Date = new Date()) {
  const marca = agora.toISOString().slice(0, 10);
  const clientes = await prisma.cliente.updateMany({
    where: { empresaId, NOT: { nome: { startsWith: '[Titular anonimizado' } } },
    data: {
      nome: `[Titular anonimizado ${marca}]`, documento: null, telefone: null, email: null, endereco: null,
      inscricaoEstadual: null, cep: null, logradouro: null, numeroEndereco: null, complemento: null, bairro: null,
      status: 'ARQUIVADO',
    },
  });
  // Usuários: login desligado e identificação apagada. O id fica (auditoria e vendas apontam para ele).
  const usuarios = await prisma.usuario.findMany({ where: { empresaId, NOT: { email: { endsWith: '@anonimizado.invalid' } } }, select: { id: true } });
  for (const u of usuarios) {
    await prisma.usuario.update({
      where: { id: u.id },
      data: {
        nome: `[Usuário anonimizado ${marca}]`,
        email: `${u.id}@anonimizado.invalid`,
        senhaHash: await hashSenha(randomBytes(24).toString('hex')),
        status: 'INATIVO',
        sessoesValidasDesde: agora,
        doisFatoresSegredo: null,
        doisFatoresAtivoEm: null,
        doisFatoresRecuperacao: [],
      },
    });
  }
  await prisma.tokenRecuperacaoSenha.deleteMany({ where: { usuario: { empresaId } } }).catch(() => undefined);
  return { clientes: clientes.count, usuarios: usuarios.length };
}

async function emailsDosGestores(empresaId: string): Promise<string[]> {
  const gestores = await prisma.usuario.findMany({
    where: { empresaId, status: 'ATIVO', cargo: { in: ['GESTOR', 'ADMIN', 'ADMINISTRADOR', 'DONO', 'PROPRIETARIO'] } },
    select: { email: true },
  });
  return gestores.map((g) => g.email).filter((e) => !e.endsWith('@anonimizado.invalid'));
}

/**
 * Roda uma volta: para cada empresa cancelada, faz no máximo UMA etapa devida.
 * `executar=false` só calcula (para ver o que aconteceria, sem mexer em nada).
 */
export async function processarExclusoes(agora: Date = new Date(), opcoes: { executar?: boolean } = {}) {
  const executar = opcoes.executar ?? exclusaoLigada();
  const canceladas = await prisma.assinatura.findMany({
    where: { status: 'CANCELADA', isenta: false, canceladaEm: { not: null, lte: new Date(agora.getTime() - DIAS_EXPORTACAO * DIA) } },
    select: { empresaId: true, canceladaEm: true, empresa: { select: { nome: true } } },
  });
  const plano: Array<{ empresaId: string; etapa: Etapa }> = [];
  for (const a of canceladas) {
    const canceladaEm = a.canceladaEm as Date;
    const feitas = (await prisma.exclusaoDados.findMany({ where: { empresaId: a.empresaId, canceladaEm }, select: { etapa: true } })).map((f) => f.etapa);
    const etapa = proximaEtapa(canceladaEm, feitas, agora);
    if (!etapa) continue;
    plano.push({ empresaId: a.empresaId, etapa });
    if (!executar) continue;

    // Reserva a etapa ANTES de agir: a linha única impede que duas instâncias façam o mesmo.
    let reservada: { id: string };
    try {
      reservada = await prisma.exclusaoDados.create({ data: { empresaId: a.empresaId, etapa, canceladaEm, detalhes: { situacao: 'EM_ANDAMENTO' } }, select: { id: true } });
    } catch {
      continue;
    }
    try {
      // Confere de novo: se a empresa reativou entre a busca e agora, não faz nada.
      const atual = await prisma.assinatura.findUnique({ where: { empresaId: a.empresaId }, select: { status: true, canceladaEm: true } });
      if (atual?.status !== 'CANCELADA' || atual.canceladaEm?.getTime() !== canceladaEm.getTime()) {
        await prisma.exclusaoDados.delete({ where: { id: reservada.id } });
        continue;
      }
      if (etapa === 'ANONIMIZADA') {
        const feito = await anonimizarEmpresa(a.empresaId, agora);
        await prisma.exclusaoDados.update({ where: { id: reservada.id }, data: { detalhes: { situacao: 'FEITO', ...feito, mantidos: 'vendas, notas fiscais, financeiro, ponto e folha (obrigação legal)' } } });
        log.info({ empresaId: a.empresaId, ...feito, evento: 'empresa_anonimizada' }, 'dados pessoais anonimizados após o cancelamento');
      } else {
        const para = await emailsDosGestores(a.empresaId);
        const { assunto, texto } = textoAviso(etapa, a.empresa.nome, dataDaAnonimizacao(canceladaEm));
        const envio = para.length ? await enviarEmail({ para, assunto, texto }) : { enviado: false, erro: 'sem gestor com e-mail' };
        await prisma.exclusaoDados.update({ where: { id: reservada.id }, data: { detalhes: { situacao: 'FEITO', destinatarios: para.length, enviado: envio.enviado, erro: envio.erro ?? null } } });
        log.info({ empresaId: a.empresaId, etapa, enviado: envio.enviado, evento: 'aviso_exclusao' }, 'aviso de exclusão de dados');
      }
    } catch (e) {
      // Falhou no meio: solta a etapa para tentar de novo na próxima volta.
      await prisma.exclusaoDados.delete({ where: { id: reservada.id } }).catch(() => undefined);
      log.error({ empresaId: a.empresaId, etapa, err: e instanceof Error ? e.message : 'erro' }, 'falha na exclusão de dados');
    }
  }
  return { ligada: executar, plano };
}
