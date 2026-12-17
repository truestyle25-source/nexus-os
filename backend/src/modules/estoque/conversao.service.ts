import { prisma } from '../../lib/prisma.js';
import { NaoEncontrado, ErroDeNegocio } from '../../lib/erros.js';
import { Decimal } from '@prisma/client/runtime/library';
import { garantirCatalogoPadrao } from '../produtos/catalogo-produtos.service.js';

// ============================================================================
// Etapa 3 — Camada de conversão e cálculo decimal
// ============================================================================

export class ErroConversao extends ErroDeNegocio {
  constructor(
    mensagem: string,
    public readonly contexto: Record<string, unknown>,
    status = 400,
  ) {
    super(mensagem, status);
  }
}

export interface ConversaoResult {
  quantidadeOrigem: Decimal;
  unidadeOrigem: string;
  quantidadeDestino: Decimal;
  unidadeDestino: string;
  fator: Decimal;
  mesmaDimensao: boolean;
}

const MAX_CASAS_FATOR = 6;
const MAX_CASAS_QUANTIDADE = 6;

async function buscarUnidadePorSimbolo(
  empresaId: string,
  simbolo: string,
) {
  const s = simbolo.trim();
  // Símbolo exato primeiro; sem ele, sem diferenciar maiúsculas ("KG" do
  // cadastro antigo do produto = "kg" do catálogo).
  const unidade = await prisma.unidade.findFirst({
    where: { empresaId, simbolo: s, ativo: true },
    select: { id: true, dimensaoId: true, fatorCanonico: true },
  }) ?? await prisma.unidade.findFirst({
    where: { empresaId, simbolo: { equals: s, mode: 'insensitive' }, ativo: true },
    select: { id: true, dimensaoId: true, fatorCanonico: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!unidade) return null;
  return {
    id: unidade.id,
    dimensaoId: unidade.dimensaoId,
    fatorCanonico: unidade.fatorCanonico,
  };
}

async function buscarFatorConversao({
  empresaId,
  produtoId,
  unidadeOrigemId,
  unidadeDestinoId,
  fornecedorId,
}: {
  empresaId: string;
  produtoId: string;
  unidadeOrigemId: string;
  unidadeDestinoId: string;
  fornecedorId?: string | null;
}) {
  const agora = new Date();
  return prisma.fatorConversao.findFirst({
    where: {
      empresaId,
      produtoId,
      unidadeOrigemId,
      unidadeDestinoId,
      ativo: true,
      // Fator do próprio fornecedor tem prioridade; sem ele, vale o fator geral do produto
      // (fornecedorId nulo, cadastrado na ficha). Antes, com fornecedor informado (compras), o fator
      // geral era ignorado e toda compra em embalagem (CX → UN) era recusada.
      ...(fornecedorId ? { OR: [{ fornecedorId }, { fornecedorId: null }] } : { fornecedorId: null }),
      // Vigência aberta (null) vale: o fator cadastrado na ficha tem vigenciaAte nula enquanto
      // estiver em uso. Antes, `vigenciaAte: { gte }` excluía exatamente esses fatores e toda
      // conversão por embalagem (ex.: 1 CX = 6 UN) era recusada.
      AND: [
        { OR: [{ vigenciaDe: null }, { vigenciaDe: { lte: agora } }] },
        { OR: [{ vigenciaAte: null }, { vigenciaAte: { gte: agora } }] },
      ],
    },
    orderBy: [{ fornecedorId: { sort: fornecedorId ? 'desc' : 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
  });
}

export async function converterUnidade({
  empresaId,
  produtoId,
  quantidade,
  unidadeOrigemSimbolo,
  unidadeDestinoSimbolo,
  fornecedorId,
}: {
  empresaId: string;
  produtoId: string;
  quantidade: number | string | Decimal;
  unidadeOrigemSimbolo: string;
  unidadeDestinoSimbolo: string;
  fornecedorId?: string | null;
}): Promise<ConversaoResult> {
  const qtd = new Decimal(quantidade);

  if (qtd.lessThanOrEqualTo(0)) {
    throw new ErroConversao('Quantidade deve ser maior que zero.', {
      empresaId, produtoId, quantidade: qtd.toString(),
    });
  }

  // Mesma unidade (ex.: produto vendido em "UN" com base "UN"): não há conversão
  // a fazer, então não exigimos o cadastro da unidade na tabela Unidade. Sem
  // este atalho, uma empresa recém-cadastrada (sem unidades) não conseguia
  // registrar nenhuma venda nem consumo de produto simples.
  if (unidadeOrigemSimbolo.trim().toUpperCase() === unidadeDestinoSimbolo.trim().toUpperCase()) {
    return {
      quantidadeOrigem: qtd,
      unidadeOrigem: unidadeOrigemSimbolo,
      quantidadeDestino: qtd,
      unidadeDestino: unidadeDestinoSimbolo,
      fator: new Decimal(1),
      mesmaDimensao: true,
    };
  }

  let origem = await buscarUnidadePorSimbolo(empresaId, unidadeOrigemSimbolo);
  let destino = await buscarUnidadePorSimbolo(empresaId, unidadeDestinoSimbolo);
  if (!origem || !destino) {
    // D-01: empresa nova nasce sem unidades. O catálogo padrão (UN, kg, g, L,
    // mL, CX…) é criado aqui na primeira vez que faz falta (idempotente; não
    // sobrescreve nada), e a busca é refeita.
    await garantirCatalogoPadrao(empresaId);
    origem = origem ?? await buscarUnidadePorSimbolo(empresaId, unidadeOrigemSimbolo);
    destino = destino ?? await buscarUnidadePorSimbolo(empresaId, unidadeDestinoSimbolo);
  }
  if (!origem) {
    throw new ErroConversao(`Unidade "${unidadeOrigemSimbolo}" não existe no cadastro desta empresa. Use uma do catálogo (UN, kg, g, L, mL, CX, PCT…) ou cadastre a unidade.`, {
      empresaId, produtoId, unidadeOrigem: unidadeOrigemSimbolo,
    });
  }
  if (!destino) {
    throw new ErroConversao(`Unidade "${unidadeDestinoSimbolo}" do produto não existe no cadastro desta empresa. Ajuste a unidade na ficha do produto (UN, kg, g, L, mL, CX, PCT…).`, {
      empresaId, produtoId, unidadeDestino: unidadeDestinoSimbolo,
    });
  }

  if (origem.id === destino.id) {
    return {
      quantidadeOrigem: qtd,
      unidadeOrigem: unidadeOrigemSimbolo,
      quantidadeDestino: qtd,
      unidadeDestino: unidadeDestinoSimbolo,
      fator: new Decimal(1),
      mesmaDimensao: true,
    };
  }

  const mesmaDimensao = origem.dimensaoId === destino.dimensaoId;

  if (mesmaDimensao) {
    const fator = origem.fatorCanonico.div(destino.fatorCanonico);
    validarFator(fator, origem.id, destino.id);
    const qtdDestino = qtd.times(fator).toDecimalPlaces(MAX_CASAS_QUANTIDADE);
    return {
      quantidadeOrigem: qtd,
      unidadeOrigem: unidadeOrigemSimbolo,
      quantidadeDestino: qtdDestino,
      unidadeDestino: unidadeDestinoSimbolo,
      fator: fator.toDecimalPlaces(MAX_CASAS_FATOR),
      mesmaDimensao: true,
    };
  }

  const fatorRegistro = await buscarFatorConversao({
    empresaId,
    produtoId,
    unidadeOrigemId: origem.id,
    unidadeDestinoId: destino.id,
    fornecedorId,
  });

  if (!fatorRegistro) {
    throw new ErroConversao(
      `Não dá para converter "${unidadeOrigemSimbolo}" em "${unidadeDestinoSimbolo}" sozinho: são medidas diferentes. Cadastre na ficha do produto o fator de conversão (quanto ${unidadeDestinoSimbolo} vem em 1 ${unidadeOrigemSimbolo}) ou faça a compra em ${unidadeDestinoSimbolo}.`,
      {
        empresaId, produtoId,
        unidadeOrigem: unidadeOrigemSimbolo,
        unidadeDestino: unidadeDestinoSimbolo,
        fornecedorId: fornecedorId ?? null,
        mesmaDimensao: false,
      },
    );
  }

  const fator = new Decimal(fatorRegistro.fator);
  validarFator(fator, origem.id, destino.id);

  const agora = new Date();
  if (fatorRegistro.vigenciaDe && fatorRegistro.vigenciaDe > agora) {
    throw new ErroConversao('Fator de conversão ainda não está vigente.', {
      empresaId, produtoId, vigenciaDe: fatorRegistro.vigenciaDe,
    });
  }
  if (fatorRegistro.vigenciaAte && fatorRegistro.vigenciaAte < agora) {
    throw new ErroConversao('Fator de conversão expirado.', {
      empresaId, produtoId, vigenciaAte: fatorRegistro.vigenciaAte,
    });
  }

  const qtdDestino = qtd.times(fator).toDecimalPlaces(MAX_CASAS_QUANTIDADE);
  return {
    quantidadeOrigem: qtd,
    unidadeOrigem: unidadeOrigemSimbolo,
    quantidadeDestino: qtdDestino,
    unidadeDestino: unidadeDestinoSimbolo,
    fator: fator.toDecimalPlaces(MAX_CASAS_FATOR),
    mesmaDimensao: false,
  };
}

function validarFator(fator: Decimal, unidadeOrigemId: string, unidadeDestinoId: string) {
  if (fator.lessThanOrEqualTo(0)) {
    throw new ErroConversao('Fator de conversão deve ser positivo.', {
      unidadeOrigemId, unidadeDestinoId, fator: fator.toString(),
    });
  }
  // O arredondamento do fator e aplicado no objeto retornado pela conversao.
}

export async function converterParaUnidadeBaseCompra({
  empresaId,
  produtoId,
  unidadeBaseId,
  quantidadeCompra,
  unidadeCompraSimbolo,
  fornecedorId,
}: {
  empresaId: string;
  produtoId: string;
  unidadeBaseId?: string;
  quantidadeCompra: number | string | Decimal;
  unidadeCompraSimbolo: string;
  fornecedorId?: string | null;
}) {
  // Se unidadeBaseId não estiver definida, usa a unidade do produto como base
  let simboloUnidadeBase: string;
  if (unidadeBaseId) {
    const unidadeBase = await prisma.unidade.findUnique({
      where: { id: unidadeBaseId },
      select: { id: true, simbolo: true },
    });
    if (!unidadeBase) {
      throw NaoEncontrado('Unidade base do produto não encontrada.');
    }
    simboloUnidadeBase = unidadeBase.simbolo;
  } else {
    // Unidade base não definida explicitamente; usa a unidade do produto como base
    const produto = await prisma.produto.findFirst({
      where: { id: produtoId, empresaId },
      select: { id: true, unidade: true },
    });
    if (!produto) throw NaoEncontrado(`Produto ${produtoId} inválido para esta empresa.`);
    simboloUnidadeBase = produto.unidade;
  }

  return converterUnidade({
    empresaId,
    produtoId,
    quantidade: quantidadeCompra,
    unidadeOrigemSimbolo: unidadeCompraSimbolo,
    unidadeDestinoSimbolo: simboloUnidadeBase,
    fornecedorId,
  });
}

export async function converterParaUnidadeBaseVenda({
  empresaId,
  produtoId,
  unidadeBaseId,
  quantidadeVenda,
  unidadeVendaSimbolo,
  simboloUnidadeBaseConhecido,
}: {
  empresaId: string;
  produtoId: string;
  unidadeBaseId?: string;
  quantidadeVenda: number | string | Decimal;
  unidadeVendaSimbolo: string;
  /** Símbolo da unidade base já lido por quem chama (evita reler unidade/produto). */
  simboloUnidadeBaseConhecido?: string;
}) {
  let simboloUnidadeBase: string;
  if (simboloUnidadeBaseConhecido) {
    simboloUnidadeBase = simboloUnidadeBaseConhecido;
  } else if (unidadeBaseId) {
    const unidadeBase = await prisma.unidade.findUnique({
      where: { id: unidadeBaseId },
      select: { id: true, simbolo: true },
    });
    if (!unidadeBase) {
      throw NaoEncontrado('Unidade base do produto não encontrada.');
    }
    simboloUnidadeBase = unidadeBase.simbolo;
  } else {
    // Unidade base não definida explicitamente; usa a unidade do produto como base
    const produto = await prisma.produto.findFirst({
      where: { id: produtoId, empresaId },
      select: { id: true, unidade: true },
    });
    if (!produto) throw NaoEncontrado(`Produto ${produtoId} inválido para esta empresa.`);
    simboloUnidadeBase = produto.unidade;
  }

  return converterUnidade({
    empresaId,
    produtoId,
    quantidade: quantidadeVenda,
    unidadeOrigemSimbolo: unidadeVendaSimbolo,
    unidadeDestinoSimbolo: simboloUnidadeBase,
  });
}

export async function converterParaUnidadeBaseConsumo({
  empresaId,
  produtoId,
  unidadeBaseId,
  quantidadeConsumo,
  unidadeConsumoSimbolo,
}: {
  empresaId: string;
  produtoId: string;
  unidadeBaseId?: string;
  quantidadeConsumo: number | string | Decimal;
  unidadeConsumoSimbolo: string;
}) {
  let simboloUnidadeBase: string;
  if (unidadeBaseId) {
    const unidadeBase = await prisma.unidade.findUnique({
      where: { id: unidadeBaseId },
      select: { id: true, simbolo: true },
    });
    if (!unidadeBase) {
      throw NaoEncontrado('Unidade base do produto não encontrada.');
    }
    simboloUnidadeBase = unidadeBase.simbolo;
  } else {
    // Unidade base não definida explicitamente; usa a unidade do produto como base
    const produto = await prisma.produto.findFirst({
      where: { id: produtoId, empresaId },
      select: { id: true, unidade: true },
    });
    if (!produto) throw NaoEncontrado(`Produto ${produtoId} inválido para esta empresa.`);
    simboloUnidadeBase = produto.unidade;
  }

  return converterUnidade({
    empresaId,
    produtoId,
    quantidade: quantidadeConsumo,
    unidadeOrigemSimbolo: unidadeConsumoSimbolo,
    unidadeDestinoSimbolo: simboloUnidadeBase,
  });
}