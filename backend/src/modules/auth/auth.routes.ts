import { COOKIE_SESSAO, opcoesDoCookie, sessaoCookieLigada } from '../../lib/sessao-cookie.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import type { Origem, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { hashSenha, verificarSenha } from '../../lib/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { createRateLimiter, createLoginRateLimiter, registrarLoginSucesso, falhasRecentesDoEmail } from '../../middlewares/rateLimiter.js';
import { permissoesDoCargo } from '../../lib/permissoes-catalogo.js';
import { clean } from '../../lib/format.js';
import { enviarEmail, enviarEmailRecuperacaoSenha } from '../../lib/email.js';
import { isValidCnpj } from '../../domain/cnpj.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { diagnosticoCadeiaIp, ipDoCliente } from '../../lib/client-ip.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { comoSistema, definirSistemaDaRequisicao } from '../../lib/tenant-context.js';
import { doisFatoresRoutes, emitirDesafio } from './dois-fatores.js';
import { PLANOS, RAMOS, precoDoPlano } from '../assinatura/planos.js';
import { criarCategoriasDoRamo } from '../assinatura/guia.js';
import { parametroNumero } from '../parametros/parametros.service.js';
import { foraDoHorario } from '../parametros/acesso-regras.js';
import { registrarAceite } from '../termos/termos.routes.js';
import { falhaIgnorada } from '../../lib/logger.js';

// Tempo de validade de um token de recuperação de senha (Seção 5).
const VALIDADE_TOKEN_RECUPERACAO_MS = 60 * 60 * 1000; // 1 hora
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * Auditoria 05/12/2026: com e-mail inexistente (ou conta inativa) o login respondia
 * em ~10 ms, e com e-mail cadastrado em ~100 ms (o tempo do bcrypt). Pela demora dava
 * para descobrir quais e-mails têm conta. Agora a senha é sempre conferida contra
 * um hash (um falso, quando não há conta), e o tempo fica igual nos dois casos.
 */
let hashFalso: Promise<string> | null = null;
async function conferirSenhaSemRevelarConta(senha: string, hash: string | null | undefined): Promise<boolean> {
  if (hash) return verificarSenha(senha, hash);
  hashFalso ??= hashSenha(randomBytes(16).toString('hex'));
  await verificarSenha(senha, await hashFalso);
  return false;
}

/** Senhas erradas antes de um login certo que fazem o NEXUS avisar a pessoa por e-mail. */
const FALHAS_PARA_AVISO_LOGIN = 5;
const JANELA_AVISO_LOGIN_MS = 15 * 60_000;


