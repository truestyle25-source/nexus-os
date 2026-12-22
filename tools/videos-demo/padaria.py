# Vídeo 3 (Instagram): padaria fictícia "Padaria Trigo Dourado", telas reais do NEXUS.
from roupas import qr
RAMO = 'Padaria'
P = 'file:///tmp/demo/pecas-p/'
pecas = ''.join(f'<img src="{P}{f}.png" style="--d:{.25 + i * .12:.2f}s">' for i, f in enumerate(['pfr', 'cro', 'son', 'ccl']))
CART = (1060, 330, .85)

CENAS = [
 dict(fala='Padaria cheia de manhã, com balcão, mesas e cozinha ao mesmo tempo? Veja o NEXUS OS em ação.',
      html=f'<div class="pecas">{pecas}</div><div class="t in" style="--d:.5s">Sua padaria<br><span class="v">sem correria.</span></div>'
           '<div class="sub in" style="--d:.8s">Telas reais do sistema, com uma padaria de exemplo.</div>'),
 dict(cap='p_mesa', tag='Mesas e comandas', titulo='Pedido na <span class="v">mesa</span>',
      fala='Abra a mesa e lance os pedidos. A taxa de serviço e a conta por pessoa já saem calculadas.',
      inicio=(760, 440, .5), zoom=1.05, cam={0: (760, 440, .5), 36: (640, 380, .95)},
      pesos={36: 1.8}, sons={36: 'ding'}),
 dict(cap='p_cozinha', tag='Cozinha', titulo='Direto na <span class="v">cozinha</span>',
      fala='Cada pedido aparece na tela da cozinha. Um toque e ele passa para preparando, e depois para pronto para servir.',
      inicio=(770, 260, .55), zoom=.55, cam={i: (770, 260, .55) for i in range(10)}, pesos={0: 1.2, 9: 1.6}, sons={6: 'sino'}),
 dict(cap='p_caixa', tag='PDV', titulo='Conta da mesa <span class="v">no caixa</span>',
      fala='No caixa, a conta da mesa chega pronta. Junte o pão francês pelo peso, receba, e o troco sai calculado.',
      inicio=(760, 440, .5), zoom=1.0,
      cam={0: (760, 440, .5), 3: (640, 440, .6), 4: CART, 9: CART, 15: (671, 760, .75), 16: (671, 760, .75), 17: (640, 440, 1.05)},
      hl={4: dict(x=895, y=527, w=355, h=26)}, pesos={4: 1.8, 17: 2.0}, sons={9: 'beep', 17: 'caixa'}),
 dict(cap='p_custo', tag='Cardápio e custo', titulo='Custo de <span class="v">cada item</span>',
      fala='E na ficha técnica você vê o custo, a margem e o CMV de cada item do cardápio, com alerta quando passa de 35 por cento.',
      inicio=(760, 440, .5), zoom=1.0, cam={0: (760, 440, .5), 2: (570, 545, .9)}, hl={2: dict(x=768, y=452, w=62, h=228)}, pesos={2: 3.0}),
 dict(fala='NEXUS OS. Teste grátis por 7 dias, sem cartão. Acesse www.nexusos.app.br.', extra=1.6,
      html='<div class="logo-big in" style="--d:0s"><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS OS</b></div>'
           '<div class="t in" style="--d:.3s;font-size:34px">O sistema que roda<br>a sua padaria <span class="v">inteira.</span></div>'
           '<div class="chips in" style="--d:.5s"><span class="chip">Mesas</span><span class="chip">Cozinha</span><span class="chip">Caixa</span><span class="chip">Ficha técnica</span><span class="chip">Estoque</span></div>'
           '<div class="qr in" style="--d:.7s">{{QR}}</div><div class="url in" style="--d:.9s">www.nexusos.app.br</div>'
           '<div class="free in" style="--d:1.1s">7 dias grátis · sem cartão</div>'),
]
