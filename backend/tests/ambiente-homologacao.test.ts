/**
 * 11/12/2026 — Ambiente de homologação (plano nota 10, etapa 1.2).
 * Em homologação nada pode sair "de verdade": nem integração em produção, nem nota com
 * validade fiscal, nem cobrança real. E a URL local da Focus só vale fora de produção.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ehHomologacao, pedeAmbienteDeProducao } from '../src/lib/ambiente.js';
import { urlFocusHomologacao } from '../src/modules/integracoes/central/adaptadores.js';

test('homologação liga só com NEXUS_AMBIENTE=homologacao', () => {
  assert.equal(ehHomologacao({ NEXUS_AMBIENTE: 'homologacao' } as any), true);
  assert.equal(ehHomologacao({ NEXUS_AMBIENTE: ' Homologacao ' } as any), true);
  assert.equal(ehHomologacao({} as any), false);
  assert.equal(ehHomologacao({ NEXUS_AMBIENTE: 'producao' } as any), false);
});

test('integração pedindo produção é reconhecida em qualquer grafia', () => {
  assert.equal(pedeAmbienteDeProducao({ ambiente: 'PRODUCAO' }), true);
  assert.equal(pedeAmbienteDeProducao({ ambiente: 'producao' }), true);
  assert.equal(pedeAmbienteDeProducao({ environment: 'production' }), true);
  assert.equal(pedeAmbienteDeProducao({ ambiente: 'HOMOLOGACAO' }), false);
  assert.equal(pedeAmbienteDeProducao({ ambiente: 'sandbox' }), false);
  assert.equal(pedeAmbienteDeProducao({ token: 'producao' }), false, 'só campos de ambiente contam');
});

test('Focus local dos testes de tela: só localhost e nunca em produção', () => {
  const padrao = 'https://homologacao.focusnfe.com.br';
  assert.equal(urlFocusHomologacao({ FOCUS_NFE_URL_HOMOLOGACAO: 'http://localhost:3555', NODE_ENV: 'test' } as any), 'http://localhost:3555');
  assert.equal(urlFocusHomologacao({ FOCUS_NFE_URL_HOMOLOGACAO: 'http://localhost:3555', NODE_ENV: 'production' } as any), padrao);
  assert.equal(urlFocusHomologacao({ FOCUS_NFE_URL_HOMOLOGACAO: 'https://outro-site.com', NODE_ENV: 'test' } as any), padrao);
  assert.equal(urlFocusHomologacao({ NODE_ENV: 'test' } as any), padrao);
});

test('homologação: a Central recusa salvar integração em produção (antes de qualquer chamada externa)', {
  skip: process.env.RUN_PDV_DB_TEST !== '1',
}, async () => {
  const { garantirFixturePdv } = await import('./helpers/fixture-pdv.js');
  const { salvar } = await import('../src/modules/integracoes/central/central.service.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { empresaId, operadorId } = await garantirFixturePdv();
  const antes = process.env.NEXUS_AMBIENTE;
  process.env.NEXUS_AMBIENTE = 'homologacao';
  try {
    await assert.rejects(
      salvar(empresaId, operadorId, 'focusnfe', { ambiente: 'PRODUCAO', token: 'token-qualquer' }),
      (e: any) => e?.statusCode === 422 || e?.status === 422 || /homologação/.test(String(e?.message)),
    );
    const salvo = await prisma.integracaoExterno.findFirst({ where: { empresaId, tipo: 'FOCUS_NFE' as any } }).catch(() => null);
    assert.ok(!salvo || (salvo.config as any)?.ambiente !== 'PRODUCAO', 'nada foi gravado em produção');
  } finally {
    if (antes === undefined) delete process.env.NEXUS_AMBIENTE; else process.env.NEXUS_AMBIENTE = antes;
    await prisma.$disconnect();
  }
});
