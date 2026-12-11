/**
 * Gorjeta e entrega na NFC-e (orientação fiscal do Samuel, 04/12/2026):
 *  - gorjeta (taxa de serviço da mesa): item separado, CFOP da refeição, CST 40 (ou o CSOSN do Simples),
 *    PIS/COFINS 49, NCM 00; a nota soma tudo o que o cliente pagou;
 *  - acima de 10% da conta, a nota fica pendente (a gorjeta só sai da base do ICMS até 10%);
 *  - taxa de entrega: no frete dos itens (vFrete), presença 4 (entrega a domicílio), destinatário e
 *    endereço de entrega na nota; sem CPF ou sem endereço, a nota fica pendente dizendo o que falta.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { montarNfce } from '../src/modules/fiscal/nfce.service.js';

async function montar(regime: string) {
  const s = randomUUID().slice(0, 8);
  const cnpj = generateRandomValidCnpj();
  const empresa = await prisma.empresa.create({ data: { nome: `Fiscal ${s}`, cnpj, regimeTributario: regime } as any });
  const filial = await prisma.filial.create({ data: { empresaId: empresa.id, nome: 'Loja', cnpj, cidade: 'Curitiba', estado: 'PR' } as any });
  const produto = async (nome: string, preco: number, extra: Record<string, unknown> = {}, fiscal = true) => {
    const p = await prisma.produto.create({ data: { empresaId: empresa.id, nome, unidade: 'UN', custo: 1, precoVenda: preco, ncm: '21069090', controlaEstoque: false, ...extra } as any });
    if (fiscal) await prisma.produtoFiscal.create({ data: { empresaId: empresa.id, produtoId: p.id, cfopSaida: '5102', csosn: '102', cstIcms: '00', cstPis: '01', cstCofins: '01', origemMercadoria: 0,
      // Fase 2: regime normal com CST 00/01 precisa das alíquotas (sem elas a nota fica em "faltam dados" em vez de ser rejeitada).
      aliquotaIcms: 18, aliquotaPis: 0.65, aliquotaCofins: 3 } as any });
    return p;
  };
  const prato = await produto('Prato feito', 30);
  const suco = await produto('Suco', 8);
  const gorjeta = await produto('Taxa de serviço', 0, { sku: 'NXC-TAXA-SERVICO', ncm: null }, false);
  const frete = await produto('Taxa de entrega', 0, { sku: 'NXC-TAXA-ENTREGA', ncm: null }, false);
  const cliente = await prisma.cliente.create({ data: { empresaId: empresa.id, nome: 'Maria Cliente', documento: '52998224725' } as any });
  const venda = async (linhas: Array<[{ id: string }, number, number]>, clienteId?: string) => {
    const total = linhas.reduce((t, [, q, p]) => t + q * p, 0);
    const v = await prisma.venda.create({ data: { empresaId: empresa.id, filialId: filial.id, subtotal: total, total, status: 'FINALIZADA', formaPagamento: 'DINHEIRO', clienteId: clienteId ?? null } as any });
    for (const [p, q, preco] of linhas) await prisma.vendaItem.create({ data: { vendaId: v.id, produtoId: p.id, quantidade: q, preco, custoUnitario: 0, total: q * preco } as any });
    await prisma.vendaPagamento.create({ data: { vendaId: v.id, empresaId: empresa.id, forma: 'DINHEIRO', valor: total, ordem: 0 } as any });
    return v;
  };
  return { empresa, filial, prato, suco, gorjeta, frete, cliente, venda };
}

async function limpar(empresaId: string) {
  const del = async (f: () => Promise<unknown>) => { try { await f(); } catch { /* best effort */ } };
  await del(() => prisma.pedidoClube.deleteMany({ where: { empresaId } }));
  await del(() => prisma.vendaPagamento.deleteMany({ where: { empresaId } }));
  await del(() => prisma.vendaItem.deleteMany({ where: { venda: { empresaId } } }));
  await del(() => prisma.venda.deleteMany({ where: { empresaId } }));
  await del(() => prisma.cliente.deleteMany({ where: { empresaId } }));
  await del(() => prisma.produtoFiscal.deleteMany({ where: { empresaId } }));
  await del(() => prisma.produto.deleteMany({ where: { empresaId } }));
  await del(() => prisma.filial.deleteMany({ where: { empresaId } }));
  await del(() => prisma.empresa.delete({ where: { id: empresaId } }));
}

