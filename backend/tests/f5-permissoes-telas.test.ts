/**
 * Fase 5 (C-10): as telas escondem abas/botões e deixam de pedir dados pelas permissões
 * abaixo (frontend/lib/permissoes.ts). Este teste prende o catálogo do servidor a elas:
 * o caixa não tem nenhuma; o gerente de filial tem só as de loja; o dono tem todas.
 * Nada aqui concede permissão a ninguém: só confere o que o catálogo já dá.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';
import { itensDoPedidoQr } from '../src/modules/comandas/alimentacao.service.js';

const doCargo = (c: Parameters<typeof permissoesDoCargo>[0]) => new Set(permissoesDoCargo(c).map((p) => `${p.modulo}:${p.acao}`));

// permissão que a tela exige → onde é usada
const USADAS_NAS_TELAS: Record<string, string> = {
  'financeiro:visualizar': 'Início (fluxo, DRE, ROI), Indicadores (DRE, ROI), Relatórios (Painel do dono, Financeiro, DRE, Rentabilidade) e Moda › Crediário',
  'rh:visualizar': 'Início (RH), Ponto (funcionários, relógio) e Relatórios (RH, DISC)',
  'automacao:criar': 'Alertas › Executar automação / Verificar compras paradas / Nova regra',
  'automacao:visualizar': 'Alertas › Regras',
  'alertas:editar': 'Alertas › Resolver / Dispensar / Reabrir',
  'empresa:visualizar': 'Configurações (empresa)',
  'usuarios:visualizar': 'Configurações (usuários) e Vendas (lista de vendedores)',
  'integracoes:visualizar': 'Configurações (integrações)',
  'api_publica:visualizar': 'Configurações (chaves da API)',
  'compras:visualizar': 'Gôndola › Sugestão de compra',
  'vendas:visualizar': 'Estoque › Curva ABC, Moda › Trocas/Comissão/Vendedores/Reposição',
  'empresa:administrar': 'Ajuda › Acesso do suporte (só o dono)',
  'empresa:editar': 'Início › Primeiros passos (guia de implantação)',
};

test('caixa (OPERADOR) não tem nenhuma das permissões que as telas passaram a exigir', () => {
  const caixa = doCargo('OPERADOR');
  for (const [p, onde] of Object.entries(USADAS_NAS_TELAS)) assert.equal(caixa.has(p), false, `${p} (${onde})`);
  assert.equal(caixa.has('relatorios:visualizar') || caixa.has('pdv:supervisor'), false, 'quebra de caixa');
  for (const p of ['pdv:visualizar', 'pdv:criar', 'estoque:visualizar', 'produtos:visualizar', 'alertas:visualizar']) assert.ok(caixa.has(p), p);
});

test('gerente de filial: vendas, compras e quebra sim; financeiro, RH, automação e dono não', () => {
  const g = doCargo('GERENTE');
  for (const p of ['vendas:visualizar', 'compras:visualizar', 'alertas:editar']) assert.ok(g.has(p), p);
  assert.ok(g.has('relatorios:visualizar') || g.has('pdv:supervisor'));
  for (const p of ['financeiro:visualizar', 'rh:visualizar', 'automacao:criar', 'empresa:administrar', 'empresa:editar', 'usuarios:visualizar']) assert.equal(g.has(p), false, p);
});

test('dono (GESTOR) tem tudo o que as telas exigem', () => {
  const d = doCargo('GESTOR');
  for (const [p, onde] of Object.entries(USADAS_NAS_TELAS)) assert.ok(d.has(p), `${p} (${onde})`);
});

test('painel do garçom: pedido do QR com itens fora do formato não derruba a tela', () => {
  assert.deepEqual(itensDoPedidoQr({}), []);
  assert.deepEqual(itensDoPedidoQr(null), []);
  assert.deepEqual(itensDoPedidoQr('x'), []);
  assert.deepEqual(itensDoPedidoQr([{ produtoId: 'a', quantidade: 1 }]), [{ produtoId: 'a', quantidade: 1 }]);
});
