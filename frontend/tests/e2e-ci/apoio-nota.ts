import { randomInt } from 'node:crypto';
import type { Page } from '@playwright/test';
import { cnpjDeTeste } from './apoio';

/** Nota de compra inventada, para os testes da leitura por foto (specs 12 e 13). A IA é o gemini-local.mjs. */
const IA_LOCAL = process.env.E2E_GEMINI_URL || 'http://localhost:3556';
/** Diz à IA local qual será a próxima leitura; null = IA fora do ar. */
export const preparar = (leitura: unknown) => fetch(`${IA_LOCAL}/proxima`, { method: 'PUT', body: JSON.stringify(leitura) });

export function novaNota() {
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

/** Desenha um DANFE de exemplo e devolve a "foto" e o PDF dele (com quantas páginas pedir). */
export async function fotografar(page: Page, n: ReturnType<typeof novaNota>, paginasPdf = 1) {
  const aba = await page.context().newPage();
  await aba.setViewportSize({ width: 1240, height: 1000 });
  const caixa = (t: string, v: string, l = 1) => `<div style="flex:${l};border:1px solid #333;padding:6px 8px"><small>${t}</small><br><b>${v}</b></div>`;
  const linhas = [['A1', 'ARROZ TIPO 1 5KG', 'UN', '10,0000', '25,0000', '250,00'], ['A2', 'OLEO DE SOJA 900ML CX 12', 'CX', '2,0000', '90,0000', '180,00']];
  await aba.setContent(`<body style="margin:0;background:#8a7f72;padding:34px"><div style="background:#fbfaf6;padding:36px;font:19px Arial;transform:rotate(-.6deg)">
    <div style="display:flex">${caixa('EMITENTE (EXEMPLO, SEM VALOR FISCAL)', 'ATACADO MODELO LTDA', 2)}${caixa('DANFE', 'NF-e nº 000.004.521 · Série 001')}</div>
    <div style="display:flex">${caixa('CHAVE DE ACESSO', n.chave.replace(/(\d{4})(?=\d)/g, '$1 '))}</div><div style="display:flex">${caixa('CNPJ', n.doc)}${caixa('EMISSÃO', '20/12/2026')}</div>
    <p><b>FATURA / DUPLICATA</b></p><div style="display:flex">${caixa('001', '20/01/2027 &nbsp; R$ 450,00')}</div>
    <p><b>DADOS DOS PRODUTOS</b></p><table style="width:100%;border-collapse:collapse" border="1" cellpadding="8"><tr>${['CÓD.', 'DESCRIÇÃO', 'UN', 'QTD', 'V. UNIT', 'V. TOTAL'].map((h) => `<th>${h}</th>`).join('')}</tr>${linhas.map((l) => `<tr>${l.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>
    <p><b>CÁLCULO DO IMPOSTO</b></p><div style="display:flex">${caixa('V. TOTAL PRODUTOS', '430,00')}${caixa('V. FRETE', '20,00')}${caixa('V. TOTAL DA NOTA', '450,00')}</div></div>${'<div style="break-before:page;font:20px Arial">Continuação</div>'.repeat(paginasPdf - 1)}</body>`);
  const buffer = await aba.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  const pdf = await aba.pdf({ format: 'A4', printBackground: true, scale: 0.6 });
  await aba.close();
  return { foto: { name: 'nota.jpg', mimeType: 'image/jpeg', buffer }, pdf: { name: 'nota.pdf', mimeType: 'application/pdf', buffer: pdf } };
}
