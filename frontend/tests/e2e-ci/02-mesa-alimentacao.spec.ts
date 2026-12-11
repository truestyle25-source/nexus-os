import { test, expect } from '@playwright/test';
import { abrirCaixa, api, entrar, novaEmpresa, novoProduto, pagarEmDinheiroEFinalizar, evidencia } from './apoio';

/**
 * Alimentação: abrir a mesa, lançar o pedido, ver na cozinha, fechar a conta no
 * caixa com os 10% de serviço e conferir que a mesa foi concluída.
 */
test('alimentação: mesa → pedido → cozinha → conta paga no caixa com 10%', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  await novoProduto(loja, { nome: 'Prato feito E2E', codigoBarras: '7890000000024', preco: 30, estoque: 100, extra: { enviaCozinha: true } });

  await entrar(page, loja);
  await abrirCaixa(page);

  await page.goto('/mesas');
  await page.getByRole('button', { name: 'Abrir mesa ou comanda' }).click();
  await page.getByPlaceholder('Número da mesa').fill('7');
  await page.getByPlaceholder('Pessoas').fill('2');
  await page.getByRole('button', { name: 'Abrir', exact: true }).click();

  await page.getByRole('button', { name: '+ Pedido' }).click();
  await page.getByPlaceholder('Buscar no cardápio').fill('Prato feito');
  await page.getByRole('button', { name: /Prato feito E2E/ }).click();
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page.getByRole('button', { name: 'Lançar' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Fechar conta no caixa' })).toBeEnabled();
  await evidencia(page, '1-2-mesa-pedido-lancado');

  // O pedido aparece para a cozinha.
  const pedidos = await api<Array<{ nome: string; mesa: string }>>(`/cozinha/pedidos?filialId=${loja.filialId}`, { token: loja.token });
  expect(pedidos.some((p) => p.mesa === 'Mesa 7' && p.nome === 'Prato feito E2E')).toBe(true);

  await page.getByRole('button', { name: 'Fechar conta no caixa' }).click();
  await page.waitForURL(/\/pdv/);
  // 30,00 do prato + 3,00 de serviço (10%).
  await expect(page.locator('body')).toContainText(/R\$\s33,00/);
  await evidencia(page, '1-3-mesa-conta-no-caixa-com-10');
  await pagarEmDinheiroEFinalizar(page, '50');

  // A mesa saiu das abertas e ficou como paga.
  const pagas = await api<Array<{ identificacao: string }>>(`/comandas?filialId=${loja.filialId}&status=PAGA`, { token: loja.token });
  expect(pagas.some((c) => c.identificacao === '7')).toBe(true);
});
