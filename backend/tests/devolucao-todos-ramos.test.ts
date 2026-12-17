/**
 * C-01 (Master Stress Lab 16/12): a tela Vendas oferece "Devolver" a todos os
 * ramos, mas a rota de devolução por item só abria no pacote Moda — mercado,
 * padaria, restaurante e rede recebiam 403. Decisão do Samuel (17/12): devolução
 * por item e vale-troca para todos os ramos.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modulosDoPlano, rotaNoPlano } from '../src/modules/assinatura/planos.js';

const ROTAS: Array<[string, string]> = [
  ['/vendas/v1/devolvivel', 'GET'],
  ['/vendas/v1/devolucao', 'POST'],
  ['/vales-troca/VT-ABC123', 'GET'],
];

for (const plano of ['ESSENCIAL', 'COMPLETO', 'REDE']) {
  for (const ramo of ['MERCADO', 'ALIMENTACAO', 'ROUPAS', 'OUTRO']) {
    test(`devolução e vale-troca liberados: plano ${plano}, ramo ${ramo}`, () => {
      const modulos = modulosDoPlano(plano, ramo);
      for (const [rota, metodo] of ROTAS) assert.equal(rotaNoPlano(modulos, rota, metodo), true, `${metodo} ${rota}`);
    });
  }
}

test('o que continua só no pacote Moda: grade, comissão, crediário e condicional', () => {
  const mercado = modulosDoPlano('COMPLETO', 'MERCADO');
  for (const rota of ['/produtos/p1/grade', '/relatorios/comissao', '/crediario/carteira', '/condicionais', '/pdv/vendedores']) {
    assert.equal(rotaNoPlano(mercado, rota, 'GET'), false, rota);
  }
});
