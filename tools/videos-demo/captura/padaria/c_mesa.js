const cap=require('../capkit.js');
cap('p_mesa', async k=>{ const p=k.p;
  require('child_process').execSync('bash /tmp/demo/padaria/limpa.sh');
  await k.go('/mesas'); await p.waitForTimeout(800);
  await k.clickSnap(p.getByText('Abrir mesa ou comanda').first(),'abrir',{wait:900});
  const num=p.getByPlaceholder('Número da mesa'); await k.typeSnap(num,'4','num',1,{wait:200});
  const pes=p.getByPlaceholder('Pessoas'); await k.typeSnap(pes,'2','pes',1,{wait:200});
  await k.clickSnap(p.getByRole('button',{name:'Abrir',exact:true}),'abrirok',{wait:1800});
  for(const [termo,nome] of [['Café','Café com Leite'],['Pão','Pão na Chapa'],['Misto','Misto Quente']]){
    await k.clickSnap(p.getByText('+ Pedido').first(),'pedido',{wait:1000});
    const inp=p.getByPlaceholder('Buscar no cardápio'); await k.typeSnap(inp,termo,'busca',2,{wait:1000});
    await k.clickSnap(p.getByText(nome,{exact:true}).first(),'item',{wait:900});
    await p.screenshot({path:'/tmp/demo/padaria/m_item.png'});
    await k.clickSnap(p.getByRole('button',{name:'Lançar'}).first(),'lancar',{wait:1500});
  }
  await k.snap('fim'); await p.screenshot({path:'/tmp/demo/padaria/m_fim.png'});
});
