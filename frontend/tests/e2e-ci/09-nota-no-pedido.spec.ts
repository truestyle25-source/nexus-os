import { randomInt } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/**
 * Plano da IA, Fase 3: a nota (XML) dá baixa no pedido enviado, cadastra o produto que faltava e sugere o
 * preço novo, nos três ramos. Desligada, a tela é a de sempre; nenhum preço muda sem marcar.
 */
type Item = { codigo: string; ean?: string; nome: string; un: string; q: number; total: number };
const CNPJ = '11222333000181';
const nota = (itens: Item[]) => {
  const chave = `3526${Array.from({ length: 40 }, () => randomInt(10)).join('')}`;
  const total = itens.reduce((s, i) => s + i.total, 0).toFixed(2);
  return {
    name: 'nota.xml', mimeType: 'text/xml',
    buffer: Buffer.from(`<nfeProc><NFe><infNFe Id="NFe${chave}"><ide><mod>55</mod><serie>1</serie><nNF>4521</nNF><dhEmi>2026-12-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ}</CNPJ><xNome>Atacado E2E</xNome></emit>${itens.map((i, n) => `<det nItem="${n + 1}"><prod><cProd>${i.codigo}</cProd><cEAN>${i.ean ?? 'SEM GTIN'}</cEAN><xProd>${i.nome}</xProd><uCom>${i.un}</uCom><qCom>${i.q}</qCom><vUnCom>${i.total / i.q}</vUnCom><vProd>${i.total.toFixed(2)}</vProd></prod></det>`).join('')}<total><ICMSTot><vProd>${total}</vProd><vNF>${total}</vNF></ICMSTot></total><cobr><dup><nDup>001</nDup><dVenc>2027-01-28</dVenc><vDup>${total}</vDup></dup></cobr></infNFe></NFe><protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`),
  };
};

