const {chromium}=require('playwright');const fs=require('fs');
(async()=>{const items=JSON.parse(fs.readFileSync(process.argv[2]));const outd=process.argv[3];fs.mkdirSync(outd,{recursive:true});
const b=await chromium.launch();const p=await b.newPage({viewport:{width:400,height:400}});
for(const it of items){await p.setContent(`<body style="margin:0;width:400px;height:400px;display:grid;place-items:center;background:radial-gradient(circle at 50% 40%,#fbf8ff,#e4ddf1)"><div style="font-family:'Noto Color Emoji';font-size:230px;line-height:1;filter:drop-shadow(0 16px 18px rgba(0,0,0,.18))">${it.emo}</div></body>`);await p.waitForTimeout(50);await p.screenshot({path:`${outd}/${it.sku.toLowerCase()}.png`});}
await b.close();})();
