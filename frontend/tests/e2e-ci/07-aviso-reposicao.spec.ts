import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/**
 * Plano da IA, Fase 1: o aviso "vai acabar antes da entrega" em Compras, nos três ramos.
 * Desligado (padrão) a tela fica como sempre foi; ligado, avisa uma vez e o "Já vi" vale na próxima visita.
 */
for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO'] as const) {
  test(`${ramo.toLowerCase()}: aviso de reposição ao abrir Compras`, async ({ page }) => {
    const loja = await novaEmpresa(ramo);
    const acaba = await novoProduto(loja, { nome: 'Produto que acaba E2E', codigoBarras: '7890000000079', preco: 10, estoque: 50, extra: { estoqueMinimo: 0 } });
    await novoProduto(loja, { nome: 'Produto parado E2E', codigoBarras: '7890000000086', preco: 10, estoque: 50 });
    // Saiu 20 no primeiro dia: restam 30, que duram 1 dia (menos que o prazo estimado de 7).
    await api('/estoque/movimentar', { token: loja.token, corpo: { produtoId: acaba.id, filialId: loja.filialId, quantidade: 20, tipo: 'SAIDA', motivo: 'Uso na loja' } });

    await entrar(page, loja);
    const titulo = page.getByText('1 produto vai acabar antes da entrega');
    const resposta = () => page.waitForResponse((r) => r.url().includes('/compras/avisos-reposicao'));
    let r = resposta();
    await page.goto('/compras');
    expect(await (await r).json()).toEqual({ ligado: false, itens: [] });
    await expect(page.getByText('Total de pedidos')).toBeVisible();
    await expect(titulo).toHaveCount(0);

    await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'estoque.reposicaoInteligente': true } } });
    await page.reload();
    await expect(titulo).toBeVisible();
    await expect(page.getByText('Acaba em 1 dia')).toBeVisible();
    await expect(page.getByText('Entrega estimada em 7 dias')).toBeVisible();
    await expect(page.getByText('Poucos dados')).toBeVisible();
    // 20 por dia × 15 dias − 30 em estoque = 270.
    await expect(page.getByText('Comprar 270 UN')).toBeVisible();
    await expect(page.getByText('Produto parado E2E')).toHaveCount(0);
    await evidencia(page, `fase1-aviso-${ramo.toLowerCase()}`);

    // No celular a faixa não estoura a largura da tela.
    await page.setViewportSize({ width: 390, height: 844 });
    const faixa = await page.getByRole('region', { name: '1 produto vai acabar antes da entrega' }).boundingBox();
    expect(faixa!.x + faixa!.width).toBeLessThanOrEqual(390);

    await page.getByRole('button', { name: 'Já vi' }).click();
    await expect(titulo).toHaveCount(0);
    r = resposta();
    await page.reload();
    expect((await (await r).json()).itens).toHaveLength(1);
    await expect(page.getByText('Total de pedidos')).toBeVisible();
    await expect(titulo).toHaveCount(0);
  });
}
