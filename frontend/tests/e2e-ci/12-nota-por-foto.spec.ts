import { randomInt } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { api, cnpjDeTeste, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/**
 * Plano da IA, Fase 5: entrada pela foto da nota. A IA é um servidor local (gemini-local.mjs) que "erra" a
 * quantidade de um item: a tela marca, trava, e só lança depois de corrigir e conferir. Nota inventada.
 */
const IA_LOCAL = process.env.E2E_GEMINI_URL || 'http://localhost:3556';
const preparar = (leitura: unknown) => fetch(`${IA_LOCAL}/proxima`, { method: 'PUT', body: JSON.stringify(leitura) });

function novaNota() {
  const doc = cnpjDeTeste();
  const corpo = `352612${doc}55001000004521${1}${String(randomInt(1e8)).padStart(8, '0')}`;
  const s = [...corpo].reverse().reduce((t, d, i) => t + Number(d) * (2 + (i % 8)), 0) % 11;
  const chave = corpo + (s < 2 ? 0 : 11 - s);
  const lida = {
    documento: 'DANFE', notasDiferentes: false, chave, numero: '000.004.521', serie: '001', dataEmissao: '20/12/2026', emitenteDocumento: doc, emitenteNome: 'ATACADO MODELO LTDA', emitenteIe: null, destinatarioDocumento: null,
    itens: [
      { codigo: 'A1', ean: '7890000000161', descricao: 'ARROZ TIPO 1 5KG', ncm: '10063021', unidade: 'UN', quantidade: '16,0000', valorUnit: '25,0000', valorTotal: '250,00', desconto: null, ipi: null },
      { codigo: 'A2', ean: null, descricao: 'OLEO DE SOJA 900ML CX 12', ncm: '15079011', unidade: 'CX', quantidade: '2,0000', valorUnit: '90,0000', valorTotal: '180,00', desconto: null, ipi: null },
    ],
    produtos: '430,00', desconto: '0,00', frete: '20,00', seguro: '0,00', outras: '0,00', ipi: '0,00', st: '0,00', total: '450,00',
    duplicatas: [{ numero: '001', vencimento: '20/01/2027', valor: '450,00' }],
    duvidas: [{ campo: 'descricao', linha: 2, motivo: 'reflexo sobre o texto' }],
  };
  return { chave, doc, lida };
}

/** Desenha um DANFE de exemplo e fotografa a página: é a "foto" enviada no teste. */
async function fotografar(page: Page, n: ReturnType<typeof novaNota>, largura = 1240) {
  const aba = await page.context().newPage();
  await aba.setViewportSize({ width: largura, height: 1000 });
  const caixa = (t: string, v: string, l = 1) => `<div style="flex:${l};border:1px solid #333;padding:6px 8px"><small>${t}</small><br><b>${v}</b></div>`;
  const linhas = [['A1', 'ARROZ TIPO 1 5KG', 'UN', '10,0000', '25,0000', '250,00'], ['A2', 'OLEO DE SOJA 900ML CX 12', 'CX', '2,0000', '90,0000', '180,00']];
  await aba.setContent(`<body style="margin:0;background:#8a7f72;padding:34px"><div style="background:#fbfaf6;padding:36px;font:19px Arial;transform:rotate(-.6deg)">
    <div style="display:flex">${caixa('EMITENTE (EXEMPLO, SEM VALOR FISCAL)', 'ATACADO MODELO LTDA', 2)}${caixa('DANFE', 'NF-e nº 000.004.521 · Série 001')}</div>
    <div style="display:flex">${caixa('CHAVE DE ACESSO', n.chave.replace(/(\d{4})(?=\d)/g, '$1 '))}</div><div style="display:flex">${caixa('CNPJ', n.doc)}${caixa('EMISSÃO', '20/12/2026')}</div>
    <p><b>FATURA / DUPLICATA</b></p><div style="display:flex">${caixa('001', '20/01/2027 &nbsp; R$ 450,00')}</div>
    <p><b>DADOS DOS PRODUTOS</b></p><table style="width:100%;border-collapse:collapse" border="1" cellpadding="8"><tr>${['CÓD.', 'DESCRIÇÃO', 'UN', 'QTD', 'V. UNIT', 'V. TOTAL'].map((h) => `<th>${h}</th>`).join('')}</tr>${linhas.map((l) => `<tr>${l.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>
    <p><b>CÁLCULO DO IMPOSTO</b></p><div style="display:flex">${caixa('V. TOTAL PRODUTOS', '430,00')}${caixa('V. FRETE', '20,00')}${caixa('V. TOTAL DA NOTA', '450,00')}</div></div></body>`);
  const buffer = await aba.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await aba.close();
  return { name: 'nota.jpg', mimeType: 'image/jpeg', buffer };
}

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
  const foto = await fotografar(page, nota);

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
  const foto = await fotografar(page, nota);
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
