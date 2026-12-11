import fp from 'fastify-plugin'
import { CABECALHO_APP, COOKIE_SESSAO, aplicarSessaoNaResposta, opcoesDoCookie, pareceCsrf, sessaoCookieLigada, tokenDaRequisicao } from '../lib/sessao-cookie.js'
import { prisma } from '../lib/prisma.js'
import { abrirContextoRequisicao, comoSistema, definirTenantDaRequisicao, guardarPermissoesDaRequisicao, permissoesDaRequisicao } from '../lib/tenant-context.js'
import { acessoDaEmpresa, bloqueioLigado, planoDaEmpresa } from '../modules/assinatura/acesso.service.js'
import { modulosDoPlano, moduloDaRota, NOME_MODULO, requisicaoPermitida } from '../modules/assinatura/planos.js'
import { regraDeAcesso } from '../modules/parametros/acesso-regras.js'

/**
 * Valida o identificador do usuário extraído do JWT.
 * Retorna o ID do usuário e a empresaId se válido, ou null em caso de falha.
 * Esta função garante que:
 * - O ID existe e é do tipo string
 - O ID não está vazio nem em branco
 - O usuário existe no banco de dados
 - O usuário está ativo (status = 'ATIVO')
 - Retorna também a empresaId para validação de contexto (empresa diferente)
 */
async function validarUsuarioId(user: { id?: unknown; iat?: unknown; emitidoEmMs?: unknown; jti?: unknown } | null | undefined): Promise<{ id: string; empresaId: string; cargo: string | null; doisFatores: boolean; senhaDesde: Date | null; revogado: boolean; permissoes: string[] } | null> {
  const rawId = user?.id

  // 1. Verificar se o ID existe e é do tipo string
  if (typeof rawId !== 'string') {
    return null
  }

  const id = rawId.trim()

  // 2. Verificar que o ID não está vazio nem apenas espaços
  if (id.length === 0) {
    return null
  }

  // 3. Verificar se o usuário existe no banco de dados
  // Escopo de sistema: a empresa ainda não é conhecida (é justamente o que
  // estamos validando). A busca é por `id` vindo de um JWT com assinatura válida.
  //
  // Performance (09/12/2026): UMA consulta traz o usuário, se o token (jti) foi
  // revogado e as permissões concedidas. Antes eram 3 consultas separadas por
  // requisição (usuário, TokenRevogado, Permissao), cada uma com BEGIN,
  // set_config e COMMIT: 12 idas ao banco antes de qualquer dado. As regras não
  // mudaram: mesmas colunas, revogação só vale para tokens ainda não vencidos e
  // a permissão continua sendo lida do banco a cada requisição (nada vem do JWT).
  const jti = typeof user?.jti === 'string' && user.jti ? user.jti : null
  const linhas = await comoSistema('auth:validar-usuario', () =>
    prisma.$queryRaw<Array<{
      id: string; status: string; empresaId: string; sessoesValidasDesde: Date | null; cargo: string | null
      doisFatoresAtivoEm: Date | null; senhaAlteradaEm: Date | null; createdAt: Date | null
      revogado: boolean; permissoes: string[] | null
    }>>`SELECT u."id", u."status"::text AS "status", u."empresaId", u."sessoesValidasDesde", u."cargo",
        u."doisFatoresAtivoEm", u."senhaAlteradaEm", u."createdAt",
        (${jti}::text IS NOT NULL AND EXISTS (
          SELECT 1 FROM "TokenRevogado" t WHERE t."jti" = ${jti}::text AND t."expiraEm" > ${new Date()}
        )) AS "revogado",
        ARRAY(SELECT p."modulo" || ':' || p."acao" FROM "Permissao" p WHERE p."usuarioId" = u."id" AND p."permitido" = true) AS "permissoes"
      FROM "Usuario" u WHERE u."id" = ${id} LIMIT 1`,
  )
  const usuarioExistente = linhas[0]

  if (!usuarioExistente) {
    return null
  }

  // 4. Verificar se o usuário está ativo
  if (usuarioExistente.status !== 'ATIVO') {
    return null
  }

  // 5. Sessões encerradas em massa (troca/redefinição de senha): tokens emitidos
  //    antes do marco são recusados. Tokens do login atual trazem `emitidoEmMs`
  //    (precisão de ms). Tokens sem essa claim usam o `iat` (segundos) e, por
  //    segurança, só valem se emitidos num segundo POSTERIOR ao da troca.
  if (usuarioExistente.sessoesValidasDesde) {
    const marcoMs = usuarioExistente.sessoesValidasDesde.getTime()
    const valido = typeof user?.emitidoEmMs === 'number'
      ? user.emitidoEmMs >= marcoMs
      : typeof user?.iat === 'number' && user.iat > Math.floor(marcoMs / 1000)
    if (!valido) {
      return null
    }
  }

  // 5. Retornar o ID válido e a empresaId para validação de contexto (empresa diferente)
  return {
    id: usuarioExistente.id,
    empresaId: usuarioExistente.empresaId,
    cargo: usuarioExistente.cargo ?? null,
    doisFatores: Boolean(usuarioExistente.doisFatoresAtivoEm),
    // Base da validade da senha (Configurações › Segurança): última troca, ou a criação da conta.
    senhaDesde: usuarioExistente.senhaAlteradaEm ?? usuarioExistente.createdAt ?? null,
    revogado: Boolean(usuarioExistente.revogado),
    permissoes: usuarioExistente.permissoes ?? [],
  }
}

