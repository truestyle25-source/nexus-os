/**
 * Fase 8 — Modelo completo por ramo (Configurações › "Usar modelo do ramo").
 *
 * Diferente do botão antigo (que gravava só parâmetros, por cima do que já
 * existia), o modelo completo NUNCA sobrescreve dados do cliente:
 *  - categorias: cria só as que faltam (nome comparado sem acento/caixa);
 *  - tipos de produto: garante o catálogo padrão (skipDuplicates);
 *  - parâmetros: grava só a chave que a empresa ainda não personalizou;
 *  - setores de produção (Alimentação): cria só se não houver setor com o nome;
 *  - jornada modelo (RH): cria só se não houver jornada com o nome.
 * A simulação devolve o que seria criado e o que fica como está, sem gravar.
 */
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { CATEGORIAS_DO_RAMO } from '../assinatura/guia.js';
import { garantirCatalogoPadrao } from '../produtos/catalogo-produtos.service.js';
import { MODELOS_POR_RAMO, type ValorParametro } from './catalogo.js';
import { gravarParametros, type Autor } from './parametros.service.js';
import { salvarJornada, type JornadaEntrada } from '../rh/escala-banco.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

export type RamoModelo = 'MERCADO' | 'ROUPAS' | 'ALIMENTACAO';

const SEG_A_SEX = [1, 2, 3, 4, 5];
const jornadaComercial = (nome: string, sabado: boolean): JornadaEntrada => ({
  nome, tipo: 'SEMANAL', toleranciaMin: 10,
  dias: [
    ...SEG_A_SEX.map((dia) => ({ dia, entrada: '08:00', saidaIntervalo: '12:00', voltaIntervalo: '13:00', saida: '17:00', intervaloMin: 60 })),
    ...(sabado ? [{ dia: 6, entrada: '08:00', saida: '12:00', intervaloMin: 0 }] : []),
  ],
});

/** Parâmetros extras por ramo (além dos do modelo antigo), todos dentro dos limites do catálogo. */
const PARAMETROS_EXTRAS: Record<RamoModelo, Record<string, ValorParametro>> = {
  MERCADO: { 'pdv.fechamentoCego': true, 'mercado.rebaixaValidadeDias': 3, 'mercado.rebaixaValidadePercentual': 30 },
  ROUPAS: { 'crediario.maxParcelas': 6, 'condicional.prazoMaximoDias': 3 },
  ALIMENTACAO: { 'pdv.fechamentoCego': true },
};

const SETORES_DO_RAMO: Record<RamoModelo, string[]> = { MERCADO: [], ROUPAS: [], ALIMENTACAO: ['Cozinha', 'Bar'] };

const JORNADAS_DO_RAMO: Record<RamoModelo, JornadaEntrada[]> = {
  MERCADO: [jornadaComercial('Comercial 44h (seg–sáb)', true)],
  ROUPAS: [jornadaComercial('Comercial 44h (seg–sáb)', true)],
  ALIMENTACAO: [{ nome: 'Escala 12x36', tipo: 'DOZE_TRINTA_SEIS', entrada: '07:00', saidaIntervalo: '12:00', voltaIntervalo: '13:00', saida: '19:00', intervaloMin: 60, toleranciaMin: 10, dias: [] }],
};

export function modeloDoRamo(ramo: string) {
  const r = ramo as RamoModelo;
  if (!MODELOS_POR_RAMO[r]) throw new ErroDeNegocio('Modelo não encontrado.', 404);
  return {
    ramo: r,
    nome: MODELOS_POR_RAMO[r].nome,
    categorias: CATEGORIAS_DO_RAMO[r],
    parametros: { ...MODELOS_POR_RAMO[r].valores, ...PARAMETROS_EXTRAS[r] },
    setores: SETORES_DO_RAMO[r],
    jornadas: JORNADAS_DO_RAMO[r],
  };
}

const chaveNome = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export interface SimulacaoModelo {
  ramo: RamoModelo;
  categorias: { criar: string[]; jaExistem: string[] };
  parametros: { gravar: Array<{ chave: string; valor: ValorParametro }>; mantidos: Array<{ chave: string; valorAtual: unknown; valorModelo: ValorParametro }> };
  setores: { criar: string[]; jaExistem: string[] };
  jornadas: { criar: string[]; jaExistem: string[] };
  tiposProduto: { criar: number };
}

