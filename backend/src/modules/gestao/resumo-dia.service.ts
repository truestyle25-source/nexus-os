/**
 * Resumo curto do dia pelo WhatsApp (plano da IA, Fase 4): vendas, até 5 produtos acabando e as
 * contas a pagar que vencem hoje e amanhã. Só leitura; sem IA (a conta é do sistema).
 *
 * A Meta só entrega texto livre até 24 h depois da última mensagem do dono (erro 131047). Por isso
 * o normal é o modelo aprovado com as 4 variáveis de MODELO_RESUMO; sem modelo cadastrado, o texto
 * livre só é tentado com a janela aberta. Vale só com o parâmetro `ia.resumoCurtoWhatsapp` ligado.
 */
import { prisma } from '../../lib/prisma.js';
import { valorDevolvido } from '../../lib/devolucoes.js';
import { dataNoFuso, instanteNaHoraLocal } from '../../lib/fuso.js';
import { avisosDeReposicao } from '../compras/reposicao.service.js';

export const CHAVE_RESUMO_CURTO = 'ia.resumoCurtoWhatsapp';
const DIA_MS = 86_400_000;
/** A partir desta hora o resumo fala das vendas do próprio dia; antes, das vendas de ontem. */
const HORA_DO_FECHAMENTO = '17:00';
const MAX_PRODUTOS = 5;

/** Texto do modelo a cadastrar na Meta (categoria Utilidade). Não começa nem termina com variável. */
export const MODELO_RESUMO = 'Resumo do dia da loja {{1}}.\nVendas {{2}}.\nEstoque acabando: {{3}}.\nContas a pagar: {{4}}.\nMensagem automática do NEXUS OS.';

const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
/** Variável de modelo: a Meta recusa vazio, quebra de linha, tabulação e espaços seguidos. */
const umaLinha = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t || '-';
};
const diaMes = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
/** Dia seguinte/anterior no calendário (não soma 24 h: há dias de 23 e 25 h com horário de verão). */
const somarDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);

/** Dia do vencimento como a tela mostra: meia-noite UTC é "só data"; o resto é o dia no fuso da loja. */
function diaDoVencimento(v: Date, fuso: string): string {
  const iso = v.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : dataNoFuso(v, fuso);
}

/** `dias` já vem arredondado para baixo: 0 com saldo é "acaba hoje", não "acabou". */
export function quandoAcaba(dias: number, saldo: number): string {
  if (saldo <= 0) return 'acabou';
  if (dias < 1) return 'acaba hoje';
  return dias === 1 ? '1 dia' : `${dias} dias`;
}

export async function resumoCurto(empresaId: string, p: { hora: string; filialId?: string | null; fuso: string }, agora = new Date()): Promise<{ texto: string; parametros: string[] }> {
  const { fuso } = p;
  const filtro = { empresaId, ...(p.filialId ? { filialId: p.filialId } : {}) };
  const hoje = dataNoFuso(agora, fuso);
  const amanha = somarDias(hoje, 1);
  const deHoje = p.hora >= HORA_DO_FECHAMENTO;
  const dia = deHoje ? hoje : somarDias(hoje, -1);
  const inicio = instanteNaHoraLocal(dia, '00:00', fuso);
  const fim = deHoje ? agora : instanteNaHoraLocal(hoje, '00:00', fuso);
  const [empresa, filial, vendas, devolvido, contas, acabando] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, select: { nome: true } }),
    p.filialId ? prisma.filial.findFirst({ where: { id: p.filialId, empresaId }, select: { nome: true } }) : null,
    prisma.venda.aggregate({ where: { ...filtro, status: 'FINALIZADA', createdAt: { gte: inicio, lt: fim } }, _sum: { total: true }, _count: { _all: true } }),
    valorDevolvido(empresaId, { gte: inicio, lt: fim }, p.filialId ? { filialId: p.filialId } : {}),
    // Folga de um dia de cada lado; o dia certo sai de diaDoVencimento.
    prisma.financeiro.findMany({ where: { ...filtro, tipo: 'DESPESA', status: { in: ['PENDENTE', 'VENCIDO'] }, vencimento: { gte: new Date(agora.getTime() - 2 * DIA_MS), lte: new Date(agora.getTime() + 3 * DIA_MS) } }, select: { valor: true, vencimento: true } }),
    avisosDeReposicao(empresaId, { filialId: p.filialId, agora }),
  ]);

  const n = vendas._count._all;
  const quando = deHoje ? `de hoje (${diaMes(dia)}) até ${new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(agora)}` : `de ontem (${diaMes(dia)})`;
  const textoVendas = n ? `${brl(Math.max(0, Number(vendas._sum.total ?? 0) - devolvido))} em ${n} ${n === 1 ? 'venda' : 'vendas'}` : 'nenhuma venda';

  const nomes = acabando.slice(0, MAX_PRODUTOS).map((a) => `${umaLinha(a.nome, 40)} (${quandoAcaba(a.dias, a.saldo)})`);
  const resto = acabando.length - nomes.length;
  const textoEstoque = nomes.length ? `${nomes.join(', ')}${resto > 0 ? ` e mais ${resto}` : ''}` : 'nenhum produto';

  const doDia = (d: string) => {
    const l = contas.filter((c) => diaDoVencimento(c.vencimento!, fuso) === d);
    return { n: l.length, total: l.reduce((s, c) => s + Math.round(Number(c.valor) * 100), 0) / 100 };
  };
  const partes = ([['hoje', doDia(hoje)], ['amanhã', doDia(amanha)]] as const).filter(([, c]) => c.n)
    .map(([rotulo, c]) => `${rotulo} ${brl(c.total)} (${c.n} ${c.n === 1 ? 'conta' : 'contas'})`);
  const textoContas = partes.length ? partes.join(', ') : 'nenhuma vence hoje nem amanhã';

  const parametros = [
    umaLinha(`${empresa.nome}${filial ? ` · ${filial.nome}` : ''}`, 80),
    umaLinha(`${quando}: ${textoVendas}`, 120),
    umaLinha(textoEstoque, 400),
    umaLinha(textoContas, 160),
  ];
  return { parametros, texto: MODELO_RESUMO.replace(/\{\{(\d)\}\}/g, (_, i) => parametros[Number(i) - 1]) };
}

