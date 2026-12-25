import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Conflito, ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { temPermissao } from '../../lib/permissoes.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { modulosDoPlano } from '../assinatura/planos.js';
import { planoDaEmpresa } from '../assinatura/acesso.service.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { parametroBooleano } from '../parametros/parametros.service.js';
import { FOTOS_MAXIMAS, leituraConfigurada, lerFotos } from '../leitura-foto/leitura-foto.service.js';
import { exigirCompraVisivel, exigirFilialDeCompra } from './escopo-compras.js';
import { FORMATO_NOTA, INSTRUCAO_NOTA, duvidasDaNota, interpretarNota, paraNotaEntrada, type LeituraNota, type NotaFoto } from './nota-foto.service.js';
import { acharFornecedor, analisarNota, importarNota } from './xml-entrada.service.js';
import { notaLigadaAoPedido, pedidosDaNota } from './nota-pedido.service.js';

/** Entrada de mercadoria pela foto da nota (plano da IA, Fase 5). Nada entra sem conferência na tela. */
export const CHAVE_FOTO = 'estoque.entradaPorFoto';
/** 4 fotos de 5 MB em base64. */
const LIMITE_CORPO = 28 * 1024 * 1024;

const valor = z.number().finite().min(0).max(999_999_999);
const texto = (max: number) => z.string().trim().max(max);
const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d), 'Data inválida.');
const digitos = (max: number) => z.string().regex(/^\d*$/).max(max);
const notaSchema: z.ZodType<NotaFoto> = z.object({
  chave: digitos(60), numero: digitos(9), serie: digitos(3), dataEmissao: dia.nullable(),
  emitente: z.object({ documento: digitos(14), nome: texto(150), ie: digitos(14).nullable() }), destinatarioDocumento: digitos(14).nullable(),
  itens: z.array(z.object({
    nItem: z.number().int().min(1).max(999), codigo: texto(60), ean: digitos(14).nullable(), descricao: texto(200), ncm: digitos(8).nullable(), unidade: texto(10).transform((u) => u.toUpperCase()),
    quantidade: valor.nullable(), valorUnit: valor.nullable(), valorProdutos: valor.nullable(), desconto: valor, ipi: valor,
  })).min(1).max(300).refine((l) => new Set(l.map((i) => i.nItem)).size === l.length, 'Itens repetidos.'),
  totais: z.object({ produtos: valor.nullable(), desconto: valor, frete: valor, seguro: valor, outras: valor, ipi: valor, st: valor, total: valor.nullable() }),
  duplicatas: z.array(z.object({ numero: texto(20).nullable(), vencimento: dia.nullable(), valor: valor.nullable() })).max(60),
});
const conferida = { leituraId: z.string().min(1).max(40), nota: notaSchema };
const confirmados = z.array(z.string().max(300)).max(1500);

async function exigirLigada(req: FastifyRequest) {
  if (!(await parametroBooleano(req.user.empresaId, CHAVE_FOTO))) throw new ErroDeNegocio('A entrada por foto está desligada em Configurações › Estoque.', 409);
}
async function acharLeitura(req: FastifyRequest, id: string) {
  const l = await prisma.leituraFoto.findFirst({ where: { id, empresaId: req.user.empresaId, tipo: 'NOTA' }, select: { situacao: true, lido: true } });
  if (!l || l.situacao === 'FALHOU') throw NaoEncontrado('Leitura não encontrada. Envie a foto de novo.');
  if (l.situacao === 'USADA') throw Conflito('Esta foto já foi lançada.');
  return l.lido as unknown as LeituraNota;
}
/** Todas as dúvidas precisam estar resolvidas: corrigidas ou marcadas como conferidas com o valor de agora. */
function exigirConferida(nota: NotaFoto, leitura: LeituraNota, marcados: string[]) {
  const abertas = duvidasDaNota(nota, leitura.duvidasIa).filter((d) => d.impeditiva || !marcados.includes(d.id));
  if (abertas.length) throw new ErroDeNegocio(`Ainda ${abertas.length === 1 ? 'há 1 ponto' : `há ${abertas.length} pontos`} para conferir. ${abertas[0].motivo}`, 422);
}

