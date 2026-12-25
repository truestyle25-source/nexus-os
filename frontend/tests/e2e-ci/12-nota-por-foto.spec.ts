import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';
import { fotografar, novaNota, preparar } from './apoio-nota';

/**
 * Plano da IA, Fase 5: entrada pela foto da nota. A IA é um servidor local (gemini-local.mjs) que "erra" a
 * quantidade de um item: a tela marca, trava, e só lança depois de corrigir e conferir. Nota inventada.
 */
test('nota por foto: desligada não aparece; ligada, a dúvida trava até conferir', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  const arroz = await novoProduto(loja, { nome: 'Arroz E2E', codigoBarras: '7890000000161', preco: 40, custo: 20, estoque: 0 });
  const oleo = await novoProduto(loja, { nome: 'Óleo E2E', codigoBarras: '7890000000178', preco: 12, custo: 7, estoque: 0 });
  const saldos = async () => {
    const { estoques } = await api<{ estoques: Array<{ produtoId: string; quantidade: string }> }>(`/estoque?filialId=${loja.filialId}`, { token: loja.token });
    return [arroz.id, oleo.id].map((id) => Number(estoques.find((x) => x.produtoId === id)?.quantidade));
  };
  const compras = () => api<any[]>('/api/v1/compras', { token: loja.token });
  const nota = novaNota();
  const { foto } = await fotografar(page, nota);

  await entrar(page, loja);
  await page.goto('/compras');
  await expect(page.getByRole('button', { name: 'Entrada por XML' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Entrada por foto' })).toHaveCount(0);

  await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'estoque.entradaPorFoto': true } } });
  await preparar(nota.lida);
  await page.goto('/compras');
  await page.getByRole('button', { name: 'Entrada por foto' }).click();
  await page.getByLabel('Fotos da nota').setInputFiles([foto]);
  await expect(page.getByAltText('Página 1')).toBeVisible();
  await evidencia(page, 'fase5-1-escolher');
  await page.getByRole('button', { name: 'Ler a nota' }).dblclick();

  const item = page.getByRole('region', { name: 'Item 1' });
  const continuar = page.getByRole('button', { name: 'Continuar' });
  await expect(item.getByText(/Quantidade × preço dá R\$\s400,00, e a linha diz R\$\s250,00\./)).toBeVisible();
  await expect(page.getByText('Faltam conferir 3 pontos.')).toBeVisible();
  await expect(continuar).toBeDisabled();
  await item.scrollIntoViewIfNeeded();
  await evidencia(page, 'fase5-2-duvidas');
  expect(await compras()).toHaveLength(0);

  // Corrige olhando a foto: a dúvida some sozinha. As outras duas pedem "Conferi".
  await item.getByLabel('Quantidade').fill('10');
  await expect(item.getByText(/Quantidade × preço/)).toHaveCount(0);
  await expect(page.getByText('Faltam conferir 2 pontos.')).toBeVisible();
  await page.getByRole('region', { name: 'Item 2' }).getByRole('button', { name: 'Conferi' }).click();
  await expect(page.getByText('Falta conferir 1 ponto.')).toBeVisible();
  const boletos = page.getByRole('region', { name: 'Boletos' });
  await boletos.getByRole('button', { name: 'Conferi' }).click();
  await expect(continuar).toBeEnabled();
  // Mexeu no boleto depois de conferir: a conferência cai.
  await boletos.getByLabel('Vencimento').fill('2027-01-25');
  await expect(page.getByText('Falta conferir 1 ponto.')).toBeVisible();
  await expect(continuar).toBeDisabled();
  await boletos.getByLabel('Vencimento').fill('2027-01-20');
  await expect(page.getByText('Tudo conferido.')).toBeVisible();
  await evidencia(page, 'fase5-3-conferida');

  // Celular: nada passa da largura da tela.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Item 2' }).scrollIntoViewIfNeeded();
  // A foto acompanha a rolagem: dá para comparar sem subir a tela.
  await expect(page.getByAltText('Foto da nota')).toBeInViewport();
  for (const alvo of [item, boletos, continuar]) { const c = await alvo.boundingBox(); expect(c!.x).toBeGreaterThanOrEqual(0); expect(c!.x + c!.width).toBeLessThanOrEqual(390); }
  await page.waitForTimeout(400); // o menu lateral termina de recolher
  await evidencia(page, 'fase5-4-celular');
  await page.setViewportSize({ width: 1280, height: 800 });

  await continuar.click();
  await expect(page.getByText('Arroz E2E')).toBeVisible();
  const entrada = page.getByRole('button', { name: 'Dar entrada no estoque' });
  await expect(entrada).toBeDisabled();
  await page.getByLabel('Procurar produto').fill('Óleo E2E');
  await page.getByRole('button', { name: /^Óleo E2E/ }).click();
  await page.getByLabel('Unidades por CX no item 2').fill('12');
  await expect(entrada).toBeEnabled();
  await evidencia(page, 'fase5-5-produtos');
  await entrada.dblclick();
  await expect(page.getByText(/^Nota 4521 lançada: compra .* recebida/)).toBeVisible();
  expect((await compras()).map((c) => Number(c.valorTotal))).toEqual([450]);
  expect(await saldos()).toEqual([10, 24]);

  // A mesma nota fotografada de novo não entra.
  await page.getByRole('button', { name: 'Entrada por foto' }).click();
  await page.getByLabel('Fotos da nota').setInputFiles([foto]);
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await item.getByLabel('Quantidade').fill('10');
  await expect(page.getByText('Faltam conferir 2 pontos.')).toBeVisible();
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Conferi', exact: true }).first().click();
  await continuar.click();
  await expect(page.getByText(/já foi lançada na compra/)).toBeVisible();
  await expect(entrada).toBeDisabled();
  expect(await compras()).toHaveLength(1);
});

test('nota por foto: papel que não é nota e IA fora do ar avisam e deixam tentar de novo', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'estoque.entradaPorFoto': true } } });
  const nota = novaNota();
  const { foto } = await fotografar(page, nota);
  await entrar(page, loja);
  await page.goto('/compras');
  await page.getByRole('button', { name: 'Entrada por foto' }).click();
  await page.getByLabel('Fotos da nota').setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('não é foto') });
  await expect(page.getByText(/Não foi possível abrir esta foto/)).toBeVisible();
  await page.getByLabel('Fotos da nota').setInputFiles([foto, foto]);
  await expect(page.getByAltText('Página 2')).toBeVisible();
  await page.getByRole('button', { name: 'Remover' }).last().click();
  await expect(page.getByAltText('Página 2')).toHaveCount(0);
  await preparar({ ...nota.lida, documento: 'SERVICO' });
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await expect(page.getByText(/nota de serviço, não de mercadoria/)).toBeVisible();
  await evidencia(page, 'fase5-6-servico');
  await preparar({ ...nota.lida, documento: 'OUTRO' });
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await expect(page.getByText(/não parece ser uma nota fiscal/)).toBeVisible();
  await preparar(null);
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await expect(page.getByText(/leitura por foto está indisponível/)).toBeVisible();
  await preparar(nota.lida);
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await expect(page.getByText('Faltam conferir 3 pontos.')).toBeVisible();
});
