/**
 * Servidor LOCAL que responde como a homologação da Focus NFe, só para os testes de
 * tela do CI (o backend aponta para ele com FOCUS_NFE_URL_HOMOLOGACAO, aceito apenas
 * fora de produção). Nenhuma nota de verdade é emitida e nada sai da máquina do CI.
 *
 * Formato das respostas: focusnfe.com.br/doc (POST /v2/nfce?ref=, GET /v2/nfce/REF,
 * DELETE /v2/nfce/REF). Uso: node tests/e2e-ci/focus-homologacao-local.mjs [porta]
 */
import http from 'node:http';

const porta = Number(process.argv[2] || process.env.PORTA || 3555);
const notas = new Map();
let numero = 0;

function chaveDe(n) {
  // 44 dígitos: UF 41 (PR) + AAMM + CNPJ fictício de teste + modelo 65 + série + número + código.
  const corpo = `41${new Date().toISOString().slice(2, 4)}${new Date().toISOString().slice(5, 7)}00000000000191651${String(1).padStart(2, '0')}${String(n).padStart(9, '0')}1${String(n).padStart(8, '0')}`;
  return corpo.padEnd(44, '0').slice(0, 44);
}

function responder(res, status, json) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(json));
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${porta}`);
  const m = url.pathname.match(/^\/v2\/(nfce|nfe)(?:\/([^/]+))?$/);
  if (!req.headers.authorization) return responder(res, 401, { codigo: 'nao_autorizado' });
  if (!m) return responder(res, 404, { codigo: 'nao_encontrado' });
  const [, modelo, refPath] = m;
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    if (req.method === 'POST' && !refPath) {
      const ref = url.searchParams.get('ref');
      if (!ref) return responder(res, 400, { codigo: 'requisicao_invalida', mensagem: 'ref ausente' });
      if (notas.has(ref)) return responder(res, 200, notas.get(ref));
      numero += 1;
      const chave = chaveDe(numero);
      const nota = {
        status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso da NF-e (homologação local)',
        chave_nfe: `NFe${chave}`, numero: String(numero), serie: '1', protocolo: `141${String(numero).padStart(12, '0')}`,
        caminho_xml_nota_fiscal: `/arquivos/${chave}.xml`, caminho_danfe: `/arquivos/${chave}.html`,
        qrcode_url: `https://www.fazenda.pr.gov.br/nfce/qrcode?p=${chave}|2|2|1|TESTE`, url_consulta_nf: 'https://www.fazenda.pr.gov.br/nfce/consulta',
        modelo,
      };
      notas.set(ref, nota);
      return responder(res, 201, nota);
    }
    if (req.method === 'GET' && refPath) {
      const nota = notas.get(refPath);
      return nota ? responder(res, 200, nota) : responder(res, 404, { codigo: 'nao_encontrado', mensagem: 'Nota fiscal não encontrada' });
    }
    if (req.method === 'DELETE' && refPath) {
      const nota = notas.get(refPath);
      if (!nota) return responder(res, 404, { codigo: 'nao_encontrado' });
      nota.status = 'cancelado';
      nota.mensagem_sefaz = 'Cancelamento homologado (homologação local)';
      return responder(res, 200, nota);
    }
    return responder(res, 405, { codigo: 'metodo_nao_permitido' });
  });
}).listen(porta, () => console.log(`Focus de homologação local em http://localhost:${porta}`));
