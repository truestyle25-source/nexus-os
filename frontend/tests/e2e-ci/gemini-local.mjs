/**
 * Servidor LOCAL que responde no lugar do Gemini, só para os testes de tela do CI (o backend aponta para
 * ele com GEMINI_URL_LOCAL, aceito apenas em localhost e fora de produção). Nenhuma foto sai da máquina.
 *
 * O teste diz qual será a próxima leitura com PUT /proxima (JSON). Sem isso, responde 503.
 * Uso: node tests/e2e-ci/gemini-local.mjs [porta]
 */
import http from 'node:http';

const porta = Number(process.argv[2] || 3556);
let proxima = null;

http.createServer((req, res) => {
  const partes = [];
  req.on('data', (p) => partes.push(p));
  req.on('end', () => {
    const responder = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    const corpo = JSON.parse(Buffer.concat(partes).toString() || 'null');
    if (req.method === 'PUT' && req.url === '/proxima') { proxima = corpo; return responder(200, { ok: true }); }
    if (!/:generateContent$/.test(req.url) || !req.headers['x-goog-api-key']) return responder(404, { error: { message: 'não encontrado' } });
    const fotos = corpo.contents[0].parts.filter((p) => p.inlineData?.mimeType === 'image/jpeg');
    if (!proxima || !fotos.length) return responder(503, { error: { message: 'sem leitura preparada' } });
    return responder(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(proxima) }] } }], usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 900 } });
  });
}).listen(porta, () => console.log(`Gemini local em http://localhost:${porta}`));
