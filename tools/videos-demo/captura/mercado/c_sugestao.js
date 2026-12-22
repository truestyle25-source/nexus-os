const cap=require('../capkit.js');
cap('m_sugestao', async k=>{ const p=k.p;
  await k.go('/gondola'); await p.waitForTimeout(1000);
  await k.clickSnap(p.getByRole('button',{name:'Sugestão de compra',exact:true}).first(),'aba',{wait:2200});
  await k.snap('tabela');
  await p.screenshot({path:'/tmp/demo/mercado/sug.png'});
});
