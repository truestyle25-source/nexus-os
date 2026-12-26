/**
 * Auditoria geral de dez/2026: dados bancários, concessão de acesso, LGPD, relatório financeiro,
 * financeiro por loja, compras simultâneas, cadastro de funcionário, relógio de ponto e extrato CSV.
 */
import { SEM_BANCO, montarLoja } from './helpers/auditoria-app.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { usuariosRoutes } from '../src/modules/usuarios/usuarios.routes.js';
import { fornecedoresRoutes } from '../src/modules/fornecedores/fornecedores.routes.js';
import { fornecedorFichaRoutes } from '../src/modules/fornecedores/fornecedor-ficha.routes.js';
import { lgpdRoutes } from '../src/modules/lgpd/lgpd.routes.js';
import { gestaoRoutes } from '../src/modules/gestao/gestao.routes.js';
import { comprasRoutes } from '../src/modules/compras/compras.routes.js';
import { rhRoutes } from '../src/modules/rh/rh.routes.js';
import { getFinanceiro } from '../src/modules/relatorios/relatorios.service.js';
import { juntarBatidas } from '../src/modules/rh/batidas-relogio.js';
import { lerCsv } from '../src/modules/fluxo-caixa/fluxo-caixa.service.js';
import { protegerParaAuditoria } from '../src/lib/dados-sensiveis.js';

let L: Awaited<ReturnType<typeof montarLoja>>;
before(async () => { if (!SEM_BANCO.skip) L = await montarLoja([usuariosRoutes, fornecedoresRoutes, fornecedorFichaRoutes, lgpdRoutes, gestaoRoutes, comprasRoutes, rhRoutes]); });
after(async () => { await L?.fechar(); });

test('A3: a trilha não guarda segredo nem dado bancário', () => {
  const r: any = protegerParaAuditoria('Fornecedor', { nome: 'X', chavePix: 'abc', banco: null, usuario: { senhaHash: 'h' }, lista: [{ conta: '1' }] });
  assert.deepEqual(r, { nome: 'X', chavePix: '(protegido)', banco: null, usuario: { senhaHash: '(protegido)' }, lista: [{ conta: '(protegido)' }] });
  assert.equal((protegerParaAuditoria('Financeiro', { conta: 'Aluguel' }) as any).conta, 'Aluguel', 'só fornecedor tem conta bancária');
});

test('A3: PIX do fornecedor só para quem administra fornecedores', SEM_BANCO, async () => {
  const f = await prisma.fornecedor.create({ data: { empresaId: L.empresaId, nome: 'Fornecedor', cnpj: '11222333000181', chavePix: 'PIX-RESERVADO', conta: 'CONTA-RESERVADA' } as any });
  const comum = await L.pessoa({}, ['fornecedores.visualizar', 'fornecedores.editar', 'usuarios.visualizar', 'usuarios.administrar', 'empresa.visualizar', 'configuracoes.visualizar']);
  assert.equal((await L.chamar(L.gerente, 'PUT', `/fornecedores/${f.id}`, { contato: 'Novo contato' })).s, 200);
  for (const url of ['/fornecedores', `/fornecedores/${f.id}`, `/api/v1/fornecedores/${f.id}/historico`, '/auditoria']) {
    const r = await L.chamar(comum, 'GET', url);
    assert.doesNotMatch(JSON.stringify(r.b), /RESERVAD/, `${url} ${r.s}`);
  }
  assert.match(JSON.stringify((await L.chamar(L.gerente, 'GET', `/fornecedores/${f.id}`)).b), /PIX-RESERVADO/);
  assert.doesNotMatch(JSON.stringify(await prisma.auditoria.findMany({ where: { empresaId: L.empresaId } })), /RESERVAD/);
});

