// Prova no navegador: Compras › Duplicar (achado C-08). Loga o gerente do Supermercado
// (fictício, laboratório), clica Duplicar e registra a chamada e a resposta.
// Uso: node bloco-e/prova-duplicar.mjs <foto.png>
import fs from 'fs';
import { createRequire } from 'module';
import { entrar } from '../lib/api.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const emp = est.empresas.SUPERMERCADO;
const a = emp.atores.find((x) => x._segredo2fa && x.papel !== 'dono');
const ator = { ...a, _senha: senha, empresa: { chave: emp.chave } };
await entrar(ator, { silencioso: true });
if (!ator.token) { console.log('login falhou'); process.exit(1); }

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
await ctx.addInitScript((tk) => localStorage.setItem('nexus_token', tk), ator.token);
const p = await ctx.newPage();
const respostas = [];
p.on('response', (r) => { if (r.url().includes('/duplicar')) respostas.push(`${r.request().method()} ${new URL(r.url()).pathname} → ${r.status()}`); });
await p.goto('http://localhost:4300/compras', { waitUntil: 'networkidle' });
await p.getByRole('button', { name: 'Duplicar' }).first().click();
await p.waitForURL(/\/compras\/.+editar=1/, { timeout: 10000 }).catch(() => {});
await p.waitForTimeout(1500);
console.log(respostas.join('\n') || 'nenhuma chamada');
console.log('URL depois do clique:', p.url().replace(/\?.*/, '') + (p.url().includes('editar=1') ? ' (abriu o pedido duplicado para editar)' : ''));
await p.screenshot({ path: process.argv[2] ?? '/tmp/duplicar.png' });
await b.close();
