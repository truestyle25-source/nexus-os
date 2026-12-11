import { defineConfig, devices } from '@playwright/test';

/**
 * Testes de tela que rodam no CI a cada PR (plano nota 10, etapa 0.1).
 *
 * O CI sobe um Postgres vazio, o backend (porta 3333) e o frontend já compilado
 * (porta 3000) ANTES de chamar o Playwright; cada teste cria a própria empresa
 * pela API, então nada depende de dados prontos. Os testes antigos de
 * `tests/e2e` continuam como estavam (são roteiros contra produção, com login real).
 *
 * Rodar na sua máquina: suba backend e frontend e use
 *   npx playwright test -c playwright.ci.config.ts
 */
export default defineConfig({
  testDir: './tests',
  // A suíte nova + o teste da tela de login que já existia. Os outros arquivos de tests/e2e são
  // roteiros manuais contra produção (precisam de login real) e continuam fora do CI.
  testMatch: ['e2e-ci/**/*.spec.ts', 'e2e/login.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  use: {
    baseURL: process.env.E2E_FRONTEND_URL || 'http://localhost:3000',
    screenshot: 'only-on-failure',
    trace: 'off',
    viewport: { width: 1400, height: 900 },
    // Só para rodar fora do CI com um Chromium já instalado (ex.: E2E_CHROMIUM=/opt/pw-browsers/chromium).
    ...(process.env.E2E_CHROMIUM ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } }],
});
