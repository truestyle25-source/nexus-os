/**
 * Leitura e gravação dos parâmetros da empresa (ver catalogo.ts).
 *
 * As regras são consultadas em pontos quentes (cada venda, cada requisição de
 * operador), então os valores ficam em memória por empresa por até 30 s e o
 * cache é limpo na hora em que alguém grava. Em várias instâncias do servidor,
 * a mudança chega às outras em no máximo 30 s.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { PARAMETRO_POR_CHAVE, resolverValores, validarValor, type ValorParametro } from './catalogo.js';
import { falhaIgnorada } from '../../lib/logger.js';

type Linha = { filialId: string; chave: string; valor: unknown };
const TTL_MS = 30_000;
const cache = new Map<string, { em: number; linhas: Linha[] }>();
const fusos = new Map<string, { em: number; fuso: string }>();

export function limparCacheParametros(empresaId?: string) {
  if (empresaId) { cache.delete(empresaId); fusos.delete(empresaId); }
  else { cache.clear(); fusos.clear(); }
}

async function linhasDaEmpresa(empresaId: string): Promise<Linha[]> {
  const c = cache.get(empresaId);
  if (c && Date.now() - c.em < TTL_MS) return c.linhas;
  const linhas = await prisma.parametro.findMany({ where: { empresaId }, select: { filialId: true, chave: true, valor: true } });
  cache.set(empresaId, { em: Date.now(), linhas });
  return linhas;
}

/** Todos os valores efetivos (filial > empresa > padrão). */
export async function valoresEfetivos(empresaId: string, filialId?: string | null) {
  return resolverValores(await linhasDaEmpresa(empresaId), filialId);
}

/** Um parâmetro numérico. Em falha de banco, devolve o padrão (a regra antiga). */
export async function parametroNumero(empresaId: string, chave: string, filialId?: string | null): Promise<number> {
  const def = PARAMETRO_POR_CHAVE.get(chave);
  if (!def || def.tipo !== 'numero') throw new Error(`Parâmetro numérico desconhecido: ${chave}`);
  try {
    const v = (await valoresEfetivos(empresaId, filialId))[chave]?.valor;
    return typeof v === 'number' ? v : def.padrao;
  } catch {
    return def.padrao;
  }
}

export async function parametroBooleano(empresaId: string, chave: string, filialId?: string | null): Promise<boolean> {
  const def = PARAMETRO_POR_CHAVE.get(chave);
  if (!def || def.tipo !== 'booleano') throw new Error(`Parâmetro sim/não desconhecido: ${chave}`);
  try {
    const v = (await valoresEfetivos(empresaId, filialId))[chave]?.valor;
    return typeof v === 'boolean' ? v : def.padrao;
  } catch {
    return def.padrao;
  }
}

export async function parametroTexto(empresaId: string, chave: string, filialId?: string | null): Promise<string> {
  const def = PARAMETRO_POR_CHAVE.get(chave);
  if (!def || def.tipo !== 'horario') throw new Error(`Parâmetro de texto desconhecido: ${chave}`);
  try {
    const v = (await valoresEfetivos(empresaId, filialId))[chave]?.valor;
    return typeof v === 'string' ? v : def.padrao;
  } catch {
    return def.padrao;
  }
}

/** Fuso IANA da empresa (padrão America/Sao_Paulo), em cache como os parâmetros. */
export async function fusoDaEmpresa(empresaId: string): Promise<string> {
  const c = fusos.get(empresaId);
  if (c && Date.now() - c.em < TTL_MS) return c.fuso;
  const e = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { fusoHorario: true } });
  const fuso = e?.fusoHorario || 'America/Sao_Paulo';
  fusos.set(empresaId, { em: Date.now(), fuso });
  return fuso;
}

export type Autor = { usuarioId: string; usuarioNome?: string | null; ip?: string };

/**
 * Grava vários parâmetros de uma vez, num nível (empresa = filialId "" ou uma filial).
 * `null` como valor = volta ao padrão (apaga a linha). Tudo ou nada: um valor
 * inválido recusa o pacote inteiro. Cada mudança real vira uma linha de histórico.
 */
