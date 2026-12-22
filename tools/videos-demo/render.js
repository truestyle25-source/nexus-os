// node render.js roupas → /tmp/demo/out/roupas/video.mp4 (1080×1920, 30 fps, sem áudio)
const {chromium}=require('playwright');const {spawn}=require('child_process');
(async()=>{const nome=process.argv[2];const FPS=30;const dir='/tmp/demo/out/'+nome;const tl=require(dir+'/tl.json');
const N=Math.round(tl.total*FPS);
const ff=spawn('ffmpeg',['-y','-v','error','-f','image2pipe','-framerate',String(FPS),'-c:v','mjpeg','-i','-',
 '-c:v','libx264','-preset','medium','-crf','20','-pix_fmt','yuv420p',dir+'/video.mp4'],{stdio:['pipe','inherit','inherit']});
const b=await chromium.launch();const p=await b.newPage({viewport:{width:540,height:960},deviceScaleFactor:2});
await p.goto('file://'+dir+'/studio.html');await p.waitForTimeout(500);
const t0=Date.now();
for(let i=0;i<N;i++){await p.evaluate(t=>setTime(t),i/FPS);const buf=await p.screenshot({type:'jpeg',quality:90});
 if(!ff.stdin.write(buf))await new Promise(r=>ff.stdin.once('drain',r));
 if(i%300==0)console.log(nome,i,'/',N,((Date.now()-t0)/1000).toFixed(0)+'s');}
ff.stdin.end();await new Promise(r=>ff.on('close',r));await b.close();console.log('fim',nome);})();
