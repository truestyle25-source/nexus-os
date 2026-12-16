// Cliente da API REAL do NEXUS (homologação local). Toda chamada vira um evento com
// status HTTP, tempo, id do registro criado e resultado esperado x encontrado.
import { registrar } from './eventos.mjs';
import { controle } from './controle.mjs';
import { codigoNovo } from './totp.mjs';

export const API = process.env.LAB_API_URL || 'http://localhost:4333';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API)) {
  // trava: o laboratório nunca conversa com produção
  throw new Error(`LAB_API_URL precisa ser localhost. Recebido: ${API}`);
}

export class Ator {
  constructor({ empresa, nome, email, papel, filial, usuarioId, funcionarioId }) {
    Object.assign(this, { empresa, nome, email, papel, filial, usuarioId, funcionarioId });
    this.token = null;
  }
}

function idDe(corpo) {
  if (!corpo || typeof corpo !== 'object') return undefined;
  return corpo.id ?? corpo.venda?.id ?? corpo.usuario?.id ?? corpo.funcionario?.id ?? corpo.caixa?.id ?? corpo.produto?.id ?? corpo.empresa?.id;
}

/**
 * chamar(ator|null, 'POST', '/rota', corpo, { modulo, operacao, esperado:[200,201], caixa, funcionario, dataSimulada, headers, silencioso })
 * esperado: lista de status aceitos como APROVADO (um 403 esperado, por exemplo, num teste de permissão).
 */
export async function chamar(ator, metodo, rota, corpo, ctx = {}) {
  await controle.ponto();
  const esperado = ctx.esperado ?? [200, 201];
  const headers = { ...(corpo === undefined ? {} : { 'content-type': 'application/json' }), 'x-confirmar-valor-extra': '1', ...(ctx.headers || {}) };
  if (ator?.token) headers.authorization = `Bearer ${ator.token}`;
  const t0 = performance.now();
  let status = 0; let dados = null; let erroRede = null;
  controle.emAndamento++;
  try {
    const r = await fetch(API + rota, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo), signal: AbortSignal.timeout(ctx.timeoutMs ?? 30000) });
    status = r.status;
    const txt = await r.text();
    try { dados = txt ? JSON.parse(txt) : null; } catch { dados = txt.slice(0, 300); }
  } catch (e) { erroRede = String(e?.message || e); }
  finally { controle.emAndamento--; }
  const ms = Math.round(performance.now() - t0);
  const ok = !erroRede && esperado.includes(status);
  const inesperado5xx = status >= 500 || erroRede;
  const mensagem = dados && typeof dados === 'object' ? (dados.error || dados.erro || dados.message) : undefined;
  const ev = {
    dataSimulada: ctx.dataSimulada,
    empresa: ator?.empresa?.chave ?? ctx.empresa,
    filial: ctx.filial ?? ator?.filial?.nome,
    usuario: ator?.nome ?? ctx.usuario,
    funcionario: ctx.funcionario,
    caixa: ctx.caixa,
    modulo: ctx.modulo ?? rota.split('/')[1],
    operacao: ctx.operacao ?? `${metodo} ${rota}`,
    metodo, rota: rota.replace(/[?].*$/, ''),
    registroId: ok ? idDe(dados) : undefined,
    esperado: ctx.esperadoTexto ?? `HTTP ${esperado.join('/')}`,
    encontrado: erroRede ? `falha de rede: ${erroRede}` : `HTTP ${status}${mensagem ? ` — ${String(mensagem).slice(0, 160)}` : ''}`,
    httpStatus: status || undefined,
    ms,
    status: ok ? 'APROVADO' : inesperado5xx ? 'ERRO' : 'REPROVADO',
    evidencia: !ok && dados && typeof dados === 'object' ? JSON.stringify(dados).slice(0, 400) : undefined,
  };
  if (!ctx.silencioso || !ok) registrar(ev);
  return { status, dados, ok, ms };
}

export async function entrar(ator, ctx = {}) {
  const r = await chamar(null, 'POST', '/auth/login', { email: ator.email, senha: ator._senha }, { modulo: 'auth', operacao: 'Login', empresa: ator.empresa.chave, usuario: ator.nome, filial: ator.filial?.nome, ...ctx });
  if (r.ok) {
    if (r.dados?.token) ator.token = r.dados.token;
    else if (r.dados?.precisaDoisFatores && ator._segredo2fa) {
      const c = await chamar(null, 'POST', '/auth/login/dois-fatores', { desafio: r.dados.desafio, codigo: await codigoNovo(ator) }, { modulo: 'auth', operacao: 'Login: código de 2 etapas', empresa: ator.empresa.chave, usuario: ator.nome, ...ctx });
      if (c.ok && c.dados?.token) ator.token = c.dados.token;
      return c;
    } else if (r.dados?.precisaDoisFatores) ator.precisa2fa = true;
  }
  return r;
}

// Gerente: liga o login em 2 etapas (exigência do NEXUS) e troca o token pelo novo.
export async function ligarDuasEtapas(ator, ctx = {}) {
  const i = await chamar(ator, 'POST', '/auth/dois-fatores/iniciar', { senhaAtual: ator._senha }, { modulo: 'auth', operacao: 'Ligar 2 etapas: gerar segredo', ...ctx });
  if (!i.ok) return i;
  ator._segredo2fa = String(i.dados.segredo).replace(/\s/g, '');
  const c = await chamar(ator, 'POST', '/auth/dois-fatores/confirmar', { codigo: await codigoNovo(ator) }, { modulo: 'auth', operacao: 'Ligar 2 etapas: confirmar código', ...ctx });
  if (c.ok && c.dados?.token) ator.token = c.dados.token;
  if (c.ok && !c.dados?.token) await entrar(ator, ctx);
  return c;
}
