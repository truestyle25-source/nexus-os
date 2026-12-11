import { test, expect } from '@playwright/test';
import { abrirCaixa, api, entrar, novaEmpresa, novoProduto, pagarEmDinheiroEFinalizar, evidencia } from './apoio';

/**
 * Roupas: vender duas peças, o cliente volta com uma e recebe em dinheiro.
 * A peça volta ao estoque e o valor sai da gaveta do caixa.
 */
test('roupas: troca com devolução em dinheiro devolve a peça ao estoque', async ({ page }) => {
  const loja = await novaEmpresa('ROUPAS');
  const camiseta = await novoProduto(loja, { nome: 'Camiseta E2E M', codigoBarras: '7890000000031', preco: 49.9, estoque: 10 });

  await entrar(page, loja);
  await abrirCaixa(page, '200');
  const busca = page.getByPlaceholder(/Buscar produto por nome/);
  // "2*código" lança duas unidades de uma vez (atalho do caixa).
  await busca.fill('2*7890000000031');
  await busca.press('Enter');
  await expect(page.locator('body')).toContainText(/R\$\s99,80/);
  await pagarEmDinheiroEFinalizar(page, '100');

  await page.goto('/moda');
  await page.getByRole('button', { name: 'Trocas' }).click();
  await page.getByRole('button', { name: /R\$\s99,80/ }).first().click();
  await page.getByLabel('Devolver Camiseta E2E M').fill('1');
  await page.getByRole('radio', { name: /Dinheiro/ }).click();
  await page.getByText('Motivo').locator('input').fill('Tamanho errado');
  await page.getByRole('button', { name: 'Devolver em dinheiro' }).click();
  await expect(page.getByText(/Entregue em dinheiro/)).toBeVisible();
  await evidencia(page, '1-4-roupas-troca-devolucao-em-dinheiro');
  await expect(page.locator('body')).toContainText(/R\$\s49,90/);

  // 10 − 2 vendidas + 1 devolvida = 9.
  const { estoques } = await api<{ estoques: Array<{ produtoId: string; quantidade: string }> }>(`/estoque?filialId=${loja.filialId}`, { token: loja.token });
  expect(Number(estoques.find((x) => x.produtoId === camiseta.id)?.quantidade)).toBe(9);
});
