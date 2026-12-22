const { chromium } = require('playwright');
const fs=require('fs');
module.exports = async function(opts={}){
  const b = await chromium.launch({args:['--lang=pt-BR'],env:{...process.env,LANG:'pt_BR.UTF-8',LANGUAGE:'pt_BR:pt'}});
  const ctx = await b.newContext({ viewport: opts.viewport||{width:430,height:764}, deviceScaleFactor: opts.dpr||1, locale:'pt-BR', timezoneId:'America/Sao_Paulo', ...(opts.ctx||{}) });
  const r = await fetch('http://localhost:3333/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'carla@auroramoda.exemplo.com',senha:fs.readFileSync('/tmp/demo-pw','utf8').trim()})});
  const j = await r.json();
  if(!j.token) throw new Error(JSON.stringify(j).slice(0,200));
  await ctx.addCookies([{name:'nexus_auth',value:'1',domain:'localhost',path:'/'}]);
  await ctx.addInitScript(t=>{ localStorage.setItem('nexus_token',t); }, j.token);
  return {b,ctx,token:j.token};
}
