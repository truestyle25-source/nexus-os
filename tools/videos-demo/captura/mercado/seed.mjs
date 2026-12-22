import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const EMAIL='roberto@mercadovilanova.exemplo.com';
let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok,'x-idempotency-key':'k'+Math.random()},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,250)); return j; }
tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:EMAIL,senha:pw})})).json()).token;
const fil=await call('GET','/filiais'); const filialId=(Array.isArray(fil)?fil:fil.filiais)[0].id;
const cr=await call('GET','/categorias'); const cats=Array.isArray(cr)?cr:cr.categorias; console.log(cats.map(c=>c.nome).join(', '));
const cat=n=>(cats.find(c=>c.nome.toLowerCase().startsWith(n.toLowerCase()))||{}).id;
function ean(base){ const d=base.split('').map(Number); const s=d.reduce((t,v,i)=>t+v*(i%2?3:1),0); return base+((10-s%10)%10); }
const P=[
['Arroz Tipo 1 5kg','ARR5',27.9,21.5,'Mercearia','UN','🍚'],['Feijão Carioca 1kg','FEI1',8.49,6.1,'Mercearia','UN','🫘'],['Café Torrado 500g','CAF5',18.9,13.2,'Mercearia','UN','☕'],
['Açúcar Refinado 1kg','ACU1',4.99,3.4,'Mercearia','UN','🍬'],['Macarrão Espaguete 500g','MAC5',4.79,3.1,'Mercearia','UN','🍝'],['Biscoito Recheado 130g','BIS1',3.49,2.1,'Mercearia','UN','🍪'],
['Chocolate ao Leite 90g','CHO9',6.49,4,'Mercearia','UN','🍫'],['Leite Integral 1L','LEI1',5.29,3.9,'Laticínios','UN','🥛'],['Iogurte de Morango 170g','IOG1',2.99,1.8,'Laticínios','UN','🍓'],
['Queijo Mussarela','QMU',49.9,34,'Laticínios','KG','🧀'],['Manteiga 200g','MAN2',12.9,9,'Laticínios','UN','🧈'],['Ovos Brancos Dúzia','OVO12',13.9,9.5,'Laticínios','UN','🥚'],
['Banana Prata','BAN',6.99,3.9,'Hortifruti','KG','🍌'],['Tomate','TOM',8.99,5,'Hortifruti','KG','🍅'],['Maçã Gala','MAC',11.9,7,'Hortifruti','KG','🍎'],['Batata','BAT',5.49,3,'Hortifruti','KG','🥔'],
['Alface Crespa','ALF',3.49,1.6,'Hortifruti','UN','🥬'],['Carne Moída','CMO',39.9,28,'Açougue','KG','🥩'],['Frango Inteiro','FRA',14.9,10,'Açougue','KG','🍗'],['Pão Francês','PAO',16.9,8,'Padaria','KG','🥖'],
['Refrigerante Cola 2L','REF2',9.99,6.5,'Bebidas','UN','🥤'],['Água Mineral 1,5L','AGU15',2.99,1.4,'Bebidas','UN','💧'],['Cerveja Lata 350ml','CER350',4.29,2.9,'Bebidas','UN','🍺'],
['Suco de Laranja 1L','SUC1',8.9,5.9,'Bebidas','UN','🧃'],['Detergente 500ml','DET5',2.79,1.6,'Limpeza','UN','🧴'],['Sabão em Pó 1,6kg','SAB16',21.9,15,'Limpeza','UN','🧺'],['Papel Higiênico 12 rolos','PAP12',19.9,13.5,'Limpeza','UN','🧻'],
];
const out=[]; let k=100;
for(const [nome,sku,pv,custo,c,un,emo] of P){
  const p=await call('POST','/produtos',{nome,sku,custo,precoVenda:pv,unidade:un,estoqueMinimo:un==='KG'?10:12,estoqueMaximo:200,categoriaId:cat(c),codigoBarras:un==='KG'?undefined:ean('7891234'+String(k++).padStart(5,'0'))});
  if(!p?.id) continue;
  const q=un==='KG'?40+Math.round(Math.random()*40):30+Math.round(Math.random()*90);
  await call('POST','/estoque/movimentar',{produtoId:p.id,filialId,quantidade:q,tipo:'ENTRADA',motivo:'Estoque inicial',origem:'MANUAL'});
  out.push({pid:p.id,nome,sku,pv,un,emo,cat:c,ean:p.codigoBarras});
}
fs.writeFileSync('prods.json',JSON.stringify(out)); fs.writeFileSync('ctx.json',JSON.stringify({filialId}));
console.log('produtos',out.length);
for(const [nome,tel] of [['Sônia Ferreira','43991240001'],['Marcos Vieira','43991240002'],['Cláudia Ramos','43991240003'],['José Carlos Lima','43991240004']]) await call('POST','/clientes',{nome,telefone:tel,origem:'MANUAL'});
for(const [nome,em] of [['Ana Paula Souza','anapaula'],['Diego Martins','diego']]) await call('POST','/usuarios',{nome,email:`${em}@mercadovilanova.exemplo.com`,senha:pw,cargo:'OPERADOR',filialId,origem:'MANUAL'});
// lotes com validade
const hoje=new Date(); const dia=n=>{const d=new Date(hoje); d.setDate(d.getDate()+n); return d.toISOString().slice(0,10);};
const lotes=[['LEI1',2,'L2412',24],['IOG1',3,'IG885',18],['QMU',5,'QM031',6],['MAN2',9,'MT114',10],['OVO12',6,'OV220',15],['CMO',1,'CM771',4],['FRA',4,'FR509',8],['PAO',1,'PF221',5],['LEI1',21,'L2470',40],['IOG1',16,'IG902',30],['SUC1',12,'SL330',12],['CHO9',40,'CH101',20]];
for(const [sku,d,num,q] of lotes){ const p=out.find(x=>x.sku===sku); await call('POST','/estoque/lotes',{filialId,produtoId:p.pid,numero:num,validade:dia(d),quantidade:q}); }
