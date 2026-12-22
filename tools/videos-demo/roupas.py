# Vídeo 1 (Instagram): loja de roupas fictícia "Aurora Moda", telas reais do NEXUS.
# Só promete o que o app entrega hoje. Quadros gravados por capture/*.js em /tmp/demo/cap/<nome>.
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'videos-site'))
RAMO = 'Loja de roupas'
P = 'file:///tmp/demo/pecas/'

def qr():
    import qrcode
    q = qrcode.QRCode(border=1, box_size=10, error_correction=qrcode.constants.ERROR_CORRECT_M)
    q.add_data('https://www.nexusos.app.br'); q.make(); m = q.get_matrix(); n = len(m)
    p = ''.join(f'M{x},{y}h1v1h-1z' for y, r in enumerate(m) for x, v in enumerate(r) if v)
    return f'<svg class="qrimg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges"><rect width="{n}" height="{n}" fill="#fff"/><path d="{p}" fill="#0b0b12"/></svg>'

pecas = ''.join(f'<img src="{P}{f}.png" style="--d:{.25 + i * .12:.2f}s">' for i, f in enumerate(['vmf-rosa', 'cjw-jeans-escuro', 'bli-areia', 'jjo-azul']))

CENAS = [
 dict(fala='Tem loja de roupas? Veja o NEXUS OS funcionando de verdade, do caixa ao fim do mês.',
      html=f'<div class="pecas">{pecas}</div><div class="t in" style="--d:.5s">Sua loja de roupas<br><span class="v">no controle.</span></div>'
           '<div class="sub in" style="--d:.8s">Telas reais do sistema, com uma loja de exemplo.</div>'),
 dict(cap='grade', tag='Moda › Grade', titulo='Grade de <span class="v">tamanho e cor</span>',
      fala='Cadastre a peça uma vez e gere a grade de tamanhos e cores, com código de barras. Você vê o estoque e o que vendeu em cada tamanho e cor.',
      inicio=(760, 440, .5), zoom=1.05,
      cam={0: (760, 440, .5), 8: (936, 514, .8), 9: (1084, 600, .95), 18: (936, 545, .8)},
      hl={18: dict(x=636, y=646, w=606, h=50)}, pesos={8: 1.6, 18: 1.8}, sons={18: 'brilho'}),
 dict(cap='pdv', tag='PDV', titulo='Venda em <span class="v">segundos</span>',
      fala='No caixa, é só buscar pelo nome ou bipar o código de barras. Escolha a cliente e a vendedora, receba, e o troco sai calculado.',
      inicio=(680, 440, .5), zoom=1.0,
      cam={0: (680, 440, .5), 6: (480, 430, .85), 14: (1060, 260, .9), 25: (671, 760, .75), 26: (671, 760, .75), 27: (640, 440, 1.05), 28: (640, 440, 1.05)},
      quadros=list(range(0, 28)), pesos={27: 2.2, 6: .6, 0: .7}, sons={14: 'beep', 27: 'caixa'}),
 dict(cap='troca', tag='Moda › Trocas', titulo='Troca <span class="v">sem dor de cabeça</span>',
      fala='Cliente quer trocar? A peça volta para o estoque e o vale-troca é gerado na hora.',
      inicio=(700, 440, .5), zoom=1.0,
      cam={0: (700, 440, .5), 14: (955, 790, .95)},
      hl={14: dict(x=685, y=794, w=540, h=72)}, pesos={14: 1.8}, sons={14: 'ding'}),
 dict(cap='equipe', tag='Moda › Vendedores', titulo='Metas e <span class="v">comissão</span>',
      fala='Defina a meta de cada vendedora e acompanhe o ranking, a projeção do mês e a comissão, tudo calculado.',
      inicio=(760, 440, .5), zoom=1.0,
      cam={0: (760, 440, .5), 2: (770, 520, .62), 16: (900, 470, .7)}, pesos={2: 1.4, 16: 2.0}, sons={16: 'ding'}),
 dict(cap='repo', tag='Moda › Reposição', titulo='Reposição <span class="v">por tamanho</span>',
      fala='E o NEXUS mostra quais tamanhos estão acabando e quanto comprar, antes de você perder a venda.',
      inicio=(760, 440, .5), zoom=1.0, cam={0: (760, 440, .5)}, quadros=[0, 1, (2, dict(cam=(560, 600, .85), peso=1.4)), (2, dict(cam=(980, 600, .85), peso=1.8, hl=dict(x=1058, y=412, w=76, h=440)))]),
 dict(cap='dash', tag='Dashboard', titulo='Tudo num <span class="v">painel só</span>',
      fala='No painel, você acompanha o faturamento, o ticket médio e as vendas do mês, com números reais.',
      inicio=(760, 440, .5), semcursor=True, cam={0: (760, 440, .5), 1: (720, 230, .62), 2: (520, 560, .78)}, pesos={1: 1.4, 2: 1.6}),
 dict(fala='NEXUS OS. Teste grátis por 7 dias, sem cartão. Acesse www.nexusos.app.br.', extra=1.6,
      html='<div class="logo-big in" style="--d:0s"><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS OS</b></div>'
           '<div class="t in" style="--d:.3s;font-size:34px">O sistema que roda<br>a sua loja <span class="v">inteira.</span></div>'
           '<div class="chips in" style="--d:.5s"><span class="chip">Grade</span><span class="chip">Caixa</span><span class="chip">Trocas</span><span class="chip">Comissão</span><span class="chip">Estoque</span></div>'
           '<div class="qr in" style="--d:.7s">{{QR}}</div><div class="url in" style="--d:.9s">www.nexusos.app.br</div>'
           '<div class="free in" style="--d:1.1s">7 dias grátis · sem cartão</div>'),
]
