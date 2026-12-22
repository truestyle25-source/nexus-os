const {chromium}=require('playwright');const fs=require('fs');
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:400,height:400}});
for(const f of fs.readdirSync('/tmp/demo').filter(f=>f.endsWith('.svg'))){await p.setContent(`<body style="margin:0">${fs.readFileSync('/tmp/demo/'+f,'utf8')}</body>`);await p.screenshot({path:'/home/user/nexus-os/frontend/public/demo/'+f.replace('.svg','.png')});}
await b.close();})();
