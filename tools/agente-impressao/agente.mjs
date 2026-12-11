#!/usr/bin/env node
/**
 * NEXUS OS — agente de impressão da cozinha (Fase 5).
 *
 * Roda num computador DA LOJA (o servidor na nuvem não alcança a rede da loja). A cada poucos
 * segundos busca os pedidos pendentes dos setores com impressão "REDE", manda os bytes ESC/POS
 * para a impressora (IP:9100) e confirma no NEXUS. Se a impressora falhar, o pedido volta para a
 * fila (até 5 tentativas) e continua aparecendo na tela da cozinha.
 *
 * Uso (Node 20+):
 *   NEXUS_API=https://api.seudominio NEXUS_TOKEN=<token de um usuário só da cozinha> NEXUS_FILIAL=<id> node agente.mjs
 * O token NÃO vai em arquivo do repositório: use variável de ambiente do computador da loja.
 */
import net from 'node:net';

const API = (process.env.NEXUS_API ?? '').replace(/\/+$/, '');
const TOKEN = process.env.NEXUS_TOKEN ?? '';
const FILIAL = process.env.NEXUS_FILIAL ?? '';
const INTERVALO = Math.max(2, Number(process.env.NEXUS_INTERVALO_S ?? 4)) * 1000;
if (!/^https:\/\//.test(API) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(API)) { console.error('NEXUS_API precisa ser https://'); process.exit(1); }
if (!TOKEN || !FILIAL) { console.error('Defina NEXUS_TOKEN e NEXUS_FILIAL.'); process.exit(1); }

const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'x-nexus-app': '1' };

function enviarParaImpressora(endereco, bytes) {
  const [host, porta] = endereco.split(':');
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ host, port: Number(porta || 9100), timeout: 8000 }, () => s.end(bytes, resolve));
    s.on('timeout', () => { s.destroy(); reject(new Error('Impressora não respondeu (timeout).')); });
    s.on('error', reject);
  });
}

async function ciclo() {
  const r = await fetch(`${API}/cozinha/impressao/pendentes?filialId=${encodeURIComponent(FILIAL)}`, { headers });
  if (!r.ok) throw new Error(`NEXUS respondeu ${r.status}`);
  for (const t of await r.json()) {
    if (t.setor?.impressao !== 'REDE' || !t.setor.impressoraEndereco) continue; // os demais a estação do navegador imprime
    let ok = true; let motivo = null;
    try { await enviarParaImpressora(t.setor.impressoraEndereco, Buffer.from(t.escposBase64, 'base64')); } catch (e) { ok = false; motivo = e.message; }
    await fetch(`${API}/cozinha/impressao/${t.id}/confirmar`, { method: 'POST', headers, body: JSON.stringify({ ok, motivo }) });
    console.log(new Date().toISOString(), ok ? 'impresso' : `falhou: ${motivo}`, t.setor.nome);
  }
}

for (;;) {
  await ciclo().catch((e) => console.error(new Date().toISOString(), e.message));
  await new Promise((r) => setTimeout(r, INTERVALO));
}