export async function simularModelo(empresaId: string, ramo: string): Promise<SimulacaoModelo> {
  const m = modeloDoRamo(ramo);
  const [cats, params, setores, jornadas, tipos] = await Promise.all([
    prisma.categoria.findMany({ where: { empresaId, nivel: 0 }, select: { nome: true } }),
    prisma.parametro.findMany({ where: { empresaId, filialId: '' }, select: { chave: true, valor: true } }),
    prisma.setorProducao.findMany({ where: { empresaId }, select: { nome: true } }),
    prisma.jornadaTrabalho.findMany({ where: { empresaId }, select: { nome: true } }),
    prisma.tipoProduto.count({ where: { empresaId } }),
  ]);
  const separar = (desejados: string[], existentes: Array<{ nome: string }>) => {
    const tem = new Set(existentes.map((e) => chaveNome(e.nome)));
    return { criar: desejados.filter((n) => !tem.has(chaveNome(n))), jaExistem: desejados.filter((n) => tem.has(chaveNome(n))) };
  };
  const atuais = new Map(params.map((p) => [p.chave, p.valor]));
  const gravar: SimulacaoModelo['parametros']['gravar'] = [];
  const mantidos: SimulacaoModelo['parametros']['mantidos'] = [];
  for (const [chave, valor] of Object.entries(m.parametros)) {
    if (atuais.has(chave)) mantidos.push({ chave, valorAtual: atuais.get(chave), valorModelo: valor });
    else gravar.push({ chave, valor });
  }
  return {
    ramo: m.ramo,
    categorias: separar(m.categorias, cats),
    parametros: { gravar, mantidos },
    setores: separar(m.setores, setores),
    jornadas: separar(m.jornadas.map((j) => j.nome), jornadas),
    tiposProduto: { criar: Math.max(0, 10 - tipos) },
  };
}

/** Aplica só o que falta (resultado da simulação). Tudo que já existe fica como está. */
export async function aplicarModelo(empresaId: string, ramo: string, autor: Autor) {
  const m = modeloDoRamo(ramo);
  const s = await simularModelo(empresaId, ramo);
  await prisma.$transaction(async (tx) => {
    await garantirCatalogoPadrao(empresaId, tx);
    if (s.categorias.criar.length) await tx.categoria.createMany({ data: s.categorias.criar.map((nome) => ({ empresaId, nome, nivel: 0 })) });
    for (const [ordem, nome] of s.setores.criar.entries()) await tx.setorProducao.create({ data: { empresaId, nome, ordem } });
  });
  // Parâmetros passam pela validação e histórico de sempre (origem MODELO).
  // A regra cruzada supervisor ≥ operador considera os valores já personalizados;
  // se o pacote for recusado por ela, o desconto do modelo fica de fora.
  let parametrosGravados: string[] = [];
  if (s.parametros.gravar.length) {
    const valores = Object.fromEntries(s.parametros.gravar.map((p) => [p.chave, p.valor]));
    try {
      parametrosGravados = (await gravarParametros(empresaId, '', valores, autor, 'MODELO')).alterados;
    } catch (e) {
      if (!(e instanceof ErroDeNegocio)) throw e;
      delete valores['pdv.descontoMaxOperadorPct'];
      delete valores['pdv.descontoMaxSupervisorPct'];
      if (Object.keys(valores).length) parametrosGravados = (await gravarParametros(empresaId, '', valores, autor, 'MODELO')).alterados;
    }
  }
  for (const j of m.jornadas.filter((x) => s.jornadas.criar.includes(x.nome))) await salvarJornada(empresaId, autor.usuarioId, j);
  await registrarAuditoria({
    empresaId, usuarioId: autor.usuarioId, acao: 'ALTERAR_CONFIG', entidade: 'ModeloRamo', entidadeId: m.ramo, origem: 'MANUAL',
    valorNovo: { categorias: s.categorias.criar, parametros: parametrosGravados, setores: s.setores.criar, jornadas: s.jornadas.criar } as any,
  }).catch(falhaIgnorada('parametros/modelo-ramo.service'));
  return { ...s, parametros: { ...s.parametros, gravados: parametrosGravados } };
}
