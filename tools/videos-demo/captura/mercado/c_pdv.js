const cap=require('../capkit.js');
cap('m_pdv', async k=>{ const p=k.p;
  await k.go('/pdv'); await p.waitForTimeout(1500);
  await k.snap('inicio');
  const busca=p.getByPlaceholder(/Buscar produto/);
  async function bip(cod,lbl,every=4){ await busca.fill(''); await k.typeSnap(busca,cod,lbl,every,{wait:150}); await busca.press('Enter'); await p.waitForTimeout(1300); await k.snap(lbl+'+ok',{at:busca}); }
  await bip('3*7891234001146','bip');
  await bip('7891234001009','bip',5);
  await bip('7891234001023','bip',5);
  await bip('1,250*BAN','bip',3);
  await p.screenshot({path:'/tmp/demo/mercado/pdv2.png'});
  const rec=p.getByText('Valor recebido R$').locator('xpath=following::input[1]');
  await rec.fill(''); await k.typeSnap(rec,'100','valor',1);
  await k.clickSnap(p.getByRole('button',{name:/Adicionar/}).first(),'adicionar',{wait:900});
  await k.clickSnap(p.getByRole('button',{name:/Finalizar venda/}).first(),'finalizar',{wait:2500});
  await p.waitForTimeout(1200); await k.snap('fim'); await k.snap('fim2');
  await p.screenshot({path:'/tmp/demo/mercado/pdv3.png'});
});
