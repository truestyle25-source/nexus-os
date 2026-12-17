/**
 * Para `.catch(...)` de carregamentos auxiliares da tela (lista de filiais, permissões,
 * avisos…), em que a tela continua funcionando sem o dado. Antes eram `.catch(() => {})`
 * e a falha sumia sem rastro (achado A-03). Agora o resultado na tela é o MESMO
 * (devolve `valor`, nada novo aparece), mas a falha fica no console do navegador
 * com o local, para o suporte enxergar.
 */
export function falhaIgnorada(local: string): (erro: unknown) => undefined;
export function falhaIgnorada<T>(local: string, valor: T): (erro: unknown) => T;
export function falhaIgnorada<T>(local: string, valor?: T) {
  return (erro: unknown) => {
    const msg = erro instanceof Error ? erro.message : String(erro);
    if (typeof console !== 'undefined') console.warn(`[NEXUS] falha ignorada em ${local}: ${msg}`);
    return valor;
  };
}
