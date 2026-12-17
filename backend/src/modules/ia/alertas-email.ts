/**
 * Fase 4 · plano 6 — resumo dos alertas por e-mail.
 *
 * Quem marcou "Receber alertas por e-mail" em Minha conta recebe, a cada ciclo das automações
 * (padrão 15 min), UM e-mail com os alertas novos daquele período, nunca um por alerta.
 * Sai pelo e-mail da empresa (Central de Integrações) se estiver conectado; senão pelo serviço de
 * e-mail da plataforma (Resend), se configurado. O resultado fica gravado em cada notificação:
 * enviado (emailEnviadoEm) ou falhou (emailErro). Nunca marca como enviado o que não saiu.
 */
import { prisma } from '../../lib/prisma.js';
import { comoSistema, comTenant } from '../../lib/tenant-context.js';
import { enviarEmail as enviarPelaPlataforma } from '../../lib/email.js';
import { logDe } from '../../lib/logger.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { enviarEmail as enviarPelaEmpresa } from '../integracoes/central/email.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const log = logDe('alertas-email');
/** Alertas mais antigos que isto não entram no resumo (já perderam o sentido). */
const JANELA_MS = 24 * 60 * 60 * 1000;
const MAX_TENTATIVAS = 3;
const MAX_ITENS = 30;

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const ROTULO: Record<string, string> = { CRITICA: 'Crítico', ALTA: 'Alta', MEDIA: 'Média', BAIXA: 'Baixa' };

export function montarResumo(nome: string, empresa: string, alertas: Array<{ titulo: string; mensagem: string; prioridade: string; createdAt: Date }>) {
  const lista = alertas.slice(0, MAX_ITENS);
  const resto = alertas.length - lista.length;
  const assunto = `NEXUS OS · ${alertas.length} ${alertas.length === 1 ? 'alerta novo' : 'alertas novos'} — ${empresa}`;
  const linhaTexto = (a: (typeof lista)[number]) => `• [${ROTULO[a.prioridade] ?? a.prioridade}] ${a.titulo}: ${a.mensagem}`;
  const texto = [`Olá, ${nome}.`, '', `Alertas novos em ${empresa}:`, ...lista.map(linhaTexto), ...(resto > 0 ? [`… e mais ${resto}.`] : []), '', 'Para parar de receber, desligue "Receber alertas por e-mail" em Configurações › Minha conta.'].join('\n');
  const html = `<p>Olá, ${esc(nome)}.</p><p>Alertas novos em <strong>${esc(empresa)}</strong>:</p><ul>${lista
    .map((a) => `<li><strong>[${esc(ROTULO[a.prioridade] ?? a.prioridade)}] ${esc(a.titulo)}</strong><br>${esc(a.mensagem)}</li>`)
    .join('')}</ul>${resto > 0 ? `<p>… e mais ${resto}.</p>` : ''}<p style="color:#888;font-size:12px">Para parar de receber, desligue "Receber alertas por e-mail" em Configurações › Minha conta.</p>`;
  return { assunto, texto, html };
}

async function enviar(empresaId: string, usuarioId: string, para: string, m: { assunto: string; html: string; texto: string }): Promise<{ ok: boolean; erro?: string; naoConfigurado?: boolean }> {
  const central = await credenciaisInternas(empresaId, 'email-conta').catch(falhaIgnorada('ia/alertas-email', null));
  if (central?.status === 'CONECTADO') {
    try {
      const r = await enviarPelaEmpresa(empresaId, usuarioId, { para: [para], assunto: m.assunto, html: m.html, texto: m.texto, origem: 'ALERTAS' });
      return r.status === 'ENVIADO' ? { ok: true } : { ok: false, erro: r.erro ?? 'Falha no envio.' };
    } catch (e) {
      return { ok: false, erro: e instanceof Error ? e.message : 'Falha no envio.' };
    }
  }
  if (!process.env.RESEND_API_KEY) return { ok: false, naoConfigurado: true, erro: 'Nenhum e-mail configurado (Central de Integrações ou plataforma).' };
  const r = await enviarPelaPlataforma({ para, ...m });
  return r.enviado ? { ok: true } : { ok: false, erro: r.erro ?? 'Falha no envio.' };
}

/** Manda o resumo para cada pessoa que pediu. Uma falha não para as outras. */
export async function enviarResumosDeAlertas(agora = new Date()): Promise<{ enviados: number; falhas: number }> {
  const pessoas = await comoSistema('alertas-email:destinatarios', () =>
    prisma.usuario.findMany({ where: { alertasPorEmail: true, status: 'ATIVO' }, select: { id: true, nome: true, email: true, empresaId: true, empresa: { select: { nome: true } } } }),
  );
  let enviados = 0;
  let falhas = 0;
  for (const u of pessoas) {
    try {
      await comTenant(u.empresaId, async () => {
        const pendentes = await prisma.notificacao.findMany({
          where: { empresaId: u.empresaId, usuarioId: u.id, lida: false, emailEnviadoEm: null, emailTentativas: { lt: MAX_TENTATIVAS }, createdAt: { gte: new Date(agora.getTime() - JANELA_MS) } },
          orderBy: [{ createdAt: 'desc' }],
          take: 200,
        });
        if (!pendentes.length) return;
        const ids = pendentes.map((n) => n.id);
        const r = await enviar(u.empresaId, u.id, u.email, montarResumo(u.nome, u.empresa.nome, pendentes));
        if (r.ok) {
          await prisma.notificacao.updateMany({ where: { id: { in: ids } }, data: { emailEnviadoEm: agora, emailErro: null } });
          enviados += 1;
        } else if (r.naoConfigurado) {
          // Sem canal de e-mail: não conta tentativa (ninguém tentou enviar); fica registrado o motivo.
          await prisma.notificacao.updateMany({ where: { id: { in: ids } }, data: { emailErro: r.erro } });
        } else {
          await prisma.notificacao.updateMany({ where: { id: { in: ids } }, data: { emailErro: r.erro?.slice(0, 300), emailTentativas: { increment: 1 } } });
          falhas += 1;
        }
      });
    } catch (err) {
      falhas += 1;
      log.warn({ usuarioId: u.id, err: err instanceof Error ? err.message : 'erro' }, 'resumo de alertas por e-mail falhou');
    }
  }
  return { enviados, falhas };
}