test('A4: ninguém dá acesso que não tem, nem a si mesmo', SEM_BANCO, async () => {
  const p = ['usuarios.visualizar', 'usuarios.criar', 'usuarios.editar'];
  const rhAcessos = await L.pessoa({}, p);
  const colega = await L.pessoa({}, ['pdv.visualizar']);
  const fin = { modulo: 'financeiro', acao: 'visualizar', permitido: true };
  for (const alvo of [rhAcessos, colega]) assert.equal((await L.chamar(rhAcessos, 'PUT', `/usuarios/${alvo.id}/permissoes`, { permissoes: [fin] })).s, 403);
  assert.equal((await L.chamar(rhAcessos, 'PUT', `/usuarios/${colega.id}/cargo`, { cargo: 'GESTOR' })).s, 403);
  assert.equal((await L.chamar(rhAcessos, 'POST', '/usuarios', { nome: 'Novo', email: `novo-${L.suf}@teste.local`, senha: 'SenhaTeste123!', permissoes: [fin] })).s, 403);
  assert.equal(await prisma.permissao.count({ where: { usuarioId: { in: [rhAcessos.id, colega.id] }, modulo: 'financeiro' } }), 0);
  // Quem tem o poder continua conseguindo.
  const ok = await L.chamar(L.gerente, 'PUT', `/usuarios/${colega.id}/permissoes`, { permissoes: [{ modulo: 'pdv', acao: 'visualizar', permitido: true }, fin] });
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
});

test('A6: anonimizar apaga os dados da pessoa também da trilha', SEM_BANCO, async () => {
  const c = await prisma.cliente.create({ data: { empresaId: L.empresaId, nome: 'Titular Segredo', telefone: '48911112222', logradouro: 'Rua Segredo', numeroEndereco: '10', bairro: 'Segredo', cep: '86000000' } as any });
  await prisma.auditoria.create({ data: { empresaId: L.empresaId, usuarioId: L.gerente.id, acao: 'EDITAR', entidade: 'Cliente', entidadeId: c.id, valorAnterior: { nome: 'Titular Segredo', telefone: '48911112222' }, valorNovo: { logradouro: 'Rua Segredo' }, origem: 'MANUAL' } as any });
  const r = await L.chamar(L.gerente, 'POST', `/lgpd/clientes/${c.id}/anonimizar`, {});
  assert.equal(r.s, 200, JSON.stringify(r.b));
  const resto = JSON.stringify([await prisma.cliente.findUnique({ where: { id: c.id } }), await prisma.auditoria.findMany({ where: { empresaId: L.empresaId, entidadeId: c.id } })]);
  assert.doesNotMatch(resto, /Segredo|48911112222/);
});

test('A7 e B6: cancelado não soma; quem é de uma loja só mexe no financeiro dela', SEM_BANCO, async () => {
  const conta = (valor: number, filialId: string, status = 'PENDENTE') => prisma.financeiro.create({ data: { empresaId: L.empresaId, filialId, tipo: 'DESPESA', categoria: 'operacionais', descricao: `Conta ${valor}`, valor, status } as any });
  const minha = await conta(10, L.loja.id); const outra = await conta(700, L.lojaB.id); await conta(9000, L.loja.id, 'CANCELADO');
  const rel = await getFinanceiro({ empresaId: L.empresaId });
  assert.equal(rel.kpis.find((k) => k.label === 'Despesas')?.valor, 'R$ 710.00');
  const daLoja = await L.pessoa({ filialId: L.loja.id }, ['financeiro.visualizar', 'financeiro.criar', 'financeiro.editar', 'financeiro.cancelar']);
  const lista = JSON.stringify((await L.chamar(daLoja, 'GET', '/financeiro')).b);
  assert.ok(lista.includes(minha.id)); assert.ok(!lista.includes(outra.id));
  assert.equal((await L.chamar(daLoja, 'POST', `/financeiro/${outra.id}/baixa`, {})).s, 404);
  assert.equal((await prisma.financeiro.findUniqueOrThrow({ where: { id: outra.id } })).status, 'PENDENTE');
  assert.equal((await L.chamar(daLoja, 'POST', `/financeiro/${minha.id}/baixa`, {})).s, 200);
});

