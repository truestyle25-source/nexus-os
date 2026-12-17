// Dados sintéticos das 5 empresas do laboratório.
// Tudo é fictício: nomes gerados por combinação, CPFs inexistentes não são usados,
// e-mails no domínio reservado .test (RFC 2606), que não existe na internet.

const PRIMEIROS = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gabriela', 'Hugo', 'Isabel', 'João', 'Karina', 'Lucas', 'Marina', 'Nelson', 'Olívia', 'Paulo', 'Quésia', 'Rafael', 'Sofia', 'Tiago', 'Úrsula', 'Vítor', 'Wanda', 'Xavier', 'Yara', 'Zeca', 'Beatriz', 'Caio', 'Denise', 'Eduardo', 'Fernanda', 'Gustavo', 'Helena', 'Igor', 'Júlia', 'Leandro'];
const SOBRENOMES = ['Almeida', 'Barros', 'Cardoso', 'Duarte', 'Esteves', 'Freitas', 'Gomes', 'Henriques', 'Ilha', 'Jardim', 'Lacerda', 'Moraes', 'Nogueira', 'Oliveira', 'Pacheco', 'Queiroz', 'Rocha', 'Siqueira', 'Teixeira', 'Valente'];

let semente = 20261216;
export function aleatorio() {
  // gerador determinístico: o mesmo cenário gera sempre os mesmos dados
  semente = (semente * 1103515245 + 12345) % 2147483648;
  return semente / 2147483648;
}
export function reiniciarSemente(v = 20261216) { semente = v; }
export const escolher = (lista) => lista[Math.floor(aleatorio() * lista.length)];
export const inteiro = (min, max) => min + Math.floor(aleatorio() * (max - min + 1));

const usados = new Set();
export function nomePessoa() {
  for (let i = 0; i < 1000; i++) {
    const n = `${escolher(PRIMEIROS)} ${escolher(SOBRENOMES)}`;
    if (!usados.has(n)) { usados.add(n); return n; }
  }
  return `Pessoa ${usados.size + 1}`;
}
export function limparNomes() { usados.clear(); }

export function ean13(base12) {
  const d = String(base12).padStart(12, '0').slice(0, 12);
  let soma = 0;
  for (let i = 0; i < 12; i++) soma += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  return d + ((10 - (soma % 10)) % 10);
}

// cargo do usuário no NEXUS (catálogo do backend): OPERADOR, SUPERVISOR, FINANCEIRO, GESTOR
// papel: o que a pessoa faz no laboratório
function equipe(spec) {
  const lista = [];
  for (const [papel, qtd, cargoTexto, setor, cargoUsuario, salario] of spec) {
    for (let i = 0; i < qtd; i++) lista.push({ papel, cargoTexto, setor, cargoUsuario, salario });
  }
  return lista;
}

