import { test, expect } from '@playwright/test';
import { entrar, novaEmpresa } from './apoio';

/**
 * Cada ramo abre TODAS as telas do menu sem cair na tela de erro e sem
 * nenhuma resposta 5xx da API. Pega o tipo de defeito que só aparece com o
 * frontend e o backend juntos (rota trocada, campo que sumiu, tela que quebra).
 */
for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO'] as const) {
  test(`${ramo.toLowerCase()}: todas as telas do menu abrem sem erro`, async ({ page }) => {
    test.setTimeout(240_000);
    const loja = await novaEmpresa(ramo);
    const errosServidor: string[] = [];
    page.on('response', (r) => { if (r.status() >= 500) errosServidor.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
    const errosPagina: string[] = [];
    page.on('pageerror', (e) => errosPagina.push(e.message));

    await entrar(page, loja);
    await expect(page.locator('nav a[href^="/"]').first()).toBeAttached();
    const rotas = [...new Set(await page.locator('nav a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!).filter((h) => h && !h.startsWith('/login'))))];
    expect(rotas.length).toBeGreaterThan(10);

    const quebradas: string[] = [];
    for (const rota of rotas) {
      await page.goto(rota);
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
      if (await page.getByText('Algo deu errado nesta tela').count()) quebradas.push(rota);
    }
    expect(quebradas, `telas que caíram na tela de erro: ${quebradas.join(', ')}`).toEqual([]);
    expect(errosServidor, `respostas 5xx: ${errosServidor.join(' | ')}`).toEqual([]);
    expect(errosPagina, `erros de JavaScript: ${errosPagina.join(' | ')}`).toEqual([]);
  });
}
