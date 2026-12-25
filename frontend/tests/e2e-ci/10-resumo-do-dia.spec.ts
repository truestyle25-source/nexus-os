import { test, expect } from '@playwright/test';
import { api, entrar, evidencia, novaEmpresa } from './apoio';

/**
 * Plano da IA, Fase 4: resumo curto do dia no WhatsApp. A tela mostra o resultado real do envio
 * (recusa, aceito, entregue, lido ou não entregue) e, desligado, continua como antes.
 */
test('resumo do dia: a tela mostra o que aconteceu com o envio', async ({ page }) => {
  const loja = await novaEmpresa('MERCADO');
  await entrar(page, loja);

  // Configurações: a opção nova nasce desligada e pode ser ligada pela tela.
  const valor = async () => JSON.stringify(await api<any>('/parametros', { token: loja.token })).match(/"chave":"ia\.resumoCurtoWhatsapp".*?"valor":(true|false)/)?.[1];
  expect(await valor()).toBe('false');
  await api('/parametros', { metodo: 'PUT', token: loja.token, corpo: { valores: { 'ia.resumoCurtoWhatsapp': true } } });
  expect(await valor()).toBe('true');

  await page.goto('/relatorios?aba=painel-dono');
  const painel = page.getByText('Envio automático por e-mail ou WhatsApp');
  if (!(await painel.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Painel do dono' }).click();
  await expect(painel).toBeVisible();
  await page.getByLabel('Canal').selectOption('WHATSAPP');
  await page.getByLabel('Destino').fill('43999990000');
  await page.getByRole('button', { name: 'Agendar' }).click();
  await expect(page.getByText('Envio salvo.')).toBeVisible();

  // Sem WhatsApp ligado: nada é dado como enviado.
  await page.getByRole('button', { name: 'Enviar agora' }).click();
  await expect(page.getByText(/^Não foi enviado: O WhatsApp Business não está conectado/)).toBeVisible();
  await expect(page.getByText('Resumo enviado.')).toHaveCount(0);
  const linha = page.getByRole('row').filter({ hasText: '43999990000' });
  await expect(linha).toContainText('O WhatsApp Business não está conectado');
  await evidencia(page, 'resumo-do-dia-nao-enviado');

  // O que a Meta informa depois (o servidor real é testado em backend/tests/fase4-resumo-dia).
  const [envio] = await api<any[]>('/painel-dono/envios', { token: loja.token });
  let entrega: { status: string; erro: string | null } | undefined;
  await page.route('**/painel-dono/envios', (r) => r.fulfill({ json: [{ ...envio, ultimoErro: null, ultimoEnvioEm: '2026-12-25T11:05:00.000Z', ...(entrega ? { entrega } : {}) }], headers: { 'access-control-allow-origin': 'http://localhost:3000', 'access-control-allow-credentials': 'true' } }));
  for (const [status, erro, texto] of [
    ['ENVIADA', null, '· aceito, esperando a entrega'], ['ENTREGUE', null, '· entregue'], ['LIDA', null, '· lido'],
    ['FALHOU', 'Erro 131026: Message undeliverable', '· não entregue (Erro 131026: Message undeliverable)'],
  ] as const) {
    entrega = { status, erro };
    await page.reload();
    if (!(await linha.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Painel do dono' }).click();
    await expect(linha).toContainText(texto);
  }
  // Sem a informação (desligado): a linha é a de sempre, só com a data.
  entrega = undefined;
  await page.reload();
  if (!(await linha.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Painel do dono' }).click();
  await expect(linha).toContainText('25/12/2026');
  await expect(linha).not.toContainText('entregue');
});
