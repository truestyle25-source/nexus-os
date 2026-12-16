// NEXUS OS — camada de tradução da interface (inglês e espanhol).
//
// COMO FUNCIONA
// -------------
// O código das telas continua escrito em português. Quando o usuário escolhe
// English ou Español em Configurações › Idioma e Região, este motor carrega o
// dicionário do idioma (`en.json` / `es.json`, chave = frase em português) e
// troca, direto no DOM, cada texto que tiver tradução:
//
//   * nós de texto (inclusive os que o React cria ou muda depois);
//   * os atributos placeholder, title, aria-label, alt e o value de botões;
//   * o título da aba, os avisos alert/confirm/prompt;
//   * as janelas de impressão abertas com window.open + document.write.
//
// O que NÃO é traduzido de propósito:
//   * o que o usuário digita (input, textarea, contenteditable);
//   * qualquer coisa dentro de [translate="no"] ou .notranslate;
//   * valores e moeda: continuam em R$ com vírgula (o motor não mexe em número).
//
// Dicionário: `exato` (frase inteira) e `modelos` (frases com partes que mudam,
// escritas com {0}, {1}... no lugar da parte variável).

export type Dicionario = {
  /** frase em português -> tradução */
  e: Record<string, string>;
  /** modelo em português com {0},{1}... -> tradução com os mesmos marcadores */
  t: Record<string, string>;
};

type Modelo = { re: RegExp; destino: string; peso: number; curto: boolean };

/** Parte variável "curta": número, data, hora, valor — nunca uma frase. */
const SO_VALOR = /^[\d\s.,:/%R$+\-–()xX×]*$/;

const LETRA = /[A-Za-zÀ-ÿ]/;
const PALAVRA = /[A-Za-zÀ-ÿ]{3,}/g;

function escaparRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Cria a função que traduz uma frase solta. Devolve null quando não há tradução. */
export function criarTradutor(dic: Dicionario) {
  const exato = new Map<string, string>(Object.entries(dic.e));
  // Mesma frase escrita toda em maiúsculas (ex.: "FÉRIAS" numa impressão).
  let maiusculas: Map<string, string> | null = null;
  const porPalavra = new Map<string, Modelo[]>();
  const semPalavra: Modelo[] = [];

  for (const [origem, destino] of Object.entries(dic.t)) {
    const partes = origem.split(/\{\d+\}/);
    const marcadores = origem.match(/\{\d+\}/g) ?? [];
    let fonte = '^';
    partes.forEach((p, i) => {
      fonte += escaparRegex(p);
      if (i < marcadores.length) fonte += '(.+?)';
    });
    fonte += '$';
    // Reordena os grupos: o destino usa {n} pela ORDEM em que aparecem na origem.
    let n = 0;
    const mapa = new Map<string, number>();
    for (const m of marcadores) mapa.set(m, ++n);
    const destinoNumerado = destino.replace(/\{\d+\}/g, (m) => `\u0000${mapa.get(m) ?? 0}\u0000`);
    const literal = partes.join(' ');
    const palavras = literal.match(PALAVRA);
    const modelo: Modelo = { re: new RegExp(fonte, 's'), destino: destinoNumerado, peso: literal.length, curto: !palavras };
    if (!palavras) {
      semPalavra.push(modelo);
      continue;
    }
    // Indexa pela palavra mais longa: um texto só testa os modelos que a contêm.
    const chave = palavras.reduce((a, b) => (b.length > a.length ? b : a)).toLowerCase();
    const lista = porPalavra.get(chave) ?? [];
    lista.push(modelo);
    porPalavra.set(chave, lista);
  }
  for (const lista of porPalavra.values()) lista.sort((a, b) => b.peso - a.peso);
  semPalavra.sort((a, b) => b.peso - a.peso);

  const memoria = new Map<string, string | null>();

  function porMaiusculas(t: string): string | undefined {
    if (t !== t.toUpperCase() || t === t.toLowerCase()) return undefined;
    if (!maiusculas) {
      maiusculas = new Map();
      for (const [k, v] of exato) {
        const K = k.toUpperCase();
        if (!maiusculas.has(K)) maiusculas.set(K, v.toUpperCase());
      }
    }
    return maiusculas.get(t);
  }

  function exatoOuVariante(t: string): string | undefined {
    const direto = exato.get(t) ?? porMaiusculas(t);
    if (direto !== undefined) return direto;
    // "vendas" no meio da frase, com o dicionário tendo só "Vendas".
    const c0 = t.charAt(0);
    if (c0 && c0 !== c0.toUpperCase()) {
      const cap = exato.get(c0.toUpperCase() + t.slice(1));
      if (cap !== undefined) return cap.charAt(0).toLowerCase() + cap.slice(1);
    }
    // "Nome:" / "Nome *" / "Carregando…" / "• Item": tenta sem a pontuação da ponta.
    const m = /^([•·\-–—▸►→✓✔✕✖×\s]*)(.*?)([\s:*…!?.]*)$/u.exec(t);
    if (m && (m[1] || m[3]) && m[2]) {
      const meio = exato.get(m[2]) ?? porMaiusculas(m[2]);
      if (meio !== undefined) return m[1] + meio + m[3];
      if (m[3] && m[3].trim() === '...') {
        const r = exato.get(`${m[2]}…`);
        if (r !== undefined) return m[1] + r;
      }
    }
    return undefined;
  }

  function porModelo(t: string, nivel = 0): string | undefined {
    const candidatos: Modelo[] = [];
    const vistos = new Set<string>();
    for (const w of t.match(PALAVRA) ?? []) {
      const k = w.toLowerCase();
      if (vistos.has(k)) continue;
      vistos.add(k);
      const l = porPalavra.get(k);
      if (l) candidatos.push(...l);
    }
    candidatos.sort((a, b) => b.peso - a.peso);
    for (const lista of [candidatos, semPalavra]) {
      for (const mod of lista) {
        const r = mod.re.exec(t);
        if (!r) continue;
        const partes = r.slice(1);
        // Modelo sem palavra própria ("{0} a {1}", "{0} de {1}") só vale para
        // números/datas: senão "com a Jadlog" virava "com to Jadlog".
        if (mod.curto && partes.some((p) => !SO_VALOR.test(p))) continue;
        // Parte variável com cara de frase inteira (7+ palavras) indica que o
        // modelo pegou um texto que não é dele ("Produto {0}" engolindo uma frase).
        if (partes.some((p) => p.trim().split(/\s+/).length >= 7 && exatoOuVariante(p.trim()) === undefined)) continue;
        return mod.destino.replace(/\u0000(\d+)\u0000/g, (_x, i) => {
          const v = r[Number(i)] ?? '';
          // A parte variável às vezes também é uma frase do sistema (ex.: um status).
          const ini = /^\s*/.exec(v)?.[0] ?? '';
          const fim = /\s*$/.exec(v)?.[0] ?? '';
          // Um nível a mais: a parte variável pode ser ela mesma um modelo
          // ("Marcar como lida: Estoque baixo: Leite 1L").
          const tv = exatoOuVariante(v.trim()) ?? (nivel === 0 && !SO_VALOR.test(v.trim()) ? porModelo(v.trim(), 1) : undefined);
          return tv !== undefined ? ini + tv + fim : v;
        });
      }
    }
    return undefined;
  }

  // Último recurso: texto montado juntando frases do sistema ("A • B",
  // "Rótulo: frase. Fórmula"). Traduz cada pedaço que existir no dicionário.
  const SEPARADOR = /(\s+[•·|—–]\s+|(?<=[.:!?])\s+)/;
  function porPedacos(t: string): string | undefined {
    const pedacos = t.split(SEPARADOR);
    if (pedacos.length < 3) return undefined;
    // pedacos: [texto, separador, texto, separador, texto...]. Junta o maior
    // trecho seguido que exista no dicionário, da esquerda para a direita.
    const textos: string[] = [];
    const seps: string[] = [];
    pedacos.forEach((x, i) => (i % 2 ? seps : textos).push(x));
    let mudou = false;
    let saida = '';
    let i = 0;
    while (i < textos.length) {
      let achou: string | undefined;
      let fimAchado = i;
      for (let j = textos.length - 1; j >= i; j--) {
        let trecho = textos[i];
        for (let k = i; k < j; k++) trecho += seps[k] + textos[k + 1];
        const limpo = trecho.trim();
        if (!limpo) break;
        const x = exatoOuVariante(limpo) ?? (j > i || textos.length > 1 ? porModelo(limpo) : undefined);
        if (x !== undefined) {
          achou = x;
          fimAchado = j;
          break;
        }
      }
      if (achou !== undefined) {
        mudou = true;
        saida += achou;
        i = fimAchado;
      } else {
        saida += textos[i];
      }
      if (i < seps.length) saida += seps[i];
      i++;
    }
    return mudou ? saida : undefined;
  }

  /** Traduz um texto preservando os espaços das pontas. */
  function traduzir(bruto: string): string | null {
    const lembrado = memoria.get(bruto);
    if (lembrado !== undefined) return lembrado;
    let resultado: string | null = null;
    if (LETRA.test(bruto)) {
      const nucleo = bruto.replace(/\s+/g, ' ').trim();
      const r = exatoOuVariante(nucleo) ?? porModelo(nucleo) ?? porPedacos(nucleo);
      if (r === undefined && /\n/.test(bruto.trim())) {
        // Texto com várias linhas (alert/confirm): traduz linha a linha.
        let mudou = false;
        const linhas = bruto.split('\n').map((l) => {
          const x = l.trim() ? traduzir(l) : null;
          if (x !== null) mudou = true;
          return x ?? l;
        });
        if (mudou) {
          resultado = linhas.join('\n');
          memoria.set(bruto, resultado);
          return resultado;
        }
      }
      if (r !== undefined && r !== nucleo) {
        const ini = /^\s*/.exec(bruto)?.[0] ?? '';
        const fim = /\s*$/.exec(bruto)?.[0] ?? '';
        resultado = ini + r + fim;
      }
    }
    if (memoria.size > 50000) memoria.clear();
    memoria.set(bruto, resultado);
    return resultado;
  }

  return traduzir;
}

