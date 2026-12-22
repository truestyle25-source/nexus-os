const login=require('../login.js');
(async()=>{ const {b,ctx}=await login({viewport:{width:1280,height:880}});
await ctx.addInitScript(()=>{ document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style'); st.textContent='nextjs-portal{display:none!important}'; document.head.appendChild(st);}); });
const p=await ctx.newPage();
await p.goto('http://localhost:3100/gondola',{waitUntil:'networkidle'}); await p.waitForTimeout(2500); await p.screenshot({path:'/tmp/demo/mercado/g_validade.png'});
for(const t of ['Sugestão de compra','Etiquetas de preço','Promoções','Perdas e quebra de caixa','Balança']){ await p.getByRole('button',{name:t,exact:true}).first().click(); await p.waitForTimeout(2500); await p.screenshot({path:`/tmp/demo/mercado/g_${t.split(' ')[0]}.png`}); }
await p.goto('http://localhost:3100/pdv',{waitUntil:'networkidle'}); await p.waitForTimeout(2500); await p.screenshot({path:'/tmp/demo/mercado/pdv.png'});
await b.close();})();
