const login=require('./login.js'); const fs=require('fs');
module.exports=async function(sceneName, fn){
  const {b,ctx}=await login({viewport:{width:1280,height:880},dpr:2});
  await ctx.addInitScript(()=>{ document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style'); st.textContent='nextjs-portal{display:none!important} *{caret-color:#a78bfa} ::-webkit-scrollbar{display:none}'; document.head.appendChild(st);}); });
  const p=await ctx.newPage();
  const dir=`/tmp/demo/cap/${sceneName}`; fs.rmSync(dir,{recursive:true,force:true}); fs.mkdirSync(dir,{recursive:true});
  const shots=[]; let n=0;
  const box=async(loc)=>{ if(!loc) return null; const bb=await loc.boundingBox(); return bb?{x:bb.x,y:bb.y,w:bb.width,h:bb.height}:null; };
  const k={p,
    async snap(label,{at=null,hl=null,click=false,hold=null}={}){ const f=`${dir}/${String(n++).padStart(3,'0')}.jpg`; await p.screenshot({path:f,type:'jpeg',quality:92}); shots.push({f,label,at:await box(at),hl:await box(hl),click,hold}); },
    async go(path){ await p.goto('http://localhost:3100'+path,{waitUntil:'networkidle',timeout:90000}); await p.waitForTimeout(1500); },
    async clickSnap(loc,label,opts={}){ await k.snap(label+':antes',{at:loc,...opts}); await loc.click(); await p.waitForTimeout(opts.wait??900); await k.snap(label,{at:loc,click:true,...opts}); },
    async typeSnap(loc,text,label,every=2,opts={}){ await loc.click(); for(let i=0;i<text.length;i++){ await loc.pressSequentially(text[i]); if(i%every==every-1||i==text.length-1){ await p.waitForTimeout(80); await k.snap(label,{at:loc,...opts}); } } await p.waitForTimeout(opts.wait??900); await k.snap(label+':fim',{at:loc,...opts}); },
  };
  try{ await fn(k); } catch(e){ console.log('ERRO',e.message); await p.screenshot({path:dir+'/erro.png'}); }
  fs.writeFileSync(dir+'/shots.json',JSON.stringify(shots,null,1));
  await b.close(); console.log(sceneName, shots.length,'quadros');
};
