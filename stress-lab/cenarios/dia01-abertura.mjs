// DIA 01 — Abertura das empresas: cadastros, usuários, funcionários, produtos,
// fornecedores, clientes e estoque inicial. Tudo pela API real.
import { chamar, entrar, ligarDuasEtapas, Ator } from '../lib/api.mjs';
import { registrar } from '../lib/eventos.mjs';
import { EMPRESAS, nomePessoa, ean13, emailDe, escolher, inteiro } from '../lib/dados.mjs';

export const DIA = 1;
const D = '2027-01-01'; // calendário virtual do laboratório
export const DATA = D;

export async function executar(estado) {
  estado.empresas ??= {};
  // as 5 empresas abrem ao mesmo tempo, cada uma com sua sequência de cadastros
  await Promise.all(EMPRESAS.map((e) => abrirEmpresa(e, estado)));
}

async function abrirEmpresa(def, estado) {
  const ctx = { dataSimulada: D };
  const emp = (estado.empresas[def.chave] ??= { chave: def.chave, nome: def.nome, def, atores: [], filiais: [], produtos: [], fornecedores: [], clientes: [], funcionarios: [] });
  const empresaRef = { chave: def.chave };

  // 1. Cadastro da empresa (o dono é o primeiro gerente/administrador da equipe)
  const donoDef = def.equipe[0];
  const dono = new Ator({ empresa: empresaRef, nome: nomePessoa(), email: emailDe(def, donoDef.papel, 1), papel: donoDef.papel });
  dono._senha = estado.senha; dono._def = donoDef; donoDef._ator = dono;
  const reg = await chamar(null, 'POST', '/auth/register-company', {
    nomeEmpresa: def.nome, nome: dono.nome, email: dono.email, senha: estado.senha, ramo: def.ramo, plano: def.plano, aceiteTermos: true, cidade: 'Londrina', estado: 'PR',
  }, { ...ctx, empresa: def.chave, usuario: dono.nome, modulo: 'empresa', operacao: 'Cadastrar empresa' });
  if (!reg.ok) return;
  dono.token = reg.dados.token; dono.usuarioId = reg.dados.usuario?.id; emp.empresaId = reg.dados.usuario?.empresaId ?? reg.dados.empresa?.id;
  emp.atores.push(dono);
  // o NEXUS exige 2 etapas para gerentes antes de qualquer outra tela
  await ligarDuasEtapas(dono, { ...ctx });

  // 2. Filiais: usa a que o cadastro criou e cria as demais
  const fl = await chamar(dono, 'GET', '/filiais', undefined, { ...ctx, modulo: 'empresa', operacao: 'Listar filiais' });
  const existentes = Array.isArray(fl.dados) ? fl.dados : fl.dados?.filiais ?? [];
  for (let i = 0; i < def.filiais.length; i++) {
    const nome = def.filiais[i];
    if (existentes[i]) {
      const r = await chamar(dono, 'PUT', `/filiais/${existentes[i].id}`, { nome }, { ...ctx, modulo: 'empresa', operacao: `Renomear filial para ${nome}` });
      emp.filiais.push({ id: existentes[i].id, nome: r.ok ? nome : existentes[i].nome });
    } else {
      const r = await chamar(dono, 'POST', '/filiais', { empresaId: emp.empresaId, nome, cidade: 'Londrina', estado: 'PR' }, { ...ctx, modulo: 'empresa', operacao: `Criar filial ${nome}`, filial: nome });
      if (r.ok) emp.filiais.push({ id: r.dados.id, nome });
    }
  }
  if (!emp.filiais.length) { registrar({ ...ctx, empresa: def.chave, modulo: 'empresa', operacao: 'Abertura interrompida: nenhuma filial disponível', status: 'ERRO' }); return; }
  dono.filial = emp.filiais[0];

  // 3. Categorias, fornecedores e clientes
  const categorias = {};
  for (const cat of Object.keys(def.categorias)) {
    const r = await chamar(dono, 'POST', '/categorias', { nome: cat }, { ...ctx, modulo: 'produtos', operacao: `Criar categoria ${cat}` });
    if (r.ok) categorias[cat] = r.dados.id;
  }
  for (let i = 1; i <= 3; i++) {
    const r = await chamar(dono, 'POST', '/fornecedores', { nome: `Distribuidora ${def.chave} ${i} (LAB)`, contato: nomePessoa(), telefone: `4399999000${i}`, email: `fornecedor${i}@${def.dominio}.lab.test` }, { ...ctx, modulo: 'fornecedores', operacao: 'Cadastrar fornecedor' });
    if (r.ok) emp.fornecedores.push({ id: r.dados.id, nome: r.dados.nome });
  }
  for (let i = 1; i <= 10; i++) {
    const nome = nomePessoa();
    const r = await chamar(dono, 'POST', '/clientes', { nome, email: `cliente${i}@${def.dominio}.lab.test`, telefone: `4398888${String(i).padStart(4, '0')}` }, { ...ctx, modulo: 'clientes', operacao: 'Cadastrar cliente' });
    if (r.ok) emp.clientes.push({ id: r.dados.id, nome });
  }

  // 4. Produtos (roupas: produto pai + grade de tamanho e cor)
  let seqProduto = 0;
  const idxEmpresa = EMPRESAS.indexOf(def) + 1;
  for (const [cat, itens] of Object.entries(def.categorias)) {
    for (const [nome, custo, preco] of itens) {
      seqProduto++;
      const codigoBarras = ean13(`789${idxEmpresa}${String(seqProduto).padStart(8, '0')}`);
      const r = await chamar(dono, 'POST', '/produtos', {
        nome, sku: `${def.chave.slice(0, 3)}-${String(seqProduto).padStart(4, '0')}`, codigoBarras, categoriaId: categorias[cat], fornecedorId: emp.fornecedores[seqProduto % Math.max(1, emp.fornecedores.length)]?.id,
        custo, precoVenda: preco, unidade: / kg\b/i.test(nome) ? 'KG' : 'UN', vendaFracionada: / kg\b/i.test(nome), estoqueMinimo: 10, estoqueMaximo: 500,
      }, { ...ctx, modulo: 'produtos', operacao: `Cadastrar produto ${nome}` });
      if (!r.ok) continue;
      const produto = { id: r.dados.id, nome, preco, custo, categoria: cat, unidade: / kg\b/i.test(nome) ? 'KG' : 'UN' };
      if (def.grade) {
        const g = await chamar(dono, 'POST', `/produtos/${produto.id}/grade`, { tamanhos: def.grade.tamanhos, cores: def.grade.cores, gerarCodigos: true }, { ...ctx, modulo: 'produtos', operacao: `Gerar grade de ${nome}` });
        const filhos = g.dados?.variacoes ?? [];
        if (Array.isArray(filhos) && filhos.length) {
          for (const f of filhos) emp.produtos.push({ id: f.id, nome: f.nome ?? nome, preco: Number(f.precoVenda ?? preco), custo, categoria: cat, unidade: 'UN', paiId: produto.id });
          continue;
        }
      }
      emp.produtos.push(produto);
    }
  }

  // 5. Estoque inicial em cada filial (entrada registrada com documento)
  for (const filial of emp.filiais) {
    for (const p of emp.produtos) {
      const qtd = p.unidade === 'KG' ? inteiro(40, 120) : inteiro(60, 200);
      const r = await chamar(dono, 'POST', '/estoque/movimentar', { produtoId: p.id, filialId: filial.id, quantidade: qtd, tipo: 'ENTRADA', motivo: 'Estoque inicial da abertura (LAB)', documento: 'ABERTURA-LAB' }, { ...ctx, filial: filial.nome, modulo: 'estoque', operacao: `Estoque inicial ${p.nome}`, silencioso: false });
      if (r.ok) { p.estoqueInicial ??= {}; p.estoqueInicial[filial.id] = qtd; }
    }
  }

  // 6. Usuários (quem precisa entrar no sistema) e 7. funcionários (todos)
  let n = 0;
  const contagemPapel = {};
  for (const membro of def.equipe) {
    n++;
    contagemPapel[membro.papel] = (contagemPapel[membro.papel] ?? 0) + 1;
    // na rede, distribui as pessoas entre as 3 filiais
    const filial = emp.filiais[(n - 1) % emp.filiais.length];
    let ator = membro._ator;
    if (!ator) {
      ator = new Ator({ empresa: empresaRef, nome: nomePessoa(), email: emailDe(def, membro.papel, contagemPapel[membro.papel]), papel: membro.papel, filial });
      ator._senha = estado.senha; ator._def = membro;
      if (membro.cargoUsuario) {
        // gerente de filial e operadores ficam presos à sua filial; administradores veem a rede toda
        const presoAFilial = !['administrador'].includes(membro.papel);
        const r = await chamar(dono, 'POST', '/usuarios', { nome: ator.nome, email: ator.email, senha: estado.senha, cargo: membro.cargoUsuario, filialId: presoAFilial ? filial.id : undefined }, { ...ctx, filial: filial.nome, modulo: 'usuarios', operacao: `Criar usuário (${membro.cargoTexto})`, funcionario: ator.nome });
        if (r.ok) { ator.usuarioId = r.dados.id; emp.atores.push(ator); }
      }
    }
    const [hEnt, hSai] = membro.papel === 'padeiro' ? ['05:00', '13:20'] : membro.papel === 'garcom' || membro.papel === 'cozinheiro' ? ['10:00', '18:20'] : ['08:00', '17:00'];
    const fr = await chamar(dono, 'POST', '/funcionarios', {
      nome: ator.nome, cargoTexto: membro.cargoTexto, departamentoTexto: membro.setor, filialId: filial.id, usuarioId: ator.usuarioId,
      dataAdmissao: `2026-0${inteiro(1, 9)}-${String(inteiro(1, 28)).padStart(2, '0')}`, salario: membro.salario, tipoContrato: 'CLT', cargaHoraria: '44h', jornada: '6x1',
      horarioEntradaPrevisto: hEnt, horarioSaidaPrevisto: hSai, matricula: `${def.chave.slice(0, 3)}${String(n).padStart(3, '0')}`, email: ator.email,
    }, { ...ctx, filial: filial.nome, modulo: 'rh', operacao: `Cadastrar funcionário (${membro.cargoTexto})`, funcionario: ator.nome });
    if (fr.ok) { ator.funcionarioId = fr.dados.id; emp.funcionarios.push({ id: fr.dados.id, nome: ator.nome, papel: membro.papel, filialId: filial.id, usuarioId: ator.usuarioId, salario: membro.salario }); }
  }

  // 8. Cada usuário entra no sistema uma vez (valida senha, cargo e sessão)
  for (const a of emp.atores) {
    if (a === dono) continue;
    const r = await entrar(a, { dataSimulada: D });
    if (r.ok && a.token && ['GESTOR', 'SUPERVISOR'].includes(a._def?.cargoUsuario)) await ligarDuasEtapas(a, { dataSimulada: D });
    if (r.ok && !a.token) registrar({ dataSimulada: D, empresa: def.chave, usuario: a.nome, modulo: 'auth', operacao: 'Login', esperado: 'token de sessão', encontrado: 'pedido de 2 etapas', status: 'INFO' });
  }
}
