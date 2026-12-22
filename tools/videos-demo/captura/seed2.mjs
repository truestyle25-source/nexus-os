import fs from 'fs';
const API='http://localhost:3333';
const pw=fs.readFileSync('/tmp/demo-pw','utf8').trim();
let tok;
async function call(m,path,body,quiet){ const r=await fetch(API+path,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:body?JSON.stringify(body):undefined}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j=t}; if(!r.ok && !quiet) console.log('ERR',m,path,r.status,t.slice(0,300)); return j; }
const login=await (await fetch(API+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'carla@auroramoda.exemplo.com',senha:pw})})).json(); tok=login.token;
const {filialId}=JSON.parse(fs.readFileSync('/tmp/demo/ctx.json'));
const catsR=await call('GET','/categorias'); const cats=Array.isArray(catsR)?catsR:catsR.categorias; const cat=n=>cats.find(c=>c.nome===n)?.id;
let seed=7; const rnd=()=>{seed=(seed*9301+49297)%233280; return seed/233280;};
const modelos=[
 ['Vestido Midi Floral','VMF',189.9,72,'Feminino',['P','M','G','GG'],['Azul','Rosa','Preto']],
 ['Calça Jeans Wide Leg','CJW',219.9,88,'Feminino',['36','38','40','42','44'],['Jeans claro','Jeans escuro']],
 ['Blusa de Linho','BLI',129.9,45,'Feminino',['P','M','G'],['Branco','Areia','Verde']],
 ['Camisa Social Slim','CSS',159.9,58,'Masculino',['P','M','G','GG'],['Branca','Azul']],
 ['Jaqueta Jeans Oversized','JJO',289.9,120,'Feminino',['P','M','G'],['Azul']],
 ['Tênis Casual Couro','TCC',349.9,150,'Calçados',['35','36','37','38','39','40'],['Branco']],
 ['Bolsa Transversal','BTR',199.9,70,'Acessórios',['Único'],['Caramelo','Preto']],
];
const out=[];
for(const [nome,sku,pv,custo,c,tams,cores] of modelos){
  const p=await call('POST','/produtos',{nome,sku,custo,precoVenda:pv,unidade:'UN',estoqueMinimo:2,estoqueMaximo:20,categoriaId:cat(c),marca:'Aurora'});
  if(!p?.id){continue;}
  const g=await call('POST',`/produtos/${p.id}/grade`,{tamanhos:tams,cores,precoVenda:pv,gerarCodigos:true,colecao:'Verão 2027'});
  const m=await call('GET',`/produtos/${p.id}/grade?filialId=${filialId}`);
  if(!out.length) console.log(JSON.stringify(m).slice(0,600));
  for(const cel of m.celulas||[]){
    const pid=cel.produtoId||cel.id; let q=Math.floor(rnd()*8)+2; if(rnd()<0.12) q=1;
    await call('POST','/estoque/movimentar',{produtoId:pid,filialId,quantidade:q,tipo:'ENTRADA',motivo:'Estoque inicial',origem:'MANUAL'});
    out.push({pid,nome,tam:cel.tamanho,cor:cel.cor,pv});
  }
}
fs.writeFileSync('/tmp/demo/vars.json',JSON.stringify(out));
console.log('variações',out.length);
const clientes=[['Mariana Lopes','43991230001'],['Fernanda Costa','43991230002'],['Patrícia Souza','43991230003'],['Beatriz Almeida','43991230004'],['Camila Rocha','43991230005'],['Letícia Martins','43991230006'],['Renata Oliveira','43991230007'],['Juliana Prado','43991230008']];
for(const [nome,tel] of clientes) await call('POST','/clientes',{nome,telefone:tel,origem:'MANUAL'});
for(const [nome,em] of [['Juliana Ribeiro','juliana'],['Rafael Nunes','rafael'],['Bianca Torres','bianca']])
  await call('POST','/usuarios',{nome,email:`${em}@auroramoda.exemplo.com`,senha:pw,cargo:'OPERADOR',filialId,origem:'MANUAL'});
