import { test, expect, type Page } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto, type Empresa } from './apoio';
import { preparar } from './apoio-nota';

/** A foto da receita vira a ficha técnica (plano da IA, Fase 7). A IA é o gemini-local.mjs; a receita é inventada. */
const linha = (nome: string, quantidade: string | null, unidade: string | null) => ({ nome, quantidade, unidade });
const LIDO = {
  documento: 'RECEITA', variasReceitas: false, titulo: 'Pão francês', rendimento: '30 pães',
  itens: [linha('Farinha de trigo', '1', 'kg'), linha('Fermento biológico', '10', 'g'), linha('Sal', '20', 'g'), linha('Açúcar', '1/2', 'xícara'), linha('Melhorador', '8', 'g')],
  duvidas: [{ campo: 'quantidade', linha: 3, motivo: 'número rasurado' }],
};
async function fotografarReceita(page: Page) {
  const aba = await page.context().newPage();
  await aba.setViewportSize({ width: 800, height: 900 });
  await aba.setContent(`<body style="margin:0;background:#6b5644;padding:40px"><div style="background:repeating-linear-gradient(#fffdf4 0 43px,#b9cbe0 43px 44px);padding:44px 56px;font:italic 30px/44px 'Comic Sans MS',cursive;color:#23366b;transform:rotate(-1deg)">
    <b style="font-size:38px">Pão francês</b><br>1 kg de farinha de trigo<br>10 g de fermento biológico<br><s>25</s> 20 g de sal<br>1/2 xícara de açúcar<br>8 g de melhorador<br><br>Misturar, sovar 15 min, descansar 1 h.<br>Forno 200° por 18 min.<br><u>Rende 30 pães</u></div></body>`);
  const buffer = await aba.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await aba.close();
  return { name: 'receita.jpg', mimeType: 'image/jpeg', buffer };
}
const ligar = (token: string) => api('/parametros', { metodo: 'PUT', token, corpo: { valores: { 'ia.receitaPorFoto': true } } });
const produtos = async (token: string) => (await api<{ produtos: any[] }>('/produtos?limit=100', { token })).produtos;
const ficha = (token: string, id: string) => api<any>(`/produtos/${id}/kit`, { token });
const abrirCardapio = async (page: Page) => { await page.goto('/mesas'); await page.getByRole('tab', { name: 'Cardápio e custo' }).or(page.getByRole('button', { name: 'Cardápio e custo' })).first().click(); };
const item = (page: Page, nome: string) => page.getByRole('region', { name: nome, exact: true });
const conferi = (page: Page, nome: string) => item(page, nome).getByRole('button', { name: 'Conferi', exact: true }).click();
async function padaria(e: Empresa) {
  const kg = (nome: string, codigoBarras: string, custo: number, estoque: number) => novoProduto(e, { nome, codigoBarras, preco: custo * 2, custo, estoque, extra: { unidade: 'KG' } });
  const [pao, farinha, fermento, sal, acucar] = [await novoProduto(e, { nome: 'Pão francês', codigoBarras: '7890000000710', preco: 1, custo: 0, estoque: 0 }), await kg('Farinha de trigo', '7890000000727', 5, 10), await kg('Fermento seco', '7890000000734', 40, 1), await kg('Sal', '7890000000741', 2, 5), await kg('Açúcar cristal', '7890000000758', 4, 5)];
  return { pao, farinha, fermento, sal, acucar };
}
async function enviar(page: Page) {
  await page.getByLabel('Fotos da receita').setInputFiles(await fotografarReceita(page));
  await page.getByRole('button', { name: 'Ler a receita' }).click();
  await expect(page.getByText('Faltam conferir 5 ingredientes.')).toBeVisible();
}

