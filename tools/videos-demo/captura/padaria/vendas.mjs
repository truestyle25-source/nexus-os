import fs from 'fs';
const API='http://localhost:3333'; const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
const EMAIL='helena@trigodourado.exemplo.com'; let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok,'x-idempotency-key':'k'+Math.random()},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,200)); return j; }
tok=(await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:EMAIL,senha:pw})})).json()).token;
const {filialId}=JSON.parse(fs.readFileSync('ctx.json')); const prods=JSON.parse(fs.readFileSync('prods.json'));
await call('POST','/pdv/caixa/abrir',{filialId,fundoTroco:300},true);
let seed=29; const rnd=()=>{seed=(seed*9301+49297)%233280; return seed/233280;}; const pick=a=>a[Math.floor(rnd()*a.length)];
let n=0;
for(let i=0;i<200;i++){ const k=1+Math.floor(rnd()*6); const used=new Set(); const itens=[];
  for(let j=0;j<k;j++){ const p=pick(prods.filter(x=>x.tipo!=='i')); if(used.has(p.pid)) continue; used.add(p.pid); const q=p.un==='KG'?Math.round((0.3+rnd()*1.5)*1000)/1000:1+Math.floor(rnd()*3); itens.push({p,q}); }
  const total=Math.round(itens.reduce((t,x)=>t+Math.round(x.p.pv*x.q*100)/100,0)*100)/100;
  const r=await call('POST','/vendas',{filialId,formaPagamento:'DINHEIRO',desconto:0,parcelas:1,origem:'PDV',itens:itens.map(x=>({produtoId:x.p.pid,quantidade:x.q,desconto:0})),pagamentos:[{forma:'DINHEIRO',valor:total,valorRecebido:Math.ceil(total/10)*10}]},i>3);
  if(r?.venda?.id||r?.id) n++; }
console.log('vendas',n);