const ATRIBUTOS = ['placeholder', 'title', 'aria-label', 'alt', 'value'];
const TAGS_IGNORADAS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA']);
/** Campos: o texto de dentro é do usuário, mas placeholder/title são da interface. */
const SO_ATRIBUTOS = new Set(['TEXTAREA', 'INPUT', 'SELECT']);
const PULAR = '[translate="no"],.notranslate,[contenteditable=""],[contenteditable="true"]';

function deveIgnorar(el: Element | null): boolean {
  if (!el) return true;
  if (TAGS_IGNORADAS.has(el.tagName)) return true;
  return el.closest(PULAR) !== null;
}

/** `value` só é texto de interface em botões; em campo é o que o usuário digitou. */
function atributoTraduzivel(el: Element, nome: string): boolean {
  if (nome !== 'value') return true;
  if (el.tagName !== 'INPUT') return false;
  const tipo = (el.getAttribute('type') || '').toLowerCase();
  return tipo === 'button' || tipo === 'submit' || tipo === 'reset';
}

/**
 * Liga a tradução num documento (o da página ou o de uma janela de impressão).
 * Devolve uma função para desligar.
 */
export function traduzirDocumento(doc: Document, traduzir: (s: string) => string | null): () => void {
  // O que ESTE motor escreveu em cada nó: se o React trocar o texto depois,
  // o valor muda e sabemos que precisa traduzir de novo.
  const escritoTexto = new WeakMap<Text, string>();
  const escritoAtrib = new WeakMap<Element, Map<string, string>>();

  const tratarTexto = (no: Text) => {
    const atual = no.nodeValue ?? '';
    if (escritoTexto.get(no) === atual) return;
    if (deveIgnorar(no.parentElement)) return;
    const r = traduzir(atual);
    if (r !== null && r !== atual) {
      escritoTexto.set(no, r);
      no.nodeValue = r;
    }
  };

  const tratarAtributo = (el: Element, nome: string) => {
    if (!atributoTraduzivel(el, nome)) return;
    const atual = el.getAttribute(nome);
    if (!atual) return;
    const mapa = escritoAtrib.get(el);
    if (mapa?.get(nome) === atual) return;
    if (el.closest(PULAR)) return;
    const r = traduzir(atual);
    if (r !== null && r !== atual) {
      const m = mapa ?? new Map<string, string>();
      m.set(nome, r);
      escritoAtrib.set(el, m);
      el.setAttribute(nome, r);
    }
  };

  const tratarElemento = (el: Element) => {
    if (SO_ATRIBUTOS.has(el.tagName) && !el.closest(PULAR)) {
      for (const a of ATRIBUTOS) if (el.hasAttribute(a)) tratarAtributo(el, a);
      if (el.tagName !== 'SELECT') return;
    }
    if (deveIgnorar(el)) return;
    for (const a of ATRIBUTOS) if (el.hasAttribute(a)) tratarAtributo(el, a);
    const it = doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === 1) {
          const e = n as Element;
          if (e.matches(PULAR)) return NodeFilter.FILTER_REJECT;
          if (TAGS_IGNORADAS.has(e.tagName)) {
            if (e.tagName === 'TEXTAREA') for (const a of ATRIBUTOS) if (e.hasAttribute(a)) tratarAtributo(e, a);
            return NodeFilter.FILTER_REJECT;
          }
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n = it.nextNode();
    while (n) {
      if (n.nodeType === 3) tratarTexto(n as Text);
      else {
        const e = n as Element;
        for (const a of ATRIBUTOS) if (e.hasAttribute(a)) tratarAtributo(e, a);
      }
      n = it.nextNode();
    }
  };

  const tratarTitulo = () => {
    const titulo = doc.title;
    if (!titulo) return;
    const partes = titulo.split(' | ');
    const novo = partes.map((p) => traduzir(p) ?? p).join(' | ');
    if (novo !== titulo) doc.title = novo;
  };

  if (doc.body) tratarElemento(doc.body);
  tratarTitulo();

  const obs = new MutationObserver((lista) => {
    let titulo = false;
    for (const m of lista) {
      const alvo = m.target;
      if (alvo.nodeName === 'TITLE' || alvo.parentNode?.nodeName === 'TITLE') {
        titulo = true;
        continue;
      }
      if (m.type === 'characterData') tratarTexto(alvo as Text);
      else if (m.type === 'attributes' && m.attributeName) tratarAtributo(alvo as Element, m.attributeName);
      else {
        m.addedNodes.forEach((n) => {
          if (n.nodeType === 3) tratarTexto(n as Text);
          else if (n.nodeType === 1) {
            if (n.nodeName === 'TITLE') titulo = true;
            else tratarElemento(n as Element);
          }
        });
      }
    }
    if (titulo) tratarTitulo();
  });
  obs.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATRIBUTOS,
  });
  return () => obs.disconnect();
}

/** Traduz um HTML inteiro (ou um pedaço) antes de ir para uma janela de impressão. */
export function traduzirHtml(html: string, traduzir: (s: string) => string | null): string {
  if (typeof DOMParser === 'undefined' || !/[A-Za-zÀ-ÿ]/.test(html)) return html;
  const completo = /<html[\s>]/i.test(html);
  const doc = new DOMParser().parseFromString(completo ? html : `<body>${html}</body>`, 'text/html');
  const it = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n = it.nextNode();
  while (n) {
    if (n.nodeType === 3) {
      const pai = n.parentElement;
      if (pai && !TAGS_IGNORADAS.has(pai.tagName) && !pai.closest(PULAR)) {
        const r = traduzir(n.nodeValue ?? '');
        if (r !== null) n.nodeValue = r;
      }
    } else {
      const e = n as Element;
      for (const a of ATRIBUTOS) {
        const v = e.getAttribute(a);
        if (v && atributoTraduzivel(e, a)) {
          const r = traduzir(v);
          if (r !== null) e.setAttribute(a, r);
        }
      }
    }
    n = it.nextNode();
  }
  if (!completo) return doc.body.innerHTML;
  const lang = doc.documentElement;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return doctype + lang.outerHTML;
}
