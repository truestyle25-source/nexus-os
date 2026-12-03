/**
 * Etapa B · S3 — primeiro acesso guiado por ramo.
 *
 * Cada passo é conferido NO BANCO (não é só um "marcar como feito"): o passo
 * "Cadastre o primeiro produto" fica concluído quando existe um produto, e assim por diante.
 * O cliente pode encerrar o guia quando quiser.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import type { Ramo } from './planos.js';

/** Categorias criadas no cadastro, conforme o ramo. Só nomes; o cliente edita depois. */
export const CATEGORIAS_DO_RAMO: Record<Ramo, string[]> = {
  MERCADO: ['Mercearia', 'Bebidas', 'Hortifruti', 'Açougue', 'Padaria', 'Frios e laticínios', 'Limpeza', 'Higiene e perfumaria'],
  ROUPAS: ['Feminino', 'Masculino', 'Infantil', 'Calçados', 'Acessórios', 'Moda íntima'],
  ALIMENTACAO: ['Lanches', 'Pratos', 'Porções', 'Bebidas', 'Sobremesas', 'Insumos'],
  OUTRO: ['Geral'],
};

export async function criarCategoriasDoRamo(tx: Prisma.TransactionClient, empresaId: string, ramo: Ramo) {
  await tx.categoria.createMany({ data: CATEGORIAS_DO_RAMO[ramo].map((nome) => ({ empresaId, nome, nivel: 0 })) });
}

export interface PassoGuia {
  id: string;
  titulo: string;
  ajuda: string;
  link: string;
  concluido: boolean;
}

const DICAS_DO_RAMO: Record<Ramo, { id: string; titulo: string; ajuda: string; link: string }[]> = {
  MERCADO: [
    { id: 'xml', titulo: 'Dê entrada numa nota do fornecedor pelo XML', ajuda: 'Compras › Entrada por XML: os produtos e o estoque entram sozinhos.', link: '/compras' },
  ],
  ROUPAS: [
    { id: 'clube', titulo: 'Ligue o Clube de fidelidade', ajuda: 'Clientes › NEXUS CLUB: preço de membro e loja online para suas clientes.', link: '/clientes' },
  ],
  ALIMENTACAO: [
    { id: 'ficha', titulo: 'Monte a ficha técnica de um prato', ajuda: 'Produtos › Ficha técnica: o estoque dos insumos baixa a cada venda.', link: '/produtos' },
  ],
  OUTRO: [],
};

export async function passosDoGuia(empresaId: string): Promise<{ ramo: string | null; encerrado: boolean; passos: PassoGuia[] }> {
  const empresa = await prisma.empresa.findUnique({
    where: { id: empresaId },
    select: { ramo: true, cnpj: true, regimeTributario: true, guiaPassosConcluidos: true, guiaEncerradoEm: true },
  });
  if (!empresa) return { ramo: null, encerrado: true, passos: [] };
  const [produtos, caixas, vendas, usuarios, fiscal] = await Promise.all([
    prisma.produto.count({ where: { empresaId } }),
    prisma.caixa.count({ where: { empresaId } }),
    prisma.venda.count({ where: { empresaId } }),
    prisma.usuario.count({ where: { empresaId } }),
    prisma.integracaoExterno.count({ where: { empresaId, tipo: 'FOCUS_NFE', status: { in: ['CONECTADO', 'ATIVO'] } } as any }).catch(() => 0),
  ]);
  const marcados = new Set(empresa.guiaPassosConcluidos);
  const ramo = (empresa.ramo ?? 'OUTRO') as Ramo;
  const base: PassoGuia[] = [
    { id: 'empresa', titulo: 'Complete os dados da empresa', ajuda: 'CNPJ e regime tributário: são usados nas notas fiscais.', link: '/configuracoes', concluido: Boolean(empresa.cnpj && empresa.regimeTributario) },
    { id: 'fiscal', titulo: 'Conecte a emissão de notas (Focus NFe)', ajuda: 'Central de Integrações › Focus NFe. Seu contador ajuda com o certificado e o CSC.', link: '/central-integracoes', concluido: fiscal > 0 || marcados.has('fiscal') },
    { id: 'produto', titulo: 'Cadastre o primeiro produto', ajuda: 'Ou importe sua planilha em Importação.', link: '/produtos', concluido: produtos > 0 },
    { id: 'equipe', titulo: 'Convide sua equipe', ajuda: 'Usuários: cada pessoa com o próprio login e permissões.', link: '/usuarios', concluido: usuarios > 1 || marcados.has('equipe') },
    { id: 'caixa', titulo: 'Abra o caixa e faça a primeira venda', ajuda: 'PDV › Abrir caixa.', link: '/pdv', concluido: caixas > 0 && vendas > 0 },
    ...DICAS_DO_RAMO[ramo].map((d) => ({ ...d, concluido: marcados.has(d.id) })),
  ];
  return { ramo: empresa.ramo, encerrado: Boolean(empresa.guiaEncerradoEm), passos: base };
}