export async function gravarParametros(
  empresaId: string,
  filialId: string,
  valores: Record<string, unknown>,
  autor: Autor,
  origem: 'MANUAL' | 'COPIA' | 'IMPORTACAO' | 'MODELO' = 'MANUAL',
): Promise<{ alterados: string[] }> {
  if (filialId) {
    const f = await prisma.filial.findFirst({ where: { id: filialId, empresaId }, select: { id: true } });
    if (!f) throw new ErroDeNegocio('Filial não encontrada.', 404);
  }
  const normalizados: Array<{ chave: string; valor: ValorParametro | null }> = [];
  for (const [chave, bruto] of Object.entries(valores)) {
    const def = PARAMETRO_POR_CHAVE.get(chave);
    if (!def) throw new ErroDeNegocio(`Configuração desconhecida: ${chave}.`, 422);
    if (filialId && !def.porFilial) throw new ErroDeNegocio(`"${def.rotulo}" vale para a empresa inteira e não pode mudar só numa filial.`, 422);
    if (bruto === null) { normalizados.push({ chave, valor: null }); continue; }
    const v = validarValor(def, bruto);
    if (!v.ok) throw new ErroDeNegocio(v.erro, 422);
    normalizados.push({ chave, valor: v.valor });
  }
  // Regra cruzada: o supervisor não pode ter alçada menor que o operador.
  const efetivos = await valoresEfetivos(empresaId, filialId || null);
  const final = (k: string) => {
    const n = normalizados.find((x) => x.chave === k);
    if (!n) return efetivos[k].valor;
    return n.valor === null ? PARAMETRO_POR_CHAVE.get(k)!.padrao : n.valor;
  };
  if (Number(final('pdv.descontoMaxSupervisorPct')) < Number(final('pdv.descontoMaxOperadorPct'))) {
    throw new ErroDeNegocio('O desconto máximo do supervisor não pode ser menor que o do operador.', 422);
  }

  const alterados: string[] = [];
  await prisma.$transaction(async (tx) => {
    for (const { chave, valor } of normalizados) {
      const atual = await tx.parametro.findUnique({ where: { empresaId_filialId_chave: { empresaId, filialId, chave } } });
      const anterior = atual ? (atual.valor as ValorParametro) : null;
      if (anterior === valor || (anterior === null && valor === null)) continue;
      if (valor === null) {
        await tx.parametro.delete({ where: { id: atual!.id } });
      } else {
        await tx.parametro.upsert({
          where: { empresaId_filialId_chave: { empresaId, filialId, chave } },
          create: { empresaId, filialId, chave, valor: valor as Prisma.InputJsonValue, atualizadoPor: autor.usuarioId },
          update: { valor: valor as Prisma.InputJsonValue, atualizadoPor: autor.usuarioId },
        });
      }
      await tx.parametroHistorico.create({
        data: {
          empresaId, filialId, chave,
          valorAnterior: anterior === null ? undefined : (anterior as Prisma.InputJsonValue),
          valorNovo: valor === null ? undefined : (valor as Prisma.InputJsonValue),
          usuarioId: autor.usuarioId, usuarioNome: autor.usuarioNome ?? null, origem: valor === null && origem === 'MANUAL' ? 'PADRAO' : origem,
        },
      });
      alterados.push(chave);
    }
  });
  limparCacheParametros(empresaId);
  if (alterados.length) {
    await registrarAuditoria({
      usuarioId: autor.usuarioId, empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Parametro', entidadeId: filialId || empresaId,
      valorNovo: Object.fromEntries(normalizados.filter((n) => alterados.includes(n.chave)).map((n) => [n.chave, n.valor])) as Prisma.InputJsonValue,
      origem: 'MANUAL', ip: autor.ip, contexto: `Configurações (${origem.toLowerCase()}): ${alterados.length} item(ns)${filialId ? ' na filial' : ' da empresa'}`,
    }).catch(falhaIgnorada('parametros/parametros.service'));
  }
  return { alterados };
}
