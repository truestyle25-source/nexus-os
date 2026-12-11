import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

/** Endereço da API de teste (o CI sobe o backend em 3333). */
export const API = process.env.E2E_API_URL || 'http://localhost:3333';
export const SENHA = 'senha-e2e-123';

export type Empresa = { email: string; token: string; empresaId: string; filialId: string };

async function chamar<T>(caminho: string, opcoes: { metodo?: string; token?: string; corpo?: unknown } = {}): Promise<T> {
  for (let tentativa = 0; ; tentativa++) {
    const r = await fetch(`${API}${caminho}`, {
      method: opcoes.metodo ?? (opcoes.corpo ? 'POST' : 'GET'),
      headers: {
        ...(opcoes.corpo ? { 'content-type': 'application/json' } : {}),
        ...(opcoes.token ? { authorization: `Bearer ${opcoes.token}` } : {}),
        'x-nexus-app': '1',
      },
      body: opcoes.corpo ? JSON.stringify(opcoes.corpo) : undefined,
    });
    // O cadastro de empresa tem limite por IP (5 por minuto). Os testes respeitam o limite:
    // esperam o tempo que o servidor pede e tentam de novo (nunca desligam a proteção).
    if (r.status === 429 && tentativa < 3) {
      await new Promise((ok) => setTimeout(ok, (Number(r.headers.get('retry-after')) || 20) * 1000 + 500));
      continue;
    }
    const texto = await r.text();
    if (!r.ok) throw new Error(`${caminho} respondeu ${r.status}: ${texto.slice(0, 300)}`);
    return (texto ? JSON.parse(texto) : {}) as T;
  }
}

/** CNPJ com dígitos verificadores válidos (aleatório, só para o banco de teste). */
export function cnpjDeTeste(): string {
  const base = Array.from({ length: 8 }, () => Math.floor(Math.random() * 10)).concat([0, 0, 0, 1]);
  const dv = (nums: number[]) => {
    const pesos = nums.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = nums.reduce((s, n, i) => s + n * pesos[i], 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = dv(base);
  const d2 = dv([...base, d1]);
  return [...base, d1, d2].join('');
}

/** Cria uma empresa nova do ramo pedido (cada teste tem a sua). */
export async function novaEmpresa(ramo: 'MERCADO' | 'ROUPAS' | 'ALIMENTACAO', plano = 'COMPLETO', extra: Record<string, unknown> = {}): Promise<Empresa> {
  const email = `e2e-${ramo.toLowerCase()}-${randomUUID().slice(0, 8)}@nexus.test`;
  const cadastro = await chamar<{ token: string; usuario: { empresaId: string } }>('/auth/register-company', {
    corpo: { nomeEmpresa: `Loja E2E ${ramo}`, nome: 'Dona E2E', email, senha: SENHA, ramo, plano, aceiteTermos: true, ...extra },
  });
  const { filiais } = await chamar<{ filiais: Array<{ id: string }> }>('/filiais', { token: cadastro.token });
  return { email, token: cadastro.token, empresaId: cadastro.usuario.empresaId, filialId: filiais[0].id };
}

/** Produto com estoque na filial da empresa. */
export async function novoProduto(e: Empresa, dados: { nome: string; codigoBarras: string; preco: number; custo?: number; estoque?: number; extra?: Record<string, unknown> }) {
  const produto = await chamar<{ id: string }>('/produtos', {
    token: e.token,
    corpo: { nome: dados.nome, sku: `E2E-${dados.codigoBarras}`, codigoBarras: dados.codigoBarras, custo: dados.custo ?? dados.preco / 2, precoVenda: dados.preco, ...(dados.extra ?? {}) },
  });
  if (dados.estoque !== 0) {
    await chamar('/estoque/movimentar', {
      token: e.token,
      corpo: { produtoId: produto.id, filialId: e.filialId, quantidade: dados.estoque ?? 50, tipo: 'ENTRADA' },
    });
  }
  return produto;
}

export const api = chamar;

/** Entra pela tela de login, como a dona da loja. */
export async function entrar(page: Page, e: Empresa) {
  await page.goto('/login');
  await page.getByPlaceholder('seu@email.com').fill(e.email);
  await page.getByPlaceholder('••••••••').fill(SENHA);
  await page.getByRole('button', { name: 'Entrar no NEXUS OS' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
}

/** Abre o caixa no PDV (se ainda estiver fechado) com o fundo de troco informado. */
export async function abrirCaixa(page: Page, fundo = '100') {
  await page.goto('/pdv');
  await expect(page.getByPlaceholder(/Buscar produto por nome/)).toBeVisible();
  const abrir = page.getByRole('button', { name: /^Abrir caixa$/ });
  if (await abrir.count()) {
    await abrir.first().click();
    await page.getByRole('spinbutton').last().fill(fundo);
    await page.getByRole('button', { name: /^Abrir caixa$/ }).last().click();
    await expect(page.getByText('CAIXA ABERTO', { exact: true })).toBeVisible();
  }
}

/** Paga o que falta em dinheiro e finaliza a venda no PDV. */
export async function pagarEmDinheiroEFinalizar(page: Page, valor: string) {
  await page.getByLabel('Valor do pagamento').fill(valor);
  await page.getByRole('button', { name: /Adicionar/ }).click();
  await page.getByRole('button', { name: /Finalizar venda/ }).click();
  await expect(page.getByText('CUPOM DA VENDA')).toBeVisible();
}

/**
 * Print de evidência (docs/evidencias/evolucao-2026/): só quando E2E_EVIDENCIAS aponta para
 * uma pasta. No CI normal não grava nada.
 */
export async function evidencia(page: Page, nome: string) {
  const pasta = process.env.E2E_EVIDENCIAS;
  if (!pasta) return;
  await page.screenshot({ path: `${pasta}/${nome}.png`, fullPage: false });
}