export async function notaFotoRoutes(app: FastifyInstance): Promise<void> {
  const criar = [app.authenticate, await permissaoMiddleware('compras', 'criar')];

  /** A tela só mostra o botão quando está ligado e o plano tem a IA. Fica fora de /foto/ para não dar 403 em quem não tem. */
  app.get('/api/v1/compras/foto-situacao', { preHandler: criar }, async (req) => {
    const [ligada, p] = await Promise.all([parametroBooleano(req.user.empresaId, CHAVE_FOTO), planoDaEmpresa(req.user.empresaId)]);
    const modulos = modulosDoPlano(p.plano, p.ramo, { ramosExtras: p.ramosExtras, adicionais: p.adicionais });
    return { ligada: ligada && (!modulos || modulos.includes('ia')), configurada: leituraConfigurada(), fotosMaximas: FOTOS_MAXIMAS };
  });

  app.post('/api/v1/compras/foto/ler', { preHandler: criar, bodyLimit: LIMITE_CORPO }, async (req) => {
    const { fotos } = z.object({ fotos: z.array(z.string().min(1).max(7_100_000)).min(1).max(FOTOS_MAXIMAS) }).parse(req.body);
    await exigirLigada(req);
    const { leituraId, lido } = await lerFotos({
      empresaId: req.user.empresaId, usuarioId: req.user.id, tipo: 'NOTA', fotos: fotos.map((f) => Buffer.from(f, 'base64')),
      instrucao: INSTRUCAO_NOTA, formato: FORMATO_NOTA, interpretar: interpretarNota, log: req.log,
    });
    return { leituraId, nota: lido.nota, duvidas: duvidasDaNota(lido.nota, lido.duvidasIa) };
  });

  /** Refaz as contas depois de cada correção. */
  app.post('/api/v1/compras/foto/conferir', { preHandler: criar }, async (req) => {
    const d = z.object(conferida).parse(req.body);
    return { duvidas: duvidasDaNota(d.nota, (await acharLeitura(req, d.leituraId)).duvidasIa) };
  });

  /** Nota toda conferida: daqui em diante é a mesma tela do XML (produto de cada linha e embalagem). */
  app.post('/api/v1/compras/foto/analisar', { preHandler: criar }, async (req) => {
    const d = z.object({ ...conferida, confirmados }).parse(req.body);
    exigirConferida(d.nota, await acharLeitura(req, d.leituraId), d.confirmados);
    const r = await analisarNota(req.user.empresaId, paraNotaEntrada(d.nota), 'FOTO');
    r.avisos.push('Se puder, prefira o XML: a foto não traz todos os impostos, nem lote e validade.');
    if (d.nota.totais.st > 0) r.avisos.push('A foto não mostra a ST de cada produto. Se a sua empresa soma a ST no custo, dê entrada pelo XML.');
    return r;
  });

  app.post('/api/v1/compras/foto/pedidos', { preHandler: criar }, async (req) => {
    const d = z.object({
      ...conferida, filialId: z.string().min(1), compraId: z.string().min(1).nullable().optional(),
      vinculos: z.array(z.object({ nItem: z.number().int().min(1), produtoId: z.string().min(1), fator: z.number().finite().positive().max(1e6) })).max(300),
    }).parse(req.body);
    await exigirFilialDeCompra(req, d.filialId);
    if (!(await notaLigadaAoPedido(req.user.empresaId))) return { pedidos: [], comparacao: null };
    const nota = paraNotaEntrada(d.nota);
    const fornecedor = await acharFornecedor(prisma, req.user.empresaId, nota.emitente.documento);
    return pedidosDaNota({
      empresaId: req.user.empresaId, fornecedorId: fornecedor?.id ?? null, filialId: d.filialId, compraId: d.compraId,
      linhas: d.vinculos.flatMap((v) => {
        const i = nota.itens.find((x) => x.nItem === v.nItem);
        return i ? [{ produtoId: v.produtoId, quantidade: Math.round(i.quantidade * v.fator * 1000) / 1000, valor: i.valorProdutos - i.desconto }] : [];
      }),
    });
  });

  app.post('/api/v1/compras/foto/importar', { preHandler: criar }, async (req, reply) => {
    const d = z.object({
      ...conferida, confirmados, filialId: z.string().min(1), receber: z.boolean().default(true), compraId: z.string().min(1).nullable().optional(),
      vinculos: z.array(z.object({ nItem: z.number().int().min(1), produtoId: z.string().min(1), fator: z.number().finite().positive().max(1e6).nullable().optional() })).min(1).max(300),
    }).parse(req.body);
    await exigirLigada(req);
    await exigirFilialDeCompra(req, d.filialId);
    if (d.compraId) await exigirCompraVisivel(req, d.compraId);
    if (d.receber && !(await temPermissao(req.user.id, 'compras', 'editar'))) throw new ErroDeNegocio('Dar entrada no estoque exige a permissão compras.editar.', 403);
    exigirConferida(d.nota, await acharLeitura(req, d.leituraId), d.confirmados);
    const r = await importarNota({
      empresaId: req.user.empresaId, usuarioId: req.user.id, nota: paraNotaEntrada(d.nota), origem: 'FOTO', filialId: d.filialId, vinculos: d.vinculos, receber: d.receber,
      compraId: d.compraId, podeAprovar: await temPermissao(req.user.id, 'compras', 'administrar'),
    });
    await prisma.leituraFoto.updateMany({ where: { id: d.leituraId, empresaId: req.user.empresaId }, data: { situacao: 'USADA', usadaEm: new Date(), compraId: r.compraId, conferido: d.nota as unknown as Prisma.InputJsonValue } });
    await registrarAuditoria({
      usuarioId: req.user.id, empresaId: req.user.empresaId, acao: r.pedido ? 'EDITAR' : 'CRIAR', entidade: 'Compra', entidadeId: r.compraId, origem: 'IA', ip: req.ip,
      contexto: `Entrada pela foto da nota, conferida na tela${r.pedido ? ' dentro do pedido' : ''}${r.recebida ? ' → estoque e contas a pagar' : ''}${r.fornecedorNovo ? ' (fornecedor cadastrado pela nota)' : ''}`,
      valorNovo: { numero: r.numero, itens: r.itens, valorTotal: r.valorTotal, recebida: r.recebida, leituraId: d.leituraId },
    });
    return reply.status(201).send(r);
  });
}
