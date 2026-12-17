/**
 * Fase 3 (A-05): Configurações › Segurança e Usuários tinha 49,7% de cobertura.
 * Perfis de acesso (travas contra escalada de privilégio, isolamento por empresa)
 * e sessões abertas (encerrar a própria, a de outro só com usuarios:editar, "sair dos outros").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma.js';
import { generateRandomValidCnpj } from '../src/domain/cnpj.js';
import { permissoesDoCargo } from '../src/lib/permissoes-catalogo.js';

const URL_TESTE = process.env.DATABASE_URL ?? '';
const BANCO_DE_TESTE = /@(localhost|127\.0\.0\.1):5432\/nexus_os_test/.test(URL_TESTE);
const SUF = Date.now().toString(36);

test('acesso: perfis e sessões', { skip: !BANCO_DE_TESTE && 'exige localhost:5432/nexus_os_test', timeout: 300_000 }, async (t) => {
  const { app } = await import('../src/server.js');
  await app.ready();
  const empresas: string[] = [];
  const novaEmpresa = async (nome: string) => {
    const e = await prisma.empresa.create({ data: { nome: `${nome} ${SUF}`, cnpj: generateRandomValidCnpj() } });
    empresas.push(e.id);
    return e;
  };
  const novoUsuario = async (empresaId: string, nome: string, cargo: 'GESTOR' | 'SUPERVISOR' | 'OPERADOR') => {
    const u = await prisma.usuario.create({ data: { empresaId, nome, email: `${nome.toLowerCase()}-${SUF}@teste.local`, senhaHash: 'x', cargo } });
    await prisma.permissao.createMany({ data: permissoesDoCargo(cargo).map((p) => ({ usuarioId: u.id, ...p, permitido: true })) as any });
    return u;
  };
  /** Token com jti e a linha de SessaoLogin correspondente (como o login faz). */
  const entrar = async (u: { id: string; empresaId: string; email: string }, rotulo: string) => {
    const jti = `j-${rotulo}-${SUF}`;
    const s = await prisma.sessaoLogin.create({ data: { empresaId: u.empresaId, usuarioId: u.id, jti, navegador: rotulo, expiraEm: new Date(Date.now() + 3_600_000) } });
    const token = app.jwt.sign({ id: u.id, empresaId: u.empresaId, email: u.email, jti, emitidoEmMs: Date.now() } as any);
    return { sessaoId: s.id, H: { authorization: `Bearer ${token}`, 'x-confirmar-valor-extra': '1' } };
  };

  try {
    const emp = await novaEmpresa('Acesso');
    const outra = await novaEmpresa('AcessoOutra');
    const gestor = await novoUsuario(emp.id, 'Gestora', 'GESTOR');
    const gestor2 = await novoUsuario(emp.id, 'Gestor2', 'GESTOR');
    const sup = await novoUsuario(emp.id, 'Supervisor', 'SUPERVISOR');
    const op = await novoUsuario(emp.id, 'Operador', 'OPERADOR');
    const gestorOutra = await novoUsuario(outra.id, 'GestorOutra', 'GESTOR');
    const G = await entrar(gestor, 'gestor-pc');
    const G2 = await entrar(gestor2, 'gestor2-pc');
    const S = await entrar(sup, 'sup-pc');
    const O = await entrar(op, 'op-pc');
    const X = await entrar(gestorOutra, 'outra-pc');

    const caixa = [{ modulo: 'pdv', acao: 'visualizar' }, { modulo: 'pdv', acao: 'criar' }];
    let perfilCaixa = '';

    await t.test('criar perfil: valida catálogo, nome repetido e permissão de quem cria', async () => {
      const ok = await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G.H, payload: { nome: 'Caixa da frente', permissoes: [...caixa, caixa[0]] } });
      assert.equal(ok.statusCode, 201, ok.body);
      perfilCaixa = ok.json().id;
      assert.equal((ok.json().permissoes as unknown[]).length, 2, 'repetida entra uma vez só');
      const inventada = await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G.H, payload: { nome: 'Inventado', permissoes: [{ modulo: 'pdv', acao: 'voar' }] } });
      assert.equal(inventada.statusCode, 422);
      assert.match(inventada.body, /desconhecida/);
      assert.equal((await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G.H, payload: { nome: 'Caixa da frente', permissoes: caixa } })).statusCode, 409);
      assert.equal((await app.inject({ method: 'POST', url: '/perfis-acesso', headers: O.H, payload: { nome: 'Do operador', permissoes: [] } })).statusCode, 403, 'operador não edita usuários');
      const aud = await prisma.auditoria.findFirst({ where: { empresaId: emp.id, entidade: 'PerfilAcesso', entidadeId: perfilCaixa } });
      assert.ok(aud, 'criação auditada');
    });

    await t.test('escalada: ninguém cria, edita ou aplica perfil com permissão que não tem', async () => {
      // Tira do gestor2 a permissão de excluir no financeiro: ele passa a não poder dá-la.
      await prisma.permissao.deleteMany({ where: { usuarioId: gestor2.id, modulo: 'financeiro', acao: 'excluir' } });
      const r = await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G2.H, payload: { nome: 'Financeiro total', permissoes: [{ modulo: 'financeiro', acao: 'excluir' }] } });
      assert.equal(r.statusCode, 403);
      assert.match(r.body, /financeiro:excluir/);
      const fin = await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G.H, payload: { nome: 'Financeiro total', permissoes: [{ modulo: 'financeiro', acao: 'excluir' }] } });
      assert.equal(fin.statusCode, 201);
      assert.equal((await app.inject({ method: 'PUT', url: `/usuarios/${op.id}/perfil-acesso`, headers: G2.H, payload: { perfilAcessoId: fin.json().id } })).statusCode, 403, 'gestor2 não aplica o que não tem');
      assert.equal((await app.inject({ method: 'PUT', url: `/perfis-acesso/${fin.json().id}`, headers: G2.H, payload: { nome: 'Financeiro total', permissoes: [{ modulo: 'financeiro', acao: 'excluir' }] } })).statusCode, 403);
      await prisma.perfilAcesso.delete({ where: { id: fin.json().id } });
    });

    await t.test('aplicar perfil: troca as permissões do usuário; ninguém troca o próprio', async () => {
      assert.equal((await app.inject({ method: 'PUT', url: `/usuarios/${gestor.id}/perfil-acesso`, headers: G.H, payload: { perfilAcessoId: perfilCaixa } })).statusCode, 403);
      const r = await app.inject({ method: 'PUT', url: `/usuarios/${op.id}/perfil-acesso`, headers: G.H, payload: { perfilAcessoId: perfilCaixa } });
      assert.equal(r.statusCode, 200, r.body);
      const perms = await prisma.permissao.findMany({ where: { usuarioId: op.id }, select: { modulo: true, acao: true } });
      assert.deepEqual(perms.map((p) => `${p.modulo}:${p.acao}`).sort(), ['pdv:criar', 'pdv:visualizar']);
      assert.equal((await prisma.usuario.findUnique({ where: { id: op.id } }))?.perfilAcessoId, perfilCaixa);
      // O operador perdeu o que não está no perfil (ex.: clientes).
      assert.equal((await app.inject({ method: 'GET', url: '/clientes', headers: O.H })).statusCode, 403);
    });

    await t.test('editar perfil reaplica a quem usa; quem usa o perfil não o edita', async () => {
      const novo = [...caixa, { modulo: 'clientes', acao: 'visualizar' }];
      const r = await app.inject({ method: 'PUT', url: `/perfis-acesso/${perfilCaixa}`, headers: G.H, payload: { nome: 'Caixa da frente', permissoes: novo } });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.json().usuariosAtualizados, 1);
      assert.equal(await prisma.permissao.count({ where: { usuarioId: op.id } }), 3);
      assert.notEqual((await app.inject({ method: 'GET', url: '/clientes', headers: O.H })).statusCode, 403, 'ganhou clientes:visualizar na hora');
      // gestor2 passa a usar o perfil (aplicado pela gestora) e tenta editá-lo.
      assert.equal((await app.inject({ method: 'PUT', url: `/usuarios/${gestor2.id}/perfil-acesso`, headers: G.H, payload: { perfilAcessoId: perfilCaixa } })).statusCode, 200);
      await prisma.permissao.createMany({ data: [{ usuarioId: gestor2.id, modulo: 'usuarios', acao: 'editar', permitido: true }, { usuarioId: gestor2.id, modulo: 'usuarios', acao: 'visualizar', permitido: true }] });
      const proprio = await app.inject({ method: 'PUT', url: `/perfis-acesso/${perfilCaixa}`, headers: G2.H, payload: { nome: 'Caixa da frente', permissoes: caixa } });
      assert.equal(proprio.statusCode, 403);
      assert.match(proprio.body, /Você usa este perfil/);
    });

    await t.test('excluir: recusa perfil em uso; outra empresa não enxerga nem mexe', async () => {
      assert.equal((await app.inject({ method: 'DELETE', url: `/perfis-acesso/${perfilCaixa}`, headers: G.H })).statusCode, 409);
      const lista = await app.inject({ method: 'GET', url: '/perfis-acesso', headers: X.H });
      assert.equal(lista.statusCode, 200);
      assert.ok(!lista.json().perfis.some((p: { id: string }) => p.id === perfilCaixa), 'outra empresa não vê o perfil');
      assert.equal((await app.inject({ method: 'DELETE', url: `/perfis-acesso/${perfilCaixa}`, headers: X.H })).statusCode, 404);
      assert.equal((await app.inject({ method: 'PUT', url: `/perfis-acesso/${perfilCaixa}`, headers: X.H, payload: { nome: 'Invadido', permissoes: [] } })).statusCode, 404);
      assert.equal((await app.inject({ method: 'PUT', url: `/usuarios/${op.id}/perfil-acesso`, headers: X.H, payload: { perfilAcessoId: perfilCaixa } })).statusCode, 404);
      const vazio = await app.inject({ method: 'POST', url: '/perfis-acesso', headers: G.H, payload: { nome: 'Sem uso', permissoes: [] } });
      assert.equal((await app.inject({ method: 'DELETE', url: `/perfis-acesso/${vazio.json().id}`, headers: G.H })).statusCode, 200);
      assert.equal(await prisma.perfilAcesso.count({ where: { id: vazio.json().id } }), 0);
    });

    await t.test('sessões: cada um vê as suas; encerrar a de outro exige usuarios:editar', async () => {
      const minhas = await app.inject({ method: 'GET', url: '/sessoes', headers: S.H });
      assert.equal(minhas.statusCode, 200);
      assert.deepEqual(minhas.json().map((s: { navegador: string; atual: boolean }) => [s.navegador, s.atual]), [['sup-pc', true]]);
      assert.ok(!('jti' in minhas.json()[0]), 'jti nunca sai na resposta');
      assert.equal((await app.inject({ method: 'GET', url: '/sessoes/empresa', headers: S.H })).statusCode, 403, 'supervisor não lista a empresa');
      const empresa = await app.inject({ method: 'GET', url: '/sessoes/empresa', headers: G.H });
      assert.equal(empresa.statusCode, 200);
      const nomes = empresa.json().map((s: { usuarioNome: string }) => s.usuarioNome);
      assert.ok(nomes.includes('Supervisor') && !nomes.includes('GestorOutra'), 'só sessões da própria empresa');
      // Supervisor tenta derrubar a gestora: negado.
      assert.equal((await app.inject({ method: 'POST', url: `/sessoes/${G.sessaoId}/encerrar`, headers: S.H })).statusCode, 403);
      // Outra empresa não encontra a sessão.
      assert.equal((await app.inject({ method: 'POST', url: `/sessoes/${S.sessaoId}/encerrar`, headers: X.H })).statusCode, 404);
      // Gestora derruba o supervisor: o token dele para de valer na hora.
      assert.equal((await app.inject({ method: 'POST', url: `/sessoes/${S.sessaoId}/encerrar`, headers: G.H })).statusCode, 200);
      assert.equal((await app.inject({ method: 'GET', url: '/sessoes', headers: S.H })).statusCode, 401);
      assert.equal((await app.inject({ method: 'POST', url: `/sessoes/${S.sessaoId}/encerrar`, headers: G.H })).statusCode, 404, 'já encerrada');
    });

    await t.test('sair dos outros aparelhos mantém a sessão atual', async () => {
      const celular = await entrar(gestor, 'gestor-celular');
      const tablet = await entrar(gestor, 'gestor-tablet');
      const r = await app.inject({ method: 'POST', url: '/sessoes/encerrar-outras', headers: G.H });
      assert.equal(r.statusCode, 200);
      assert.equal(r.json().encerradas, 2);
      assert.equal((await app.inject({ method: 'GET', url: '/sessoes', headers: G.H })).statusCode, 200, 'a atual continua');
      assert.equal((await app.inject({ method: 'GET', url: '/sessoes', headers: celular.H })).statusCode, 401);
      assert.equal((await app.inject({ method: 'GET', url: '/sessoes', headers: tablet.H })).statusCode, 401);
      // A própria pessoa encerra a própria sessão sem precisar de usuarios:editar.
      const opSessao = await app.inject({ method: 'POST', url: `/sessoes/${O.sessaoId}/encerrar`, headers: O.H });
      assert.equal(opSessao.statusCode, 200);
    });
  } finally {
    const usuarios = await prisma.usuario.findMany({ where: { empresaId: { in: empresas } }, select: { id: true } });
    const ids = usuarios.map((u) => u.id);
    await prisma.tokenRevogado.deleteMany({ where: { jti: { endsWith: `-${SUF}` } } });
    await prisma.sessaoLogin.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.auditoria.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.permissao.deleteMany({ where: { usuarioId: { in: ids } } });
    await prisma.usuario.updateMany({ where: { id: { in: ids } }, data: { perfilAcessoId: null } });
    await prisma.perfilAcesso.deleteMany({ where: { empresaId: { in: empresas } } });
    await prisma.usuario.deleteMany({ where: { id: { in: ids } } });
    await prisma.empresa.deleteMany({ where: { id: { in: empresas } } }).catch(() => undefined);
    await app.close();
  }
});
