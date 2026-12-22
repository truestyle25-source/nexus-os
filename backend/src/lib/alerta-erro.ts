/**
 * Alerta automático de erro em produção (plano de melhoria, Fase 0.3).
 *
 * Quando acontece um erro de verdade (HTTP 500, tarefa diária que falhou, erro
 * de tela do frontend, exceção solta no processo), o dono recebe um aviso com
 * o detalhe, sem o usuário precisar ligar.
 *
 * Para onde vai (variáveis de ambiente do servidor, todas opcionais):
 *  - ALERTA_ERRO_EMAIL: um ou mais e-mails separados por vírgula. Usa o mesmo
 *    envio de e-mail do sistema (Resend, RESEND_API_KEY).
 *  - ALERTA_ERRO_WEBHOOK_URL: endereço HTTPS público que recebe um POST com
 *    JSON { text, ... } — serve para Discord, Slack, Google Chat ou Telegram
 *    via ponte. A URL nunca aparece no log.
 * Sem nenhuma das duas, nada é enviado (o erro continua só no log).
 *
 * Para não virar spam: o mesmo erro (mesma origem, rota e mensagem) só gera um
 * aviso por hora, e no máximo 20 avisos por hora por origem (5 para erros de tela). Os repetidos são
 * contados e aparecem no próximo aviso daquele erro.
 *
 * Nunca lança exceção e nunca atrasa a resposta ao usuário (roda em segundo plano).
 * O texto passa por uma limpeza que tira tokens, senhas e chaves.
 */
import { createHash } from 'node:crypto';
import { enviarEmail } from './email.js';
import { exigirUrlHttpsPublica } from './destino-seguro.js';
import { logDe } from './logger.js';

const log = logDe('alerta-erro');

export type OrigemAlerta = 'api' | 'tarefa' | 'frontend' | 'processo' | 'monitor' | 'pdv' | 'teste';

export interface DadosAlerta {
  origem: OrigemAlerta;
  /** Rota, nome da tarefa ou página. */
  onde?: string;
  /** Id da requisição (o usuário vê como "referência"). */
  referencia?: string;
  erro: unknown;
  empresaId?: string;
  /** Chave fixa do anti-spam quando a mensagem muda a cada vez (ex.: contagens do monitor). */
  chaveAntiSpam?: string;
}

const JANELA_MS = 60 * 60 * 1000;
/** Limite por origem: a tela (rota pública) tem cota própria e menor, para não gastar a cota dos erros do servidor. */
const LIMITE_POR_HORA: Record<OrigemAlerta, number> = { api: 20, tarefa: 20, processo: 20, monitor: 10, pdv: 10, frontend: 5, teste: 5 };

interface Registro { ultimoEnvio: number; suprimidos: number }
const vistos = new Map<string, Registro>();
let enviosNaJanela = new Map<OrigemAlerta, number[]>();

