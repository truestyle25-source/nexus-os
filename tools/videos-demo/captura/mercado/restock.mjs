import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'roberto@mercadovilanova.exemplo.com',senha:pw})})).json()).token;
const {filialId}=JSON.parse(fs.readFileSync('ctx.json')); const prods=JSON.parse(fs.readFileSync('prods.json'));
const keep=new Set(['MAC5','DET5','IOG1']); // alguns ficam baixos para a sugestão de compra
for(const p of prods){ if(keep.has(p.sku)) continue; const q=p.un==='KG'?30:48; const r=await fetch(API+'/estoque/movimentar',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({produtoId:p.pid,filialId,quantidade:q,tipo:'ENTRADA',motivo:'Reposição',origem:'MANUAL'})}); if(!r.ok) console.log(await r.text()); }
