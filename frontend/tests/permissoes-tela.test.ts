// Fase 5 (C-10): as telas só pedem ao servidor o que o cargo pode usar.
// O catálogo de cada cargo é conferido no servidor (backend/tests/f5-permissoes-telas.test.ts);
// aqui ficam amostras fixas dos cargos, como em acesso-menu.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pode } from '../lib/permissoes';
import { exigePermissao, podeAcessar } from '../lib/acessoMenu';
const caixa = ['dashboard:visualizar', 'alertas:visualizar', 'ia:visualizar', 'pdv:visualizar', 'pdv:criar', 'pdv:editar',
  'clientes:visualizar', 'clientes:criar', 'produtos:visualizar', 'estoque:visualizar', 'ponto:proprio', 'metas:visualizar'];
const gerente = [...caixa, 'pdv:supervisor', 'vendas:visualizar', 'compras:visualizar', 'relatorios:visualizar', 'alertas:editar'];
const TELAS = ['financeiro:visualizar', 'rh:visualizar', 'automacao:criar', 'automacao:visualizar', 'alertas:editar',
  'empresa:visualizar', 'usuarios:visualizar', 'integracoes:visualizar', 'api_publica:visualizar',
  'compras:visualizar', 'vendas:visualizar', 'empresa:administrar'];
const dono = [...TELAS, ...gerente];

test('pode: sem lista (servidor fora) não esconde nada; com lista exige ao menos uma', () => {
  assert.equal(pode(null, 'financeiro:visualizar'), true);
  assert.equal(pode(undefined, 'financeiro:visualizar'), true);
  assert.equal(pode(['a:b'], 'c:d'), false);
  assert.equal(pode(['a:b'], 'c:d', 'a:b'), true);
});

test('caixa: painéis do Início, Alertas e Configurações ficam fora (o servidor recusaria)', () => {
  for (const p of ['financeiro:visualizar', 'rh:visualizar', 'automacao:criar', 'automacao:visualizar', 'alertas:editar',
    'empresa:visualizar', 'usuarios:visualizar', 'integracoes:visualizar', 'api_publica:visualizar',
    'compras:visualizar', 'vendas:visualizar', 'empresa:administrar']) {
    assert.equal(pode(caixa, p), false, p);
  }
  assert.equal(pode(caixa, 'relatorios:visualizar', 'pdv:supervisor'), false, 'quebra de caixa');
});

test('caixa mantém o que é dele: PDV, estoque (perdas), produtos, ponto próprio', () => {
  for (const p of ['pdv:visualizar', 'pdv:criar', 'estoque:visualizar', 'produtos:visualizar', 'ponto:proprio', 'alertas:visualizar']) {
    assert.equal(pode(caixa, p), true, p);
  }
});

test('gerente de filial: vê vendas/compras/quebras, não vê financeiro, RH nem automação', () => {
  for (const p of ['vendas:visualizar', 'compras:visualizar']) assert.equal(pode(gerente, p), true, p);
  assert.equal(pode(gerente, 'relatorios:visualizar', 'pdv:supervisor'), true);
  for (const p of ['financeiro:visualizar', 'rh:visualizar', 'automacao:criar', 'empresa:administrar']) assert.equal(pode(gerente, p), false, p);
});

test('dono (gestor) continua com tudo o que as telas pedem', () => {
  for (const p of ['financeiro:visualizar', 'rh:visualizar', 'automacao:criar', 'automacao:visualizar', 'alertas:editar',
    'empresa:visualizar', 'usuarios:visualizar', 'integracoes:visualizar', 'api_publica:visualizar', 'compras:visualizar',
    'vendas:visualizar', 'empresa:administrar']) {
    assert.equal(pode(dono, p), true, p);
  }
});

test('tela que exige cargo espera as permissões antes de abrir (sem chamadas recusadas)', () => {
  for (const rota of ['/financeiro', '/dre', '/rh', '/usuarios', '/compras']) assert.equal(exigePermissao(rota), true, rota);
  for (const rota of ['/', '/configuracoes', '/ajuda']) assert.equal(exigePermissao(rota), false, rota);
  assert.equal(podeAcessar('/financeiro', caixa), false);
});