export async function authRoutes(app: FastifyInstance): Promise<void> {
  const loginLimiter = createLoginRateLimiter(10, 60_000);
  // P11: confirmação de senha na troca de e-mail — mesmo limite do login.
  const MAX_FALHAS_CONFIRMACAO_SENHA = 10;
  const JANELA_CONFIRMACAO_SENHA_MS = 60_000;
  const registerLimiter = createRateLimiter(5, 60_000);
  const recuperacaoLimiter = createRateLimiter(5, 60_000);

  app.post('/auth/register-company', { preHandler: registerLimiter }, async (req: FastifyRequest, reply: FastifyReply) => {
    definirSistemaDaRequisicao('auth:register-company');
    const schema = z.object({
      nomeEmpresa: z.string().min(2),
      razaoSocial: z.string().optional(),
      cnpj: z.string().min(11).optional(),
      inscricaoEstadual: z.string().optional(),
      responsavelCpf: z.string().min(11).optional(),
      responsavelRg: z.string().optional(),
      cep: z.string().optional(),
      endereco: z.string().optional(),
      cidade: z.string().optional(),
      estado: z.string().optional(),
      nome: z.string().min(2),
      email: z.string().email(),
      senha: z.string().min(8),
      // Etapa B (SaaS): ramo e plano escolhidos no cadastro. Opcionais para não quebrar quem já integra.
      ramo: z.enum(RAMOS).optional(),
      plano: z.enum(PLANOS).optional(),
      // 10/12/2026: caixa "Li e aceito os Termos de Uso e a Política de Privacidade".
      // Opcional para não quebrar quem já integra; sem ela, o gestor aceita depois no sistema.
      aceiteTermos: z.boolean().optional(),
    });
    const d = schema.parse(req.body);
    const email = d.email.toLowerCase().trim();

    if (await prisma.usuario.findUnique({ where: { email } })) {
      return reply.status(409).send({ error: 'E-mail já cadastrado.' });
    }
    const cnpj = clean(d.cnpj);
    // `isValidCnpj` (domain/cnpj.ts) já existia e tinha testes passando
    // desde sempre (tests/cnpj.test.ts), mas nunca tinha sido plugado
    // aqui — o cadastro só checava tamanho mínimo. Um CNPJ com dígito
    // verificador errado (ou "11111111111111") passava sem problema.
    if (cnpj && !isValidCnpj(cnpj)) {
      return reply.status(400).send({ error: 'CNPJ inválido — confira os dígitos verificadores.' });
    }
    if (cnpj && (await prisma.empresa.findUnique({ where: { cnpj } }))) {
      return reply.status(409).send({ error: 'CNPJ já cadastrado.' });
    }

    const agora = new Date();
    const trialFim = new Date(agora);
    trialFim.setDate(trialFim.getDate() + Number(process.env.TRIAL_DAYS || 7));
    const origem: Origem = 'MANUAL';

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const empresa = await tx.empresa.create({
        data: {
          nome: d.nomeEmpresa,
          razaoSocial: d.razaoSocial,
          cnpj,
          inscricaoEstadual: d.inscricaoEstadual,
          responsavelCpf: clean(d.responsavelCpf),
          responsavelRg: d.responsavelRg,
          cep: clean(d.cep),
          endereco: d.endereco,
          cidade: d.cidade,
          estado: d.estado,
          ramo: d.ramo,
          origem,
        },
      });
      if (d.ramo) await criarCategoriasDoRamo(tx, empresa.id, d.ramo);
      const filial = await tx.filial.create({
        data: { empresaId: empresa.id, nome: d.nomeEmpresa, cnpj, cidade: d.cidade, estado: d.estado, origem },
      });
      const usuario = await tx.usuario.create({
        data: { empresaId: empresa.id, filialId: filial.id, nome: d.nome, email, senhaHash: await hashSenha(d.senha), origem, cargo: 'GESTOR' },
      });
      // Fundador nasce com todas as permissões (decisão de produto — ver
      // lib/permissoes.ts). Usuários adicionais recebem permissões
      // granulares via PUT /usuarios/:id/permissoes.
      await tx.permissao.createMany({
        data: permissoesDoCargo('GESTOR').map((p) => ({ usuarioId: usuario.id, modulo: p.modulo, acao: p.acao, permitido: true, origem })),
        skipDuplicates: true,
      });
      await tx.assinatura.create({
        data: {
          empresaId: empresa.id,
          status: 'TRIAL',
          trialInicio: agora,
          trialFim,
          plano: d.plano,
          // Sem plano escolhido, o valor mostrado é o do Essencial (o menor plano).
          // Antes caía em SUBSCRIPTION_PRICE (R$ 19,90), um preço que não existe mais.
          valorMensal: precoDoPlano(d.plano ?? 'ESSENCIAL'),
          checkoutUrl: process.env.INFINITEPAY_CHECKOUT_URL,
        },
      });
      if (d.aceiteTermos === true) {
        await registrarAceite(tx, {
          empresaId: empresa.id, usuarioId: usuario.id, usuarioNome: d.nome, usuarioEmail: email, canal: 'CADASTRO',
          ip: ipDoCliente(req), userAgent: String(req.headers['user-agent'] ?? ''),
        });
      }
      return { empresa, filial, usuario };
    });

    const jti = randomUUID();
    const token = app.jwt.sign({ id: result.usuario.id, empresaId: result.empresa.id, email: result.usuario.email, jti, emitidoEmMs: Date.now() }, { expiresIn: '8h' });
    await registrarAuditoria({
      usuarioId: result.usuario.id,
      empresaId: result.empresa.id,
      acao: 'CRIAR',
      entidade: 'Empresa',
      entidadeId: result.empresa.id,
      origem,
      ip: req.ip,
      contexto: 'Cadastro inicial',
    });
    return reply
      .status(201)
      .send({ token, usuario: { id: result.usuario.id, nome: result.usuario.nome, email: result.usuario.email, empresaId: result.empresa.id }, trialFim });
  });

  app.post('/auth/login', { preHandler: loginLimiter }, async (req: FastifyRequest, reply: FastifyReply) => {
    definirSistemaDaRequisicao('auth:login');
    const { email, senha } = z.object({ email: z.string().email().max(180), senha: z.string().min(6).max(200) }).parse(req.body);
    const usuario = await prisma.usuario.findUnique({ where: { email: email.toLowerCase().trim() } });
    const senhaConfere = await conferirSenhaSemRevelarConta(senha, usuario?.senhaHash);
    if (!usuario || usuario.status !== 'ATIVO' || !senhaConfere) {
      return reply.status(401).send({ error: 'Credenciais inválidas.' });
    }
    const empresa = await prisma.empresa.findUnique({ where: { id: usuario.empresaId }, select: { status: true } });
    if (!empresa || empresa.status !== 'ATIVO') {
      return reply.status(403).send({ error: 'Empresa suspensa. Contate o suporte.' });
    }
    // Plano 0.5: com o login em duas etapas ligado, a senha certa NÃO abre a sessão;
    // devolve um desafio de 5 minutos para o código do aplicativo (POST /auth/login/dois-fatores).
    if (usuario.doisFatoresAtivoEm) {
      await registrarAuditoria({
        usuarioId: usuario.id, empresaId: usuario.empresaId, acao: 'LOGIN', entidade: 'Usuario', entidadeId: usuario.id,
        origem: 'MANUAL', ip: req.ip, contexto: 'Senha correta; aguardando o código do login em duas etapas',
      });
      return { precisaDoisFatores: true, desafio: emitirDesafio(app, usuario.id) };
    }
    return concluirLogin(req, usuario);
  });

  /** Abre a sessão (depois da senha e, se ligado, do segundo fator). */
  async function concluirLogin(req: FastifyRequest, usuario: { id: string; empresaId: string; email: string; nome: string }) {
    // Configurações › Segurança: horário de acesso da equipe e tempo da sessão.
    const dados = await prisma.usuario.findUnique({ where: { id: usuario.id }, select: { cargo: true } });
    const faixa = await foraDoHorario(usuario.empresaId, dados?.cargo ?? null).catch(falhaIgnorada('auth/auth.routes', null));
    if (faixa) throw new ErroDeNegocio(`Fora do horário de acesso da equipe (${faixa.replace('-', ' às ')}). Fale com o gerente.`, 403);
    const horas = await parametroNumero(usuario.empresaId, 'seguranca.sessaoHoras');
    await prisma.usuario.update({ where: { id: usuario.id }, data: { ultimoLogin: new Date() } });
    const jti = randomUUID();
    const token = app.jwt.sign({ id: usuario.id, empresaId: usuario.empresaId, email: usuario.email, jti, emitidoEmMs: Date.now() }, { expiresIn: `${horas}h` });
    // Configurações › Segurança › Sessões abertas (encerrar = revogar este jti).
    await prisma.sessaoLogin.create({
      data: {
        empresaId: usuario.empresaId, usuarioId: usuario.id, jti, ip: req.ip ?? null,
        navegador: String(req.headers['user-agent'] ?? '').slice(0, 200) || null,
        expiraEm: new Date(Date.now() + horas * 3_600_000),
      },
    }).catch(falhaIgnorada('auth/auth.routes'));
    await registrarAuditoria({
      usuarioId: usuario.id,
      empresaId: usuario.empresaId,
      acao: 'LOGIN',
      entidade: 'Usuario',
      entidadeId: usuario.id,
      origem: 'MANUAL',
      ip: req.ip,
      contexto: `Login ${usuario.email}`,
    });
    await registrarLoginSucesso(ipDoCliente(req), usuario.email);
    await avisarLoginSuspeito(req, usuario).catch((err) => req.log.warn({ err }, 'falha ao avisar login suspeito'));

    return { token, usuario: { id: usuario.id, nome: usuario.nome, email: usuario.email, empresaId: usuario.empresaId } };
  }

  /**
   * Login certo logo depois de várias senhas erradas: pode ser alguém que acertou a
   * senha de outra pessoa. Fica na auditoria como LOGIN SUSPEITO, a pessoa recebe um
   * e-mail "foi você?" e o monitoramento de segurança gera o alerta para a gerência
   * (regra LOGIN_SUSPEITO em nexus-ai/eventos/regras.ts).
   */
  async function avisarLoginSuspeito(req: FastifyRequest, usuario: { id: string; empresaId: string; email: string; nome: string }) {
    const falhas = await falhasRecentesDoEmail(usuario.email, JANELA_AVISO_LOGIN_MS);
    if (falhas < FALHAS_PARA_AVISO_LOGIN) return;
    const ip = ipDoCliente(req);
    const navegador = String(req.headers['user-agent'] ?? '').slice(0, 120);
    await registrarAuditoria({
      usuarioId: usuario.id, empresaId: usuario.empresaId, acao: 'LOGIN', entidade: 'Usuario', entidadeId: usuario.id, origem: 'MANUAL', ip,
      contexto: `LOGIN SUSPEITO: entrada depois de ${falhas} senhas erradas em ${JANELA_AVISO_LOGIN_MS / 60_000} minutos`,
    });
    const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const texto = `Olá, ${usuario.nome}.\n\nAlguém entrou na sua conta do NEXUS em ${quando}, depois de ${falhas} senhas erradas.\nIP: ${ip}\nNavegador: ${navegador || 'não informado'}\n\nSe foi você, ignore este aviso. Se NÃO foi você, troque a senha agora (Minha conta › Segurança) e avise o gerente.`;
    const html = `<p>Olá, ${esc(usuario.nome)}.</p><p>Alguém entrou na sua conta do NEXUS em <b>${esc(quando)}</b>, depois de <b>${falhas} senhas erradas</b>.</p><p>IP: ${esc(ip)}<br>Navegador: ${esc(navegador || 'não informado')}</p><p>Se foi você, ignore este aviso. <b>Se não foi você, troque a senha agora</b> (Minha conta › Segurança) e avise o gerente.</p>`;
    await enviarEmail({ para: usuario.email, assunto: 'NEXUS: entraram na sua conta depois de várias senhas erradas', texto, html });
  }

  await doisFatoresRoutes(app, { concluirLogin });

  app.post('/auth/logout', { preHandler: [app.authenticate] }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { id, empresaId, jti, exp } = req.user;
    if (jti && exp) {
      await prisma.tokenRevogado.upsert({
        where: { jti },
        update: { expiraEm: new Date(exp * 1000) },
        create: { jti, expiraEm: new Date(exp * 1000) },
      });
    }
    if (jti) await prisma.sessaoLogin.updateMany({ where: { jti, encerradaEm: null }, data: { encerradaEm: new Date() } }).catch(falhaIgnorada('auth/auth.routes'));
    await registrarAuditoria({ usuarioId: id, empresaId, acao: 'LOGOUT', entidade: 'Usuario', entidadeId: id, origem: 'MANUAL', ip: req.ip });
    if (sessaoCookieLigada()) reply.clearCookie(COOKIE_SESSAO, { ...opcoesDoCookie(0), maxAge: undefined })
    return { ok: true };
  });

  // Seção 5: recuperação de senha — gera o token, persiste o hash e envia
  // o token bruto por e-mail real via lib/email.ts (API HTTP da Resend).
  // A resposta ao usuário é deliberadamente idêntica exista ou não o
  // e-mail, para não permitir enumeração de contas cadastradas — inclusive
  // quando o envio falha, para não vazar esse detalhe a quem está testando
  // e-mails ao acaso.
  app.post('/auth/recuperar-senha', { preHandler: recuperacaoLimiter }, async (req: FastifyRequest) => {
    definirSistemaDaRequisicao('auth:recuperar-senha');
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const usuario = await prisma.usuario.findUnique({ where: { email: email.toLowerCase().trim() } });
    if (usuario && usuario.status === 'ATIVO') {
      const tokenBruto = randomBytes(32).toString('hex');
      await prisma.tokenRecuperacaoSenha.create({
        data: {
          usuarioId: usuario.id,
          tokenHash: hashToken(tokenBruto),
          expiraEm: new Date(Date.now() + VALIDADE_TOKEN_RECUPERACAO_MS),
        },
      });
      // O token bruto nunca é logado nem retornado pela API — só o hash
      // fica em banco. Ele só existe em memória neste request, para ir
      // direto para o e-mail.
      const resultado = await enviarEmailRecuperacaoSenha({ para: usuario.email, nome: usuario.nome, tokenBruto });
      await registrarAuditoria({
        usuarioId: usuario.id,
        empresaId: usuario.empresaId,
        acao: 'ALTERAR_CONFIG',
        entidade: 'Usuario',
        entidadeId: usuario.id,
        origem: 'MANUAL',
        ip: req.ip,
        contexto: resultado.enviado ? 'Solicitação de recuperação de senha — e-mail enviado' : 'Solicitação de recuperação de senha — FALHA NO ENVIO DO E-MAIL',
      });
    }
    return { message: 'Se o e-mail existir, as instruções de recuperação foram enviadas.' };
  });

  // Seção 5: recuperação de senha, parte 2 — consome o token e troca a senha.
  app.post('/auth/redefinir-senha', { preHandler: recuperacaoLimiter }, async (req: FastifyRequest, reply: FastifyReply) => {
    definirSistemaDaRequisicao('auth:redefinir-senha');
    const { token, novaSenha } = z.object({ token: z.string().min(10), novaSenha: z.string().min(8) }).parse(req.body);
    const registro = await prisma.tokenRecuperacaoSenha.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!registro || registro.usadoEm || registro.expiraEm < new Date()) {
      return reply.status(400).send({ error: 'Token inválido ou expirado.' });
    }
    const dono = await prisma.usuario.findUnique({ where: { id: registro.usuarioId }, select: { empresaId: true } });
    const minimoRedef = dono ? await parametroNumero(dono.empresaId, 'seguranca.senhaTamanhoMinimo') : 8;
    if (novaSenha.length < minimoRedef) return reply.status(422).send({ error: `A nova senha precisa de ao menos ${minimoRedef} caracteres.` });
    const senhaHash = await hashSenha(novaSenha);
    await prisma.$transaction([
      prisma.usuario.update({ where: { id: registro.usuarioId }, data: { senhaHash, sessoesValidasDesde: new Date(), senhaAlteradaEm: new Date() } }),
      prisma.tokenRecuperacaoSenha.update({ where: { id: registro.id }, data: { usadoEm: new Date() } }),
      // Auditoria 05/12/2026: os OUTROS links pedidos antes continuavam valendo até vencer (1 h).
      // Depois da troca, nenhum link antigo abre mais nada.
      prisma.tokenRecuperacaoSenha.updateMany({ where: { usuarioId: registro.usuarioId, usadoEm: null }, data: { usadoEm: new Date() } }),
    ]);
    const usuario = await prisma.usuario.findUnique({ where: { id: registro.usuarioId }, select: { empresaId: true } });
    await registrarAuditoria({
      usuarioId: registro.usuarioId,
      empresaId: usuario?.empresaId,
      acao: 'ALTERAR_CONFIG',
      entidade: 'Usuario',
      entidadeId: registro.usuarioId,
      origem: 'MANUAL',
      ip: req.ip,
      contexto: 'Redefinição de senha via token',
    });
    return { ok: true };
  });

  // ==========================================================================
  //  Minha conta — Seção 5
  //
  //  Antes a aba "Minha Conta" da tela de Configurações era só LEITURA: nome,
  //  e-mail e empresa apareciam em `Row`, sem botão de edição. O usuário que
  //  precisasse trocar o próprio e-mail (e usa-lo na recuperação de senha)
  //  tinha que pedir a um administrador. Estas rotas devolvem esse controle
  //  ao próprio dono da conta — sem depender de permissão de admin, e sempre
  //  auditadas.
  // ==========================================================================

  const perfilSchema = z.object({
    nome: z.string().min(2).max(160).optional(),
    email: z.string().email().max(180).optional(),
    // P11: exigida só quando o e-mail muda. Nunca é gravada nem auditada.
    senhaAtual: z.string().max(200).optional(),
  });

  /**
   * Atualiza nome e/ou e-mail do usuário LOGADO.
   *
   * O e-mail é a chave de recuperação de senha (`POST /auth/recuperar-senha`
   * busca por `email`), então trocar o e-mail muda para onde o link de
   * recuperação é enviado. Por isso:
   *   • a unicidade é checada no banco (índice `Usuario.email_key`) e
   *     devolvida como 409 legível, sem stacktrace;
   *   • a troca de e-mail é registrada na auditoria com o valor anterior;
   *   • a senha NÃO é alterada aqui — troca de credencial tem rota própria;
   *   • P11: trocar o e-mail exige a SENHA ATUAL. Sem isso, um token vazado
   *     bastaria para apontar a recuperação de senha para outro endereço e
   *     tomar a conta. Trocar só o nome continua sem senha. As senhas
   *     erradas contam no mesmo limite do login (10 por minuto), pela conta
   *     — não pelo `email` do corpo, que aqui é o endereço NOVO e poderia
   *     ser trocado a cada tentativa (ou usado para travar o login alheio).
   *
   * `app.authenticate` já garante que o usuário existe e o token é válido.
   */
  app.put('/auth/me', { preHandler: [app.authenticate] }, async (req: FastifyRequest, reply: FastifyReply) => {
    const dados = perfilSchema.parse(req.body ?? {});
    const { id: usuarioId, empresaId } = req.user as any;

    const anterior = await prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { nome: true, email: true, status: true, senhaHash: true },
    });
    if (!anterior) throw new ErroDeNegocio('Usuário não encontrado.', 404);
    if (anterior.status !== 'ATIVO') throw new ErroDeNegocio('Conta inativa — não é possível editar o perfil.', 403);

    const atualizacoes: Record<string, unknown> = {};
    if (dados.nome !== undefined) atualizacoes.nome = dados.nome.trim();
    if (dados.email !== undefined) {
      const email = dados.email.toLowerCase().trim();
      if (email !== anterior.email) {
        // P11: a troca de e-mail exige a senha atual, conferida antes de
        // qualquer outra checagem (inclusive a de e-mail já usado, para não
        // revelar se um endereço existe a quem não sabe a senha).
        if (!dados.senhaAtual) {
          return reply.status(400).send({ error: 'Informe a sua senha atual para trocar o e-mail.' });
        }
        const desde = new Date(Date.now() - JANELA_CONFIRMACAO_SENHA_MS);
        const falhasRecentes = await comoSistema('auth:confirmar-senha', () =>
          prisma.loginAttempt.count({ where: { email: anterior.email, sucesso: false, createdAt: { gte: desde } } }),
        );
        if (falhasRecentes >= MAX_FALHAS_CONFIRMACAO_SENHA) {
          reply.header('Retry-After', String(Math.ceil(JANELA_CONFIRMACAO_SENHA_MS / 1000)));
          return reply.status(429).send({ error: 'Muitas tentativas. Tente novamente em instantes.' });
        }
        if (!(await verificarSenha(dados.senhaAtual, anterior.senhaHash))) {
          await comoSistema('auth:confirmar-senha', () =>
            prisma.loginAttempt.create({ data: { ip: ipDoCliente(req), email: anterior.email, sucesso: false } }),
          );
          await registrarAuditoria({
            usuarioId,
            empresaId,
            acao: 'ALTERAR_CONFIG',
            entidade: 'Usuario',
            entidadeId: usuarioId,
            origem: 'MANUAL',
            ip: req.ip,
            contexto: 'Tentativa de trocar o e-mail da conta recusada — senha atual incorreta.',
          });
          return reply.status(401).send({ error: 'Senha atual incorreta.' });
        }
        // E-mail é único no sistema inteiro: checagem em escopo de sistema (RLS).
        const dono = await comoSistema('auth:email-unico', () =>
          prisma.usuario.findUnique({ where: { email }, select: { id: true } }),
        );
        if (dono && dono.id !== usuarioId) {
          return reply.status(409).send({ error: 'Este e-mail já está em uso por outra conta.' });
        }
        atualizacoes.email = email;
      }
    }

    if (Object.keys(atualizacoes).length === 0) {
      return { id: usuarioId, nome: anterior.nome, email: anterior.email, status: anterior.status };
    }

    const usuario = await prisma.usuario.update({ where: { id: usuarioId }, data: atualizacoes });

    await registrarAuditoria({
      usuarioId,
      empresaId,
      acao: 'EDITAR',
      entidade: 'Usuario',
      entidadeId: usuarioId,
      valorAnterior: { nome: anterior.nome, email: anterior.email },
      valorNovo: { nome: usuario.nome, email: usuario.email },
      origem: 'MANUAL',
      ip: req.ip,
      contexto: dados.email !== undefined && atualizacoes.email
        ? 'E-mail da conta alterado — a recuperação de senha passa a usar o novo e-mail.'
        : 'Nome da conta alterado pelo próprio usuário.',
    });

    return { id: usuario.id, nome: usuario.nome, email: usuario.email, status: usuario.status };
  });

  /**
   * Troca de senha do usuário logado, exigindo a senha ATUAL.
   *
   * Pedir a senha atual é o que impede que alguém com a sessão aberta
   * (computador compartilhado, token roubado) troque a senha sem ser o dono.
   * Sem o e-mail ou o token de recuperação, a troca é impossível — que é
   * exatamente o caminho de "esqueci minha senha".
   *
   * O que muda aqui:
   *   • a senha é gravada com hash bcrypt (nunca em texto puro);
   *   • a sessão atual é revogada de verdade, via `TokenRevogado` (o
   *     `authenticate` consulta essa tabela), para que a troca encerre a
   *     sessão aberta e o usuário entre de novo com a nova senha;
   *   • a troca é auditada.
   */
  app.post('/auth/alterar-senha', { preHandler: [app.authenticate, loginLimiter] }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { senhaAtual, novaSenha } = z
      .object({
        senhaAtual: z.string().min(1),
        novaSenha: z.string().min(8, 'A nova senha precisa de ao menos 8 caracteres.'),
      })
      .parse(req.body);
    const { id: usuarioId, empresaId, jti, exp } = req.user as any;
    const minimo = await parametroNumero(empresaId, 'seguranca.senhaTamanhoMinimo');
    if (novaSenha.length < minimo) return reply.status(422).send({ error: `A nova senha precisa de ao menos ${minimo} caracteres (regra da empresa).` });

    const usuario = await prisma.usuario.findUnique({ where: { id: usuarioId }, select: { senhaHash: true } });
    if (!usuario) throw new ErroDeNegocio('Usuário não encontrado.', 404);
    if (!(await verificarSenha(senhaAtual, usuario.senhaHash))) {
      return reply.status(401).send({ error: 'Senha atual incorreta.' });
    }

    const senhaHash = await hashSenha(novaSenha);
    // Encerra TODAS as sessões do usuário (não só a atual): tokens anteriores ao marco são recusados.
    await prisma.usuario.update({ where: { id: usuarioId }, data: { senhaHash, sessoesValidasDesde: new Date(), senhaAlteradaEm: new Date() } });

    if (jti && exp) {
      await prisma.tokenRevogado.upsert({
        where: { jti },
        update: { expiraEm: new Date(exp * 1000) },
        create: { jti, expiraEm: new Date(exp * 1000) },
      });
    }

    await registrarAuditoria({
      usuarioId,
      empresaId,
      acao: 'ALTERAR_CONFIG',
      entidade: 'Usuario',
      entidadeId: usuarioId,
      origem: 'MANUAL',
      ip: req.ip,
      contexto: 'Senha da conta alterada pelo próprio usuário — sessão revogada.',
    });

    return { ok: true, mensagem: 'Senha alterada. Entre novamente com a nova senha.' };
  });

  /**
   * P13 — diagnóstico da cadeia de proxies (só administrador da empresa). Mostra,
   * para a requisição de QUEM CHAMA, que IP o servidor escolheria com 0..3
   * proxies confiáveis — é o que define `TRUST_PROXY_HOPS` sem chute. Não lê nem
   * mostra IP de mais ninguém.
   */
  app.get('/auth/diagnostico-ip', { preHandler: [app.authenticate, await permissaoMiddleware('empresa', 'administrar')] }, async (req: FastifyRequest) => diagnosticoCadeiaIp(req));

  // Fase 4 · 6 — cada pessoa escolhe se recebe o resumo dos alertas por e-mail (Minha conta).
  app.get('/auth/me/alertas-email', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { id } = req.user as any;
    const u = await prisma.usuario.findUniqueOrThrow({ where: { id }, select: { alertasPorEmail: true, email: true } });
    return { alertasPorEmail: u.alertasPorEmail, email: u.email };
  });
  app.put('/auth/me/alertas-email', { preHandler: [app.authenticate] }, async (req: FastifyRequest) => {
    const { id, empresaId } = req.user as any;
    const { alertasPorEmail } = z.object({ alertasPorEmail: z.boolean() }).parse(req.body ?? {});
    const u = await prisma.usuario.update({ where: { id }, data: { alertasPorEmail }, select: { alertasPorEmail: true, email: true } });
    await registrarAuditoria({ usuarioId: id, empresaId, acao: 'EDITAR', entidade: 'Usuario', entidadeId: id, valorNovo: { alertasPorEmail }, origem: 'MANUAL', ip: req.ip, contexto: `Alertas por e-mail ${alertasPorEmail ? 'ligados' : 'desligados'} pela própria pessoa` });
    return u;
  });

  app.get('/auth/me', { preHandler: [app.authenticate] }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.user as any;
    const usuario = await prisma.usuario.findUnique({
      where: { id },
      include: { empresa: true },
    });
    if (!usuario) {
      return reply.status(404).send({ error: 'Usuário não encontrado' });
    }
    const permissoes = await prisma.permissao.findMany({
      where: { usuarioId: id, permitido: true },
    });

    return {
      id: usuario.id,
      name: usuario.nome,
      email: usuario.email,
      status: usuario.status,
      // P8: filial do usuário (null = todas). A tela usa como padrão do lançamento.
      filialId: usuario.filialId ?? null,
      company: {
        id: usuario.empresa.id,
        nome: usuario.empresa.nome,
        cnpj: usuario.empresa.cnpj,
        status: usuario.empresa.status,
      },
      permissions: permissoes.map((p: any) => `${p.modulo}:${p.acao}`),
    };
  });
}
