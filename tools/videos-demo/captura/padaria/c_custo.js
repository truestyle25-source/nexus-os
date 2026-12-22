const cap=require('../capkit.js');
cap('p_custo', async k=>{ const p=k.p;
  await k.go('/mesas'); await p.waitForTimeout(800);
  await k.clickSnap(p.getByRole('button',{name:'Cardápio e custo',exact:true}).first(),'aba',{wait:2200});
  await k.snap('tabela'); await p.screenshot({path:'/tmp/demo/padaria/cu.png'});
});
