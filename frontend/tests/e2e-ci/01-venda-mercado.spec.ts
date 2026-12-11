import { test, expect } from '@playwright/test';
import { abrirCaixa, api, entrar, novaEmpresa, novoProduto, pagarEmDinheiroEFinalizar, evidencia } from './apoio';

/** Mercado: abrir o caixa, bipar o código de barras, pagar em dinheiro com troco. */
test('mercado: venda no PDV em dinheiro baixa o estoque e entra no turno', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  const arroz = await novoProduto(loja, { nome: 'Arroz E2E 5kg', codigoBarras: '7890000000017', preco: 25.9, estoque: 50 });

  await entrar(page, loja);
  await abrirCaixa(page);

  const busca = page.getByPlaceholder(/Buscar produto por nome/);
  await busca.fill('7890000000017');
  await busca.press('Enter');
  await expect(page.getByText('Total da venda').first()).toBeVisible();
  await expect(page.getByText('R$ 25,90').first()).toBeVisible();

  await pagarEmDinheiroEFinalizar(page, '30');
  await expect(page.getByText(/1x Arroz E2E 5kg/)).toBeVisible();
  await expect(page.locator('body')).toContainText(/Turno: 1 vendas · R\$\s25,90/);
  await evidencia(page, '1-1-mercado-venda-no-pdv');

  // O estoque baixou de verdade no servidor (50 → 49).
  const { estoques } = await api<{ estoques: Array<{ produtoId: string; quantidade: string }> }>(`/estoque?filialId=${loja.filialId}`, { token: loja.token });
  expect(Number(estoques.find((x) => x.produtoId === arroz.id)?.quantidade)).toBe(49);
});
