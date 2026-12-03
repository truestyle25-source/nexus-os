/**
 * Plano de melhoria 0.5 — login em duas etapas (senha + código de 6 dígitos do
 * aplicativo autenticador no celular).
 *
 * Fluxo do login:
 *   1. POST /auth/login com e-mail e senha. Se a pessoa ligou as duas etapas,
 *      a resposta NÃO traz sessão: traz { precisaDoisFatores: true, desafio }.
 *      O desafio vale 5 minutos e não serve como sessão (não tem `id` e tem `tipo`).
 *   2. POST /auth/login/dois-fatores com { desafio, codigo }. O código pode ser o
 *      do aplicativo ou um dos 10 códigos de recuperação (cada um vale uma vez).
 *
 * Proteções: 5 códigos errados em 15 minutos bloqueiam a conta por esse tempo; o
 * mesmo código do aplicativo não entra duas vezes; segredo cifrado no banco;
 * códigos de recuperação guardados só como hash.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { prisma } from '../../lib/prisma.js';
import { verificarSenha } from '../../lib/auth.js';
import { encryptSecret, decryptSecret } from '../../lib/secrets.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { comoSistema, definirSistemaDaRequisicao } from '../../lib/tenant-context.js';
import { ipDoCliente } from '../../lib/client-ip.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { createRateLimiter } from '../../middlewares/rateLimiter.js';
import {
  hashCodigoRecuperacao, novosCodigosRecuperacao, novoSegredo, urlOtpauth, verificarCodigo,
} from '../../lib/totp.js';

export const TIPO_DESAFIO_2FA = 'DESAFIO_2FA';
const VALIDADE_DESAFIO = '5m';
const MAX_FALHAS = 5;
const JANELA_FALHAS_MS = 15 * 60 * 1000;
/** Cargos para quem o sistema recomenda (e mostra o aviso) ligar as duas etapas. */
export const CARGOS_RECOMENDADOS = ['GESTOR', 'FINANCEIRO', 'ADMIN', 'GERENTE'];

type UsuarioDoisFatores = {
  id: string; empresaId: string; email: string;
  doisFatoresSegredo: string | null; doisFatoresAtivoEm: Date | null;
  doisFatoresRecuperacao: string[]; doisFatoresUltimoPasso: number | null;
};

export function emitirDesafio(app: FastifyInstance, usuarioId: string): string {
  return app.jwt.sign({ tipo: TIPO_DESAFIO_2FA, usuarioDesafio: usuarioId, jti: randomUUID() } as any, { expiresIn: VALIDADE_DESAFIO });
}

const chaveFalhas = (email: string) => `2fa:${email.toLowerCase()}`;

async function falhasRecentes(email: string): Promise<number> {
  return comoSistema('auth:2fa-falhas', () => prisma.loginAttempt.count({
    where: { email: chaveFalhas(email), sucesso: false, createdAt: { gte: new Date(Date.now() - JANELA_FALHAS_MS) } },
  }));
}

async function registrarFalha(ip: string, email: string) {
  await comoSistema('auth:2fa-falha', () => prisma.loginAttempt.create({ data: { ip, email: chaveFalhas(email), sucesso: false } }));
}

/**
 * Confere o código (aplicativo ou recuperação) e grava o consumo.
 * Devolve como foi aceito, ou null se recusado.
 */
export async function conferirSegundoFator(usuario: UsuarioDoisFatores, codigoBruto: string): Promise<'aplicativo' | 'recuperacao' | null> {
  if (!usuario.doisFatoresSegredo) return null;
  const codigo = String(codigoBruto ?? '').trim();
  if (/^\d{6}$/.test(codigo.replace(/\s/g, ''))) {
    const segredo = decryptSecret(usuario.doisFatoresSegredo);
    const passo = verificarCodigo(segredo, codigo, { ultimoPassoUsado: usuario.doisFatoresUltimoPasso });
    if (passo === null) return null;
    // Grava o passo só se ninguém usou um igual ou mais novo ao mesmo tempo (corrida).
    const r = await prisma.usuario.updateMany({
      where: { id: usuario.id, OR: [{ doisFatoresUltimoPasso: null }, { doisFatoresUltimoPasso: { lt: passo } }] },
      data: { doisFatoresUltimoPasso: passo },
    });
    return r.count === 1 ? 'aplicativo' : null;
  }
  const hash = hashCodigoRecuperacao(codigo);
  if (!usuario.doisFatoresRecuperacao.includes(hash)) return null;
  const restantes = usuario.doisFatoresRecuperacao.filter((h) => h !== hash);
  const r = await prisma.usuario.updateMany({
    where: { id: usuario.id, doisFatoresRecuperacao: { has: hash } },
    data: { doisFatoresRecuperacao: restantes },
  });
  return r.count === 1 ? 'recuperacao' : null;
}

