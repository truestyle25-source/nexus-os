import fs from 'fs';
const API='http://localhost:3333';
const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok,'x-idempotency-key':'k'+Math.random()},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,300)); return j; }
const login=await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'carla@auroramoda.exemplo.com',senha:pw})})).json(); tok=login.token;
const {filialId}=JSON.parse(fs.readFileSync('/tmp/demo/ctx.json'));
const vars=JSON.parse(fs.readFileSync('/tmp/demo/vars.json'));
const us=await call('GET','/usuarios'); const users=(Array.isArray(us)?us:us.usuarios||us.data).filter(u=>u.email!=='carla@auroramoda.exemplo.com'); console.log(users.map(u=>u.nome));
const cl=await call('GET','/clientes'); const clientes=Array.isArray(cl)?cl:cl.clientes; console.log(clientes.length);
const cx=await call('POST','/pdv/caixa/abrir',{filialId,fundoTroco:200},true); const caixa={};
const caixaId=cx?.caixa?.id||cx?.id||caixa?.caixa?.id||caixa?.id;
let seed=23; const rnd=()=>{seed=(seed*9301+49297)%233280; return seed/233280;}; const pick=a=>a[Math.floor(rnd()*a.length)];
const formas=['DINHEIRO'];
let n=0;
for(let i=0;i<65;i++){
  const k=rnd()<0.5?1:2; const itens=[]; const used=new Set();
  for(let j=0;j<k;j++){ const v=pick(vars); if(used.has(v.pid)) continue; used.add(v.pid); itens.push(v); }
  const total=Math.round(itens.reduce((t,v)=>t+v.pv,0)*100)/100;
  const forma=pick(formas);
  const r=await call('POST','/vendas',{filialId,clienteId:rnd()<0.6?pick(clientes).id:undefined,vendedorId:pick(users).id,formaPagamento:forma,desconto:0,parcelas:forma==='CARTAO_CREDITO'?3:1,caixaId,origem:'PDV',itens:itens.map(v=>({produtoId:v.pid,quantidade:1,desconto:0})),pagamentos:[{forma,valor:total,...(forma==='DINHEIRO'?{valorRecebido:Math.ceil(total/50)*50}:{})}]});
  if(r?.venda?.id||r?.id) n++;
}
console.log('vendas',n);
