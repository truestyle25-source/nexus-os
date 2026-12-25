import { test, expect } from '@playwright/test';
import { entrar, evidencia, novaEmpresa } from './apoio';

/** A barra de digitar da aba IA fica inteira na tela, sem rolar, em qualquer tamanho e com aviso do sistema no alto. */
const TELAS = [
  { nome: 'computador', width: 1366, height: 768 },
  { nome: 'computador-baixo', width: 1280, height: 600 },
  { nome: 'tablet', width: 820, height: 1180 },
  { nome: 'celular', width: 390, height: 844 },
];

test('aba IA: a barra de digitar aparece inteira', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  await entrar(page, loja);
  for (const { nome, ...tamanho } of TELAS) {
    await page.setViewportSize(tamanho);
    await page.goto('/ia');
    await expect(page.locator('.input-pill'), nome).toBeVisible();
    await page.waitForTimeout(500); // o menu lateral termina de deslizar
    await evidencia(page, `barra-${nome}`);
    await expect(page.locator('.input-pill'), nome).toBeInViewport({ ratio: 1 });
    const { sobra } = await page.evaluate(() => { const c = document.getElementById('nx-conteudo')!; return { sobra: Math.max(c.scrollHeight - c.clientHeight, document.documentElement.scrollHeight - innerHeight) }; });
    expect(sobra, `${nome}: a tela não rola`).toBeLessThanOrEqual(1);
  }
  // O menu lateral da conversa rola por dentro: o último item continua ao alcance em tela baixa.
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/ia');
  const busca = page.getByPlaceholder('Buscar nesta sessão');
  await busca.hover();
  await expect(busca).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.getElementById('nx-conteudo')!.scrollTop)).toBe(0);
  await expect(page.locator('.input-pill')).toBeInViewport({ ratio: 1 });
  // Com um aviso no alto (assinatura, manutenção), a conversa encolhe e a barra continua à vista no computador.
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => { const a = document.createElement('div'); a.style.height = '90px'; a.textContent = 'Aviso'; document.getElementById('nx-conteudo')!.prepend(a); });
  await expect(page.locator('.input-pill')).toBeInViewport({ ratio: 1 });
});