/** Cargos que precisam do login em duas etapas (o dono da conta é cadastrado como GESTOR). */
const CARGOS_COM_DOIS_FATORES = /^(GESTOR|GERENTE|ADMIN|ADMINISTRADOR|DONO|PROPRIETARIO|SUPERVISOR)$/i
/** Liga em produção; EXIGIR_2FA_GESTORES=0 desliga, =1 liga em qualquer ambiente. */
export function exigenciaDoisFatoresLigada(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.EXIGIR_2FA_GESTORES === '0') return false
  return env.EXIGIR_2FA_GESTORES === '1' || env.NODE_ENV === 'production'
}
const LIBERADOS_SEM_DOIS_FATORES = [/^\/auth(\/|$|\?)/, /^\/health/, /^\/suporte(\/|$|\?)/]
export function precisaLigarDoisFatores(u: { cargo: string | null; doisFatores: boolean }, url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (u.doisFatores || !exigenciaDoisFatoresLigada(env) || !CARGOS_COM_DOIS_FATORES.test((u.cargo ?? '').trim())) return false
  const caminho = url.split('?')[0]
  return !LIBERADOS_SEM_DOIS_FATORES.some((r) => r.test(caminho))
}

export const registerAuthentication = fp(async (app: any) => {
  // Contexto de empresa por requisição (RLS). Estilo callback de propósito: o
  // contexto aberto aqui se propaga por todo o ciclo da requisição.
  app.addHook('onRequest', (_request: any, _reply: any, done: () => void) => {
    abrirContextoRequisicao(done)
  })

  // Sessão em cookie HttpOnly (lib/sessao-cookie.ts): só com SESSAO_COOKIE=1.
  if (sessaoCookieLigada()) {
    app.addHook('onSend', async (request: any, reply: any, payload: unknown) => {
      if (typeof payload !== 'string') return payload
      return aplicarSessaoNaResposta(request.url, reply.statusCode, payload, (valor, maxAge) => {
        reply.setCookie(COOKIE_SESSAO, valor, opcoesDoCookie(maxAge))
      })
    })
  }

  app.decorate('authenticate', async function (request: any, reply: any) {
    // Com a sessão no cookie, o navegador manda o cookie e o cabeçalho leva só o
    // marcador sem assinatura: o token de verdade vem do cookie.
    const escolhido = sessaoCookieLigada()
      ? tokenDaRequisicao(request.headers.authorization, request.cookies?.[COOKIE_SESSAO])
      : null
    if (escolhido?.origem === 'cookie') {
      if (pareceCsrf(request.method, 'cookie', request.headers[CABECALHO_APP])) {
        return reply.status(403).send({ message: 'Requisição recusada: abra o NEXUS pelo endereço oficial.' })
      }
      request.headers.authorization = `Bearer ${escolhido.token}`
    }
    try {
      await request.jwtVerify()
    } catch (err) {
      return reply.status(401).send({ message: 'Não autenticado' })
    }

    // NEXUS CLUB (trava 2 de 3): crachá de consumidor nunca entra no sistema da empresa.
    // (Trava 1: o id dele não está na tabela de usuários. Trava 3: é assinado com outro segredo.)
    if (request.user?.tipo === 'CONSUMIDOR' || request.user?.aud === 'nexus-club') {
      return reply.status(401).send({ message: 'Não autenticado' })
    }
    // Qualquer token com `tipo` (autorização do supervisor, desafio do login em duas
    // etapas…) é de uso específico e nunca vale como sessão.
    if (request.user?.tipo) {
      return reply.status(401).send({ message: 'Não autenticado' })
    }

    // Validacao aprimorada do identificado do usuario a partir do JWT.
    // O payload do JWT e DECLARADO com `id: string` (src/types/fastify.d.ts),
    // mas a assinatura de tipos nao e validacao em runtime: um token assinado sem
    // a claim `id`, com `id` vazio, em branco ou de tipo inesperado, passa pelo
    // jwtVerify() sem erro e deixa request.user.id como undefined. Nesse caso o
    // Prisma ignora o campo undefined dentro de where (o filtro nao e gerado)
    // e a consulta passa a valer para QUALQUER usuario do banco: uma permissao
    // pertencente a outra pessoa autorizaria a requisição atual (fail-open).

    const usuarioValidado = await validarUsuarioId(request.user)

    if (!usuarioValidado) {
      return reply.status(401).send({
        message: 'Token inválido: identificacao de usuario ausente ou invalida.',
      })
    }

    // Armazenar o usuario validado no request para uso subsequente das rotas
    request.usuarioValidado = usuarioValidado

    // Sobrescreve a empresaId do JWT com o valor validado no banco de dados.
    // Isso elimina o risco de acesso inter-empresa caso o JWT seja forjado
    // com uma empresaId diferente (ex.: JWT_SECRET comprometido). Todas as
    // rotas que leem req.user.empresaId passam a usar o valor do banco.
    request.user.empresaId = usuarioValidado.empresaId

    // A partir daqui todas as consultas desta requisição rodam no contexto da
    // empresa validada no banco (set_config por transação, ver lib/prisma.ts).
    definirTenantDaRequisicao(usuarioValidado.empresaId, usuarioValidado.id)
    // Permissões lidas na mesma consulta acima: valem só para esta requisição.
    guardarPermissoesDaRequisicao(usuarioValidado.id, usuarioValidado.permissoes)

    // Toda linha de log desta requisição passa a identificar empresa e usuário (ids, sem dado pessoal).
    request.log = request.log.child({ empresaId: usuarioValidado.empresaId, usuarioId: usuarioValidado.id })

    // Revogacao de token (Seção 5 — "Alterar senha").
    //
    // A tabela `TokenRevogado` já existia no schema, mas NENHUMA rota a
    // consultava: a revogação de sessão estava declarada e nunca aplicada.
    // Sem esta checagem, trocar a senha não encerraria a sessão aberta — o
    // token antigo continuaria valendo até expirar sozinho.
    //
    // A consulta só roda quando há `jti` no token (tokens assinados por
    // `signJwt` sempre têm) e é filtrada por `expiraEm`: tokens revogados já
    // vencidos são descartados, então a tabela não cresce para sempre.
    // Performance (09/12/2026): a checagem veio na mesma consulta que validou o usuário.
    if (usuarioValidado.revogado) {
      return reply.status(401).send({ message: 'Sessão encerrada. Entre novamente.' })
    }

    // Decisão do dono (03/12/2026): gerente sem login em duas etapas só acessa a ligação dele.
    if (precisaLigarDoisFatores(usuarioValidado, request.url)) {
      return reply.status(403).send({ error: 'Gerentes precisam ligar o login em duas etapas antes de continuar.', codigo: 'EXIGE_DOIS_FATORES' })
    }

    // Configurações › Segurança: senha vencida e horário de acesso da equipe.
    const regra = await regraDeAcesso(usuarioValidado.empresaId, usuarioValidado, request.url)
    if (regra) return reply.status(403).send(regra)

    // D7 (SIM-C): módulo fora do plano (ou do ramo) fica fechado também no servidor, não só no menu.
    const moduloPedido = moduloDaRota(request.url, request.method)
    if (moduloPedido) {
      const { plano, ramo, ramosExtras, adicionais } = await planoDaEmpresa(usuarioValidado.empresaId)
      const modulos = modulosDoPlano(plano, ramo, { ramosExtras, adicionais })
      if (modulos && !modulos.includes(moduloPedido)) {
        return reply.status(403).send({ error: `${NOME_MODULO[moduloPedido] ?? 'Este recurso'} não faz parte do seu plano. Veja os planos na tela Assinatura.`, codigo: 'FORA_DO_PLANO' })
      }
    }

    // Etapa B (SaaS): bloqueio gradual por falta de pagamento. Só com ASSINATURA_BLOQUEIO=1.
    // O bloqueio feito à mão no NEXUS Admin vale sempre (acesso.manual).
    // Pagar, sair, exportar dados (LGPD) e a tela de assinatura continuam sempre abertos.
    {
      const acesso = await acessoDaEmpresa(usuarioValidado.empresaId)
      if ((bloqueioLigado() || acesso.manual) && !requisicaoPermitida(acesso.nivel, request.method, request.url)) {
        return reply.status(402).send({ error: acesso.motivo, codigo: 'ASSINATURA_' + acesso.nivel })
      }
    }
  })
})

