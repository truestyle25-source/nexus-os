import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim(); let tok;
async function call(m,path,body){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:body?JSON.stringify(body):undefined}); const t=await r.text(); if(!r.ok) console.log('ERR',path,t.slice(0,200)); try{return JSON.parse(t)}catch{return t} }
tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'helena@trigodourado.exemplo.com',senha:pw})})).json()).token;
const {filialId}=JSON.parse(fs.readFileSync('ctx.json')); const prods=JSON.parse(fs.readFileSync('prods.json')); const by=s=>prods.find(p=>p.sku===s);
const cr=await call('GET','/categorias'); const ins=(Array.isArray(cr)?cr:cr.categorias).find(c=>c.nome==='Insumos').id;
for(const [nome,sku,c,un] of [['Café em Pó','ICAF',38,'KG'],['Pão de Forma (fatia)','IPFO',0.35,'UN'],['Presunto','IPRE',32,'KG'],['Manteiga','IMAN',40,'KG'],['Laranja','ILAR',4,'KG']]){
  const p=await call('POST','/produtos',{nome,sku,custo:c,precoVenda:c,unidade:un,estoqueMinimo:2,estoqueMaximo:100,categoriaId:ins}); prods.push({pid:p.id,sku,nome,tipo:'i'});
  await call('POST','/estoque/movimentar',{produtoId:p.id,filialId,quantidade:un==='KG'?20:200,tipo:'ENTRADA',motivo:'Estoque inicial',origem:'MANUAL'}); }
const K={CCL:[['ICAF',.012],['ILEI',.15]],CEX:[['ICAF',.014]],PCH:[['PFR',.05],['IMAN',.01]],MIS:[['IPFO',2],['IQUE',.03],['IPRE',.03],['IMAN',.008]],SUC:[['ILAR',.6]]};
for(const [k,cs] of Object.entries(K)) await call('PUT',`/produtos/${by(k).pid}/kit`,{componentes:cs.map(([s,q])=>({produtoId:by(s).pid,quantidadePorKit:q}))});
fs.writeFileSync('prods.json',JSON.stringify(prods));