test('gorjeta da mesa entra na NFC-e como item separado (CFOP da refeição, CST 40 / CSOSN 400)', async () => {
  for (const regime of ['SIMPLES_NACIONAL', 'LUCRO_PRESUMIDO']) {
    const E = await montar(regime);
    try {
      const v = await E.venda([[E.prato, 2, 30], [E.suco, 1, 8], [E.gorjeta, 1, 6.8]]);
      const r = await montarNfce(E.empresa.id, v.id);
      assert.ok('nota' in r, JSON.stringify(r));
      const nota = (r as any).nota;
      assert.equal(nota.items.length, 3);
      const g = nota.items[2];
      assert.deepEqual(
        [g.descricao, g.cfop, g.codigo_ncm, g.valor_bruto, g.icms_situacao_tributaria, g.pis_situacao_tributaria, g.cofins_situacao_tributaria],
        ['Taxa de serviço (gorjeta)', '5102', '00', 6.8, regime === 'SIMPLES_NACIONAL' ? '400' : '40', '49', '49'],
      );
      const soma = nota.items.reduce((s: number, i: any) => s + i.valor_bruto - (i.valor_desconto ?? 0), 0);
      assert.equal(Math.round(soma * 100) / 100, 74.8, 'a nota soma tudo o que o cliente pagou');
      assert.equal(nota.formas_pagamento[0].valor_pagamento, 74.8, 'pagamento igual ao da venda');
      assert.equal(nota.presenca_comprador, 1);
      assert.equal(nota.modalidade_frete, 9);

      // Acima de 10%: pendente com o motivo.
      const alta = await E.venda([[E.prato, 1, 30], [E.gorjeta, 1, 6]]);
      const r2 = await montarNfce(E.empresa.id, alta.id);
      assert.ok('faltando' in r2 && r2.faltando.some((f) => /acima de 10%/.test(f)), JSON.stringify(r2));
    } finally {
      await limpar(E.empresa.id);
    }
  }
});

test('taxa de entrega vai no frete (vFrete), com destinatário e endereço de entrega', async () => {
  const E = await montar('SIMPLES_NACIONAL');
  try {
    const v = await E.venda([[E.prato, 1, 30], [E.suco, 1, 8], [E.frete, 1, 7]], E.cliente.id);
    await prisma.pedidoClube.create({ data: {
      empresaId: E.empresa.id, numero: 1, consumidorId: 'c', membroId: 'm', clienteId: E.cliente.id, filialId: E.filial.id, modalidade: 'ENTREGA', status: 'CONCLUIDO', pagamento: 'DINHEIRO',
      subtotal: 38, taxaEntrega: 7, total: 45, reservaAte: new Date(), vendaId: v.id,
      endereco: { logradouro: 'Rua das Flores', numero: '120', complemento: 'ap 3', bairro: 'Centro' },
    } as any });
    const r = await montarNfce(E.empresa.id, v.id);
    assert.ok('nota' in r, JSON.stringify(r));
    const nota = (r as any).nota;
    assert.equal(nota.items.length, 2, 'a taxa de entrega não vira item');
    const fretes = nota.items.map((i: any) => i.valor_frete ?? 0);
    assert.equal(Math.round(fretes.reduce((s: number, x: number) => s + x, 0) * 100) / 100, 7, 'frete = taxa de entrega');
    assert.equal(nota.modalidade_frete, 3, 'padrão: transporte próprio da loja');
    assert.equal(nota.presenca_comprador, 4, 'entrega a domicílio');
    assert.deepEqual(
      [nota.cpf_destinatario, nota.nome_destinatario, nota.logradouro_destinatario, nota.numero_destinatario, nota.complemento_destinatario, nota.bairro_destinatario, nota.municipio_destinatario, nota.uf_destinatario],
      ['52998224725', 'Maria Cliente', 'Rua das Flores', '120', 'ap 3', 'Centro', 'Curitiba', 'PR'],
    );
    assert.equal(nota.formas_pagamento[0].valor_pagamento, 45, 'pagamento inteiro na nota (frete incluído)');

    // Sem CPF do cliente: pendente dizendo o que falta.
    const sem = await prisma.cliente.create({ data: { empresaId: E.empresa.id, nome: 'Sem CPF' } as any });
    const v2 = await E.venda([[E.prato, 1, 30], [E.frete, 1, 7]], sem.id);
    await prisma.pedidoClube.create({ data: {
      empresaId: E.empresa.id, numero: 2, consumidorId: 'c', membroId: 'm', clienteId: sem.id, filialId: E.filial.id, modalidade: 'ENTREGA', status: 'CONCLUIDO', pagamento: 'DINHEIRO',
      subtotal: 30, taxaEntrega: 7, total: 37, reservaAte: new Date(), vendaId: v2.id, endereco: { logradouro: 'Rua A', numero: '1', bairro: 'B' },
    } as any });
    const r2 = await montarNfce(E.empresa.id, v2.id);
    assert.ok('faltando' in r2 && r2.faltando.some((f) => /CPF do cliente/.test(f)), JSON.stringify(r2));
  } finally {
    await limpar(E.empresa.id);
  }
});
