// Fase 6 — fotos reais das telas afetadas (PDV do caixa e Produtos do gerente), com o tamanho
// das respostas que a tela pediu ao servidor. Laboratório local.
const { chromium } = require('playwright');
(async () => {
  const nav = await chromium.launch();
  for (const [papel, tela, nome] of [['caixa', 'pdv', 'caixa-pdv'], ['gerente', 'products', 'gerente-produtos'], ['gerente', 'clientes', 'gerente-clientes']]) {
    const t = await (await fetch(`http://127.0.0.1:4400/interno/token?empresa=SUPERMERCADO&papel=${papel}`)).json();
    const c = await nav.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await c.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
    await c.addInitScript((tk) => { try { localStorage.setItem('nexus_token', tk); localStorage.setItem('nexus_idioma', 'pt-BR'); } catch {} }, t.token);
    const p = await c.newPage(); const pedidos = [];
    p.on('response', async (r) => { const u = new URL(r.url()); if (u.port === '4333' && /clientes|produtos/.test(u.pathname)) { const b = await r.body().catch(() => Buffer.alloc(0)); pedidos.push(`${r.status()} ${u.pathname}${u.search} ${(b.length / 1024).toFixed(1)} KB`); } });
    await p.goto(`http://localhost:4300/${tela}`, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await p.waitForTimeout(3000);
    let extra = '';
    if (tela === 'pdv') {
      const sel = p.locator('select').filter({ hasText: 'Consumidor final' }).first();
      extra = `opções no seletor de cliente: ${await sel.locator('option').count().catch(() => 0)}`;
    }
    await p.screenshot({ path: `/mnt/project-files/missao-master-2/fase6/fotos/${nome}.png`, fullPage: false });
    console.log(nome, '|', pedidos.join(' ; '), '|', extra);
    await c.close();
  }
  await nav.close();
})();