export const EMPRESAS = [
  {
    chave: 'SUPERMERCADO', nome: 'Supermercado Nexus (LAB)', ramo: 'MERCADO', plano: 'COMPLETO', dominio: 'supermercado',
    filiais: ['Loja Centro'],
    equipe: equipe([
      ['gerente', 2, 'Gerente de loja', 'Gerência', 'GESTOR', 6500],
      ['caixa', 6, 'Operador de caixa', 'Frente de caixa', 'OPERADOR', 2100],
      ['estoque', 2, 'Responsável de estoque', 'Estoque', 'SUPERVISOR', 2800],
      ['administrativo', 2, 'Assistente administrativo', 'Administrativo', 'FINANCEIRO', 3000],
      ['atendimento', 3, 'Atendente', 'Atendimento', null, 1900],
      ['reposicao', 3, 'Repositor', 'Reposição', null, 1850],
      ['recebimento', 2, 'Conferente de recebimento', 'Recebimento', null, 2200],
    ]),
    categorias: {
      Bebidas: [['Refrigerante cola 2L', 7.5, 11.99], ['Água mineral 1,5L', 1.3, 2.99], ['Suco de uva 1L', 6.2, 9.9], ['Cerveja lata 350ml', 2.6, 4.29]],
      Alimentos: [['Arroz tipo 1 5kg', 19.5, 27.9], ['Feijão carioca 1kg', 5.8, 8.49], ['Macarrão espaguete 500g', 2.9, 4.79]],
      Limpeza: [['Detergente 500ml', 1.4, 2.59], ['Sabão em pó 1kg', 9.8, 15.9], ['Água sanitária 2L', 3.9, 6.49]],
      Higiene: [['Sabonete 90g', 1.2, 2.39], ['Creme dental 90g', 2.7, 4.99], ['Papel higiênico 12 rolos', 13.5, 21.9]],
      Congelados: [['Pizza congelada 460g', 9.9, 16.9], ['Lasanha congelada 600g', 11.2, 18.9]],
      Mercearia: [['Café torrado 500g', 13.9, 21.9], ['Açúcar refinado 1kg', 3.4, 5.29], ['Óleo de soja 900ml', 5.9, 8.99]],
      Padaria: [['Pão de forma 500g', 5.1, 8.49], ['Bisnaguinha 300g', 4.6, 7.49]],
      Hortifruti: [['Banana prata kg', 3.2, 5.99], ['Tomate kg', 4.1, 7.49], ['Batata kg', 2.9, 5.49]],
    },
  },
  {
    chave: 'PADARIA', nome: 'Padaria Nexus (LAB)', ramo: 'ALIMENTACAO', plano: 'COMPLETO', dominio: 'padaria',
    filiais: ['Padaria Central'],
    equipe: equipe([
      ['gerente', 1, 'Gerente', 'Gerência', 'GESTOR', 5200],
      ['caixa', 3, 'Atendente de caixa', 'Caixa', 'OPERADOR', 2000],
      ['estoque', 1, 'Responsável de estoque', 'Estoque', 'SUPERVISOR', 2600],
      ['atendimento', 2, 'Atendente de balcão', 'Atendimento', null, 1850],
      ['padeiro', 2, 'Padeiro', 'Produção', null, 2700],
      ['confeiteiro', 2, 'Confeiteiro', 'Produção', null, 2700],
      ['auxiliar', 1, 'Auxiliar de produção', 'Produção', null, 1800],
    ]),
    categorias: {
      Pães: [['Pão francês kg', 6.5, 16.9], ['Pão integral', 4.2, 9.5], ['Baguete', 2.1, 6.0]],
      Bolos: [['Bolo de chocolate fatia', 2.4, 7.5], ['Bolo de cenoura inteiro', 14.0, 39.9]],
      Salgados: [['Coxinha', 1.6, 6.5], ['Esfirra de carne', 1.4, 6.0], ['Pão de queijo', 0.7, 3.0]],
      Doces: [['Sonho', 1.5, 5.5], ['Brigadeiro', 0.6, 2.5]],
      Bebidas: [['Café expresso', 0.9, 5.0], ['Suco natural laranja 300ml', 2.2, 8.0]],
      'Fabricação própria': [['Torta salgada fatia', 3.1, 9.9], ['Pudim fatia', 1.9, 7.0]],
    },
  },
  {
    chave: 'ROUPAS', nome: 'True Style Store (LAB)', ramo: 'ROUPAS', plano: 'COMPLETO', dominio: 'truestyle',
    filiais: ['Loja Shopping'],
    equipe: equipe([
      ['gerente', 1, 'Gerente', 'Gerência', 'GESTOR', 5500],
      ['caixa', 3, 'Operador de caixa', 'Caixa', 'OPERADOR', 2100],
      ['estoque', 1, 'Responsável de estoque', 'Estoque', 'SUPERVISOR', 2500],
      ['administrativo', 1, 'Administrativo', 'Administrativo', 'FINANCEIRO', 3100],
      ['vendedor', 8, 'Vendedor', 'Vendas', null, 1900],
    ]),
    categorias: {
      Camisetas: [['Camiseta básica', 18, 59.9]], Calças: [['Calça jeans slim', 52, 169.9]], Bermudas: [['Bermuda sarja', 34, 109.9]],
      Vestidos: [['Vestido midi', 48, 159.9]], Calçados: [['Tênis casual', 85, 249.9]], Acessórios: [['Boné aba curva', 15, 49.9], ['Cinto couro', 22, 79.9]],
    },
    grade: { tamanhos: ['P', 'M', 'G', 'GG'], cores: ['Preto', 'Branco', 'Azul'] },
  },
  {
    chave: 'RESTAURANTE', nome: 'Restaurante Nexus (LAB)', ramo: 'ALIMENTACAO', plano: 'COMPLETO', dominio: 'restaurante',
    filiais: ['Restaurante Matriz'],
    equipe: equipe([
      ['gerente', 1, 'Gerente', 'Gerência', 'GESTOR', 6000],
      ['caixa', 4, 'Caixa / atendimento', 'Caixa', 'OPERADOR', 2100],
      ['estoque', 1, 'Responsável de estoque', 'Estoque', 'SUPERVISOR', 2600],
      ['cozinheiro', 3, 'Cozinheiro', 'Cozinha', null, 3000],
      ['auxiliar', 2, 'Auxiliar de cozinha', 'Cozinha', null, 1900],
      ['garcom', 4, 'Garçom', 'Salão', null, 1950],
      ['atendimento', 1, 'Atendente', 'Salão', null, 1850],
    ]),
    categorias: {
      Pratos: [['Prato executivo frango', 9.5, 32.9], ['Prato executivo carne', 12.8, 38.9], ['Parmegiana', 15.5, 49.9]],
      Bebidas: [['Refrigerante lata', 2.4, 6.5], ['Suco natural 500ml', 2.9, 10.0]],
      Sobremesas: [['Pudim', 2.2, 12.0]],
      Ingredientes: [['Arroz kg (insumo)', 5.2, 6.0], ['Filé de frango kg (insumo)', 17.9, 20.0], ['Carne bovina kg (insumo)', 36.0, 40.0]],
    },
  },
  {
    chave: 'REDE', nome: 'Nexus Rede Comercial (LAB)', ramo: 'MERCADO', plano: 'REDE', dominio: 'rede',
    filiais: ['Filial Norte', 'Filial Sul', 'Filial Leste'],
    equipe: equipe([
      ['administrador', 2, 'Administrador da rede', 'Diretoria', 'GESTOR', 9000],
      ['gerente_filial', 3, 'Gerente de filial', 'Gerência', 'GESTOR', 6200],
      ['financeiro', 2, 'Analista financeiro', 'Financeiro', 'FINANCEIRO', 4200],
      ['caixa', 6, 'Operador de caixa', 'Frente de caixa', 'OPERADOR', 2100],
      ['estoque', 3, 'Responsável de estoque', 'Estoque', 'SUPERVISOR', 2700],
      ['operacional', 14, 'Auxiliar operacional', 'Operação', null, 1850],
    ]),
    categorias: {
      Bebidas: [['Refrigerante guaraná 2L', 6.9, 10.99], ['Água com gás 500ml', 1.1, 3.49]],
      Mercearia: [['Biscoito recheado 140g', 1.9, 3.79], ['Farinha de trigo 1kg', 3.5, 5.99]],
      Limpeza: [['Desinfetante 2L', 5.4, 9.49]],
      Higiene: [['Shampoo 350ml', 8.9, 15.9]],
    },
  },
];

export const emailDe = (empresa, papel, n) => `${papel}${n}@${empresa.dominio}.lab.test`;
