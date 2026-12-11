import { test, expect } from '@playwright/test';
import { abrirCaixa, api, cnpjDeTeste, entrar, novaEmpresa, novoProduto, pagarEmDinheiroEFinalizar, evidencia } from './apoio';

/**
 * Nota fiscal: com a Focus NFe conectada em homologação e "emitir ao finalizar a
 * venda" ligado, a venda do PDV sai com NFC-e autorizada e o cupom traz a chave.
 *
 * No CI a "homologação da Focus" é o servidor local tests/e2e-ci/focus-homologacao-local.mjs
 * (FOCUS_NFE_URL_HOMOLOGACAO; o backend só aceita esse desvio fora de produção). O caminho do
 * NEXUS é o de verdade: montagem da nota, envio, gravação e cupom.
 */
test('nota: venda no PDV emite NFC-e automática e o cupom mostra a chave', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO', 'COMPLETO', { cnpj: cnpjDeTeste(), cidade: 'Londrina', estado: 'PR', inscricaoEstadual: '9012345678' });
  await api(`/empresas/${loja.empresaId}`, { metodo: 'PUT', token: loja.token, corpo: { regimeTributario: 'SIMPLES_NACIONAL' } });
  const feijao = await novoProduto(loja, { nome: 'Feijão E2E 1kg', codigoBarras: '7890000000048', preco: 8.5, estoque: 30 });
  await api(`/produtos/${feijao.id}/fiscal`, {
    metodo: 'PUT', token: loja.token,
    corpo: { ncm: '07133319', origemMercadoria: 0, cfopSaida: '5102', csosn: '102', cstPis: '49', cstCofins: '49' },
  });
  await api('/integracoes/central/focusnfe', {
    metodo: 'PUT', token: loja.token,
    corpo: { ambiente: 'HOMOLOGACAO', token: 'token-da-homologacao-local', emitirAutomatico: 'SIM' },
  });

  await entrar(page, loja);
  await abrirCaixa(page);
  const busca = page.getByPlaceholder(/Buscar produto por nome/);
  await busca.fill('7890000000048');
  await busca.press('Enter');
  await pagarEmDinheiroEFinalizar(page, '10');

  await expect(page.getByText(/NFC-e nº \d+/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Chave de acesso:')).toBeVisible();
  await expect(page.getByAltText('QR Code de consulta da NFC-e')).toBeVisible();
  await evidencia(page, '1-5-nota-nfce-autorizada-no-cupom');
});
