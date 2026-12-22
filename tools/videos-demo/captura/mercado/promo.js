const login=require('../login.js');
(async()=>{ const {b,ctx}=await login({viewport:{width:1280,height:880}});
const p=await ctx.newPage();
await p.goto('http://localhost:3100/gondola',{waitUntil:'networkidle'}); await p.waitForTimeout(2000);
await p.getByRole('button',{name:'Promoções',exact:true}).first().click(); await p.waitForTimeout(1500);
await p.getByText('Nova promoção').first().click(); await p.waitForTimeout(1500); await p.screenshot({path:'/tmp/demo/mercado/promo1.png'});
const t=await p.locator('body').innerText(); console.log(t.slice(t.indexOf('Nova promoção'),t.indexOf('Nova promoção')+1200));
await b.close();})();
