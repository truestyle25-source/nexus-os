/**
 * O que nunca pode ficar legível na trilha de auditoria.
 *
 * Quem lê a auditoria não é, necessariamente, quem pode ver o dado: antes, editar um fornecedor
 * gravava o cadastro inteiro na trilha, com chave PIX e conta bancária.
 */

/** Dados bancários do fornecedor: só com `fornecedores.administrar`, e nunca na auditoria. */
export const CAMPOS_BANCARIOS = [
  'chavePix', 'tipoChavePix', 'banco', 'codigoBanco', 'agencia', 'conta', 'contaDigito', 'tipoConta', 'titular', 'titularDocumento',
] as const;

/** Segredos: protegidos em qualquer registro. */
const SEGREDOS = new Set(['senha', 'senhaHash', 'senhaCriptografada', 'chaveHash', 'doisFatoresSegredo', 'doisFatoresRecuperacao', 'accessToken', 'refreshToken']);
const BANCARIOS = new Set<string>(CAMPOS_BANCARIOS);

export const PROTEGIDO = '(protegido)';

function trocar(valor: unknown, esconder: (chave: string) => boolean, marca: string): unknown {
  if (Array.isArray(valor)) return valor.map((v) => trocar(v, esconder, marca));
  if (!valor || typeof valor !== 'object') return valor;
  // Decimal e Date viram texto do mesmo jeito que o Prisma faz ao gravar em coluna JSON.
  if (typeof (valor as { toJSON?: unknown }).toJSON === 'function') return (valor as { toJSON: () => unknown }).toJSON();
  const prototipo = Object.getPrototypeOf(valor);
  if (prototipo !== Object.prototype && prototipo !== null) return valor;
  return Object.fromEntries(Object.entries(valor).map(([k, v]) => [
    k, esconder(k) && v !== null && v !== undefined && v !== '' ? marca : trocar(v, esconder, marca),
  ]));
}

/** Cópia do valor com segredos (sempre) e dados bancários (de fornecedor) trocados por "(protegido)". */
export function protegerParaAuditoria<T>(entidade: string, valor: T): T {
  const fornecedor = entidade === 'Fornecedor';
  return trocar(valor, (k) => SEGREDOS.has(k) || (fornecedor && BANCARIOS.has(k)), PROTEGIDO) as T;
}

/** Cópia do valor com os campos pessoais informados trocados por "(anonimizado)". */
export function anonimizarCampos<T>(valor: T, campos: readonly string[]): T {
  const alvo = new Set(campos);
  return trocar(valor, (k) => alvo.has(k), '(anonimizado)') as T;
}
