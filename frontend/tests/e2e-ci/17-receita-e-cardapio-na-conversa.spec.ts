import { test, expect, type Page } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';
import { preparar } from './apoio-nota';

/** O + da conversa da IA também recebe a receita e o cardápio; o cardápio por foto fica também em Produtos. Tudo inventado. */
const RECEITA = {
  documento: 'RECEITA', variasReceitas: false, titulo: 'Pão caseiro', rendimento: '20 pães',
  itens: [{ nome: 'Farinha de trigo', quantidade: '1', unidade: 'kg' }], duvidas: [],
};
const prato = (nome: string, preco: string) => ({ grupo: 'Lanches', nome, descricao: null, tamanho: null, preco, precoRiscado: null, porQuilo: false, vemPronto: false });
const CARDAPIO = { documento: 'CARDAPIO', itens: [prato('X-Salada', '22,00'), prato('X-Bacon', '26,50')], duvidas: [] };
const ligar = (token: string, ...chaves: string[]) => api('/parametros', { metodo: 'PUT', token, corpo: { valores: Object.fromEntries(chaves.map((c) => [c, true])) } });
const produtos = async (token: string) => (await api<{ produtos: any[] }>('/produtos?limit=100', { token })).produtos;
const pergunta = (page: Page) => page.getByRole('group', { name: 'O que você enviou?' });
const anexo = (page: Page) => page.getByLabel('Foto, imagem ou PDF');
async function fotografar(page: Page, titulo: string, linhas: string[]) {
  const aba = await page.context().newPage();
  await aba.setViewportSize({ width: 800, height: 700 });
  await aba.setContent(`<body style="margin:0;background:#6b5644;padding:40px"><div style="background:#fffdf4;padding:44px;font:28px/48px Georgia"><b style="font-size:38px">${titulo}</b><br>${linhas.join('<br>')}</div></body>`);
  const buffer = await aba.screenshot({ type: 'jpeg', quality: 85 });
  await aba.close();
  return { name: `${titulo}.jpg`, mimeType: 'image/jpeg', buffer };
}

test('conversa da IA: a mesma foto pergunta o que é; receita e cardápio salvam e voltam à conversa', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  const pao = await novoProduto(loja, { nome: 'Pão caseiro', codigoBarras: '7890000000819', preco: 2, custo: 0, estoque: 0 });
  await novoProduto(loja, { nome: 'Farinha de trigo', codigoBarras: '7890000000826', preco: 10, custo: 5, estoque: 10, extra: { unidade: 'KG' } });
  const receita = await fotografar(page, 'Pão caseiro', ['1 kg de farinha de trigo', 'Rende 20 pães']);
  const cardapio = await fotografar(page, 'Cardápio', ['X-Salada 22,00', 'X-Bacon 26,50']);
  await entrar(page, loja); await page.goto('/ia');
  // Tudo desligado: não pergunta nada e diz onde ligar cada leitura.
  await anexo(page).setInputFiles(receita);
  await expect(page.getByText(/Para receita e cardápio, ligue em Configurações › IA\./)).toBeVisible();
  await expect(pergunta(page)).toHaveCount(0);

  await ligar(loja.token, 'ia.receitaPorFoto', 'ia.cardapioPorFoto');
  await anexo(page).setInputFiles(receita);
  await expect(pergunta(page).getByRole('button')).toHaveText(['Nota de compra', 'Receita (ficha técnica)', 'Cardápio (produtos e preços)', 'Cancelar']);
  await page.waitForTimeout(500); await evidencia(page, 'conversa-1-pergunta');
  // A nota continua desligada: explica. Cancelar só fecha a pergunta.
  await pergunta(page).getByRole('button', { name: 'Nota de compra' }).click();
  await expect(page.getByText(/A leitura de nota por foto está desligada/)).toHaveCount(2); await expect(pergunta(page)).toHaveCount(0);
  await anexo(page).setInputFiles(receita); await pergunta(page).getByRole('button', { name: 'Cancelar' }).click(); await expect(pergunta(page)).toHaveCount(0);

  await preparar(RECEITA);
  await anexo(page).setInputFiles(receita); await pergunta(page).getByRole('button', { name: /^Receita/ }).click();
  await expect(page.getByAltText('Página 1')).toBeVisible();
  await page.getByRole('button', { name: 'Ler a receita' }).click();
  await expect(page.getByText('Confira a receita com a foto')).toBeVisible();
  // "Usar outra foto" começa vazio: a primeira não volta sozinha.
  await page.getByRole('button', { name: 'Usar outra foto' }).click();
  await expect(page.getByRole('button', { name: 'Escolher foto ou PDF' })).toBeVisible(); await page.waitForTimeout(500);
  await expect(page.getByAltText('Página 1')).toHaveCount(0);
  await page.getByLabel('Fotos da receita').setInputFiles(receita); await page.getByRole('button', { name: 'Ler a receita' }).click();
  const quadro = page.getByRole('region', { name: 'Rendimento e custo' });
  await quadro.getByRole('button', { name: 'Pão caseiro', exact: true }).click();
  await quadro.getByLabel('Como é feito?').selectOption('FORNADA');
  const salvar = page.getByRole('button', { name: 'Salvar a ficha técnica' });
  await expect(salvar).toBeDisabled();
  await quadro.getByLabel('Quanto rende essa receita?').fill('20');
  await page.getByRole('region', { name: 'Farinha de trigo' }).getByRole('button', { name: 'Conferi', exact: true }).click();
  await quadro.getByRole('button', { name: 'Conferi a receita' }).click();
  await expect(page.getByText('Tudo conferido.')).toBeVisible();
  await page.waitForTimeout(300); await evidencia(page, 'conversa-2-receita');
  await salvar.dblclick();
  await expect(page.getByText('Ficha técnica salva.')).toBeVisible(); await expect(page.getByText('1 ingrediente.')).toBeVisible();
  await expect(page.getByPlaceholder('Fale ou digite...')).toBeVisible();
  const ficha = await api<any>(`/produtos/${pao.id}/kit`, { token: loja.token });
  expect(JSON.stringify(ficha)).toContain('Farinha de trigo');

  await preparar(CARDAPIO);
  await anexo(page).setInputFiles(cardapio); await pergunta(page).getByRole('button', { name: /^Cardápio/ }).click();
  await page.getByRole('button', { name: 'Ler o cardápio' }).click();
  await page.getByRole('button', { name: 'Conferi os 2 sem aviso' }).click();
  expect(await produtos(loja.token)).toHaveLength(2);
  await page.getByRole('button', { name: 'Salvar no cardápio' }).dblclick();
  await expect(page.getByText('2 itens cadastrados.')).toBeVisible();
  await page.waitForTimeout(500); await evidencia(page, 'conversa-3-resultado');
  expect(await produtos(loja.token)).toHaveLength(4);
  // Fechar no meio não salva nada.
  await anexo(page).setInputFiles(cardapio); await pergunta(page).getByRole('button', { name: /^Cardápio/ }).click();
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(page.getByText('O cardápio não foi salvo.')).toBeVisible();
  expect(await produtos(loja.token)).toHaveLength(4);
});

