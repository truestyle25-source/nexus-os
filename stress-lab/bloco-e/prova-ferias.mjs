// Prova no navegador: pedido, aprovação e recusa de férias (Fase 1, 17/12).
// Padaria (fictícia, laboratório): caixa1 e caixa2 pedem na tela de Ponto; gerente1 aprova
// um e recusa o outro em RH › Escala e Banco de Horas › Escala; caixa1 vê "Aprovada".
// Uso: node bloco-e/prova-ferias.mjs <pasta-das-fotos>
import fs from 'fs';
import { createRequire } from 'module';
import { entrar } from '../lib/api.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const pasta = process.argv[2] ?? '/tmp';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const emp = est.empresas.PADARIA;
const ator = async (email) => { const a = { ...emp.atores.find((x) => x.email === email), _senha: senha, empresa: { chave: emp.chave } }; await entrar(a, { silencioso: true }); if (!a.token) throw new Error(`login falhou: ${email}`); return a; };
const hojeBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const soma = (n) => { const d = new Date(`${hojeBr}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const b = await chromium.launch();
const chamadas = [];
async function pagina(a) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
  await ctx.addInitScript((tk) => localStorage.setItem('nexus_token', tk), a.token);
  const p = await ctx.newPage();
  p.on('response', (r) => { if (r.url().includes('/ferias')) chamadas.push(`${a.email.split('@')[0]}: ${r.request().method()} ${new URL(r.url()).pathname} → ${r.status()}`); });
  return p;
}
async function pedir(email, de, ate, obs, foto) {
  const p = await pagina(await ator(email));
  await p.goto('http://localhost:4300/ponto', { waitUntil: 'networkidle' });
  const bloco = p.locator('section', { has: p.getByRole('heading', { name: 'Minhas férias' }) });
  await bloco.getByLabel('Primeiro dia').fill(de);
  await bloco.getByLabel('Último dia').fill(ate);
  await bloco.getByLabel('Observação').fill(obs);
  await bloco.getByRole('button', { name: 'Pedir férias' }).click();
  await p.waitForTimeout(1500);
  await bloco.scrollIntoViewIfNeeded();
  if (foto) await p.screenshot({ path: `${pasta}/${foto}` });
  return p;
}

const pCaixa1 = await pedir('caixa1@padaria.lab.test', soma(45), soma(59), 'Viagem em família', 'ferias-1-pedido-funcionario.png');
await pedir('caixa2@padaria.lab.test', soma(20), soma(29), 'Casamento da irmã');

const g = await pagina(await ator('gerente1@padaria.lab.test'));
await g.goto('http://localhost:4300/rh', { waitUntil: 'networkidle' });
await g.getByRole('tab', { name: /Escala e Banco de Horas/ }).first().click();
await g.getByText('Escala', { exact: true }).first().click();
await g.getByText('Pedidos de férias aguardando').waitFor({ timeout: 10000 });
await g.getByText('Pedidos de férias aguardando').scrollIntoViewIfNeeded();
await g.screenshot({ path: `${pasta}/ferias-2-rh-pendentes.png` });
await g.getByRole('button', { name: /^Recusar férias de / }).first().click();
const motivo = g.getByPlaceholder('Motivo da recusa');
await motivo.fill('Semana de inventário na loja');
await g.screenshot({ path: `${pasta}/ferias-3-rh-recusando.png` });
await g.getByRole('button', { name: 'Confirmar recusa' }).click();
await g.waitForTimeout(1200);
await g.getByRole('button', { name: /^Aprovar férias de / }).first().click();
await g.waitForTimeout(1500);
await g.screenshot({ path: `${pasta}/ferias-4-rh-aprovado.png` });

await pCaixa1.reload({ waitUntil: 'networkidle' });
await pCaixa1.getByRole('heading', { name: 'Minhas férias' }).scrollIntoViewIfNeeded();
await pCaixa1.screenshot({ path: `${pasta}/ferias-5-funcionario-ve-resposta.png` });
console.log(chamadas.join('\n'));
await b.close();
