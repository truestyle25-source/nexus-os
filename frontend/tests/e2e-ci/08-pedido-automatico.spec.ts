import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/**
 * Plano da IA, Fase 2: montar o pedido por fornecedor, revisar e criar os rascunhos, nos três ramos.
 * Nada nasce antes da confirmação; clicar duas vezes cria um pedido só; o rascunho segue o fluxo de sempre.
 */
for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO'] as const) {
  test(`${ramo.toLowerCase()}: monta, revisa e cria os pedidos por fornecedor`, async ({ page }) => {
    const loja = await novaEmpresa(ramo);
    const fornecedor = async (nome: string) => { const r = await api<any>('/fornecedores', { token: loja.token, corpo: { nome, categoria: 'Outros', status: 'Ativo' } }); return (r.id ?? r.fornecedor.id) as string; };
    const [atacado, serra] = [await fornecedor('Atacado E2E'), await fornecedor('Serra E2E')];
    // Saiu 20 no primeiro dia e restam 30: 20 × 15 dias − 30 = 270 de cada.
    const produto = async (nome: string, codigoBarras: string, fornecedorId?: string) => {
      const p = await novoProduto(loja, { nome, codigoBarras, preco: 10, custo: 5, estoque: 50, extra: { estoqueMinimo: 0, ...(fornecedorId ? { fornecedorId } : {}) } });
      await api('/estoque/movimentar', { token: loja.token, corpo: { produtoId: p.id, filialId: loja.filialId, quantidade: 20, tipo: 'SAIDA', motivo: 'Uso na loja' } });
    };
    await produto('Produto um E2E', '7890000000093', atacado); await produto('Produto dois E2E', '7890000000109', atacado); await produto('Produto solto E2E', '7890000000116');
    const compras = () => api<any[]>('/api/v1/compras', { token: loja.token });

    await entrar(page, loja);
    // Desligada (padrão): Compras não oferece a tela, e abrir pelo endereço só explica como ligar.
    await page.goto('/compras');
    await expect(page.getByText('Total de pedidos')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Montar pedido' })).toHaveCount(0);
    await page.goto('/compras/pedido-automatico');
    await expect(page.getByText('Para usar esta tela, ligue a Reposição inteligente em Configurações › Estoque.')).toBeVisible();

    await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'estoque.reposicaoInteligente': true } } });
    await page.goto('/compras');
    await page.getByRole('region', { name: '3 produtos vão acabar antes da entrega' }).getByRole('button', { name: 'Montar pedido' }).click();
    await expect(page).toHaveURL(/pedido-automatico\?filial=/);
    const grupo = (nome: string) => page.getByRole('region', { name: nome, exact: true });
    const linha = (nome: string) => page.getByRole('listitem').filter({ hasText: nome });
    await expect(grupo('Atacado E2E').getByText('R$ 2.700,00')).toBeVisible();
    await expect(grupo('Sem fornecedor').getByText('Produto solto E2E')).toBeVisible();
    await expect(linha('Produto um E2E').getByText('Com o pedido, dura 15 dias')).toBeVisible();

    // Muda a quantidade, tira um item e escolhe fornecedor para o que não tinha.
    const criar = page.getByRole('button', { name: /^Criar/ });
    const qtd = page.getByLabel('Quantidade a pedir: Produto um E2E');
    await qtd.fill('0');
    await expect(page.getByText('Informe a quantidade')).toBeVisible();
    await expect(criar).toBeDisabled();
    await qtd.fill('100');
    await expect(linha('Produto um E2E').getByText('R$ 500,00')).toBeVisible();
    await linha('Produto dois E2E').getByRole('button', { name: 'Tirar' }).click();
    await expect(grupo('Atacado E2E').getByText('Itens no pedido: 1')).toBeVisible();
    await page.getByLabel('Fornecedor do item: Produto solto E2E').selectOption(serra);
    await expect(grupo('Serra E2E').getByText('Produto solto E2E')).toBeVisible();
    await expect(grupo('Sem fornecedor')).toHaveCount(0);
    await evidencia(page, `fase2-revisao-${ramo.toLowerCase()}`);

    // No celular nada estoura a largura da tela.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const nome of ['Atacado E2E', 'Serra E2E']) { const c = await grupo(nome).boundingBox(); expect(c!.x + c!.width).toBeLessThanOrEqual(390); }
    const tirar = await linha('Produto um E2E').getByRole('button', { name: 'Tirar' }).boundingBox();
    expect(tirar!.x + tirar!.width).toBeLessThanOrEqual(390);
    expect(await compras()).toHaveLength(0);

    // Clique duplo de verdade: dois cliques no mesmo instante.
    await expect(criar).toHaveText('Criar 2 pedidos');
    await criar.dblclick();
    await expect(page.getByText('2 pedidos criados como rascunho')).toBeVisible();
    const criadas = await compras();
    expect(criadas.map((c) => c.status)).toEqual(['RASCUNHO', 'RASCUNHO']);
    expect(criadas.map((c) => Number(c.valorTotal)).sort((a, b) => a - b)).toEqual([500, 1350]);

    // Segue pela ficha de sempre: aprova por lá.
    await page.setViewportSize({ width: 1280, height: 800 });
    await linha('Atacado E2E').getByRole('button', { name: 'Abrir pedido' }).click();
    await page.getByRole('button', { name: 'Aprovar', exact: true }).first().click();
    await expect.poll(async () => (await compras()).map((c) => c.status).sort()).toEqual(['APROVADA', 'RASCUNHO']);

    // Voltando: o que foi pedido não é sugerido em dobro; o que foi tirado continua faltando.
    // Com o aviso escondido ("Já vi"), o botão continua no topo de Compras.
    await page.goto('/compras');
    await expect(page.getByRole('button', { name: 'Montar pedido' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Já vi' }).click();
    await page.getByRole('button', { name: 'Montar pedido' }).click();
    await expect(page.getByLabel('Quantidade a pedir: Produto dois E2E')).toHaveValue('270');
    await expect(grupo('Já está em um rascunho').getByText('Produto solto E2E')).toBeVisible();
    // 270 − 100 a caminho (aprovado).
    await expect(page.getByLabel('Quantidade a pedir: Produto um E2E')).toHaveValue('170');
  });
}
