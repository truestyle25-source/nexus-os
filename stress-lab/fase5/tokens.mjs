// servidor local só de tokens para o robô (127.0.0.1:4400), login real com 2 etapas
import http from 'http';
import { emps, logar } from '../fase4/comum.mjs';
const cache = new Map(); let ultimo2fa = 0;
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/interno/token') { res.writeHead(404); return res.end(); }
  const chave = u.searchParams.get('empresa') + '/' + u.searchParams.get('papel');
  try {
    if (!cache.has(chave)) {
      const emp = emps.find((e) => e.chave === u.searchParams.get('empresa'));
      const papel = u.searchParams.get('papel');
      const ator = emp?.atores.find((x) => x.papel === papel);
      if (ator?._segredo2fa) { const espera = 31000 - (Date.now() - ultimo2fa); if (espera > 0) await new Promise((r) => setTimeout(r, espera)); }
      let a = null;
      for (const cand of emp.atores.filter((x) => x.papel === papel)) { a = await logar(emp, (x) => x.email === cand.email); if (a) break; }
      if (ator?._segredo2fa) ultimo2fa = Date.now();
      if (!a) throw new Error('sem login');
      cache.set(chave, { token: a.token, nome: a.nome, empresaId: emp.empresaId });
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(cache.get(chave)));
  } catch (e) { res.writeHead(500); res.end(String(e.message)); }
}).listen(4400, '127.0.0.1', () => console.log('tokens ok'));