/** Tira do texto o que pode ser segredo: Bearer, JWT, chaves longas, senha=..., URLs com usuário:senha. */
export function limparTexto(texto: string): string {
  return texto
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [oculto]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[jwt oculto]')
    .replace(/(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[oculto]@')
    .replace(/((?:senha|password|secret|token|api[_-]?key|chave|authorization)["']?\s*[:=]\s*["']?)[^\s"',}&]+/gi, '$1[oculto]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[valor longo oculto]');
}

function descrever(erro: unknown): { nome: string; mensagem: string; pilha: string } {
  if (erro instanceof Error) {
    return { nome: erro.name || 'Error', mensagem: String(erro.message ?? ''), pilha: String(erro.stack ?? '') };
  }
  if (erro && typeof erro === 'object') {
    const o = erro as Record<string, unknown>;
    return { nome: String(o.nome ?? o.name ?? 'Erro'), mensagem: String(o.mensagem ?? o.message ?? JSON.stringify(o)), pilha: String(o.pilha ?? o.stack ?? '') };
  }
  return { nome: 'Erro', mensagem: String(erro), pilha: '' };
}

function destinosConfigurados() {
  const emails = (process.env.ALERTA_ERRO_EMAIL ?? '').split(',').map((e) => e.trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  const webhook = (process.env.ALERTA_ERRO_WEBHOOK_URL ?? '').trim();
  return { emails, webhook };
}

export function alertaErroConfigurado(): boolean {
  const { emails, webhook } = destinosConfigurados();
  return emails.length > 0 || webhook.length > 0;
}

/** Decide se este erro gera aviso agora (anti-spam). Exportado para os testes. */
export function deveAlertar(chave: string, origem: OrigemAlerta = 'api', agora = Date.now()): { alertar: boolean; suprimidos: number } {
  const envios = (enviosNaJanela.get(origem) ?? []).filter((t) => agora - t < JANELA_MS);
  enviosNaJanela.set(origem, envios);
  const reg = vistos.get(chave);
  if (reg && agora - reg.ultimoEnvio < JANELA_MS) {
    reg.suprimidos += 1;
    return { alertar: false, suprimidos: reg.suprimidos };
  }
  if (envios.length >= LIMITE_POR_HORA[origem]) {
    if (reg) reg.suprimidos += 1;
    return { alertar: false, suprimidos: reg?.suprimidos ?? 0 };
  }
  const suprimidos = reg?.suprimidos ?? 0;
  vistos.set(chave, { ultimoEnvio: agora, suprimidos: 0 });
  envios.push(agora);
  if (vistos.size > 500) {
    for (const [k, v] of vistos) if (agora - v.ultimoEnvio >= JANELA_MS) vistos.delete(k);
  }
  return { alertar: true, suprimidos };
}

/** Só para testes. */
export function _zerarAlertas() { vistos.clear(); enviosNaJanela = new Map(); }

const NOME_ORIGEM: Record<OrigemAlerta, string> = {
  api: 'Erro no servidor', tarefa: 'Tarefa automática falhou', frontend: 'Erro em uma tela', processo: 'Erro grave no processo', monitor: 'Monitor do servidor', pdv: 'Venda presa no caixa', teste: 'Teste do alerta',
};

/** Monta o texto do aviso (exportado para os testes). */
export function montarAlerta(dados: DadosAlerta, suprimidos = 0, agora = new Date()) {
  const { nome, mensagem, pilha } = descrever(dados.erro);
  const ambiente = process.env.RENDER_SERVICE_NAME || process.env.NODE_ENV || 'servidor';
  const quando = agora.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const titulo = `[NEXUS] ${NOME_ORIGEM[dados.origem]}${dados.onde ? `: ${dados.onde}` : ''}`;
  const linhas = [
    titulo,
    `Quando: ${quando} (horário de Brasília)`,
    `Onde: ${dados.onde ?? '-'}`,
    `Erro: ${nome}: ${mensagem.slice(0, 500)}`,
    dados.referencia ? `Referência (o usuário vê este código): ${dados.referencia}` : '',
    dados.empresaId ? `Empresa: ${dados.empresaId}` : '',
    `Servidor: ${ambiente}`,
    suprimidos > 0 ? `Este mesmo erro aconteceu mais ${suprimidos} vez(es) na última hora sem aviso.` : '',
    pilha ? `\nDetalhe técnico:\n${pilha.split('\n').slice(0, 12).join('\n')}` : '',
  ].filter(Boolean);
  const texto = limparTexto(linhas.join('\n')).slice(0, 3500);
  return { titulo: limparTexto(titulo).slice(0, 180), texto };
}

function escaparHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function enviar(titulo: string, texto: string) {
  const { emails, webhook } = destinosConfigurados();
  const tarefas: Promise<unknown>[] = [];
  for (const para of emails) {
    tarefas.push(enviarEmail({ para, assunto: titulo, texto, html: `<pre style="font-family:monospace;white-space:pre-wrap">${escaparHtml(texto)}</pre>` }));
  }
  if (webhook) {
    tarefas.push((async () => {
      const url = await exigirUrlHttpsPublica(webhook);
      const resposta = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // text = Slack/Google Chat; content = Discord.
        body: JSON.stringify({ text: texto, content: texto.slice(0, 1900), titulo }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (!resposta.ok) throw new Error(`webhook respondeu HTTP ${resposta.status}`);
    })());
  }
  const resultados = await Promise.allSettled(tarefas);
  const falhas = resultados.filter((r) => r.status === 'rejected').length;
  if (falhas) log.warn({ evento: 'alerta_erro_falhou', falhas }, 'um destino do alerta de erro não recebeu o aviso');
}

/**
 * Registra o erro para aviso. Retorna na hora; o envio roda em segundo plano.
 * Retorna true se um aviso foi disparado (útil nos testes).
 */
export function alertarErro(dados: DadosAlerta): boolean {
  try {
    if (!alertaErroConfigurado()) return false;
    if (process.env.NODE_ENV === 'test' && dados.origem !== 'teste' && process.env.ALERTA_ERRO_EM_TESTE !== '1') return false;
    const { nome, mensagem } = descrever(dados.erro);
    const chave = createHash('sha1').update(dados.chaveAntiSpam ? `${dados.origem}|${dados.chaveAntiSpam}` : `${dados.origem}|${dados.onde ?? ''}|${nome}|${mensagem.slice(0, 200)}`).digest('hex');
    const { alertar, suprimidos } = deveAlertar(chave, dados.origem);
    if (!alertar) return false;
    const { titulo, texto } = montarAlerta(dados, suprimidos);
    void enviar(titulo, texto).catch((err) => log.warn({ err: { message: String(err?.message ?? err) }, evento: 'alerta_erro_falhou' }, 'falha ao enviar alerta de erro'));
    return true;
  } catch (err) {
    log.warn({ err: { message: String((err as Error)?.message ?? err) }, evento: 'alerta_erro_falhou' }, 'falha ao preparar alerta de erro');
    return false;
  }
}
