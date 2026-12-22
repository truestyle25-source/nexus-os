const cap=require('../capkit.js');
cap('p_cozinha', async k=>{ const p=k.p;
  await k.go('/cozinha'); await p.waitForTimeout(1500);
  await k.snap('inicio');
  await p.screenshot({path:'/tmp/demo/padaria/c1.png'});
  for(const nome of ['Café com Leite','Pão na Chapa','Café com Leite','Misto Quente']){
    const card=p.getByText(nome).first();
    await k.clickSnap(card,'avanca',{wait:1400});
  }
  await k.snap('fim'); await p.screenshot({path:'/tmp/demo/padaria/c2.png'});
});
