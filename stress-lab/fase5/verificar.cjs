// Verifica um a um os cliques "sem efeito": compara o TEXTO da tela, a classe do botão,
// janelas de confirmação e downloads (o robô só media o tamanho do HTML).
const { chromium } = require('playwright');
const fs = require('fs');
const APP = process.env.ROBO_APP || 'http://localhost:4301';
const lista = JSON.parse(fs.readFileSync(require('path').join(__dirname, 'revisar.json'), 'utf8'));
(async () => {
  const nav = await chromium.launch(); const ctxs = {}; const out = [];
  for (const it of lista) {
    const ch = `${it.empresa}/${it.papel}`;
    if (!ctxs[ch]) {
      const t = await (await fetch(`http://127.0.0.1:4400/interno/token?empresa=${it.empresa}&papel=${it.papel}`)).json();
      const c = await nav.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
      await c.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
      await c.addInitScript((tk) => { try { localStorage.setItem('nexus_token', tk); } catch {} }, t.token);
      ctxs[ch] = c;
    }
    const page = await ctxs[ch].newPage(); const r = { ...it };
    const chamadas = []; page.on('response', (x) => { if (x.url().includes(':4333')) chamadas.push(`${x.request().method()} ${new URL(x.url()).pathname} ${x.status()}`); });
    page.on('dialog', async (d) => { r.dialogo = d.message().slice(0, 120); await d.dismiss(); });
    page.on('download', (d) => { r.download = d.suggestedFilename(); });
    page.on('popup', () => { r.popup = true; });
    try {
      await page.goto(`${APP}/${it.tela === 'inicio' ? '' : it.tela}`, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const idx = Number(it.elemento.split('#')[1]);
      let alvo = page.locator('main button, main [role=tab], main [role=button]').filter({ visible: true }).nth(idx);
      const rotAtual = ((await alvo.innerText({ timeout: 3000 }).catch(() => '')) || '').trim();
      if (!rotAtual.startsWith(it.rotulo.slice(0, 12))) { alvo = page.locator('main button, main [role=tab], main [role=button]').filter({ visible: true }).filter({ hasText: it.rotulo.slice(0, 20) }).first(); r.porTexto = true; }
      const antes = await page.evaluate(() => document.body.innerText); const clsA = await alvo.getAttribute('class', { timeout: 3000 }).catch(() => null); const ariaA = await alvo.getAttribute('aria-selected', { timeout: 3000 }).catch(() => 'sem-elemento');
      const n0 = chamadas.length;
      await page.waitForTimeout(1500); await alvo.click({ timeout: 8000 });
      await page.waitForTimeout(1500);
      const depois = await page.evaluate(() => document.body.innerText); const clsD = await alvo.getAttribute('class').catch(() => null); const ariaD = await alvo.getAttribute('aria-selected').catch(() => null) ?? await alvo.getAttribute('aria-pressed').catch(() => null);
      r.textoMudou = antes !== depois; r.classeMudou = clsA !== clsD; r.aria = `${ariaA}->${ariaD}`;
      if (r.textoMudou) { const a = new Set(antes.split('\n')); r.novo = depois.split('\n').filter((x) => x.trim() && !a.has(x)).slice(0, 4).join(' / ').slice(0, 160); }
      r.chamadas = chamadas.slice(n0).join(' ');
    } catch (e) { r.erro = e.message.split('\n')[0].slice(0, 100); }
    out.push(r); await page.close();
    process.stdout.write(JSON.stringify(r) + '\n');
  }
  fs.writeFileSync(require('path').join(__dirname, 'revisar-resultado.json'), JSON.stringify(out, null, 1));
  await nav.close();
})();
