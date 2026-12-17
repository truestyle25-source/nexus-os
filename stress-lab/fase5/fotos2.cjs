const { chromium } = require('playwright');
(async () => {
  const nav = await chromium.launch();
  const t = await (await fetch('http://127.0.0.1:4400/interno/token?empresa=SUPERMERCADO&papel=caixa')).json();
  for (const [lado, app] of [['antes', 'http://localhost:4300'], ['depois', 'http://localhost:4301']]) {
    const c = await nav.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await c.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
    await c.addInitScript((tk) => { try { localStorage.setItem('nexus_token', tk); } catch {} }, t.token);
    const p = await c.newPage();
    await p.goto(`${app}/`, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(2500);
    const alvo = p.getByText(/Painéis sem carregar|Fontes de dados|FONTES DE DADOS/i).first();
    await alvo.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => console.log('sem alvo'));
    await p.waitForTimeout(800);
    await p.screenshot({ path: `/mnt/project-files/missao-master-2/fase5/fotos/caixa-inicio-fontes-${lado}.png` });
    const txt = await p.evaluate(() => document.body.innerText);
    console.log(lado, 'Painéis sem carregar:', /Painéis sem carregar/i.test(txt), '| Sem permissão:', (txt.match(/Sem permissão/g) || []).length);
    await c.close();
  }
  await nav.close();
})();
