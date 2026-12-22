const cap=require('./capkit.js');
cap('dash', async k=>{ const p=k.p;
  await k.go('/'); await p.waitForTimeout(1500);
  const fechar=p.getByText('Fechar guia'); if(await fechar.count()){ await fechar.first().click(); await p.waitForTimeout(800); }
  await k.snap('topo');
  await p.mouse.move(700,500); await p.mouse.wheel(0,330); await p.waitForTimeout(1200); await k.snap('kpis');
  await p.mouse.wheel(0,560); await p.waitForTimeout(1500); await k.snap('grafico');
});
