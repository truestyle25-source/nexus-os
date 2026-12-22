import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'carla@auroramoda.exemplo.com',senha:pw})})).json()).token;
const {filialId}=JSON.parse(fs.readFileSync('ctx.json')); const vars=JSON.parse(fs.readFileSync('vars.json'));
let s=3; const rnd=()=>{s=(s*9301+49297)%233280;return s/233280;};
for(const v of vars){ const q=Math.floor(rnd()*5)+4; const r=await fetch(API+'/estoque/movimentar',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({produtoId:v.pid,filialId,quantidade:q,tipo:'ENTRADA',motivo:'Reposição coleção',origem:'MANUAL'})}); if(!r.ok) console.log(await r.text()); }
