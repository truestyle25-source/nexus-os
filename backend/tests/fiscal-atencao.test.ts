/**
 * Plano de melhoria, Fase 1 (fiscal), com o provedor SIMULADO (nenhuma nota real):
 *  1.2 painel "Notas que precisam de atenção" + "Tentar de novo" (consulta antes de reenviar);
 *  1.1 contingência offline registrada e efetivada na consulta;
 *  1.3 lacunas de numeração e inutilização (nunca de número usado);
 *  1.4 carta de correção só para NF-e autorizada;
 *  1.8 pacote do mês para o contador (.zip com XMLs e resumo).
 */
import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import JSZip from 'jszip';
import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { registerAuthentication } from '../src/middlewares/auth.js';
import { classificarErro } from '../src/lib/resposta-erro.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { fiscalRoutes } from '../src/modules/fiscal/fiscal.routes.js';
import { explicarMotivo } from '../src/modules/fiscal/fiscal-atencao.service.js';
import { definirProvedorFiscalDeTeste, type ProvedorFiscal } from '../src/modules/fiscal/nfce.service.js';

const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(process.env.DATABASE_URL ?? '');

test('fiscal: motivo da rejeição em português', () => {
  assert.match(explicarMotivo('Rejeição 778: Informado NCM inexistente')!, /NCM/);
  assert.match(explicarMotivo('Rejeicao: Certificado Transmissor vencido')!, /certificado/i);
  assert.match(explicarMotivo('Faltam dados fiscais: NCM de Café.')!, /dados fiscais/);
  assert.equal(explicarMotivo('algo que ninguém conhece'), null);
});

