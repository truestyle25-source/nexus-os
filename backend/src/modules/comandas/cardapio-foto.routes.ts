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
import {
  FORMATO_CARDAPIO, INSTRUCAO_CARDAPIO, ITENS_MAXIMOS, cadastroDaEmpresa, conferirCardapio, gravarCardapio, interpretarCardapio, type LeituraCardapio,
} from './cardapio-foto.service.js';

/** Foto do cardápio → itens para conferir → produtos (plano da IA, Fase 6). Nada é gravado sem conferência. */
export const CHAVE_CARDAPIO = 'ia.cardapioPorFoto';
/** 4 fotos de 5 MB em base64. */
const LIMITE_CORPO = 28 * 1024 * 1024;

const texto = (max: number) => z.string().trim().max(max);
const itemSchema = z.object({
  nItem: z.number().int().min(1).max(9999), grupo: texto(80), nome: texto(150), descricao: texto(500), tamanho: texto(30),
  preco: z.number().finite().min(0).max(99_999_999).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-4, 'O preço tem mais de 2 casas.').nullable(),
  porQuilo: z.boolean(), pronto: z.boolean(), destino: z.enum(['NOVO', 'PRECO', 'MANTER']).nullable(), produtoId: z.string().min(1).max(40).nullable(),
});
const corpo = {
  leituraId: z.string().min(1).max(40),
  itens: z.array(itemSchema).min(1).max(ITENS_MAXIMOS).refine((l) => new Set(l.map((i) => i.nItem)).size === l.length, 'Itens repetidos.'),
};

async function situacao(empresaId: string) {
  const [ligada, p] = await Promise.all([parametroBooleano(empresaId, CHAVE_CARDAPIO), planoDaEmpresa(empresaId)]);
  const modulos = modulosDoPlano(p.plano, p.ramo, { ramosExtras: p.ramosExtras, adicionais: p.adicionais });
  // O endereço /cardapio já exige o módulo Mesas; a leitura também precisa da IA no plano.
  return { ligada, noPlano: !modulos || modulos.includes('ia'), comMesas: !modulos || modulos.includes('mesas') };
}
async function exigirLigado(req: FastifyRequest) {
  const s = await situacao(req.user.empresaId);
  if (!s.noPlano) throw new ErroDeNegocio('A leitura por foto usa a IA, que não faz parte do plano da empresa. Veja em Assinatura.', 403);
  if (!s.ligada) throw new ErroDeNegocio('O cardápio por foto está desligado em Configurações › IA.', 409);
}
async function acharLeitura(req: FastifyRequest, id: string) {
  const l = await prisma.leituraFoto.findFirst({ where: { id, empresaId: req.user.empresaId, tipo: 'CARDAPIO' }, select: { situacao: true, lido: true } });
  if (!l || l.situacao === 'FALHOU') throw NaoEncontrado('Leitura não encontrada. Envie a foto de novo.');
  if (l.situacao === 'USADA') throw Conflito('Este cardápio já foi cadastrado.');
  return l.lido as unknown as LeituraCardapio;
}

export async function cardapioFotoRoutes(app: FastifyInstance): Promise<void> {
  const criar = [app.authenticate, await permissaoMiddleware('produtos', 'criar')];
  const verCusto = (req: FastifyRequest) => temPermissao(req.user.id, 'custos', 'visualizar');

  app.get('/cardapio/foto/situacao', { preHandler: criar }, async (req) => {
    const s = await situacao(req.user.empresaId);
    return { ligada: s.ligada && s.noPlano, configurada: leituraConfigurada(), fotosMaximas: FOTOS_MAXIMAS };
  });

  /** A mesma resposta para Produtos e a conversa da IA, que todo ramo abre: fora do ramo responde desligada, sem 403. */
  app.get('/produtos/cardapio-foto/situacao', { preHandler: criar }, async (req) => {
    const s = await situacao(req.user.empresaId);
    return { ligada: s.ligada && s.noPlano && s.comMesas, configurada: leituraConfigurada(), fotosMaximas: FOTOS_MAXIMAS };
  });

  app.post('/cardapio/foto/ler', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const { fotos } = z.object({ fotos: z.array(z.string().min(1).max(7_100_000)).min(1).max(FOTOS_MAXIMAS) }).parse(req.body);
    await exigirLigado(req);
    const { leituraId, lido } = await lerFotos({
      empresaId: req.user.empresaId, usuarioId: req.user.id, tipo: 'CARDAPIO', fotos: fotos.map((f) => Buffer.from(f, 'base64')),
      instrucao: INSTRUCAO_CARDAPIO, formato: FORMATO_CARDAPIO, interpretar: interpretarCardapio, log: req.log,
    });
    return { leituraId, itens: lido.itens, geral: lido.geral, conferencias: conferirCardapio(lido.itens, lido, await cadastroDaEmpresa(prisma, req.user.empresaId), await verCusto(req)) };
  });

  /** Refaz a comparação depois de cada correção. */
  app.post('/cardapio/foto/conferir', { preHandler: criar }, async (req) => {
    const d = z.object(corpo).parse(req.body);
    const leitura = await acharLeitura(req, d.leituraId);
    return { conferencias: conferirCardapio(d.itens, leitura, await cadastroDaEmpresa(prisma, req.user.empresaId), await verCusto(req)) };
  });

  app.post('/cardapio/foto/gravar', { preHandler: criar }, async (req, reply) => {
    const d = z.object({ ...corpo, confirmados: z.array(z.string().max(600)).max(ITENS_MAXIMOS) }).parse(req.body);
    await exigirLigado(req);
    const leitura = await acharLeitura(req, d.leituraId);
    if (d.itens.some((i) => i.destino === 'PRECO') && !(await temPermissao(req.user.id, 'produtos', 'editar'))) throw new ErroDeNegocio('Mudar o preço de um produto já cadastrado exige a permissão produtos.editar.', 403);
    const r = await gravarCardapio({ empresaId: req.user.empresaId, usuarioId: req.user.id, ip: req.ip, leituraId: d.leituraId, itens: d.itens, confirmados: d.confirmados, leitura, podeVerCusto: await verCusto(req) });
    return reply.status(201).send(r);
  });
}
