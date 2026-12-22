import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'helena@trigodourado.exemplo.com',senha:pw})})).json()).token;
for(const nome of ['Padaria','Doces','Salgados']){ const r=await fetch(API+'/categorias',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({nome})}); console.log(r.status); }