for (const ramo of ['MERCADO', 'ROUPAS', 'ALIMENTACAO'] as const) {
  test(`${ramo.toLowerCase()}: a nota dá baixa no pedido e o preço só muda com aceite`, async ({ page }) => {
    const loja = await novaEmpresa(ramo);
    const f = await api<any>('/fornecedores', { token: loja.token, corpo: { nome: 'Atacado E2E', cnpj: CNPJ, categoria: 'Outros', status: 'Ativo' } });
    const extra = { politicaCusto: 'ULTIMO_CUSTO' };
    const um = await novoProduto(loja, { nome: 'Produto um E2E', codigoBarras: '7890000000123', preco: 10, custo: 5, estoque: 0, extra });
    const dois = await novoProduto(loja, { nome: 'Produto dois E2E', codigoBarras: '7890000000130', preco: 8, custo: 4, estoque: 0, extra });
    // Feito em fornada com o "Produto um": 10 unidades por fornada, então o custo de cada uma vai de 0,50 para 0,60.
    const fornada = ramo === 'ALIMENTACAO' ? await novoProduto(loja, { nome: 'Bolinho E2E', codigoBarras: '7890000000147', preco: 2, custo: 0.5, estoque: 0 }) : null;
    if (fornada) {
      const { tipos } = await api<any>('/produtos/catalogos', { token: loja.token });
      await api(`/produtos/${fornada.id}`, { metodo: 'PUT', token: loja.token, corpo: { tipoProdutoId: tipos.find((t: any) => t.codigo === 'FABRICADO').id } });
      await api(`/produtos/${fornada.id}/kit`, { metodo: 'PUT', token: loja.token, corpo: { componentes: [{ produtoId: um.id, quantidade: 1 }], rendimento: 10 } });
    }
    const pedido = await api<any>('/compras', { token: loja.token, corpo: { filialId: loja.filialId, fornecedorId: f.id ?? f.fornecedor.id, itens: [{ produtoId: um.id, quantidade: 10, valorUnit: 5 }, { produtoId: dois.id, quantidade: 6, valorUnit: 4 }] } });
    await api(`/api/v1/compras/${pedido.id}/acao`, { token: loja.token, corpo: { acao: 'MARCAR_ENVIADA' } });
    const compras = () => api<any[]>('/api/v1/compras', { token: loja.token });
    const precoDe = async (id: string) => Number((await api<any>(`/produtos/${id}`, { token: loja.token })).precoVenda);
    const arquivo = nota([
      { codigo: 'A1', ean: '7890000000123', nome: 'PRODUTO UM', un: 'UN', q: 8, total: 48 },
      { codigo: 'A2', ean: '7890000000130', nome: 'PRODUTO DOIS', un: 'UN', q: 6, total: 30 },
      { codigo: 'A3', nome: 'PRODUTO TRES CX 12', un: 'CX', q: 1, total: 24 },
    ]);

    await entrar(page, loja);
    // Desligada (padrão): a conferência é a de sempre, sem pedido e sem cadastro na hora.
    const abrir = async () => {
      await page.goto('/compras');
      await page.getByRole('button', { name: 'Entrada por XML' }).click();
      await page.getByLabel('Arquivo XML').setInputFiles(arquivo);
      await expect(page.getByText('PRODUTO TRES CX 12')).toBeVisible();
    };
    await abrir();
    await expect(page.getByRole('button', { name: 'Dar entrada no estoque' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Pedido desta nota' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cadastrar produto novo' })).toHaveCount(0);

    await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'estoque.notaLigadaAoPedido': true } } });
    await abrir();
    const bloco = page.getByRole('region', { name: 'Pedido desta nota' });
    await expect(bloco.getByRole('radio', { name: /^Pedido/ })).toBeChecked();
    // O produto que não existe nasce aqui, já ligado à nota.
    await page.getByRole('button', { name: 'Cadastrar produto novo' }).click();
    const modal = page.getByRole('dialog', { name: 'Cadastrar produto da nota' });
    await modal.getByLabel('Nome do produto').fill('Produto três E2E');
    await modal.getByLabel('Quantos UN vêm em 1 CX').fill('12');
    await expect(modal.getByText('Custo nesta nota: R$ 2,00')).toBeVisible();
    await modal.getByLabel('Preço de venda (R$)').fill('4,50');
    await modal.getByRole('button', { name: 'Cadastrar produto', exact: true }).click();
    await expect(modal).toHaveCount(0);
    const diferencas = page.getByRole('region', { name: 'Diferenças entre o pedido e a nota' });
    const linha = (nome: string) => page.getByRole('listitem').filter({ hasText: nome });
    await expect(linha('Produto três E2E').getByText('Não estava no pedido')).toBeVisible();
    await expect(diferencas.getByText('Faltou 2 UN')).toBeVisible();
    await expect(linha('Produto dois E2E').getByText(/Preço mudou de R\$\s4,00 para R\$\s5,00/)).toBeVisible();
    // Seguir sem pedido tira a comparação; voltar ao pedido traz de novo.
    await bloco.getByRole('radio', { name: 'Seguir sem pedido' }).check();
    await expect(diferencas).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Dar entrada no estoque' })).toBeEnabled();
    await bloco.getByRole('radio', { name: /^Pedido/ }).check();
    await expect(diferencas).toBeVisible();
    await evidencia(page, `fase3-pedido-${ramo.toLowerCase()}`);
    await page.setViewportSize({ width: 390, height: 844 });
    const c = await bloco.boundingBox(); expect(c!.x + c!.width).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });

    const entrada = page.getByRole('button', { name: /^Dar entrada no pedido/ });
    await expect(entrada).toBeEnabled();
    await entrada.dblclick();
    await expect(page.getByText(/^Nota 4521 lançada no pedido .* O que não veio continua pendente\.$/)).toBeVisible();
    const depois = await compras();
    expect(depois.map((x) => [x.id, x.status])).toEqual([[pedido.id, 'PARCIAL']]);

    // Custo de 5 para 6 e de 4 para 5: sugere 12,00 e 10,00. Nada vem marcado.
    const precos = page.getByRole('region', { name: 'O custo subiu' });
    await expect(precos.getByLabel('Preço novo de Produto um E2E')).toHaveValue('12,00');
    await expect(precos.getByLabel('Preço novo de Produto dois E2E')).toHaveValue('10,00');
    if (fornada) {
      await expect(precos.getByLabel('Preço novo de Bolinho E2E')).toHaveValue('2,40');
      await expect(precos.getByRole('listitem').filter({ hasText: 'Bolinho E2E' }).getByText('Fornada', { exact: true })).toBeVisible();
    } else await expect(precos.getByText('Fornada', { exact: true })).toHaveCount(0);
    await expect(precos.getByRole('button', { name: 'Mudar preços' })).toBeDisabled();
    await precos.getByLabel('Preço novo de Produto um E2E').fill('5');
    await expect(precos.getByText('Fica igual ou abaixo do custo')).toBeVisible();
    await expect(precos.getByRole('button', { name: 'Mudar 1 preço' })).toBeDisabled();
    await precos.getByLabel('Preço novo de Produto um E2E').fill('12,90');
    await evidencia(page, `fase3-preco-${ramo.toLowerCase()}`);
    await page.setViewportSize({ width: 390, height: 844 });
    const campo = await precos.getByLabel('Preço novo de Produto dois E2E').boundingBox(); expect(campo!.x + campo!.width).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(await precoDe(um.id)).toBe(10);
    await precos.getByRole('button', { name: 'Mudar 1 preço' }).click();
    await expect(page.getByText(/Preços alterados: 1\.$/)).toBeVisible();
    expect([await precoDe(um.id), await precoDe(dois.id)]).toEqual([12.9, 8]);

    // A mesma nota não entra de novo.
    await abrir();
    await expect(page.getByText(/já foi lançada na compra/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Pedido desta nota' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Dar entrada no estoque' })).toBeDisabled();
  });
}
