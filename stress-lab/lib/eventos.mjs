// Registro de eventos: cada evento é uma operação REAL executada contra a API de homologação.
// Nada aqui inventa número: os contadores do painel vêm do banco (lib/banco.mjs) e
// a linha do tempo vem desta lista, gravada também em saida/eventos.jsonl como evidência.
import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';

export const barramento = new EventEmitter();
barramento.setMaxListeners(100);
const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'saida');
fs.mkdirSync(DIR, { recursive: true });
let arquivo = fs.createWriteStream(path.join(DIR, 'eventos.jsonl'), { flags: 'a' });
let seq = 0;
const recentes = [];
export const estatisticas = { total: 0, aprovados: 0, reprovados: 0, erros: 0, latencias: [] };

// campos que nunca saem (nem no arquivo, nem na tela)
const PROIBIDOS = /senha|token|authorization|cookie|cpf|secret|chave|segredo|desafio|codigo|otpauth|qrcode/i;
function limpar(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(limpar);
  const o = {};
  for (const [k, v] of Object.entries(obj)) o[k] = PROIBIDOS.test(k) ? '[oculto]' : limpar(v);
  return o;
}

/**
 * status: APROVADO | REPROVADO | ERRO (falha inesperada: 5xx, rede) | INFO
 * esperado/encontrado: texto curto
 */
export function registrar(ev) {
  const e = limpar({ seq: ++seq, horaReal: new Date().toISOString(), ...ev });
  recentes.push(e); if (recentes.length > 3000) recentes.shift();
  estatisticas.total++;
  if (e.status === 'APROVADO') estatisticas.aprovados++;
  else if (e.status === 'REPROVADO') estatisticas.reprovados++;
  else if (e.status === 'ERRO') estatisticas.erros++;
  if (typeof e.ms === 'number') { estatisticas.latencias.push(e.ms); if (estatisticas.latencias.length > 5000) estatisticas.latencias.shift(); }
  arquivo.write(JSON.stringify(e) + '\n');
  barramento.emit('evento', e);
  return e;
}
export const eventosRecentes = () => recentes;
export function zerarEventos() {
  recentes.length = 0; seq = 0;
  Object.assign(estatisticas, { total: 0, aprovados: 0, reprovados: 0, erros: 0, latencias: [] });
  arquivo.end();
  const nome = path.join(DIR, 'eventos.jsonl');
  if (fs.existsSync(nome)) fs.renameSync(nome, path.join(DIR, `eventos-${Date.now()}.jsonl`));
  arquivo = fs.createWriteStream(nome, { flags: 'a' });
}
export function percentil(p) {
  const a = [...estatisticas.latencias].sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
}
