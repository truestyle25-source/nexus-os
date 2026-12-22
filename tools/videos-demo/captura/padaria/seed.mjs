import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const EMAIL='helena@trigodourado.exemplo.com'; let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok,'x-idempotency-key':'k'+Math.random()},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,250)); return j; }
tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:EMAIL,senha:pw})})).json()).token;
const fil=await call('GET','/filiais'); const filialId=(Array.isArray(fil)?fil:fil.filiais)[0].id;
const cr=await call('GET','/categorias'); const cats=Array.isArray(cr)?cr:cr.categorias; console.log(cats.map(c=>c.nome).join(', '));
const cat=n=>(cats.find(c=>c.nome.toLowerCase().includes(n.toLowerCase()))||{}).id;
const P=[ // nome, sku, pv, custo, cat, un, emoji, estoque, tipo
['Pão Francês','PFR',16.9,7.5,'Padaria','KG','🥖',25,'v'],['Pão de Queijo','PQJ',2.5,0.9,'Padaria','UN','🧀',40,'v'],['Sonho de Creme','SON',6.5,2.4,'Doces','UN','🍩',24,'v'],
['Bolo de Cenoura (fatia)','BOL',7.9,2.6,'Doces','UN','🍰',20,'v'],['Croissant','CRO',8.9,3.2,'Padaria','UN','🥐',18,'v'],['Coxinha','COX',7.5,2.8,'Salgados','UN','🍗',30,'v'],
['Café Expresso','CEX',5.5,1.2,'Bebidas','UN','☕',0,'c'],['Café com Leite','CCL',6.9,1.8,'Bebidas','UN','🥛',0,'c'],['Pão na Chapa','PCH',7.5,2.1,'Lanches','UN','🍞',0,'c'],
['Misto Quente','MIS',12.9,4.5,'Lanches','UN','🥪',0,'c'],['Suco de Laranja 300ml','SUC',9.9,3.1,'Bebidas','UN','🍊',0,'c'],
['Polvilho Azedo','IPOL',14.0,14.0,'Insumos','KG','🌾',20,'i'],['Queijo Meia Cura','IQUE',48.0,48.0,'Insumos','KG','🧀',8,'i'],['Ovos','IOVO',0.8,0.8,'Insumos','UN','🥚',180,'i'],
['Leite Integral','ILEI',5.0,5.0,'Insumos','UN','🥛',36,'i'],['Óleo de Soja','IOLE',8.0,8.0,'Insumos','UN','🫙',10,'i'],['Farinha de Trigo','IFAR',4.2,4.2,'Insumos','KG','🌾',60,'i'],
];
const out={};
for(const [nome,sku,pv,custo,c,un,emo,est,tipo] of P){
  const p=await call('POST','/produtos',{nome,sku,custo,precoVenda:pv,unidade:un,estoqueMinimo:tipo==='i'?5:(tipo==='v'?10:0),estoqueMaximo:200,categoriaId:cat(c)});
  if(!p?.id) continue; out[sku]={pid:p.id,nome,sku,pv,un,emo,tipo};
  if(est) await call('POST','/estoque/movimentar',{produtoId:p.id,filialId,quantidade:est,tipo:'ENTRADA',motivo:'Estoque inicial',origem:'MANUAL'});
}
fs.writeFileSync('prods.json',JSON.stringify(Object.values(out))); fs.writeFileSync('ctx.json',JSON.stringify({filialId}));
// ficha técnica do pão de queijo (por unidade)
const r=await call('PUT',`/produtos/${out.PQJ.pid}/kit`,{componentes:[{produtoId:out.IPOL.pid,quantidadePorKit:0.025},{produtoId:out.IQUE.pid,quantidadePorKit:0.012},{produtoId:out.IOVO.pid,quantidadePorKit:0.1},{produtoId:out.ILEI.pid,quantidadePorKit:0.02},{produtoId:out.IOLE.pid,quantidadePorKit:0.01}]});
console.log('kit',JSON.stringify(r).slice(0,150));
for(const [nome,em] of [['Bruna Alves','bruna'],['Thiago Rocha','thiago']]) await call('POST','/usuarios',{nome,email:`${em}@trigodourado.exemplo.com`,senha:pw,cargo:'OPERADOR',filialId,origem:'MANUAL'});
