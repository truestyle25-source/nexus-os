import { test, expect, type Page } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';
import { preparar } from './apoio-nota';

/** A foto do cardápio vira os itens (plano da IA, Fase 6). A IA é o gemini-local.mjs; o cardápio é inventado. */
const linha = (grupo: string, nome: string, preco: string | null, mais: Record<string, unknown> = {}) => ({ grupo, nome, descricao: null, tamanho: null, preco, precoRiscado: null, porQuilo: false, vemPronto: false, ...mais });
const LIDO = {
  documento: 'CARDAPIO',
  itens: [
    linha('Lanches', 'X-Salada', '22,00', { descricao: 'Pão, carne, queijo e salada' }), linha('Lanches', 'X-Bacon', '26,50', { descricao: 'Pão, carne, queijo e bacon' }), linha('Lanches', 'Misto quente', null),
    linha('Pizzas', 'Calabresa', '35,00', { tamanho: 'P' }), linha('Pizzas', 'Calabresa', '48,00', { tamanho: 'M' }), linha('Pizzas', 'Calabresa', '62,00', { tamanho: 'G' }),
    linha('Pratos', 'Executivo do dia', '24,90', { precoRiscado: '29,90' }),
    linha('Bebidas', 'Coca-Cola lata 350ml', '7,00', { vemPronto: true }), linha('Bebidas', 'Suco de laranja', '10,00'),
  ],
  duvidas: [{ campo: 'preco', linha: 9, motivo: 'reflexo sobre o número' }],
};
async function fotografarCardapio(page: Page) {
  const aba = await page.context().newPage();
  await aba.setViewportSize({ width: 1100, height: 700 });
  const it = (n: string, p: string, d = '') => `<div style="display:flex;justify-content:space-between;margin-top:16px"><b>${n}</b><b>${p}</b></div><small>${d}</small>`;
  await aba.setContent(`<body style="margin:0;background:#4b3a2c;padding:36px"><div style="background:#f7efdc;padding:40px;font:22px Georgia;transform:rotate(-.7deg)"><h1 style="text-align:center;margin:0">Lanchonete Modelo</h1>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:56px"><div><h2>Lanches</h2>${it('X-Salada', '22,00', 'Pão, carne, queijo e salada')}${it('X-Bacon', '26,50', 'Pão, carne, queijo e bacon')}${it('Misto quente', '<span style="filter:blur(7px)">14,00</span>')}<h2>Pratos</h2>${it('Executivo do dia', '<s>29,90</s> 24,90')}</div>
    <div><h2>Pizzas <small>P · M · G</small></h2>${it('Calabresa', '35 · 48 · 62')}<h2>Bebidas</h2>${it('Coca-Cola lata 350ml', '7,00')}${it('Suco de laranja', '<span style="background:linear-gradient(90deg,#fff,#f7efdc)">10,00</span>')}</div></div></div></body>`);
  const buffer = await aba.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await aba.close();
  return { name: 'cardapio.jpg', mimeType: 'image/jpeg', buffer };
}
const ligar = (token: string) => api('/parametros', { metodo: 'PUT', token, corpo: { valores: { 'ia.cardapioPorFoto': true } } });
const produtos = async (token: string) => (await api<{ produtos: any[] }>('/produtos?limit=100', { token })).produtos;
const abrir = async (page: Page) => { await page.goto('/produtos'); await expect(novo(page)).toBeVisible(); };
const novo = (page: Page) => page.getByRole('button', { name: /^Novo Produto/ });