/**
 * Identificador do usuário autenticado, pronto para alimentar a consulta de
 * permissões.
 *
 * O payload do JWT é DECLARADO com `id: string` (src/types/fastify.d.ts), mas
 * assinatura de tipos não é validação em runtime: um token assinado sem a
 * claim `id` — ou com `id` vazio, em branco ou de tipo inesperado — passa pelo
 * jwtVerify() sem erro e deixa `request.user.id` como `undefined`. Nesse caso
 * o Prisma ignora o campo `undefined` dentro de `where` (o filtro não é gerado)
 * e a consulta passa a valer para QUALQUER usuário do banco: uma permissão
 * pertencente a outra pessoa autorizaria a requisição atual (fail-open).
 *
 * Devolve `null` quando a identidade não é utilizável, para que os middlewares
 * de permissão rejeitem a requisição ANTES de tocar no banco. A identidade
 * nunca é decidida a partir do banco — apenas conferida —, então isto não
 * enfraquece a checagem de permissões nem altera o contrato do JWT.
 */
function usuarioIdAutenticado(user: { id?: unknown } | null | undefined): string | null {
  const id = user?.id
  if (typeof id !== 'string') return null
  return id.trim() === '' ? null : id
}


export function permissaoMiddleware(modulo: string, acao: string) {
  return async function (request: any, reply: any) {
    const user = (request as any).user
    if (!user) {
      return reply.status(401).send({ message: 'Não autenticado' })
    }

    // Identidade sem claim `id` utilizável: rejeita ANTES da consulta Prisma.
    // Com `usuarioId: undefined` o Prisma ignora o filtro dentro de `where`
    // (o campo simplesmente não entra na query) e a consulta encontraria a
    // permissão de QUALQUER usuário — fail-open confirmado empiricamente.
    const usuarioId = usuarioIdAutenticado(user)
    if (!usuarioId) {
      return reply.status(401).send({ message: 'Token sem identificação de usuário válida' })
    }

    // Checagem no BANCO (Secao 6): a checagem e no banco, nao no JWT. O token do
    // login nao carrega permissoes, e permissoes editadas via
    // PUT /usuarios/:id/permissoes precisam valer no mesmo instante. Ausencia de linha = NEGADO.
    const daRequisicao = permissoesDaRequisicao(usuarioId)
    const permissao = daRequisicao
      ? daRequisicao.has(`${modulo}:${acao}`)
      : await prisma.permissao.findFirst({
          where: { usuarioId, modulo, acao, permitido: true },
          select: { id: true },
        })

    if (!permissao) {
      return reply.status(403).send({ error: 'Permissão negada' })
    }
  }
}