/** Manda pela Meta: modelo aprovado; sem modelo, texto livre só com a janela de 24 h aberta. */
export async function enviarResumoWhatsApp(empresaId: string, destino: string, r: { texto: string; parametros: string[] }, agora = new Date()) {
  const [{ credenciaisInternas }, { enviarWhatsApp, telefoneWhatsApp }, { variantesTelefone }] = await Promise.all([
    import('../integracoes/central/central.service.js'), import('../integracoes/central/whatsapp.service.js'), import('../fornecedores/chat-fornecedor.service.js'),
  ]);
  const cred = await credenciaisInternas(empresaId, 'whatsapp');
  const base = { origem: 'PAINEL_DONO', consentimento: true };
  const nome = cred?.config.modeloResumoDia?.trim() ?? '';
  if (nome) return enviarWhatsApp(empresaId, null, { ...base, para: destino, tipo: 'MODELO', modelo: { nome, idioma: cred!.config.idiomaModelo || 'pt_BR', parametros: r.parametros } });
  const tel = telefoneWhatsApp(destino);
  const recebida = cred && tel ? await prisma.whatsappMensagem.findFirst({
    where: { empresaId, direcao: 'RECEBIDA', telefone: { in: variantesTelefone(tel) }, createdAt: { gt: new Date(agora.getTime() - DIA_MS) } }, orderBy: { createdAt: 'desc' }, select: { telefone: true },
  }) : null;
  if (cred && !recebida) return { status: 'FALHOU', erro: 'Falta o modelo aprovado do resumo do dia. Cadastre o nome dele na Central de Integrações › WhatsApp (avançado).' };
  return enviarWhatsApp(empresaId, null, { ...base, para: recebida ? `+${recebida.telefone}` : destino, tipo: 'TEXTO', texto: r.texto });
}

/** E-mail para quem agendou, com o motivo e o próprio resumo. Sai pelo e-mail do NEXUS. */
export async function avisarFalhaPorEmail(empresaId: string, usuarioId: string, motivo: string, resumo: string | null) {
  const u = await prisma.usuario.findFirst({ where: { id: usuarioId, empresaId, status: 'ATIVO' }, select: { email: true } });
  if (!u) return null;
  const { enviarEmail } = await import('../../lib/email.js');
  return enviarEmail({
    para: u.email, assunto: 'O resumo do dia não chegou pelo WhatsApp',
    texto: `O resumo do dia não foi confirmado pelo WhatsApp.\n\nMotivo: ${motivo}\n\nConfira em Relatórios › Painel do dono › Receber o resumo.${resumo ? `\n\nO resumo era este:\n\n${resumo}` : ''}`,
  });
}