test('cardápio por foto: desligado não aparece; ligado, trava o que falta e cadastra uma vez só', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO');
  const bacon = await novoProduto(loja, { nome: 'X BACON', codigoBarras: '7890000000185', preco: 24, estoque: 0 });
  await entrar(page, loja);
  await abrir(page);
  await expect(page.getByRole('button', { name: 'Cardápio por foto' })).toHaveCount(0);

  await ligar(loja.token); await preparar(LIDO);
  const foto = await fotografarCardapio(page);
  // O cadastro pela foto fica em Produtos: em Mesas não aparece nem com a chave ligada.
  await page.goto('/mesas'); await page.getByRole('tab', { name: 'Cardápio e custo' }).or(page.getByRole('button', { name: 'Cardápio e custo' })).first().click();
  await expect(page.getByText('Custo e margem de cada prato')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cardápio por foto' })).toHaveCount(0);
  await abrir(page);
  await page.getByRole('button', { name: 'Cardápio por foto' }).click();
  await page.getByLabel('Fotos do cardápio').setInputFiles(foto);
  await expect(page.getByAltText('Página 1')).toBeVisible();
  await evidencia(page, 'fase6-1-escolher');
  await page.getByRole('button', { name: 'Ler o cardápio' }).click();
  await expect(page.getByText('Faltam conferir 9 itens.')).toBeVisible();
  await evidencia(page, 'fase6-2-conferir');
  const salvar = page.getByRole('button', { name: 'Salvar no cardápio' });
  await expect(salvar).toBeDisabled();

  // Item igual ao cadastrado: decide trocar o preço. Sem preço: não dá para marcar até digitar.
  const item = (nome: string) => page.getByRole('region', { name: nome });
  await item('X-Bacon').getByLabel('Já existe no cadastro').selectOption({ label: 'É “X BACON”: trocar o preço de R$ 24,00' }).catch(() => item('X-Bacon').getByLabel('Já existe no cadastro').selectOption(`PRECO|${bacon.id}`));
  await expect(item('Misto quente').getByText('Sem preço. Digite o preço ou tire o item da lista.')).toBeVisible();
  await expect(item('Misto quente').getByRole('button', { name: 'Conferi' })).toBeDisabled();
  await item('Misto quente').getByText(/Sem preço/).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await evidencia(page, 'fase6-3-travado');
  await item('Misto quente').getByLabel('Preço (R$)').fill('14');
  await expect(item('Misto quente').getByText(/Sem preço/)).toHaveCount(0);

  await page.getByRole('group', { name: 'Lanches' }).getByRole('button', { name: 'Conferi os 3 sem aviso' }).click();
  await page.getByRole('group', { name: 'Pizzas' }).getByRole('button', { name: 'Conferi os 3 sem aviso' }).click();
  await expect(page.getByText('Faltam conferir 3 itens.')).toBeVisible();
  await expect(item('Executivo do dia').getByText(/preço riscado de/)).toBeVisible();
  for (const n of ['Executivo do dia', 'Coca-Cola lata 350ml', 'Suco de laranja']) await item(n).getByRole('button', { name: 'Conferi' }).click();
  await expect(page.getByText('Tudo conferido.')).toBeVisible();
  // Mudou depois de conferido: volta a pedir.
  await item('Suco de laranja').getByLabel('Preço (R$)').fill('11,50');
  await expect(page.getByText('Falta conferir 1 item.')).toBeVisible(); await expect(salvar).toBeDisabled();
  await item('Suco de laranja').getByRole('button', { name: 'Conferi' }).click();
  await evidencia(page, 'fase6-4-conferido');
  expect(await produtos(loja.token)).toHaveLength(1);
  await salvar.dblclick();
  await expect(page.getByText('8 itens cadastrados.')).toBeVisible(); await expect(page.getByText('1 preço atualizado.')).toBeVisible();
  await evidencia(page, 'fase6-5-salvo');

  const lista = await produtos(loja.token);
  const preco = (n: string) => Number(lista.find((p) => p.nome === n)?.precoVenda);
  expect(lista).toHaveLength(9);
  expect([preco('X BACON'), preco('Misto quente'), preco('Calabresa G'), preco('Suco de laranja'), preco('Executivo do dia')]).toEqual([26.5, 14, 62, 11.5, 24.9]);

  // O item cadastrado pela foto já é vendido na mesa, sem precisar de estoque.
  await page.goto('/mesas');
  await page.getByRole('tab', { name: 'Salão' }).or(page.getByRole('button', { name: 'Salão' })).first().click();
  await page.getByRole('button', { name: 'Abrir mesa ou comanda' }).click();
  await page.getByPlaceholder('Número da mesa').fill('4');
  await page.getByRole('button', { name: 'Abrir', exact: true }).click();
  await page.getByRole('button', { name: '+ Pedido' }).click();
  await page.getByPlaceholder('Buscar no cardápio').fill('Misto');
  await page.getByRole('button', { name: /Misto quente/ }).click();
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page.getByRole('button', { name: 'Fechar conta no caixa' })).toBeEnabled();
});

test('cardápio por foto: papel que não é cardápio avisa e deixa tentar; outro ramo não tem', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO'); await ligar(loja.token);
  await entrar(page, loja); await abrir(page);
  await page.getByRole('button', { name: 'Cardápio por foto' }).click();
  await page.getByLabel('Fotos do cardápio').setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 estragado') });
  await expect(page.getByText('Não foi possível abrir este PDF. Envie outro arquivo ou uma foto.')).toBeVisible();
  await page.getByLabel('Fotos do cardápio').setInputFiles(await fotografarCardapio(page));
  await preparar({ ...LIDO, documento: 'OUTRO' });
  await page.getByRole('button', { name: 'Ler o cardápio' }).click();
  await expect(page.getByText(/não parece ser um cardápio/)).toBeVisible();
  await preparar(null);
  await page.getByRole('button', { name: 'Ler o cardápio' }).click();
  await expect(page.getByText(/indisponível agora/)).toBeVisible();
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(novo(page)).toBeVisible();
  expect(await produtos(loja.token)).toHaveLength(0);
  const mercado = await novaEmpresa('MERCADO');
  await expect(api('/cardapio/foto/situacao', { token: mercado.token })).rejects.toThrow(/403/);
});

test.describe('no celular', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('cardápio por foto: a foto fica à vista e nada passa da largura da tela', async ({ page }) => {
    const loja = await novaEmpresa('ALIMENTACAO'); await ligar(loja.token); await preparar(LIDO);
    const foto = await fotografarCardapio(page);
    await entrar(page, loja); await abrir(page);
    await page.getByRole('button', { name: 'Cardápio por foto' }).tap();
    await expect(page.getByRole('button', { name: 'Tirar foto' })).toBeVisible();
    await page.getByLabel('Fotos do cardápio').setInputFiles(foto);
    await page.getByRole('button', { name: 'Ler o cardápio' }).tap();
    await expect(page.getByText('Faltam conferir 9 itens.')).toBeVisible();
    const item = page.getByRole('region', { name: 'Executivo do dia' });
    await item.evaluate((e) => e.scrollIntoView({ block: 'end' }));
    await page.mouse.wheel(0, 160);
    await expect(page.getByAltText('Foto do cardápio')).toBeInViewport({ ratio: 0.3 });
    const c = await item.boundingBox(); expect(c!.x).toBeGreaterThanOrEqual(0); expect(c!.x + c!.width).toBeLessThanOrEqual(390);
    expect((await item.getByLabel('Nome', { exact: true }).boundingBox())!.width).toBeGreaterThan(200);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await page.waitForTimeout(300);
    await evidencia(page, 'fase6-6-celular');
  });
});
