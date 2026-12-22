const {chromium}=require('playwright');
(async()=>{const [nome,...ts]=process.argv.slice(2);const b=await chromium.launch();const p=await b.newPage({viewport:{width:540,height:960},deviceScaleFactor:1});
await p.goto('file:///tmp/demo/out/'+nome+'/studio.html');await p.waitForTimeout(400);
for(const t of ts){await p.evaluate(t=>setTime(t),+t);await p.screenshot({path:`/tmp/demo/out/${nome}/st_${t}.jpg`,type:'jpeg',quality:85});}
await b.close();})();
