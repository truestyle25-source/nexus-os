import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';
import { fotografar, novaNota, preparar } from './apoio-nota';

/** A nota enviada pela conversa da aba IA (foto, imagem ou PDF) abre a mesma conferência de Compras. */
const ligar = (token: string) => api('/parametros', { metodo: 'PUT', token, corpo: { valores: { 'estoque.entradaPorFoto': true } } });

test('conversa da IA: PDF da nota → conferência → entrada no estoque', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  const arroz = await novoProduto(loja, { nome: 'Arroz IA', codigoBarras: '7890000000161', preco: 40, custo: 20, estoque: 0 });
  await novoProduto(loja, { nome: 'Óleo IA', codigoBarras: '7890000000178', preco: 12, custo: 7, estoque: 0 });
  const nota = novaNota();
  nota.lida.itens[0].quantidade = '10,0000';
  const { pdf } = await fotografar(page, nota);
  const compras = () => api<any[]>('/api/v1/compras', { token: loja.token });
  const anexo = page.getByLabel('Foto ou PDF da nota');

  await entrar(page, loja);
  await page.goto('/ia');
  // Desligada: explica onde ligar e nada é enviado à IA.
  await anexo.setInputFiles(pdf);
  await expect(page.getByText(/está desligada\. Ligue em Configurações/)).toBeVisible();
  // Arquivo que não é nota nem imagem.
  await anexo.setInputFiles({ name: 'nota.xml', mimeType: 'text/xml', buffer: Buffer.from('<x/>') });
  await expect(page.getByText(/O arquivo XML entra em Compras/)).toBeVisible();

  await ligar(loja.token);
  await preparar(nota.lida);
  await anexo.setInputFiles(pdf);
  await expect(page.getByAltText('Página 1')).toBeVisible();
  // A página do PDF virou imagem de verdade (não ficou em branco).
  const tinta = await page.getByAltText('Página 1').evaluate(async (img: HTMLImageElement) => {
    await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d')!; x.drawImage(img, 0, 0);
    return { escuros: x.getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 4 === 0 && v < 110).length, altura: img.naturalHeight };
  });
  expect(tinta.altura).toBe(2600); expect(tinta.escuros).toBeGreaterThan(5000);
  await evidencia(page, 'ia-1-enviada');
  await page.getByRole('button', { name: 'Ler a nota' }).click();
  await expect(page.getByText('Faltam conferir 2 pontos.')).toBeVisible();
  // O rodapé com "Continuar" fica à vista sem rolar a tela.
  await expect(page.getByRole('button', { name: 'Continuar' })).toBeInViewport({ ratio: 1 });
  await evidencia(page, 'ia-2-conferencia');
  expect(await compras()).toHaveLength(0);
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Conferi', exact: true }).first().click();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByLabel('Procurar produto').fill('Óleo IA');
  await page.getByRole('button', { name: /^Óleo IA/ }).click();
  await page.getByLabel('Unidades por CX no item 2').fill('12');
  await page.getByRole('button', { name: 'Dar entrada no estoque' }).dblclick();
  // Volta para a conversa, com o que já estava escrito e o resultado.
  await expect(page.getByText(/^Nota 4521 lançada: compra .* recebida/)).toBeVisible();
  await expect(page.getByText(/está desligada\. Ligue em/)).toBeVisible();
  await page.waitForTimeout(400); // os balões terminam de aparecer
  await evidencia(page, 'ia-3-lancada');
  expect((await compras()).map((c) => Number(c.valorTotal))).toEqual([450]);
  const { estoques } = await api<{ estoques: Array<{ produtoId: string; quantidade: string }> }>(`/estoque?filialId=${loja.filialId}`, { token: loja.token });
  expect(Number(estoques.find((x) => x.produtoId === arroz.id)?.quantidade)).toBe(10);
});

test('conversa da IA: PDF longo ou estragado é recusado; fechar não lança nada', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  await ligar(loja.token);
  const { foto, pdf } = await fotografar(page, novaNota(), 5);
  await entrar(page, loja);
  await page.goto('/ia');
  const anexo = page.getByLabel('Foto ou PDF da nota');
  await anexo.setInputFiles(pdf);
  await expect(page.getByText(/^Este PDF tem 5 páginas e só cabem mais 4\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ler a nota' })).toHaveCount(0);
  await page.getByLabel('Fotos da nota').setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 estragado') });
  await expect(page.getByText(/Não foi possível abrir este PDF/)).toBeVisible();
  await page.getByLabel('Fotos da nota').setInputFiles([foto, foto]);
  await expect(page.getByAltText('Página 2')).toBeVisible();
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(page.getByText('A nota não foi lançada.')).toBeVisible();
  expect(await api<any[]>('/api/v1/compras', { token: loja.token })).toHaveLength(0);
});

test.describe('no celular', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('conversa da IA: o + oferece câmera ou arquivo, e a conferência cabe na tela', async ({ page }) => {
    const loja = await novaEmpresa('ROUPAS');
    await ligar(loja.token);
    const nota = novaNota();
    const { foto } = await fotografar(page, nota);
    await preparar(nota.lida);
    await entrar(page, loja);
    await page.goto('/ia');
    await page.getByTitle(/^Enviar nota do fornecedor/).tap();
    await expect(page.getByRole('button', { name: 'Enviar imagem ou PDF' })).toBeVisible();
    await evidencia(page, 'ia-4-celular-anexar');
    const escolha = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Tirar foto da nota' }).tap();
    await (await escolha).setFiles([foto]);
    await page.getByRole('button', { name: 'Ler a nota' }).tap();
    await expect(page.getByText('Faltam conferir 3 pontos.')).toBeVisible();
    const item = page.getByRole('region', { name: 'Item 2' });
    await item.scrollIntoViewIfNeeded();
    await expect(page.getByAltText('Foto da nota')).toBeInViewport();
    const c = await item.boundingBox(); expect(c!.x).toBeGreaterThanOrEqual(0); expect(c!.x + c!.width).toBeLessThanOrEqual(390);
    await evidencia(page, 'ia-5-celular-conferencia');
  });
});