test('fiscal: atenção, contingência, inutilização, carta de correção e pacote do contador', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test' }, async () => {
  const chamadas: string[] = [];
  const consultas = new Map<string, any>();
  const simulado: ProvedorFiscal = {
    ambiente: 'HOMOLOGACAO', emitirAutomatico: false,
    async emitir() { throw new Error('não deveria reenviar às cegas'); },
    async consultar(ref) { chamadas.push(`consultar:${ref}`); return consultas.get(ref) ?? { situacao: 'nao_encontrado' }; },
    async cancelar() { return { situacao: 'rejeitado' }; },
    async inutilizar(modelo, d) { chamadas.push(`inutilizar:${modelo}:${d.cnpj}:${d.serie}:${d.numeroInicial}-${d.numeroFinal}`); return { situacao: 'autorizado', protocolo: '135260000000009', urlXml: 'https://homologacao.focusnfe.com.br/inut.xml' }; },
    async cartaCorrecao(ref, correcao) { chamadas.push(`cce:${ref}:${correcao.length}`); return { situacao: 'autorizado', sequencia: 1, urlXml: 'https://homologacao.focusnfe.com.br/cce.xml', urlPdf: 'https://homologacao.focusnfe.com.br/cce.pdf' }; },
    async baixarArquivo(url) { return url.includes('falha') ? null : Buffer.from(`<xml origem="${url}"/>`); },
  };
  const comFocus = new Set<string>();
  definirProvedorFiscalDeTeste((empresaId) => (comFocus.has(empresaId) ? simulado : null));

  const app = Fastify({ logger: false });
  app.setErrorHandler((error, request, reply) => { const r = classificarErro(error, request.id); return reply.status(r.status).send(r.corpo); });
  await app.register(jwt, { secret: process.env.JWT_SECRET || randomBytes(32).toString('hex') });
  await registerAuthentication(app);
  await app.register(fiscalRoutes);
  await app.ready();

  const suf = randomUUID().slice(0, 8);
  const empresas: string[] = [];
  const nova = async (nome: string) => {
    const empresa = await prisma.empresa.create({ data: { nome: `fis ${nome} ${suf}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(empresa.id);
    const gerente = await prisma.usuario.create({ data: { empresaId: empresa.id, nome: `Gerente ${nome}`, email: `fis-${nome}-${suf}@teste.local`, senhaHash: 'x', permissoes: { create: ['visualizar', 'criar', 'cancelar'].map((acao) => ({ modulo: 'fiscal', acao, permitido: true })) } } });
    return { empresa, gerente, h: { authorization: `Bearer ${app.jwt.sign({ id: gerente.id, empresaId: empresa.id, email: gerente.email })}` } };
  };
  const X = await nova('X');
  const Y = await nova('Y');
  comFocus.add(X.empresa.id);
  const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const doc = (E: typeof X, dados: Record<string, unknown>) => {
    const vendaId = `v${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    return prisma.fiscalDocumento.create({ data: { empresaId: E.empresa.id, vendaId, modelo: 'NFCE', ambiente: 'HOMOLOGACAO', referencia: `nx-${vendaId}`, ...dados } as any });
  };
  try {
    const rejeitada = await doc(X, { status: 'REJEITADO', mensagem: 'Rejeição 778: Informado NCM inexistente' });
    const semResposta = await doc(X, { status: 'DESCONHECIDO', mensagem: 'timeout' });
    const contingencia = await doc(X, { status: 'AUTORIZADO', numero: '2', serie: '1', chave: '1'.repeat(44), contingenciaOffline: true, contingenciaEfetivada: false, autorizadaEm: new Date(), urlXml: 'https://homologacao.focusnfe.com.br/2.xml' });
    const n1 = await doc(X, { status: 'AUTORIZADO', numero: '1', serie: '1', chave: '2'.repeat(44), autorizadaEm: new Date(), urlXml: 'https://homologacao.focusnfe.com.br/1.xml' });
    await doc(X, { status: 'CANCELADO', numero: '5', serie: '1', chave: '3'.repeat(44), autorizadaEm: new Date(), canceladaEm: new Date(), urlXml: 'https://homologacao.focusnfe.com.br/falha.xml' });
    const nfe = await doc(X, { modelo: 'NFE', status: 'AUTORIZADO', numero: '1', serie: '1', chave: '4'.repeat(44), autorizadaEm: new Date(), urlXml: 'https://homologacao.focusnfe.com.br/nfe1.xml' });
    await doc(Y, { status: 'REJEITADO', mensagem: 'de outra empresa' });

    // 1.2 painel
    const p = await app.inject({ method: 'GET', url: '/fiscal/pendencias', headers: X.h });
    assert.equal(p.statusCode, 200, p.body);
    const tipos = p.json().itens.map((i: any) => i.tipo).sort();
    assert.deepEqual(tipos, ['CONTINGENCIA', 'DESCONHECIDO', 'REJEITADO']);
    assert.match(p.json().itens.find((i: any) => i.tipo === 'REJEITADO').dica, /NCM/);
    assert.ok(!JSON.stringify(p.json()).includes('de outra empresa'), 'não mostra nota de outra empresa');

    // "Tentar de novo": consulta (nunca reenvia às cegas) o que estava sem resposta e a contingência.
    consultas.set(semResposta.referencia, { situacao: 'autorizado', numero: '3', serie: '1', chave: '5'.repeat(44) });
    consultas.set(contingencia.referencia, { situacao: 'autorizado', numero: '2', serie: '1', chave: '1'.repeat(44), contingenciaOffline: true, contingenciaEfetivada: true });
    consultas.set(rejeitada.referencia, { situacao: 'rejeitado', mensagem: 'Rejeição 778' });
    const r = await app.inject({ method: 'POST', url: '/fiscal/pendencias/tentar-de-novo', headers: X.h, payload: { ids: [semResposta.id, contingencia.id] } });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { tentadas: 2, resolvidas: 2, continuam: 0 });
    assert.equal((await prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: semResposta.id } })).status, 'AUTORIZADO');
    assert.equal((await prisma.fiscalDocumento.findUniqueOrThrow({ where: { id: contingencia.id } })).contingenciaEfetivada, true);
    assert.deepEqual((await app.inject({ method: 'GET', url: '/fiscal/pendencias', headers: X.h })).json().itens.map((i: any) => i.tipo), ['REJEITADO']);
    // Empresa sem provedor: "tentar de novo" avisa que falta conectar.
    assert.equal((await app.inject({ method: 'POST', url: '/fiscal/pendencias/tentar-de-novo', headers: Y.h, payload: {} })).statusCode, 503);

    // 1.3 lacunas: NFC-e série 1 tem 1, 2, 3 e 5 → falta o 4.
    const l = await app.inject({ method: 'GET', url: '/fiscal/inutilizacoes', headers: X.h });
    assert.deepEqual(l.json().lacunas, [{ modelo: 'NFCE', serie: '1', numeroInicial: 4, numeroFinal: 4 }]);
    const base = { modelo: 'NFCE', serie: '1', justificativa: 'Numero pulado por falha de comunicacao no caixa' };
    assert.equal((await app.inject({ method: 'POST', url: '/fiscal/inutilizacoes', headers: X.h, payload: { ...base, numeroInicial: 4, numeroFinal: 5 } })).statusCode, 409, 'nunca inutiliza número de nota que existe');
    assert.equal((await app.inject({ method: 'POST', url: '/fiscal/inutilizacoes', headers: X.h, payload: { ...base, justificativa: 'curta', numeroInicial: 4, numeroFinal: 4 } })).statusCode, 422);
    const inut = await app.inject({ method: 'POST', url: '/fiscal/inutilizacoes', headers: X.h, payload: { ...base, numeroInicial: 4, numeroFinal: 4 } });
    assert.equal(inut.statusCode, 200, inut.body);
    assert.equal(inut.json().status, 'AUTORIZADO');
    assert.ok(chamadas.some((c) => c === `inutilizar:NFCE:${String(X.empresa.cnpj).replace(/\D/g, '')}:1:4-4`), chamadas.join(' | '));
    assert.deepEqual((await app.inject({ method: 'GET', url: '/fiscal/inutilizacoes', headers: X.h })).json().lacunas, []);

    // 1.4 carta de correção
    const textoCce = 'Endereco de entrega correto: Rua das Flores, 123, Centro';
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/documentos/${n1.id}/carta-correcao`, headers: X.h, payload: { correcao: textoCce } })).statusCode, 409, 'NFC-e não tem CC-e');
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/documentos/${nfe.id}/carta-correcao`, headers: X.h, payload: { correcao: 'curta' } })).statusCode, 422);
    assert.equal((await app.inject({ method: 'POST', url: `/fiscal/documentos/${nfe.id}/carta-correcao`, headers: Y.h, payload: { correcao: textoCce } })).statusCode, 404, 'outra empresa não mexe');
    const cce = await app.inject({ method: 'POST', url: `/fiscal/documentos/${nfe.id}/carta-correcao`, headers: X.h, payload: { correcao: textoCce } });
    assert.equal(cce.statusCode, 200, cce.body);
    assert.equal(cce.json().sequencia, 1);
    assert.equal((await app.inject({ method: 'GET', url: `/fiscal/documentos/${nfe.id}/cartas-correcao`, headers: X.h })).json().length, 1);

    // 1.8 pacote do mês
    const z = await app.inject({ method: 'GET', url: `/fiscal/contador/${mes}`, headers: X.h });
    assert.equal(z.statusCode, 200, z.body);
    assert.equal(z.headers['content-type'], 'application/zip');
    const zip = await JSZip.loadAsync(z.rawPayload);
    const arquivos = Object.keys(zip.files).sort();
    assert.ok(arquivos.includes(`NFC-e/${'2'.repeat(44)}.xml`), arquivos.join(','));
    assert.ok(arquivos.includes(`NF-e/${'4'.repeat(44)}.xml`));
    assert.ok(arquivos.includes(`NF-e/cartas-de-correcao/${'4'.repeat(44)}-cce-1.xml`));
    assert.ok(arquivos.some((a) => a.startsWith('inutilizacoes/NFCE-serie1-4-4')));
    const resumo = await zip.file('resumo.csv')!.async('string');
    assert.match(resumo, /cancelada/);
    const leia = await zip.file('LEIA-ME.txt')!.async('string');
    // Faltam: o XML que a "Focus" não devolveu e os das notas cuja consulta não trouxe o endereço do XML.
    const faltando = Number(z.headers['x-arquivos-faltando']);
    assert.ok(faltando >= 1);
    assert.match(leia, new RegExp(`${faltando} arquivo\\(s\\) não puderam ser baixados`), 'avisa o XML que não veio');
    assert.match(leia, /canceladas\/3{44}\.xml/);
    assert.equal((await app.inject({ method: 'GET', url: '/fiscal/contador/2026-13', headers: X.h })).statusCode, 422);
  } finally {
    definirProvedorFiscalDeTeste(null);
    await prisma.fiscalCartaCorrecao.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.fiscalInutilizacao.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.fiscalEvento.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.fiscalDocumento.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.permissao.deleteMany({ where: { usuario: { empresaId: { in: empresas } } } });
    await prisma.usuario.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.empresa.deleteMany({ where: { id: { in: empresas } } });
    await app.close();
  }
});
