'use client';

import { useEffect } from 'react';
import { lerPrefs } from '@/lib/prefs';
import { criarTradutor, traduzirDocumento, traduzirHtml, type Dicionario } from '@/lib/traducao/motor';

/**
 * Liga a tradução da interface (inglês/espanhol) depois que o React hidrata.
 *
 * Em português não carrega nada: o dicionário só é baixado quando o idioma
 * salvo é en-US ou es-ES. Enquanto ele chega, o `ThemeScript` deixa a página
 * escondida (atributo `data-traduzindo` no <html>) para não piscar português.
 */
export default function Tradutor() {
  useEffect(() => {
    const raiz = document.documentElement;
    const mostrar = () => raiz.removeAttribute('data-traduzindo');
    const idioma = lerPrefs().idioma;
    // O app do Clube, o cardápio e o acompanhamento do pedido são telas do
    // CLIENTE da loja: ficam sempre em português.
    const telaDoCliente = /^\/(club|cardapio|acompanhar)(\/|$)/.test(window.location.pathname);
    if ((idioma !== 'en-US' && idioma !== 'es-ES') || telaDoCliente) {
      mostrar();
      return;
    }

    let desligar: (() => void) | null = null;
    let cancelado = false;
    const carregar =
      idioma === 'en-US'
        ? import('@/lib/traducao/en.json')
        : import('@/lib/traducao/es.json');

    carregar
      .then((mod) => {
        if (cancelado) return;
        const dic = ((mod as { default?: Dicionario }).default ?? mod) as Dicionario;
        const traduzir = criarTradutor(dic);
        desligar = traduzirDocumento(document, traduzir);

        // Avisos do navegador.
        const w = window as Window & { __nxTraduzido?: boolean };
        if (!w.__nxTraduzido) {
          w.__nxTraduzido = true;
          const alertOrig = window.alert.bind(window);
          const confirmOrig = window.confirm.bind(window);
          const promptOrig = window.prompt.bind(window);
          const tr = (m: unknown) => {
            const s = m === undefined ? '' : String(m);
            return traduzir(s) ?? s;
          };
          window.alert = (m?: unknown) => alertOrig(tr(m));
          window.confirm = (m?: string) => confirmOrig(tr(m));
          window.prompt = (m?: string, d?: string) => promptOrig(tr(m), d);

          // Janelas de impressão (escala, etiquetas, vale-troca...): o HTML é
          // traduzido antes de ser escrito na janela nova.
          const openOrig = window.open.bind(window);
          window.open = (...args: Parameters<typeof window.open>) => {
            const nova = openOrig(...args);
            try {
              if (nova && nova.document) {
                const d = nova.document;
                const writeOrig = d.write.bind(d);
                d.write = (...partes: string[]) => writeOrig(...partes.map((p) => traduzirHtml(String(p), traduzir)));
              }
            } catch {
              /* janela de outro site (link externo): não mexe */
            }
            return nova;
          };
        }
      })
      .catch(() => {
        /* sem dicionário: fica em português, mas nunca com a tela escondida */
      })
      .finally(() => {
        if (!cancelado) requestAnimationFrame(mostrar);
      });

    return () => {
      cancelado = true;
      desligar?.();
    };
  }, []);

  return null;
}