test('receita por foto: sem o rendimento não salva; com ele, 30 pães baixam a receita inteira', async ({ page }) => {
  const loja = await novaEmpresa('ALIMENTACAO'); const p = await padaria(loja);
  await entrar(page, loja); await abrirCardapio(page);
  await expect(page.getByText('Custo e margem de cada prato')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Receita por foto' })).toHaveCount(0);

  await ligar(loja.token); await preparar(LIDO); await abrirCardapio(page);
  await page.getByRole('button', { name: 'Receita por foto' }).click();
  await enviar(page);
  const receita = item(page, 'Rendimento e custo'); const salvar = page.getByRole('button', { name: 'Salvar a ficha técnica' }); const marcarReceita = receita.getByRole('button', { name: 'Conferi a receita' });
  // O título lido só adianta a busca; quem escolhe o produto é a pessoa.
  await receita.getByRole('button', { name: 'Pão francês', exact: true }).click();
  await receita.getByLabel('Como é feito?').selectOption('FORNADA');
  await expect(receita.getByText('Na receita está escrito: “30 pães”. Confirme digitando o número.')).toBeVisible();
  await expect(receita.getByText('Quanto rende essa receita? Digite antes de salvar.')).toBeVisible();
  await expect(receita.getByLabel('Quanto rende essa receita?')).toHaveValue('');
  await expect(marcarReceita).toBeDisabled(); await expect(salvar).toBeDisabled();
  await page.waitForTimeout(400); await evidencia(page, 'fase7-1-sem-rendimento');
  await receita.getByLabel('Quanto rende essa receita?').fill('30');
  await expect(receita.getByText('Quanto rende essa receita? Digite antes de salvar.')).toHaveCount(0);

  // Xícara já vem na medida padrão, e o que a pessoa digita vale mais; ingrediente que não existe pede decisão; nome parecido precisa ser ligado.
  const acucar = item(page, 'Açúcar');
  await expect(acucar.getByLabel('Quantidade')).toHaveValue('100'); await expect(acucar.getByLabel('Unidade')).toHaveValue('g');
  await expect(acucar.getByText('Medida padrão: 1/2 xícara = 100 g. Confira.')).toBeVisible();
  await acucar.getByLabel('No estoque é').selectOption({ label: 'Açúcar cristal' });
  await expect(acucar.getByRole('button', { name: 'Conferi', exact: true })).toBeEnabled();
  await acucar.scrollIntoViewIfNeeded(); await page.waitForTimeout(600); await evidencia(page, 'fase7-2-xicara');
  await acucar.getByLabel('Quantidade').fill('90'); await acucar.getByLabel('Unidade').selectOption('g');
  await expect(acucar.getByText('Por unidade: 3 g')).toBeVisible(); await expect(acucar.getByRole('button', { name: 'Usar a medida padrão: 100 g' })).toBeVisible(); await expect(acucar.getByLabel('Quantidade')).toHaveValue('90');
  await item(page, 'Fermento biológico').getByLabel('No estoque é').selectOption({ label: 'Fermento seco' });
  await expect(item(page, 'Fermento biológico').getByText('Por unidade: 0,333 g')).toBeVisible();
  await item(page, 'Melhorador').getByLabel('No estoque é').selectOption({ label: 'Cadastrar como ingrediente novo' });
  await expect(item(page, 'Sal').getByText('Leitura incerta: número rasurado')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Conferi os 3 sem aviso' })).toBeVisible();
  for (const n of ['Farinha de trigo', 'Fermento biológico', 'Sal', 'Açúcar', 'Melhorador']) await conferi(page, n);
  await expect(page.getByText('Falta conferir o rendimento e o custo.')).toBeVisible(); await expect(salvar).toBeDisabled();
  // 5 + 0,40 + 0,04 + 0,36, dividido por 30.
  await expect(receita.getByText('R$ 0,1933')).toBeVisible(); await expect(receita.getByText('Há ingrediente sem custo')).toBeVisible();
  // 1000 + 10 + 20 + 90 + 8, dividido por 30.
  await expect(receita.getByText('37,6 g')).toBeVisible(); await expect(receita.getByText('Antes de assar ou fritar')).toBeVisible();
  await marcarReceita.click();
  await expect(page.getByText('Tudo conferido.')).toBeVisible();
  // Mudou o rendimento depois de conferido: tudo volta a pedir.
  await receita.getByLabel('Quanto rende essa receita?').fill('25'); await expect(page.getByText('Faltam conferir 5 ingredientes.')).toBeVisible();
  await receita.getByLabel('Quanto rende essa receita?').fill('30'); await expect(page.getByText('Tudo conferido.')).toBeVisible();
  await receita.evaluate((e) => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300); await evidencia(page, 'fase7-3-conferido');
  expect(await produtos(loja.token)).toHaveLength(5);
  await salvar.dblclick();
  await expect(page.getByText('Ficha técnica salva.')).toBeVisible(); await expect(page.getByText('5 ingredientes.')).toBeVisible(); await expect(page.getByText('1 cadastrado agora, sem custo nem saldo.')).toBeVisible();
  expect(await produtos(loja.token)).toHaveLength(6);

  // Na ficha do produto: a receita inteira, o rendimento e o custo de um pão. Produzir já sugere 30.
  const novo = (await produtos(loja.token)).find((x) => x.nome === 'Melhorador');
  await api('/estoque/movimentar', { token: loja.token, corpo: { produtoId: novo.id, filialId: loja.filialId, quantidade: 1, tipo: 'ENTRADA' } });
  await page.getByRole('link', { name: 'Ver em Produtos' }).click();
  await page.getByRole('tab', { name: 'Ficha técnica' }).or(page.getByRole('button', { name: 'Ficha técnica', exact: true })).first().click();
  await expect(page.getByLabel('Quanto rende essa receita?')).toHaveValue('30');
  await expect(page.getByLabel('Quantidade de Fermento seco')).toHaveValue('10');
  await page.waitForTimeout(400); await evidencia(page, 'fase7-4-ficha');
  await page.getByRole('button', { name: 'Produzir', exact: true }).click();
  await expect(page.getByLabel(/^Quantidade \(/)).toHaveValue('30');
  await page.getByRole('button', { name: 'Confirmar produção' }).click();
  await expect(page.getByText(/Produção de 30 registrada/)).toBeVisible();
  const itens = (await api<any>(`/produtos/${novo.id}/kit/candidatos`, { token: loja.token })).itens as Array<{ id: string; saldoTotal: number }>;
  const de = (id: string) => itens.find((x) => x.id === id)?.saldoTotal;
  expect([de(p.farinha.id), de(p.fermento.id), de(p.sal.id), de(p.acucar.id)]).toEqual([9, 0.99, 4.98, 4.91]);
});

test('receita por foto na ficha do produto: trocar a ficha pede aceite, e o rendimento pode ser corrigido à mão', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO'); const p = await padaria(loja);
  const tipos = (await api<any>('/produtos/catalogos', { token: loja.token })).tipos as Array<{ id: string; codigo: string }>;
  await api(`/produtos/${p.pao.id}`, { metodo: 'PUT', token: loja.token, corpo: { tipoProdutoId: tipos.find((t) => t.codigo === 'FABRICADO')!.id } });
  await api(`/produtos/${p.pao.id}/kit`, { metodo: 'PUT', token: loja.token, corpo: { componentes: [{ produtoId: p.farinha.id, quantidadePorKit: 0.05 }] } });
  await preparar({ ...LIDO, itens: LIDO.itens.slice(0, 1), duvidas: [] });
  await entrar(page, loja); await page.goto(`/produtos/${p.pao.id}`);
  await page.getByRole('tab', { name: 'Ficha técnica' }).or(page.getByRole('button', { name: 'Ficha técnica', exact: true })).first().click();
  // Desligado, a ficha técnica é a de sempre.
  await expect(page.getByLabel('Quantidade de Farinha de trigo')).toHaveValue('0,05');
  await expect(page.getByLabel('Quanto rende essa receita?')).toHaveCount(0); await expect(page.getByRole('button', { name: 'Receita por foto' })).toHaveCount(0);
  await ligar(loja.token); await page.reload();
  await page.getByRole('tab', { name: 'Ficha técnica' }).or(page.getByRole('button', { name: 'Ficha técnica', exact: true })).first().click();
  await expect(page.getByLabel('Quanto rende essa receita?')).toHaveValue('1');
  await page.getByRole('button', { name: 'Receita por foto' }).click();
  await page.getByLabel('Fotos da receita').setInputFiles(await fotografarReceita(page));
  // Papel errado e IA fora do ar avisam e deixam tentar de novo.
  await preparar({ ...LIDO, documento: 'OUTRO' }); await page.getByRole('button', { name: 'Ler a receita' }).click();
  await expect(page.getByText(/não parece ser uma receita/)).toBeVisible();
  await preparar(null); await page.getByRole('button', { name: 'Ler a receita' }).click(); await expect(page.getByText(/indisponível agora/)).toBeVisible();
  await preparar({ ...LIDO, itens: LIDO.itens.slice(0, 1), duvidas: [] }); await page.getByRole('button', { name: 'Ler a receita' }).click();
  const receita = item(page, 'Rendimento e custo');
  await receita.getByLabel('Quanto rende essa receita?').fill('40'); await receita.getByLabel('Como é feito?').selectOption('FORNADA');
  await expect(receita.getByText(/já tem ficha técnica com 1 ingrediente/)).toBeVisible();
  await receita.getByText('Trocar a ficha técnica atual por esta').click();
  await expect(receita.getByText(/já tem ficha técnica/)).toHaveCount(0);
  await receita.getByRole('button', { name: 'Conferi a receita' }).click(); await conferi(page, 'Farinha de trigo');
  await page.getByRole('button', { name: 'Salvar a ficha técnica' }).click();
  await expect(page.getByText(/Ficha técnica salva/)).toBeVisible();
  const rende = page.getByLabel('Quanto rende essa receita?'); await expect(rende).toHaveValue('40');
  await rende.fill('0'); await expect(page.getByText('Informe uma quantidade maior que zero.')).toBeVisible();
  await rende.fill('50'); await page.getByRole('button', { name: 'Salvar composição' }).click();
  await expect.poll(async () => (await ficha(loja.token, p.pao.id)).kit.rendimentoReceita).toBe(50);
  expect((await ficha(loja.token, p.pao.id)).componentes[0].quantidade).toBe(1);
});

test.describe('no celular', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('receita por foto: a foto fica à vista e nada passa da largura da tela', async ({ page }) => {
    const loja = await novaEmpresa('ALIMENTACAO'); await ligar(loja.token); await padaria(loja); await preparar(LIDO);
    await entrar(page, loja); await abrirCardapio(page);
    await page.getByRole('button', { name: 'Receita por foto' }).tap();
    await expect(page.getByRole('button', { name: 'Tirar foto' })).toBeVisible();
    await enviar(page);
    const receita = item(page, 'Rendimento e custo');
    await receita.getByRole('button', { name: 'Pão francês', exact: true }).tap();
    await receita.getByLabel('Quanto rende essa receita?').fill('30'); await receita.getByLabel('Como é feito?').selectOption('FORNADA');
    await expect(receita.getByText('Custo por unidade')).toBeVisible();
    await receita.getByLabel('Como é feito?').evaluate((e) => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(400); await evidencia(page, 'fase7-5-celular-receita');
    const c = item(page, 'Fermento biológico');
    await c.evaluate((e) => e.scrollIntoView({ block: 'end' })); await page.mouse.wheel(0, 160); await page.waitForTimeout(400);
    await expect(page.getByAltText('Foto da receita')).toBeInViewport({ ratio: 0.3 });
    const caixa = await c.boundingBox(); expect(caixa!.x).toBeGreaterThanOrEqual(0); expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await evidencia(page, 'fase7-6-celular-ingrediente');
  });
});
