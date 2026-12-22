const cap=require('./capkit.js');
cap('repo', async k=>{ const p=k.p;
  await k.go('/moda');
  await k.clickSnap(p.getByRole('button',{name:'Reposição',exact:true}).first(),'repo',{wait:2200});
  await k.snap('repo2'); await p.screenshot({path:'/tmp/demo/cap/repo_dbg.png'});
});
