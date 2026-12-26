import { test, expect } from '@playwright/test';
import { abrirCaixa, api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/**
 * Monitor da mesa: a loja liga o monitor, o cliente pede na tela (sem login), o garçom confirma e o
 * cliente chama a maquininha; o caixa é avisado no PDV. O PIX pelo monitor (provedor simulado) está em
 * backend/tests/monitor-mesa.test.ts.
 */
test('monitor da mesa: cliente pede, garçom confirma, caixa é avisado', async ({ page, browser }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  await novoProduto(loja, { nome: 'Pastel E2E', codigoBarras: '7890000000178', preco: 12, estoque: 30, extra: { enviaCozinha: true } });
  await entrar(page, loja);
  await abrirCaixa(page);

  await page.goto('/mesas');
  await page.getByRole('button', { name: /Setores, impressão e QR/ }).click();
  await page.getByLabel('Mesa', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Gerar QR' }).click();
  await page.getByRole('button', { name: 'Ligar monitor' }).click();
  await expect(page.getByText('Monitor da mesa 5')).toBeVisible();
  await evidencia(page, '17-1-mesas-ligar-monitor');
  const link = await page.getByRole('link', { name: 'Abrir monitor' }).getAttribute('href');

  const mesa = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const m = await mesa.newPage();
  await m.goto(link!);
  await m.getByRole('button', { name: 'Ver o cardápio' }).click();
  await m.getByRole('button', { name: /Pastel E2E/ }).click();
  await m.getByRole('button', { name: 'Aumentar', exact: true }).click();
  await m.getByRole('button', { name: /Adicionar R\$\s24,00/ }).click();
  await m.getByRole('button', { name: 'Fazer pedido' }).click();
  await expect(m.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();

  const painel = await api<{ pedidosQr: Array<{ id: string; mesa: string }> }>(`/garcom/painel?filialId=${loja.filialId}`, { token: loja.token });
  expect(painel.pedidosQr.map((p) => p.mesa)).toEqual(['5']);
  await api(`/garcom/pedidos-qr/${painel.pedidosQr[0].id}/aceitar`, { token: loja.token, metodo: 'POST' });
  await expect(m.getByRole('heading', { name: 'Pedido confirmado' })).toBeVisible();

  // Sem Asaas/Mercado Pago conectado a conta não oferece PIX: o cliente chama a maquininha.
  await m.getByRole('button', { name: 'Conta', exact: true }).click();
  await expect(m.getByRole('button', { name: 'Pagar com PIX aqui' })).toHaveCount(0);
  await m.getByRole('button', { name: 'Cartão com o garçom' }).click();
  await expect(m.getByText('O garçom já vem com a maquininha.')).toBeVisible();

  await page.goto('/pdv');
  const avisos = page.getByRole('alert', { name: 'Avisos das mesas' });
  await expect(avisos).toContainText('Mesa 5 quer pagar no cartão');
  await avisos.getByRole('button', { name: 'Já vou' }).click();
  await expect(avisos).toHaveCount(0);
  await mesa.close();
});
