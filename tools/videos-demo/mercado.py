# Vídeo 2 (Instagram): supermercado fictício "Mercado Vila Nova", telas reais do NEXUS.
import os
from roupas import qr  # mesmo QR (www.nexusos.app.br)
RAMO = 'Supermercado'
P = 'file:///tmp/demo/pecas-m/'
pecas = ''.join(f'<img src="{P}{f}.png" style="--d:{.25 + i * .12:.2f}s">' for i, f in enumerate(['arr5', 'lei1', 'ban', 'cer350']))
HL_PROMO = dict(x=895, y=462, w=355, h=26)
CAP_PDV = (1060, 300, .85)

CENAS = [
 dict(fala='Supermercado com fila no caixa e produto vencendo na prateleira? Veja o NEXUS OS em ação.',
      html=f'<div class="pecas">{pecas}</div><div class="t in" style="--d:.5s">Seu mercado<br><span class="v">rodando liso.</span></div>'
           '<div class="sub in" style="--d:.8s">Telas reais do sistema, com um mercado de exemplo.</div>'),
 dict(cap='m_promo', tag='Gôndola › Promoções', titulo='Promoção em <span class="v">um minuto</span>',
      fala='Crie promoções como leve três, pague dois, com data para começar e terminar.',
      inicio=(760, 440, .5), zoom=1.0, quadros=list(range(0, 24)),
      cam={0: (760, 440, .5), 23: (700, 470, .75)}, hl={23: dict(x=300, y=398, w=300, h=24)}, pesos={23: 1.8}, sons={23: 'ding'}),
 dict(cap='m_pdv', tag='PDV', titulo='A promoção <span class="v">entra sozinha</span>',
      fala='No caixa, é só bipar. O asterisco multiplica a quantidade, a banana entra pelo peso, a promoção é aplicada sozinha e o troco sai calculado.',
      inicio=(680, 440, .5), zoom=1.0, quadros=list(range(0, 31)),
      cam={0: (680, 440, .5), 6: CAP_PDV, 11: CAP_PDV, 16: CAP_PDV, 21: CAP_PDV, 28: (671, 760, .75), 29: (671, 760, .75), 30: (640, 440, 1.05)},
      hl={6: HL_PROMO}, pesos={30: 2.2, 6: 1.6, 0: .6}, sons={6: 'beep', 11: 'beep', 16: 'beep', 21: 'beep', 30: 'caixa'}),
 dict(cap='m_validade', tag='Gôndola › Validade', titulo='Validade <span class="v">por lote</span>',
      fala='Os lotes que vencem primeiro aparecem no topo. Retire da gôndola com um clique, e a perda fica registrada.',
      inicio=(760, 440, .5), zoom=1.0,
      cam={0: (760, 440, .5), 1: (760, 560, .68), 2: (1000, 560, .8), 3: (1000, 560, .8), 4: (760, 560, .68)}, pesos={1: 1.6, 4: 1.6}, sons={3: 'carimbo'}),
 dict(cap='m_sugestao', tag='Gôndola › Sugestão de compra', titulo='Quanto <span class="v">comprar</span>',
      fala='E a sugestão de compra usa a curva ABC e as vendas reais para dizer quanto comprar de cada produto.',
      inicio=(760, 440, .5), zoom=1.0,
      quadros=[0, 1, (2, dict(cam=(760, 380, .62), peso=1.2)), (2, dict(cam=(470, 660, 1.1), peso=1.4)), (2, dict(cam=(1050, 660, 1.1), peso=1.6, hl=dict(x=1015, y=560, w=70, h=320)))]),
 dict(fala='NEXUS OS. Teste grátis por 7 dias, sem cartão. Acesse www.nexusos.app.br.', extra=1.6,
      html='<div class="logo-big in" style="--d:0s"><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS OS</b></div>'
           '<div class="t in" style="--d:.3s;font-size:34px">O sistema que roda<br>o seu mercado <span class="v">inteiro.</span></div>'
           '<div class="chips in" style="--d:.5s"><span class="chip">Caixa</span><span class="chip">Promoções</span><span class="chip">Validade</span><span class="chip">Curva ABC</span><span class="chip">Estoque</span></div>'
           '<div class="qr in" style="--d:.7s">{{QR}}</div><div class="url in" style="--d:.9s">www.nexusos.app.br</div>'
           '<div class="free in" style="--d:1.1s">7 dias grátis · sem cartão</div>'),
]
