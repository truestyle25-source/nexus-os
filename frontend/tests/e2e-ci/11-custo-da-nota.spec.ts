import { randomInt } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa, novoProduto } from './apoio';

/** Frete, IPI e ST no custo: cada empresa liga em Configurações › Estoque; desligado, o custo é o de sempre. */
test('custo da nota: a escolha feita na tela vale na próxima entrada', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  const p = await novoProduto(loja, { nome: 'Produto custo E2E', codigoBarras: '7890000000154', preco: 50, custo: 5, estoque: 0, extra: { politicaCusto: 'ULTIMO_CUSTO' } });
  const receber = async () => {
    const chave = `3526${Array.from({ length: 40 }, () => randomInt(10)).join('')}`;
    const xml = `<nfeProc><NFe><infNFe Id="NFe${chave}"><ide><mod>55</mod><serie>1</serie><nNF>77</nNF></ide><emit><CNPJ>11222333000181</CNPJ><xNome>Atacado E2E</xNome></emit><det nItem="1"><prod><cProd>A1</cProd><cEAN>SEM GTIN</cEAN><xProd>PRODUTO</xProd><uCom>UN</uCom><qCom>10</qCom><vUnCom>10</vUnCom><vProd>100.00</vProd></prod><imposto><ICMS><ICMS10><vICMSST>5.00</vICMSST></ICMS10></ICMS><IPI><IPITrib><vIPI>10.00</vIPI></IPITrib></IPI></imposto></det><total><ICMSTot><vProd>100.00</vProd><vFrete>20.00</vFrete><vNF>135.00</vNF></ICMSTot></total></infNFe></NFe><protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
    await api('/api/v1/compras/xml/importar', { token: loja.token, corpo: { xml, filialId: loja.filialId, receber: true, vinculos: [{ nItem: 1, produtoId: p.id, fator: 1 }] } });
    return Number((await api<any>(`/produtos/${p.id}`, { token: loja.token })).custo);
  };
  expect(await receber()).toBe(10);

  await entrar(page, loja);
  await page.goto('/configuracoes');
  await page.getByRole('tab', { name: 'Estoque', exact: true }).click();
  const chaves = ['Frete da compra no custo', 'IPI da nota no custo', 'ST da nota no custo'].map((n) => page.getByRole('switch', { name: n }));
  for (const c of chaves) { await expect(c).not.toBeChecked(); await c.click(); }
  await page.getByRole('button', { name: 'Salvar regras' }).click();
  await expect(page.getByRole('button', { name: 'Salvar regras' })).toBeDisabled();
  for (const c of chaves) await expect(c).toBeChecked();
  await chaves[1].scrollIntoViewIfNeeded();
  await evidencia(page, 'custo-da-nota');
  expect(await receber()).toBe(13.5);
});
