const cap=require('./capkit.js');
cap('equipe', async k=>{ const p=k.p;
  await k.go('/moda');
  await k.clickSnap(p.getByRole('button',{name:'Comissão',exact:true}).first(),'comissao',{wait:1800});
  await k.snap('comissao2');
  await k.clickSnap(p.getByRole('button',{name:'Vendedores',exact:true}).first(),'vendedores',{wait:1800});
  const metas=p.locator('table input'); console.log('metas',await metas.count());
  const vals=['8000','8000','7000'];
  for(let i=0;i<3;i++){ const m=metas.nth(i); await m.fill(''); await k.typeSnap(m,vals[i],'meta'+i,2,{wait:200}); }
  await k.clickSnap(p.getByText('Salvar metas do mês').first(),'salvar',{wait:2000});
  await k.snap('metasok'); await p.screenshot({path:'/tmp/demo/cap/equipe_dbg.png'});
});
