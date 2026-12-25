import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { temPermissao } from '../../lib/permissoes.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { modulosDoPlano } from '../assinatura/planos.js';
import { planoDaEmpresa } from '../assinatura/acesso.service.js';
import { parametroBooleano } from '../parametros/parametros.service.js';
import { FOTOS_MAXIMAS, leituraConfigurada, lerFotos } from '../leitura-foto/leitura-foto.service.js';
import { garantirCatalogoPadrao } from './catalogo-produtos.service.js';
import { FORMATO_RECEITA, INGREDIENTES_MAXIMOS, INSTRUCAO_RECEITA, comMedidaPadrao, conferirReceita, gravarReceita, interpretarReceita, parecidos, type LeituraReceita } from './receita-foto.service.js';

/** Foto da receita → ingredientes para conferir → ficha técnica (plano da IA, Fase 7). Nada é gravado sem conferência. */
export const CHAVE_RECEITA = 'ia.receitaPorFoto';
/** 4 fotos de 5 MB em base64. */
const LIMITE_CORPO = 28 * 1024 * 1024;

const texto = (max: number) => z.string().trim().max(max);
const casas = (n: number) => z.number().finite().min(0).max(1e6).refine((v) => Math.abs(v * 10 ** n - Math.round(v * 10 ** n)) < 1e-3, `Use no máximo ${n} casas decimais.`);
const receitaSchema = z.object({ produtoId: z.string().min(1).max(40).nullable(), modo: z.enum(['NA_HORA', 'FORNADA']).nullable(), rendimento: casas(3).nullable(), trocar: z.boolean() });
const itemSchema = z.object({
  nItem: z.number().int().min(1).max(9999), nome: texto(150), medida: texto(90), quantidade: casas(6).nullable(), unidade: texto(20).nullable(),
  destino: z.enum(['EXISTENTE', 'NOVO']).nullable(), produtoId: z.string().min(1).max(40).nullable(),
});
const corpo = {
  leituraId: z.string().min(1).max(40), receita: receitaSchema,
  itens: z.array(itemSchema).min(1).max(INGREDIENTES_MAXIMOS).refine((l) => new Set(l.map((i) => i.nItem)).size === l.length, 'Itens repetidos.'),
};

async function situacao(empresaId: string) {
  const [ligada, p] = await Promise.all([parametroBooleano(empresaId, CHAVE_RECEITA), planoDaEmpresa(empresaId)]);
  const modulos = modulosDoPlano(p.plano, p.ramo, { ramosExtras: p.ramosExtras, adicionais: p.adicionais });
  return { ligada, noPlano: !modulos || modulos.includes('ia') };
}
async function exigirLigado(req: FastifyRequest) {
  const s = await situacao(req.user.empresaId);
  if (!s.noPlano) throw new ErroDeNegocio('A leitura por foto usa a IA, que não faz parte do plano da empresa. Veja em Assinatura.', 403);
  if (!s.ligada) throw new ErroDeNegocio('A receita por foto está desligada em Configurações › IA.', 409);
}
async function acharLeitura(req: FastifyRequest, id: string) {
  const l = await prisma.leituraFoto.findFirst({ where: { id, empresaId: req.user.empresaId, tipo: 'RECEITA' }, select: { situacao: true, lido: true } });
  if (!l || l.situacao === 'FALHOU') throw NaoEncontrado('Leitura não encontrada. Envie a foto de novo.');
  if (l.situacao === 'USADA') throw Conflito('Esta receita já foi salva.');
  return l.lido as unknown as LeituraReceita;
}

export async function receitaFotoRoutes(app: FastifyInstance): Promise<void> {
  const editar = [app.authenticate, await permissaoMiddleware('produtos', 'editar')];
  const verCusto = (req: FastifyRequest) => temPermissao(req.user.id, 'custos', 'visualizar');

  app.get('/receita/foto/situacao', { preHandler: editar }, async (req) => {
    const s = await situacao(req.user.empresaId);
    return { ligada: s.ligada && s.noPlano, configurada: leituraConfigurada(), fotosMaximas: FOTOS_MAXIMAS };
  });

  app.post('/receita/foto/ler', { preHandler: editar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const d = z.object({ fotos: z.array(z.string().min(1).max(7_100_000)).min(1).max(FOTOS_MAXIMAS), produtoId: z.string().min(1).max(40).nullable().default(null) }).parse(req.body);
    await exigirLigado(req);
    const empresaId = req.user.empresaId;
    const { leituraId, lido } = await lerFotos({
      empresaId, usuarioId: req.user.id, tipo: 'RECEITA', fotos: d.fotos.map((f) => Buffer.from(f, 'base64')),
      instrucao: INSTRUCAO_RECEITA, formato: FORMATO_RECEITA, interpretar: interpretarReceita, log: req.log,
    });
    await garantirCatalogoPadrao(empresaId);
    // Nome idêntico ao do cadastro já vem ligado; a pessoa ainda confere. O resto ela escolhe.
    const produtos = await prisma.produto.findMany({ where: { empresaId, status: 'ATIVO', id: { not: d.produtoId ?? '' }, OR: [{ tipoProdutoId: null }, { tipoProduto: { codigo: { not: 'KIT' } } }] }, select: { id: true, nome: true } });
    const ligados = lido.itens.map((i) => { const iguais = parecidos(i.nome, produtos).filter((p) => p.igual); return iguais.length === 1 ? { ...i, destino: 'EXISTENTE' as const, produtoId: iguais[0].id } : i; });
    const receita = { produtoId: d.produtoId, modo: null, rendimento: null, trocar: false };
    const custo = await verCusto(req);
    const itens = comMedidaPadrao(ligados, (await conferirReceita(prisma, empresaId, receita, ligados, lido, custo)).conferencia);
    const { conferencia } = await conferirReceita(prisma, empresaId, receita, itens, lido, custo);
    return { leituraId, titulo: lido.titulo, rendimentoLido: lido.rendimentoLido, geral: lido.geral, itens, conferencia };
  });

  /** Refaz a comparação e o custo depois de cada correção. */
  app.post('/receita/foto/conferir', { preHandler: editar }, async (req) => {
    const d = z.object(corpo).parse(req.body);
    const leitura = await acharLeitura(req, d.leituraId);
    return { conferencia: (await conferirReceita(prisma, req.user.empresaId, d.receita, d.itens, leitura, await verCusto(req))).conferencia };
  });

  app.post('/receita/foto/gravar', { preHandler: editar }, async (req, reply) => {
    const d = z.object({ ...corpo, confirmados: z.array(z.string().max(3000)).max(INGREDIENTES_MAXIMOS + 1) }).parse(req.body);
    await exigirLigado(req);
    const leitura = await acharLeitura(req, d.leituraId);
    if (d.itens.some((i) => i.destino === 'NOVO') && !(await temPermissao(req.user.id, 'produtos', 'criar'))) throw new ErroDeNegocio('Cadastrar ingrediente novo exige a permissão produtos.criar.', 403);
    return reply.status(201).send(await gravarReceita({ empresaId: req.user.empresaId, usuarioId: req.user.id, ip: req.ip, leituraId: d.leituraId, receita: d.receita, itens: d.itens, confirmados: d.confirmados, leitura, podeVerCusto: await verCusto(req) }));
  });
}
