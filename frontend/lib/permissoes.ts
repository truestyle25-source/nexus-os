'use client';

/**
 * Permissões do usuário logado (GET /auth/me), carregadas UMA vez por sessão e
 * compartilhadas pelas telas. Fase 5 (C-10): a tela não chama o que o cargo não pode
 * usar e não oferece botão que o servidor vai recusar.
 *
 * Isto só esconde e evita chamadas inúteis: quem barra de verdade continua sendo o
 * servidor (permissaoMiddleware). Sem resposta do /auth/me, nada é escondido.
 */
import { useEffect, useState } from 'react';
import api, { getToken } from './api';

let cache: { token: string; promessa: Promise<string[] | null> } | null = null;

export function carregarPermissoes(): Promise<string[] | null> {
  const token = getToken() ?? '';
  if (!cache || cache.token !== token) {
    const promessa = api
      .get<{ permissions?: string[] }>('/auth/me')
      .then(({ data }) => (Array.isArray(data?.permissions) ? data.permissions : null))
      .catch(() => {
        cache = null; // tenta de novo na próxima tela
        return null;
      });
    cache = { token, promessa };
  }
  return cache.promessa;
}

/**
 * `undefined` = ainda carregando; `null` = indisponível (não esconde nada);
 * lista = permissões no formato "modulo:acao".
 */
export function usePermissoes(): string[] | null | undefined {
  const [permissoes, setPermissoes] = useState<string[] | null | undefined>(undefined);
  useEffect(() => {
    let vivo = true;
    void carregarPermissoes().then((p) => { if (vivo) setPermissoes(p); });
    return () => { vivo = false; };
  }, []);
  return permissoes;
}

/** Tem ao menos uma das permissões? Sem lista (indisponível) responde sim: o servidor decide. */
export function pode(permissoes: string[] | null | undefined, ...exigidas: string[]): boolean {
  if (permissoes == null) return true;
  return exigidas.some((p) => permissoes.includes(p));
}
