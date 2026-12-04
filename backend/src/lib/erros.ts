/**
 * Erro de regra de negócio (Seção 45: "mensagens claras", "não esconder
 * erros"). Use isto quando quiser controlar o status HTTP retornado —
 * ex.: 404 para "não encontrado", 409 para conflito, 422 para regra violada.
 *
 * Rotas que apenas fazem `throw new Error('mensagem')` continuam
 * funcionando: o error handler global (server.ts) trata qualquer Error
 * simples lançado deliberadamente no código da aplicação como HTTP 400,
 * usando a própria mensagem. ErroDeNegocio existe para os casos em que
 * 400 não é o status correto.
 */
export class ErroDeNegocio extends Error {
  status: number;
  /** Campos a mais na resposta (ex.: `codigo` que a tela reconhece). Nunca dados internos. */
  extra?: Record<string, unknown>;
  constructor(message: string, status = 400, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ErroDeNegocio';
    this.status = status;
    if (extra) this.extra = extra;
  }
}

/**
 * Plano 7.1 — funcionalidade que depende de configuração ainda não feita (PIX, cartão, fiscal,
 * IA, armazenamento, Shopee…). Responde 503 com a mensagem, mas vai para o log como AVISO:
 * não é defeito do servidor e não deve disparar alerta de erro.
 */
export class FuncionalidadeNaoConfigurada extends ErroDeNegocio {
  constructor(message: string) {
    super(message, 503);
    this.name = 'FuncionalidadeNaoConfigurada';
  }
}

export const NaoEncontrado = (mensagem: string): ErroDeNegocio => new ErroDeNegocio(mensagem, 404);
export const Conflito = (mensagem: string): ErroDeNegocio => new ErroDeNegocio(mensagem, 409);
export const NaoAutorizado = (mensagem: string): ErroDeNegocio => new ErroDeNegocio(mensagem, 403);
