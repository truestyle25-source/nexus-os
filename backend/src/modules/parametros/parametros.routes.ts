/**
 * Configurações nível ERP — rotas dos parâmetros, histórico, cópia entre
 * filiais, exportar/importar, modelos por ramo e "saúde da configuração".
 *
 * Ler: empresa:visualizar. Mudar: empresa:editar (o mesmo de editar o cadastro da empresa).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { estadosDaEmpresa } from '../integracoes/central/central.service.js';
import { lacunasNumeracao, listarPendencias } from '../fiscal/fiscal-atencao.service.js';
import { GRUPOS_PARAMETRO, MODELOS_POR_RAMO, PARAMETROS, VERSAO_EXPORTACAO } from './catalogo.js';
import { gravarParametros, valoresEfetivos } from './parametros.service.js';

const filialQuery = z.object({ filialId: z.string().trim().max(60).optional().default('') });

async function autorDe(req: any) {
  const u = await prisma.usuario.findUnique({ where: { id: req.user.id }, select: { nome: true } });
  return { usuarioId: req.user.id as string, usuarioNome: u?.nome ?? null, ip: req.ip as string };
}

export async function parametrosRoutes(app: FastifyInstance) {
  const auth = (app as any).authenticate;
  const ver = { preHandler: [auth, await permissaoMiddleware('empresa', 'visualizar')] };
  const editar = { preHandler: [auth, await permissaoMiddleware('empresa', 'editar')] };

  /** Catálogo + valor efetivo de cada parâmetro (na filial pedida, se houver). */
  app.get('/parametros', ver, async (req: any) => {
    const { filialId } = filialQuery.parse(req.query);
    const efetivos = await valoresEfetivos(req.user.empresaId, filialId || null);
    return {
      grupos: GRUPOS_PARAMETRO,
      filialId,
      parametros: PARAMETROS.map((p) => ({ ...p, valor: efetivos[p.chave].valor, origem: efetivos[p.chave].origem })),
    };
  });

  /** Grava valores (null = volta ao padrão / ao valor da empresa). */
  app.put('/parametros', editar, async (req: any) => {
    const d = z.object({ filialId: z.string().trim().max(60).optional().default(''), valores: z.record(z.string(), z.unknown()) }).parse(req.body);
    if (!Object.keys(d.valores).length) throw new ErroDeNegocio('Nada para salvar.', 422);
    return gravarParametros(req.user.empresaId, d.filialId, d.valores, await autorDe(req));
  });

  /** Histórico: quem mudou o quê. */
  app.get('/parametros/historico', ver, async (req: any) => {
    const q = z.object({ chave: z.string().max(80).optional(), limite: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const linhas = await prisma.parametroHistorico.findMany({
      where: { empresaId: req.user.empresaId, ...(q.chave ? { chave: q.chave } : {}) },
      orderBy: { createdAt: 'desc' }, take: q.limite,
    });
    const filiais = new Map((await prisma.filial.findMany({ where: { empresaId: req.user.empresaId }, select: { id: true, nome: true } })).map((f) => [f.id, f.nome]));
    const rotulo = new Map(PARAMETROS.map((p) => [p.chave, p.rotulo]));
    return linhas.map((l) => ({ ...l, rotulo: rotulo.get(l.chave) ?? l.chave, filialNome: l.filialId ? filiais.get(l.filialId) ?? 'Filial removida' : null }));
  });

  /** Copia os valores próprios de uma filial para outras. */
  app.post('/parametros/copiar', editar, async (req: any) => {
    const d = z.object({ deFilialId: z.string().min(1), paraFilialIds: z.array(z.string().min(1)).min(1).max(200) }).parse(req.body);
    const empresaId = req.user.empresaId;
    const origem = await prisma.parametro.findMany({ where: { empresaId, filialId: d.deFilialId } });
    const autor = await autorDe(req);
    const chavesPorFilial = new Set(PARAMETROS.filter((p) => p.porFilial).map((p) => p.chave));
    let total = 0;
    for (const destino of d.paraFilialIds.filter((id) => id !== d.deFilialId)) {
      // Igual à origem: o que a origem não tem próprio volta a seguir a empresa.
      const atuais = await prisma.parametro.findMany({ where: { empresaId, filialId: destino }, select: { chave: true } });
      const valores: Record<string, unknown> = Object.fromEntries(atuais.map((a) => [a.chave, null]));
      for (const o of origem) if (chavesPorFilial.has(o.chave)) valores[o.chave] = o.valor;
      if (Object.keys(valores).length) total += (await gravarParametros(empresaId, destino, valores, autor, 'COPIA')).alterados.length;
    }
    return { ok: true, alterados: total };
  });

  /** Exporta a configuração (empresa + filiais por nome) num arquivo JSON. */
  app.get('/parametros/exportar', ver, async (req: any) => {
    const empresaId = req.user.empresaId;
    const [linhas, filiais] = await Promise.all([
      prisma.parametro.findMany({ where: { empresaId } }),
      prisma.filial.findMany({ where: { empresaId }, select: { id: true, nome: true } }),
    ]);
    return {
      versao: VERSAO_EXPORTACAO,
      sistema: 'NEXUS OS',
      exportadoEm: new Date().toISOString(),
      empresa: Object.fromEntries(linhas.filter((l) => !l.filialId).map((l) => [l.chave, l.valor])),
      filiais: filiais.map((f) => ({ nome: f.nome, valores: Object.fromEntries(linhas.filter((l) => l.filialId === f.id).map((l) => [l.chave, l.valor])) }))
        .filter((f) => Object.keys(f.valores).length),
    };
  });

  /** Importa um arquivo exportado. Filial é achada pelo nome; as que não existem são listadas. */
  app.post('/parametros/importar', editar, async (req: any) => {
    const d = z.object({
      versao: z.literal(VERSAO_EXPORTACAO),
      empresa: z.record(z.string(), z.unknown()).default({}),
      filiais: z.array(z.object({ nome: z.string(), valores: z.record(z.string(), z.unknown()) })).default([]),
    }).parse(req.body);
    const empresaId = req.user.empresaId;
    const conhecidas = new Set(PARAMETROS.map((p) => p.chave));
    const ignoradas = [...Object.keys(d.empresa), ...d.filiais.flatMap((f) => Object.keys(f.valores))].filter((k) => !conhecidas.has(k));
    const filtrar = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([k]) => conhecidas.has(k)));
    const autor = await autorDe(req);
    let alterados = 0;
    if (Object.keys(filtrar(d.empresa)).length) alterados += (await gravarParametros(empresaId, '', filtrar(d.empresa), autor, 'IMPORTACAO')).alterados.length;
    const filiais = await prisma.filial.findMany({ where: { empresaId }, select: { id: true, nome: true } });
    const naoAchadas: string[] = [];
    for (const f of d.filiais) {
      const alvo = filiais.find((x) => x.nome.trim().toLowerCase() === f.nome.trim().toLowerCase());
      if (!alvo) { naoAchadas.push(f.nome); continue; }
      if (Object.keys(filtrar(f.valores)).length) alterados += (await gravarParametros(empresaId, alvo.id, filtrar(f.valores), autor, 'IMPORTACAO')).alterados.length;
    }
    return { ok: true, alterados, filiaisNaoEncontradas: naoAchadas, chavesIgnoradas: [...new Set(ignoradas)] };
  });

  app.get('/parametros/modelos', ver, async () =>
    Object.entries(MODELOS_POR_RAMO).map(([ramo, m]) => ({ ramo, ...m })));

  /** Aplica o modelo de um ramo nos valores da empresa. */
  app.post('/parametros/modelos/:ramo', editar, async (req: any) => {
    const { ramo } = z.object({ ramo: z.string() }).parse(req.params);
    const modelo = MODELOS_POR_RAMO[ramo];
    if (!modelo) throw new ErroDeNegocio('Modelo não encontrado.', 404);
    return gravarParametros(req.user.empresaId, '', modelo.valores, await autorDe(req), 'MODELO');
  });

  /** Resumo fiscal para Configurações › Empresa e filiais (só leitura; a configuração fica na Central). */
  app.get('/configuracoes/fiscal-resumo', ver, async (req: any) => {
    const empresaId = req.user.empresaId;
    const [empresa, estados, series, lacunas, pendencias] = await Promise.all([
      prisma.empresa.findUnique({ where: { id: empresaId }, select: { regimeTributario: true, cnpj: true, inscricaoEstadual: true } }),
      estadosDaEmpresa(empresaId).catch(() => [] as Array<{ provedor: string; status: string }>),
      prisma.fiscalDocumento.groupBy({ by: ['modelo', 'serie'], where: { empresaId, numero: { not: null }, serie: { not: null } }, _max: { numero: true }, _count: { _all: true } }),
      lacunasNumeracao(empresaId).catch(() => []),
      listarPendencias(empresaId, null).catch(() => []),
    ]);
    return {
      regimeTributario: empresa?.regimeTributario ?? null,
      focus: estados.find((e) => e.provedor === 'focusnfe')?.status ?? 'NAO_CONFIGURADO',
      series: series.map((x) => ({ modelo: x.modelo, serie: x.serie, ultimoNumero: x._max.numero, notas: x._count._all })),
      lacunas: Array.isArray(lacunas) ? lacunas.length : 0,
      pendentes: Array.isArray(pendencias) ? pendencias.length : 0,
    };
  });

  /**
   * Saúde da configuração: o que falta para a loja funcionar completa.
   * Só lê situação (nunca devolve chave, senha ou token).
   */
  app.get('/configuracoes/saude', ver, async (req: any) => {
    const empresaId = req.user.empresaId;
    const [empresa, filiais, estados, gestores2fa, usuarios] = await Promise.all([
      prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true, razaoSocial: true, regimeTributario: true, inscricaoEstadual: true, endereco: true, cidade: true, estado: true } }),
      prisma.filial.findMany({ where: { empresaId, status: 'ATIVO' }, select: { id: true, nome: true, cnpj: true, inscricaoEstadual: true, endereco: true, cidade: true, estado: true } }),
      estadosDaEmpresa(empresaId).catch(() => [] as Array<{ provedor: string; status: string }>),
      prisma.usuario.count({ where: { empresaId, status: 'ATIVO', cargo: 'GESTOR', doisFatoresAtivoEm: null } }),
      prisma.usuario.count({ where: { empresaId, status: 'ATIVO' } }),
    ]);
    const estado = (id: string) => estados.find((e) => e.provedor === id)?.status ?? 'NAO_CONFIGURADO';
    const SITUACAO: Record<string, string> = { CONECTADO: 'conectado', NAO_CONFIGURADO: 'ainda não configurado', ERRO: 'com erro', EXPIRADO: 'conexão vencida, conecte de novo', INDISPONIVEL: 'indisponível' };
    const situacao = (id: string) => `Situação: ${SITUACAO[estado(id)] ?? estado(id).toLowerCase()}.`;
    type Item = { id: string; titulo: string; ok: boolean; detalhe: string; onde: string; importancia: 'ALTA' | 'MEDIA' | 'BAIXA' };
    const itens: Item[] = [
      { id: 'empresa', titulo: 'Dados fiscais da empresa', ok: Boolean(empresa?.cnpj && empresa?.razaoSocial && empresa?.regimeTributario && empresa?.inscricaoEstadual && empresa?.endereco),
        detalhe: 'CNPJ, razão social, inscrição estadual, regime tributário e endereço saem nas notas.', onde: 'Configurações › Empresa e filiais', importancia: 'ALTA' },
      { id: 'filiais', titulo: 'Dados das filiais', ok: filiais.length > 0 && filiais.every((f) => f.cidade && f.estado),
        detalhe: filiais.length ? `${filiais.filter((f) => !(f.cidade && f.estado)).length} de ${filiais.length} filial(is) sem cidade/UF.` : 'Nenhuma filial ativa.', onde: 'Configurações › Empresa e filiais', importancia: 'MEDIA' },
      { id: 'focusnfe', titulo: 'Emissão de notas (Focus NFe)', ok: estado('focusnfe') === 'CONECTADO', detalhe: situacao('focusnfe'), onde: 'Integrações › Focus NFe', importancia: 'ALTA' },
      { id: 'mercadopago', titulo: 'PIX e maquininha (Mercado Pago)', ok: estado('mercadopago') === 'CONECTADO', detalhe: situacao('mercadopago'), onde: 'Integrações › Mercado Pago', importancia: 'ALTA' },
      { id: 'email', titulo: 'E-mail da loja', ok: estado('email-conta') === 'CONECTADO', detalhe: situacao('email-conta'), onde: 'Integrações › E-mail', importancia: 'MEDIA' },
      { id: '2fa', titulo: 'Gestores com login em duas etapas', ok: gestores2fa === 0, detalhe: gestores2fa ? `${gestores2fa} gestor(es) ainda sem login em duas etapas.` : 'Todos os gestores ativos com login em duas etapas.', onde: 'Configurações › Segurança', importancia: 'ALTA' },
      { id: 'equipe', titulo: 'Equipe cadastrada', ok: usuarios > 1, detalhe: `${usuarios} usuário(s) ativo(s).`, onde: 'Configurações › Usuários e Permissões', importancia: 'BAIXA' },
    ];
    const pesos = { ALTA: 3, MEDIA: 2, BAIXA: 1 } as const;
    const total = itens.reduce((t, i) => t + pesos[i.importancia], 0);
    const feitos = itens.filter((i) => i.ok).reduce((t, i) => t + pesos[i.importancia], 0);
    return { percentual: Math.round((feitos / total) * 100), itens };
  });
}