test('Produtos: cardápio por foto cadastra e atualiza a lista; desligado ou em outro ramo não aparece', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  await entrar(page, loja);
  const botao = page.getByRole('button', { name: 'Cardápio por foto' });
  const abrir = async () => { const r = page.waitForResponse(/cardapio-foto\/situacao/); await page.goto('/produtos'); expect((await r).status()).toBe(200); await expect(page.getByRole('button', { name: /^Novo Produto/ })).toBeVisible(); };
  await abrir(); await expect(botao).toHaveCount(0);
  await ligar(loja.token, 'ia.cardapioPorFoto'); await preparar(CARDAPIO);
  const foto = await fotografar(page, 'Cardápio', ['X-Salada 22,00', 'X-Bacon 26,50']);
  await abrir(); await expect(botao).toBeVisible(); await page.waitForTimeout(500); await evidencia(page, 'produtos-1-botao');
  await botao.click();
  await page.getByLabel('Fotos do cardápio').setInputFiles(foto); await page.getByRole('button', { name: 'Ler o cardápio' }).click();
  await page.getByRole('button', { name: 'Conferi os 2 sem aviso' }).click();
  await page.waitForTimeout(300); await evidencia(page, 'produtos-2-conferir');
  await page.getByRole('button', { name: 'Salvar no cardápio' }).click();
  await expect(page.getByText('2 itens cadastrados.')).toBeVisible();
  await expect(page.getByText('X-Bacon').first()).toBeVisible();
  await evidencia(page, 'produtos-3-lista');

  const mercado = await novaEmpresa('MERCADO'); await ligar(mercado.token, 'ia.cardapioPorFoto');
  expect(await api('/produtos/cardapio-foto/situacao', { token: mercado.token })).toMatchObject({ ligada: false });
});

test.describe('no celular', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('conversa da IA: tirar a foto da receita, escolher e conferir sem passar da tela', async ({ page }) => {
    const loja = await novaEmpresa('MERCADO'); await ligar(loja.token, 'ia.receitaPorFoto'); await preparar(RECEITA);
    const foto = await fotografar(page, 'Pão caseiro', ['1 kg de farinha de trigo', 'Rende 20 pães']);
    await entrar(page, loja); await page.goto('/ia');
    await page.getByTitle('Enviar foto, imagem ou PDF').tap();
    const escolha = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Tirar foto' }).tap();
    await (await escolha).setFiles([foto]);
    await expect(pergunta(page).getByRole('button')).toHaveText(['Nota de compra', 'Receita (ficha técnica)', 'Cancelar']);
    await expect(pergunta(page)).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(500); await evidencia(page, 'conversa-4-celular-pergunta');
    await pergunta(page).getByRole('button', { name: /^Receita/ }).tap();
    await page.getByRole('button', { name: 'Ler a receita' }).tap();
    const quadro = page.getByRole('region', { name: 'Rendimento e custo' });
    await expect(quadro).toBeVisible();
    const c = await quadro.boundingBox(); expect(c!.x).toBeGreaterThanOrEqual(0); expect(c!.x + c!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await page.waitForTimeout(300); await evidencia(page, 'conversa-5-celular-receita');
  });
  test('Produtos: o botão do cardápio por foto cabe na tela', async ({ page }) => {
    const loja = await novaEmpresa('ALIMENTACAO'); await ligar(loja.token, 'ia.cardapioPorFoto');
    await entrar(page, loja); await page.goto('/produtos');
    const c = await page.getByRole('button', { name: 'Cardápio por foto' }).boundingBox();
    expect(c!.x).toBeGreaterThanOrEqual(0); expect(c!.x + c!.width).toBeLessThanOrEqual(390);
    await page.waitForTimeout(500); await evidencia(page, 'produtos-4-celular');
  });
});