test('A5 e B5: receber, cancelar e editar a compra ao mesmo tempo', SEM_BANCO, async () => {
  const forn = await prisma.fornecedor.create({ data: { empresaId: L.empresaId, nome: 'Atacado', cnpj: '11444777000161' } as any });
  const p = await L.produto(10, 0); const q = await L.produto(10, 0);
  const itens = (produtoId: string) => [{ produtoId, quantidade: 5, valorUnit: 2 }];
  for (let i = 0; i < 8; i++) {
    const nova = await L.chamar(L.gerente, 'POST', '/compras', { fornecedorId: forn.id, filialId: L.loja.id, itens: itens(p.id) });
    assert.ok(nova.s <= 201, JSON.stringify(nova.b));
    const id = nova.b.id;
    const antes = [await L.saldo(p.id), await L.saldo(q.id)];
    const disputa = i % 2
      ? L.chamar(L.gerente, 'POST', `/compras/${id}/cancelar`, { motivo: 'cancelamento de teste' })
      : L.chamar(L.gerente, 'PUT', `/compras/${id}`, { fornecedorId: forn.id, filialId: L.loja.id, itens: itens(q.id) });
    const rs = await Promise.all([L.chamar(L.gerente, 'POST', `/compras/${id}/receber`, {}), disputa]);
    assert.ok(rs.every((r) => r.s < 500), JSON.stringify(rs));
    const c = await prisma.compra.findUniqueOrThrow({ where: { id }, include: { itens: true } });
    const entrou = [await L.saldo(p.id) - antes[0], await L.saldo(q.id) - antes[1]];
    const esperado = c.status === 'RECEBIDA' ? [p.id, q.id].map((x) => (c.itens.some((it) => it.produtoId === x) ? 5 : 0)) : [0, 0];
    assert.deepEqual(entrou, esperado, `${c.status} ${rs.map((r) => r.s)}`);
  }
});

test('B10: editar o funcionário muda só o que foi enviado', SEM_BANCO, async () => {
  const f = await prisma.funcionario.create({ data: { empresaId: L.empresaId, filialId: L.loja.id, nome: 'Maria', cpf: '52998224725', rg: '123', pis: '456', endereco: 'Rua A', observacoes: 'nota', salario: 2000 } as any });
  const r = await L.chamar(L.gerente, 'PUT', `/funcionarios/${f.id}`, { nome: 'Maria Silva', telefone: '43999990000' });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  const d: any = await prisma.funcionario.findUniqueOrThrow({ where: { id: f.id } });
  assert.deepEqual([d.nome, d.telefone, d.rg, d.pis, d.endereco, d.observacoes, Number(d.salario), d.filialId], ['Maria Silva', '43999990000', '123', '456', 'Rua A', 'nota', 2000, L.loja.id]);
});

test('A8: batida nova do relógio completa o dia sem apagar a anterior', () => {
  const h = (x: string) => new Date(`2026-12-10T${x}:00.000Z`);
  const nada = { entrada: null, saidaIntervalo: null, retornoIntervalo: null, saida: null };
  const manha = juntarBatidas(null, [h('11:00')]);
  assert.deepEqual(manha.batidas, { ...nada, entrada: h('11:00') });
  const tarde = juntarBatidas({ ...manha.batidas, origem: 'PONTO' }, [h('11:00'), h('20:00'), h('15:00'), h('16:00')]);
  assert.deepEqual(tarde.batidas, { entrada: h('11:00'), saidaIntervalo: h('15:00'), retornoIntervalo: h('16:00'), saida: h('20:00') });
  assert.equal(juntarBatidas({ ...tarde.batidas, origem: 'PONTO' }, [h('20:00')]).mudou, false, 'repetida não conta');
  // Correção do RH fica como está; a batida só ocupa campo vazio.
  const corrigido = { ...nada, entrada: h('10:30'), saidaIntervalo: h('15:00'), retornoIntervalo: h('16:00'), origem: 'MANUAL' };
  assert.deepEqual(juntarBatidas(corrigido, [h('20:00')]).batidas, { entrada: h('10:30'), saidaIntervalo: h('15:00'), retornoIntervalo: h('16:00'), saida: h('20:00') });
  assert.ok(juntarBatidas(corrigido, [h('10:45')]).inconsistencia);
});

test('Extrato CSV com ponto e vírgula dentro das aspas', () => {
  const [l] = lerCsv('data;descricao;valor\n10/12/2026;"Tarifa; pacote ""Pro""";-12,50\n');
  assert.deepEqual([l.descricao, l.valor], ['Tarifa; pacote "Pro"', -12.5]);
});
