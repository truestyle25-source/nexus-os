import fs from 'fs';
const API='http://localhost:3333';
const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,300)); return j; }
const login=await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'carla@auroramoda.exemplo.com',senha:pw})})).json(); tok=login.token;
const fil=await call('GET','/filiais'); const filiais=Array.isArray(fil)?fil:(fil.filiais||fil.data); console.log('filiais',filiais.map(f=>f.nome+':'+f.id));
const filialId=filiais[0].id;
const cats=await call('GET','/categorias'); console.log('cats',(Array.isArray(cats)?cats:cats.categorias||[]).map(c=>c.nome).join(', '));
fs.writeFileSync('/tmp/demo/ctx.json',JSON.stringify({filialId}));
