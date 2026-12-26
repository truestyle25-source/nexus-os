import { test, expect, type Page } from '@playwright/test';
import { api, entrar, novaEmpresa, novoProduto } from './apoio';

/**
 * Abas novas das fases 2–8 (mesmo visual das telas existentes) e a tela fixa:
 * cada aba abre com dados reais da API, sem tela de erro, sem 5xx e sem erro de
 * JavaScript. Com E2E_PRINTS=<pasta>, guarda um print de cada aba.
 */
const PRINTS = process.env.E2E_PRINTS;

function vigiar(page: Page) {
  const erros: string[] = [];
  page.on('response', (r) => { if (r.status() >= 500) erros.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  page.on('pageerror', (e) => erros.push(`JS: ${e.message}`));
  return erros;
}

async function aba(page: Page, rotulo: string | RegExp, print?: string) {
  await page.getByRole('button', typeof rotulo === 'string' ? { name: rotulo, exact: true } : { name: rotulo }).first().click();
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  expect(await page.getByText('Algo deu errado nesta tela').count(), `aba ${rotulo}`).toBe(0);
  if (PRINTS && print) await page.screenshot({ path: `${PRINTS}/${print}.png` });
}

async function abrir(page: Page, rota: string, print?: string) {
  await page.goto(rota);
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  expect(await page.getByText('Algo deu errado nesta tela').count(), rota).toBe(0);
  if (PRINTS && print) await page.screenshot({ path: `${PRINTS}/${print}.png` });
}

test('roupas: crediário, condicionais, grade nos canais, vendedores e reposição', async ({ page }) => {
  test.setTimeout(180_000);
  const loja = await novaEmpresa('ROUPAS');
  const erros = vigiar(page);
  await entrar(page, loja);
  await abrir(page, '/moda');
  await aba(page, 'Crediário', 'moda-crediario');
  await expect(page.getByText('Carteira do crediário').or(page.getByText('A receber')).first()).toBeVisible();
  await aba(page, 'Condicionais', 'moda-condicionais');
  await aba(page, 'Grade nos canais', 'moda-grade-canais');
  await aba(page, 'Vendedores', 'moda-vendedores');
  await aba(page, 'Reposição', 'moda-reposicao');
  expect(erros, erros.join(' | ')).toEqual([]);
});

test('alimentação: garçom, delivery, setores/QR, couvert e as páginas do cliente', async ({ page }) => {
  test.setTimeout(240_000);
  const loja = await novaEmpresa('ALIMENTACAO');
  const prato = await novoProduto(loja, { nome: 'Parmegiana E2E', codigoBarras: '7890000006002', preco: 59.9, estoque: 0, extra: { enviaCozinha: true } });
  const qr = await api<{ id: string; token: string }>('/cardapio/qr', { token: loja.token, corpo: { filialId: loja.filialId, mesa: '9', permitePedido: true } });
  const pedido = await api<{ id: string; tokenAcompanhamento: string }>('/delivery/pedidos', {
    token: loja.token,
    corpo: { filialId: loja.filialId, modalidade: 'RETIRADA', clienteNome: 'Cliente E2E', itens: [{ produtoId: prato.id, quantidade: 1 }] },
  });
  const erros = vigiar(page);
  await entrar(page, loja);
  await abrir(page, '/mesas');
  await aba(page, 'Delivery', 'mesas-delivery');
  await expect(page.getByText('Cliente E2E').first()).toBeVisible();
  await aba(page, 'Entregadores', 'mesas-delivery-entregadores');
  await aba(page, 'Acerto dos entregadores');
  await aba(page, 'Garçom', 'mesas-garcom');
  await aba(page, 'Setores, impressão e QR', 'mesas-setores-qr');
  await page.getByRole('button', { name: 'Ver QR' }).first().click();
  await expect(page.getByAltText(/QR da mesa 9/)).toBeVisible();
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/mesas-qr-imagem.png` });
  await aba(page, 'Couvert e happy hour', 'mesas-couvert-happy-hour');

  // Gôndola do ramo alimentação: validade, perdas e balança, sem as abas do varejo.
  await abrir(page, '/gondola');
  await expect(page.getByText('Nada vencendo neste período')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Promoções', exact: true })).toHaveCount(0);
  await aba(page, 'Perdas e quebra de caixa', 'alimentacao-perdas');
  await expect(page.getByText('Perdas no período', { exact: true })).toBeVisible();

  // Páginas do cliente (sem login, celular).
  const cliente = await page.context().browser()!.newContext({ viewport: { width: 390, height: 780 } });
  const cel = await cliente.newPage();
  const errosCel = vigiar(cel);
  await cel.goto(`/cardapio/${qr.token}`);
  await expect(cel.getByText('Parmegiana E2E')).toBeVisible();
  await cel.getByRole('button', { name: /Parmegiana E2E/ }).click();
  await cel.getByRole('button', { name: /Adicionar R\$/ }).click();
  await cel.getByRole('button', { name: /Ver pedido/ }).click();
  if (PRINTS) await cel.screenshot({ path: `${PRINTS}/cliente-cardapio-qr.png` });
  await cel.getByRole('button', { name: /Fazer pedido/ }).click();
  await expect(cel.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
  await cel.reload();
  await cel.getByRole('button', { name: 'Meus pedidos' }).click();
  await expect(cel.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
  await cel.getByRole('button', { name: 'Chamar garçom' }).click();
  await expect(cel.getByText('O garçom já foi avisado.')).toBeVisible();
  await cel.goto(`/acompanhar/${pedido.tokenAcompanhamento}`);
  await expect(cel.getByText(/Pedido #/)).toBeVisible();
  if (PRINTS) await cel.screenshot({ path: `${PRINTS}/cliente-acompanhar-pedido.png` });
  await cliente.close();

  // O pedido do QR aparece para o garçom com o nome do prato.
  await abrir(page, '/mesas');
  await aba(page, 'Garçom', 'mesas-garcom-pedido-qr');
  await expect(page.getByText('1× Parmegiana E2E')).toBeVisible();
  await expect(page.getByText('Mesa 9 está chamando.')).toBeVisible();
  expect([...erros, ...errosCel], [...erros, ...errosCel].join(' | ')).toEqual([]);
});

test('mercado: promoções, perdas, cotação, fiscal, fluxo, RH, painel do dono e modelo do ramo', async ({ page }) => {
  test.setTimeout(300_000);
  const loja = await novaEmpresa('MERCADO');
  const erros = vigiar(page);
  await entrar(page, loja);
  await abrir(page, '/gondola');
  await aba(page, 'Promoções', 'gondola-promocoes');
  await page.getByRole('button', { name: 'Nova promoção' }).click();
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/gondola-promocoes-nova.png` });
  await aba(page, 'Perdas e quebra de caixa', 'gondola-perdas');
  await abrir(page, '/compras');
  await page.getByRole('tab', { name: 'Cotação de rede' }).click();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/compras-cotacao.png` });
  await abrir(page, '/fiscal');
  await aba(page, /^Relatórios fiscais/, 'fiscal-sped-apuracao');
  await abrir(page, '/fluxo');
  await aba(page, 'Contas fixas', 'fluxo-contas-fixas');
  await aba(page, 'Divergências', 'fluxo-divergencias');
  await abrir(page, '/rh');
  await page.getByRole('tab', { name: 'Escala e Banco de Horas' }).click();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/rh-jornadas.png` });
  await aba(page, 'Escala', 'rh-escala');
  await aba(page, 'Banco de horas', 'rh-banco-horas');
  await aba(page, 'Exportar para a folha', 'rh-exportar-folha');
  await abrir(page, '/relatorios');
  await aba(page, 'Painel do dono', 'relatorios-painel-dono');
  await abrir(page, '/configuracoes');
  await page.getByRole('tab', { name: 'Empresa' }).click();
  await expect(page.getByText('Cadastros prontos para o seu ramo')).toBeVisible();
  await page.getByText('Cadastros prontos para o seu ramo').scrollIntoViewIfNeeded();
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/configuracoes-modelo-ramo.png` });

  // Tela fixa: rolando o conteúdo, o menu e as abas continuam na tela.
  await abrir(page, '/estoque');
  await page.locator('#nx-conteudo').evaluate((el) => el.scrollTo({ top: 600 }));
  await page.waitForTimeout(300);
  await expect(page.locator('aside').first()).toBeInViewport();
  await expect(page.locator('.nx-abas-fixas').first()).toBeInViewport();
  if (PRINTS) await page.screenshot({ path: `${PRINTS}/tela-fixa-estoque-rolado.png` });
  expect(erros, erros.join(' | ')).toEqual([]);
});
