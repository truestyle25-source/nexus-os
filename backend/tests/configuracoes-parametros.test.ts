import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PARAMETROS, PARAMETRO_POR_CHAVE, MODELOS_POR_RAMO, validarValor, resolverValores, dentroDoHorario, divergenciaPct, padroes,
} from '../src/modules/parametros/catalogo.js';
import { senhaVencida } from '../src/modules/parametros/acesso-regras.js';
import { normalizarPermissoes, permissoesQueFaltam } from '../src/modules/usuarios/acesso.routes.js';
import { faixasComLimites, ALCADAS_DESCONTO } from '../src/modules/vendas/vendas.routes.js';

test('configurações: padrões são o comportamento de antes', () => {
  const p = padroes();
  assert.equal(p['pdv.descontoMaxOperadorPct'], 10);
  assert.equal(p['pdv.descontoMaxSupervisorPct'], 30);
  assert.equal(p['pdv.motivoCancelamentoMinimo'], 10);
  assert.equal(p['seguranca.sessaoHoras'], 8);
  assert.equal(p['seguranca.senhaTamanhoMinimo'], 8);
  assert.equal(p['seguranca.senhaValidadeDias'], 0);
  assert.equal(p['seguranca.horarioAcessoEquipe'], '');
  assert.equal(p['estoque.motivoAjusteObrigatorio'], false);
  assert.equal(p['financeiro.centroCustoObrigatorio'], false);
  assert.equal(p['rh.suspensaoMaximaDias'], 30);
  assert.equal(p['ia.limitePerguntasMes'], 0);
  // Faixas montadas com os padrões = tabela antiga.
  assert.deepEqual(faixasComLimites(10, 30).map((f) => f.ate), ALCADAS_DESCONTO.map((f) => f.ate));
});

test('configurações: chaves únicas e padrão sempre válido', () => {
  assert.equal(PARAMETRO_POR_CHAVE.size, PARAMETROS.length);
  for (const def of PARAMETROS) assert.ok(validarValor(def, def.padrao).ok, def.chave);
  for (const m of Object.values(MODELOS_POR_RAMO)) {
    for (const [k, v] of Object.entries(m.valores)) {
      const def = PARAMETRO_POR_CHAVE.get(k);
      assert.ok(def, `modelo usa chave inexistente ${k}`);
      assert.ok(validarValor(def!, v).ok, `modelo com valor inválido ${k}`);
    }
  }
});

test('configurações: validação recusa fora da faixa e aceita vírgula', () => {
  const desc = PARAMETRO_POR_CHAVE.get('pdv.descontoMaxOperadorPct')!;
  assert.deepEqual(validarValor(desc, '12,5'), { ok: true, valor: 12.5 });
  assert.equal(validarValor(desc, 101).ok, false);
  assert.equal(validarValor(desc, 'abc').ok, false);
  const susp = PARAMETRO_POR_CHAVE.get('rh.suspensaoMaximaDias')!;
  assert.equal(validarValor(susp, 31).ok, false); // CLT art. 474
  assert.equal(validarValor(susp, 2.5).ok, false);
  const hor = PARAMETRO_POR_CHAVE.get('seguranca.horarioAcessoEquipe')!;
  assert.deepEqual(validarValor(hor, ' 06:00 - 23:00 '), { ok: true, valor: '06:00-23:00' });
  assert.equal(validarValor(hor, '25:00-23:00').ok, false);
  assert.deepEqual(validarValor(hor, ''), { ok: true, valor: '' });
  const bool = PARAMETRO_POR_CHAVE.get('estoque.motivoAjusteObrigatorio')!;
  assert.equal(validarValor(bool, 'sim').ok, false);
});

test('configurações: filial vence empresa, empresa vence padrão; valor ruim no banco é ignorado', () => {
  const linhas = [
    { filialId: '', chave: 'pdv.descontoMaxOperadorPct', valor: 5 },
    { filialId: 'f1', chave: 'pdv.descontoMaxOperadorPct', valor: 15 },
    { filialId: 'f1', chave: 'financeiro.centroCustoObrigatorio', valor: true }, // não é por filial: ignorado
    { filialId: '', chave: 'pdv.motivoCancelamentoMinimo', valor: 'lixo' },
  ];
  assert.deepEqual(resolverValores(linhas)['pdv.descontoMaxOperadorPct'], { valor: 5, origem: 'empresa' });
  assert.deepEqual(resolverValores(linhas, 'f1')['pdv.descontoMaxOperadorPct'], { valor: 15, origem: 'filial' });
  assert.deepEqual(resolverValores(linhas, 'f2')['pdv.descontoMaxOperadorPct'], { valor: 5, origem: 'empresa' });
  assert.deepEqual(resolverValores(linhas, 'f1')['financeiro.centroCustoObrigatorio'], { valor: false, origem: 'padrao' });
  assert.deepEqual(resolverValores(linhas)['pdv.motivoCancelamentoMinimo'], { valor: 10, origem: 'padrao' });
});

test('configurações: horário de acesso, inclusive virando a meia-noite', () => {
  assert.equal(dentroDoHorario('', '03:00'), true);
  assert.equal(dentroDoHorario('06:00-23:00', '06:00'), true);
  assert.equal(dentroDoHorario('06:00-23:00', '23:00'), false);
  assert.equal(dentroDoHorario('06:00-23:00', '05:59'), false);
  assert.equal(dentroDoHorario('22:00-06:00', '23:30'), true);
  assert.equal(dentroDoHorario('22:00-06:00', '05:00'), true);
  assert.equal(dentroDoHorario('22:00-06:00', '12:00'), false);
});

test('configurações: divergência do inventário', () => {
  assert.equal(divergenciaPct([{ sistema: 100, contada: 100 }]), 0);
  assert.equal(divergenciaPct([{ sistema: 100, contada: 95 }, { sistema: 100, contada: 105 }]), 5);
  assert.equal(divergenciaPct([{ sistema: 0, contada: 3 }]), 100);
  assert.equal(divergenciaPct([{ sistema: 10, contada: null }]), 0);
});

test('configurações: senha vencida', () => {
  const agora = Date.parse('2026-12-04T12:00:00Z');
  assert.equal(senhaVencida(new Date('2026-01-01'), 0, agora), false);
  assert.equal(senhaVencida(new Date('2026-11-01'), 90, agora), false);
  assert.equal(senhaVencida(new Date('2026-08-01'), 90, agora), true);
  assert.equal(senhaVencida(null, 90, agora), false);
});

test('perfis de acesso: catálogo e trava contra dar o que não tem', () => {
  assert.deepEqual(normalizarPermissoes([{ modulo: 'vendas', acao: 'visualizar' }, { modulo: 'vendas', acao: 'visualizar' }]), [{ modulo: 'vendas', acao: 'visualizar' }]);
  assert.throws(() => normalizarPermissoes([{ modulo: 'nada', acao: 'visualizar' }]));
  assert.ok(normalizarPermissoes([{ modulo: 'pdv', acao: 'supervisor' }]).length === 1);
  assert.deepEqual(permissoesQueFaltam([{ modulo: 'rh', acao: 'editar' }, { modulo: 'pdv', acao: 'criar' }], [{ modulo: 'pdv', acao: 'criar' }]), ['rh:editar']);
});