/**
 * Libera a rota para quem tiver QUALQUER UMA das permissões informadas.
 *
 * Existe para o caso em que uma funcionalidade é legitimamente acessada por
 * dois módulos diferentes, e exigir um só deixa a tela quebrada para metade dos
 * usuários. O exemplo real é a avaliação DISC: ela mora na aba Relatórios
 * (módulo `relatorios`) mas fala de pessoas (módulo `rh`), e cada rota pedia um
 * módulo diferente do contexto em que era usada. Sem isto, quem tinha acesso a
 * Relatórios e não a RH entrava na página e recebia 403 sem explicação.
 *
 * A checagem continua no BANCO e com a mesma regra do middleware simples:
 * ausência de linha = negado, e nada é decidido a partir do JWT.
 *
 * IMPORTANTE: aceitar "relatorios OU rh" NÃO concede acesso ao RH inteiro. Só
 * vale para as rotas que listam este middleware, e cada uma deve devolver
 * apenas o mínimo necessário para a finalidade. Quem ganha `rh` por esta via
 * não passa a enxergar folha, ponto, advertências ou o cadastro completo.
 */
export function permissaoQualquerDas(requisitos: Array<{ modulo: string; acao: string }>) {
  return async function (request: any, reply: any) {
    const user = (request as any).user
    if (!user) {
      return reply.status(401).send({ message: 'Não autenticado' })
    }

    // Mesmo guard do permissaoMiddleware: identidade sem claim `id` utilizável
    // é rejeitada ANTES da consulta Prisma, sob o mesmo risco de fail-open
    // (o filtro `usuarioId: undefined` seria ignorado pelo Prisma).
    const usuarioId = usuarioIdAutenticado(user)
    if (!usuarioId) {
      return reply.status(401).send({ message: 'Token sem identificação de usuário válida' })
    }

    const daRequisicao = permissoesDaRequisicao(usuarioId)
    const concedida = daRequisicao
      ? requisitos.some((r) => daRequisicao.has(`${r.modulo}:${r.acao}`))
      : await prisma.permissao.findFirst({
          where: {
            usuarioId,
            permitido: true,
            OR: requisitos.map((r) => ({ modulo: r.modulo, acao: r.acao })),
          },
          select: { id: true },
        })

    if (!concedida) {
      return reply.status(403).send({ error: 'Permissão negada' })
    }
  }
}


