/**
 * Leitor de XML pequeno e seguro, feito para o XML da NF-e (sem dependência nova).
 *
 * - Não resolve DOCTYPE nem entidades externas (recusa DOCTYPE: evita XXE e "billion laughs").
 * - Remove o prefixo de namespace dos nomes (ns:tag → tag).
 * - Entende comentários, CDATA, instruções <?...?> e as 5 entidades padrão + &#nn; / &#xhh;.
 */

export interface NoXml {
  nome: string;
  atributos: Record<string, string>;
  filhos: NoXml[];
  texto: string;
}

const LIMITE_BYTES = 5 * 1024 * 1024;

function decodificar(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e[0] === '#') {
      const cod = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cod) && cod > 0 && cod <= 0x10ffff ? String.fromCodePoint(cod) : '';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e];
  });
}

const semPrefixo = (n: string) => (n.includes(':') ? n.slice(n.indexOf(':') + 1) : n);

export function lerXml(xml: string): NoXml {
  if (typeof xml !== 'string' || !xml.trim()) throw new Error('XML vazio.');
  if (Buffer.byteLength(xml) > LIMITE_BYTES) throw new Error('XML grande demais.');
  if (/<!DOCTYPE/i.test(xml)) throw new Error('XML com DOCTYPE não é aceito.');
  const raiz: NoXml = { nome: '#documento', atributos: {}, filhos: [], texto: '' };
  const pilha: NoXml[] = [raiz];
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) { pilha[pilha.length - 1].texto += decodificar(xml.slice(i)); break; }
    if (lt > i) pilha[pilha.length - 1].texto += decodificar(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const fim = xml.indexOf('-->', lt + 4);
      if (fim < 0) throw new Error('Comentário sem fim.');
      i = fim + 3; continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const fim = xml.indexOf(']]>', lt + 9);
      if (fim < 0) throw new Error('CDATA sem fim.');
      pilha[pilha.length - 1].texto += xml.slice(lt + 9, fim);
      i = fim + 3; continue;
    }
    if (xml.startsWith('<?', lt)) {
      const fim = xml.indexOf('?>', lt + 2);
      if (fim < 0) throw new Error('Instrução sem fim.');
      i = fim + 2; continue;
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) throw new Error('Tag sem fim.');
    let dentro = xml.slice(lt + 1, gt);
    if (dentro.startsWith('/')) {
      const nome = semPrefixo(dentro.slice(1).trim());
      const atual = pilha.pop();
      if (!atual || atual === raiz || atual.nome !== nome) throw new Error(`Tag </${nome}> fora de ordem.`);
      i = gt + 1; continue;
    }
    const autoFecha = dentro.endsWith('/');
    if (autoFecha) dentro = dentro.slice(0, -1);
    const m = /^([^\s/>]+)/.exec(dentro);
    if (!m) throw new Error('Tag sem nome.');
    const no: NoXml = { nome: semPrefixo(m[1]), atributos: {}, filhos: [], texto: '' };
    const reAttr = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    const resto = dentro.slice(m[1].length);
    while ((a = reAttr.exec(resto))) no.atributos[semPrefixo(a[1])] = decodificar(a[3] ?? a[4] ?? '');
    pilha[pilha.length - 1].filhos.push(no);
    if (!autoFecha) pilha.push(no);
    i = gt + 1;
  }
  if (pilha.length !== 1) throw new Error('XML incompleto (tag sem fechar).');
  return raiz;
}

/** Primeiro filho com o nome (caminho "a/b/c" descendo um nível por vez). */
export function filho(no: NoXml | undefined, caminho: string): NoXml | undefined {
  let atual = no;
  for (const parte of caminho.split('/')) {
    if (!atual) return undefined;
    atual = atual.filhos.find((f) => f.nome === parte);
  }
  return atual;
}

export function filhos(no: NoXml | undefined, nome: string): NoXml[] {
  return no ? no.filhos.filter((f) => f.nome === nome) : [];
}

/** Texto (sem espaços nas pontas) do caminho, ou null. */
export function texto(no: NoXml | undefined, caminho: string): string | null {
  const f = filho(no, caminho);
  const t = f?.texto.trim();
  return t ? t : null;
}

/** Busca em profundidade pelo primeiro nó com o nome. */
export function buscar(no: NoXml, nome: string): NoXml | undefined {
  for (const f of no.filhos) {
    if (f.nome === nome) return f;
    const achou = buscar(f, nome);
    if (achou) return achou;
  }
  return undefined;
}
