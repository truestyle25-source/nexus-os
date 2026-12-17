const { chromium } = require('playwright');
(async () => {
  const nav = await chromium.launch();
  const t = await (await fetch('http://127.0.0.1:4400/interno/token?empresa=SUPERMERCADO&papel=caixa')).json();
  for (const [lado, app] of [['antes', 'http://localhost:4300'], ['depois', 'http://localhost:4301']]) {
    const c = await nav.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await c.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
    await c.addInitScript((tk) => { try { localStorage.setItem('nexus_token', tk); localStorage.setItem('nexus_idioma', 'pt-BR'); } catch {} }, t.token);
    for (const tela of ['', 'alertas', 'configuracoes', 'mesas', 'estoque', 'gondola']) {
      const p = await c.newPage(); const recusas = [];
      p.on('response', (r) => { if (r.url().includes(':4333') && r.status() === 403) recusas.push(`${r.request().method()} ${new URL(r.url()).pathname}`); });
      await p.goto(`${app}/${tela}`, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
      await p.waitForTimeout(2500);
      await p.locator('button[aria-label*="echar"]').first().click({ timeout: 1500 }).catch(() => {});
      await p.screenshot({ path: `/mnt/project-files/missao-master-2/fase5/fotos/caixa-${tela || 'inicio'}-${lado}.png`, fullPage: true });
      console.log(lado, tela || 'inicio', 'recusas 403:', recusas.length, recusas.slice(0, 6).join(', '));
      await p.close();
    }
  }
  await nav.close();
})();