const SELECAO = {
  id: true, empresaId: true, email: true, nome: true, status: true, cargo: true,
  doisFatoresSegredo: true, doisFatoresAtivoEm: true, doisFatoresRecuperacao: true, doisFatoresUltimoPasso: true,
} as const;

export async function doisFatoresRoutes(
  app: FastifyInstance,
  opcoes: { concluirLogin: (req: FastifyRequest, usuario: { id: string; empresaId: string; email: string; nome: string }) => Promise<unknown> },
): Promise<void> {
  const limite = createRateLimiter(20, 60_000, { nome: 'login-2fa' });

  // Passo 2 do login.
  app.post('/auth/login/dois-fatores', { preHandler: limite }, async (req: FastifyRequest, reply: FastifyReply) => {
    definirSistemaDaRequisicao('auth:login-2fa');
    const { desafio, codigo } = z.object({ desafio: z.string().min(10).max(2000), codigo: z.string().trim().min(6).max(20) }).parse(req.body);
    let dados: any;
    try { dados = app.jwt.verify(desafio); } catch { dados = null; }
    if (!dados || dados.tipo !== TIPO_DESAFIO_2FA || typeof dados.usuarioDesafio !== 'string') {
      return reply.status(401).send({ error: 'O tempo para digitar o código acabou. Entre com a senha de novo.' });
    }
    const usuario = await prisma.usuario.findUnique({ where: { id: dados.usuarioDesafio }, select: SELECAO });
    if (!usuario || usuario.status !== 'ATIVO' || !usuario.doisFatoresAtivoEm) {
      return reply.status(401).send({ error: 'O tempo para digitar o código acabou. Entre com a senha de novo.' });
    }
    const ip = ipDoCliente(req);
    if ((await falhasRecentes(usuario.email)) >= MAX_FALHAS) {
      reply.header('Retry-After', String(JANELA_FALHAS_MS / 1000));
      return reply.status(429).send({ error: 'Muitos códigos errados. Espere 15 minutos e tente de novo.' });
    }
    const aceito = await conferirSegundoFator(usuario, codigo);
    if (!aceito) {
      await registrarFalha(ip, usuario.email);
      await registrarAuditoria({ usuarioId: usuario.id, empresaId: usuario.empresaId, acao: 'LOGIN', entidade: 'Usuario', entidadeId: usuario.id, origem: 'MANUAL', ip: req.ip, contexto: 'Login em duas etapas: código recusado' });
      return reply.status(401).send({ error: 'Código incorreto. Confira o código no aplicativo e tente de novo.' });
    }
    const resposta = await opcoes.concluirLogin(req, usuario) as Record<string, unknown>;
    if (aceito === 'recuperacao') {
      const restantes = await prisma.usuario.findUnique({ where: { id: usuario.id }, select: { doisFatoresRecuperacao: true } });
      return { ...resposta, codigosRecuperacaoRestantes: restantes?.doisFatoresRecuperacao.length ?? 0 };
    }
    return resposta;
  });

  // Situação para a tela Minha conta.
  app.get('/auth/dois-fatores', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.user.id }, select: SELECAO });
    return {
      ativo: Boolean(u.doisFatoresAtivoEm),
      ativoEm: u.doisFatoresAtivoEm,
      codigosRecuperacaoRestantes: u.doisFatoresAtivoEm ? u.doisFatoresRecuperacao.length : 0,
      recomendado: CARGOS_RECOMENDADOS.includes(String(u.cargo ?? '').toUpperCase()),
    };
  });

  // Configurar: gera o segredo e o QR code. Pede a senha (quem pegou o computador aberto não liga no celular dele).
  app.post('/auth/dois-fatores/iniciar', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { senhaAtual } = z.object({ senhaAtual: z.string().min(1).max(200) }).parse(req.body);
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.user.id }, select: { ...SELECAO, senhaHash: true } });
    if (u.doisFatoresAtivoEm) throw new ErroDeNegocio('O login em duas etapas já está ligado. Para trocar de celular, desligue e ligue de novo.', 409);
    if (!(await verificarSenha(senhaAtual, u.senhaHash))) throw new ErroDeNegocio('Senha atual incorreta.', 401);
    const segredo = novoSegredo();
    await prisma.usuario.update({ where: { id: u.id }, data: { doisFatoresSegredo: encryptSecret(segredo), doisFatoresUltimoPasso: null } });
    const otpauth = urlOtpauth(segredo, u.email);
    const qrCode = await QRCode.toDataURL(otpauth, { margin: 1, width: 240 });
    // O segredo aparece uma vez (para digitar à mão se a câmera não ler o QR). Nunca é logado.
    return { segredo: segredo.match(/.{1,4}/g)!.join(' '), otpauth, qrCode };
  });

  // Confirmar com o primeiro código: liga e entrega os códigos de recuperação (mostrados uma única vez).
  app.post('/auth/dois-fatores/confirmar', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { codigo } = z.object({ codigo: z.string().trim().min(6).max(10) }).parse(req.body);
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.user.id }, select: SELECAO });
    if (u.doisFatoresAtivoEm) throw new ErroDeNegocio('O login em duas etapas já está ligado.', 409);
    if (!u.doisFatoresSegredo) throw new ErroDeNegocio('Comece pela leitura do QR code.', 400);
    const passo = verificarCodigo(decryptSecret(u.doisFatoresSegredo), codigo);
    if (passo === null) throw new ErroDeNegocio('Código incorreto. Confira se o horário do celular está automático e tente o código novo.', 400);
    const codigos = novosCodigosRecuperacao();
    await prisma.usuario.update({
      where: { id: u.id },
      data: { doisFatoresAtivoEm: new Date(), doisFatoresUltimoPasso: passo, doisFatoresRecuperacao: codigos.map(hashCodigoRecuperacao) },
    });
    await registrarAuditoria({ usuarioId: u.id, empresaId: u.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Usuario', entidadeId: u.id, origem: 'MANUAL', ip: req.ip, contexto: 'Login em duas etapas ligado' });
    return { ativo: true, codigosRecuperacao: codigos };
  });

  // Novos códigos de recuperação (os antigos deixam de valer).
  app.post('/auth/dois-fatores/novos-codigos', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { codigo } = z.object({ codigo: z.string().trim().min(6).max(20) }).parse(req.body);
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.user.id }, select: SELECAO });
    if (!u.doisFatoresAtivoEm) throw new ErroDeNegocio('O login em duas etapas está desligado.', 400);
    if (!(await conferirSegundoFator(u, codigo))) throw new ErroDeNegocio('Código incorreto.', 400);
    const codigos = novosCodigosRecuperacao();
    await prisma.usuario.update({ where: { id: u.id }, data: { doisFatoresRecuperacao: codigos.map(hashCodigoRecuperacao) } });
    await registrarAuditoria({ usuarioId: u.id, empresaId: u.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Usuario', entidadeId: u.id, origem: 'MANUAL', ip: req.ip, contexto: 'Login em duas etapas: novos códigos de recuperação' });
    return { codigosRecuperacao: codigos };
  });

  // Desligar: pede senha E código (ou código de recuperação).
  app.post('/auth/dois-fatores/desativar', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { senhaAtual, codigo } = z.object({ senhaAtual: z.string().min(1).max(200), codigo: z.string().trim().min(6).max(20) }).parse(req.body);
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.user.id }, select: { ...SELECAO, senhaHash: true } });
    if (!u.doisFatoresAtivoEm) return { ativo: false };
    if (!(await verificarSenha(senhaAtual, u.senhaHash))) throw new ErroDeNegocio('Senha atual incorreta.', 401);
    if (!(await conferirSegundoFator(u, codigo))) throw new ErroDeNegocio('Código incorreto.', 400);
    await prisma.usuario.update({ where: { id: u.id }, data: { doisFatoresSegredo: null, doisFatoresAtivoEm: null, doisFatoresRecuperacao: [], doisFatoresUltimoPasso: null } });
    await registrarAuditoria({ usuarioId: u.id, empresaId: u.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Usuario', entidadeId: u.id, origem: 'MANUAL', ip: req.ip, contexto: 'Login em duas etapas desligado pela própria pessoa' });
    return { ativo: false };
  });

  // Celular perdido e sem códigos: um administrador da empresa desliga para a pessoa.
  // Encerra as sessões abertas dela. Não vale para a própria conta (use a rota acima).
  app.post('/usuarios/:id/dois-fatores/desligar', { preHandler: [app.authenticate, await permissaoMiddleware('usuarios', 'editar')] }, async (req: FastifyRequest) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    if (id === req.user.id) throw new ErroDeNegocio('Para a sua própria conta, use Minha conta.', 400);
    const alvo = await prisma.usuario.findFirst({ where: { id, empresaId: req.user.empresaId }, select: { id: true, nome: true, doisFatoresAtivoEm: true } });
    if (!alvo) throw new ErroDeNegocio('Usuário não encontrado.', 404);
    await prisma.usuario.update({
      where: { id: alvo.id },
      data: { doisFatoresSegredo: null, doisFatoresAtivoEm: null, doisFatoresRecuperacao: [], doisFatoresUltimoPasso: null, sessoesValidasDesde: new Date() },
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'ALTERAR_CONFIG', entidade: 'Usuario', entidadeId: alvo.id, origem: 'MANUAL', ip: req.ip, contexto: `Login em duas etapas de ${alvo.nome} desligado por um administrador` });
    return { ok: true };
  });
}
