# Roteiros dos 3 vídeos do NEXUS (só o que o app entrega hoje).
# Cada cena: (legenda, html). A narração é a legenda com as trocas de pronúncia de SAY.

SAY = [
    ("www.nexusos.app.br", "nexus ó ésse ponto app ponto bê érre"),
    ("NEXUS OS", "Nexus ó ésse"),
    ("NEXUS CLUB", "Nexus Clube"),
    ("IA NEXUS", "I A Nexus"),
    ("NEXUS", "Nexus"),
    ("XML", "xis éme éle"),
]

def row(l, r, cls="", d=0.0, sub=""):
    s = f'<small>{sub}</small>' if sub else ''
    return f'<div class="row in {cls}" style="--d:{d}s"><span>{l}{s}</span><b>{r}</b></div>'

def chip(t, d, cls=""):
    return f'<span class="chip in {cls}" style="--d:{d}s">{t}</span>'

def title(html, d=0.0, cls=""):
    return f'<div class="t in {cls}" style="--d:{d}s">{html}</div>'

def tag(t, cls="v", d=0.0):
    return f'<span class="tg {cls} in" style="--d:{d}s">{t}</span>'

WIFI = '<svg viewBox="0 0 24 24" class="ico"><path d="M2 8.8a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1.2" fill="currentColor"/></svg>'
CHECK = '<svg viewBox="0 0 24 24" class="ck"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'

def end(extra_cap, chip_txt=None):
    c = f'<div class="in" style="--d:.9s;text-align:center">{chip(chip_txt, 0.9, "on")}</div>' if chip_txt else ''
    return (extra_cap,
        '<div class="endc">'
        '<div class="logo-big in" style="--d:0s"><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS OS</b></div>'
        '<div class="t in" style="--d:.3s">O sistema que roda<br>a sua loja <span class="v">inteira.</span></div>'
        f'{c}'
        '<div class="qr in" style="--d:.6s">{{QR}}</div>'
        '<div class="url in" style="--d:.8s">www.nexusos.app.br</div>'
        '<div class="free in" style="--d:1s">7 dias grátis · sem cartão</div>'
        '</div>')

V1 = dict(slug="1", nome="O caixa que não para", scenes=[
    ("A internet caiu bem na hora do movimento. E o caixa, parou?",
     title('A INTERNET<br><span class="r">CAIU.</span>') +
     f'<div class="wifi in" style="--d:.4s">{WIFI}<i class="slash"></i></div>' +
     title('E o caixa, <span class="y">parou?</span>', 1.4, "m") +
     row("Fila no caixa", "6 clientes", "bad", 2.0)),
    ("Com o NEXUS, não. O caixa continua vendendo mesmo sem internet, e cada venda fica guardada no próprio aparelho.",
     title('O caixa <span class="g">continua vendendo.</span>', 0, "m") +
     '<div class="panel in" style="--d:.3s"><div class="ph"><b>Caixa 01</b>' + tag("Sem internet", "y", .5) + '</div>' +
     row("Arroz 5 kg", "R$ 24,90", "", .9) + row("Feijão 1 kg", "R$ 8,49", "", 1.5) +
     row("Café 500 g", "R$ 18,90", "", 2.1) + row("Leite 1 L × 2", "R$ 11,98", "", 2.7) +
     '<div class="tot in" style="--d:3.1s"><span>Total</span><b data-count="64.27" data-from="3.1" data-dur="1" data-money="1">R$ 0,00</b></div></div>' +
     row(f"{CHECK} Venda guardada no aparelho", '<span data-count="3" data-from="4.4" data-dur="1.6">0</span> vendas', "ok", 4.3)),
    ("Quando a internet volta, tudo é enviado sozinho. Nenhuma venda se perde.",
     f'<div class="wifi ok in" style="--d:0s">{WIFI}</div>' +
     title('A internet <span class="g">voltou.</span>', .2, "m") +
     '<div class="panel in" style="--d:.5s"><div class="ph"><b>Sincronizando</b></div>'
     '<div class="prog"><i class="fill" style="--d:.8s;--len:2.4s"></i></div>' +
     row("Venda 1 · R$ 64,27", CHECK, "", 1.2) + row("Venda 2 · R$ 112,40", CHECK, "", 1.9) + row("Venda 3 · R$ 37,15", CHECK, "", 2.6) +
     '</div>' + row(f"{CHECK} Tudo enviado", "0 perdidas", "ok", 3.3)),
    ("Na hora de pagar: PIX, dinheiro, ou os dois juntos na mesma venda.",
     title('Do jeito que o<br>cliente <span class="v">quiser pagar.</span>', 0, "m") +
     '<div class="chips">' + chip("PIX", .6, "on") + chip("Dinheiro", 1.2, "on") + chip("Misto", 1.8, "on") + '</div>' +
     '<div class="panel in" style="--d:2.2s">' + row("Total da venda", "R$ 64,27", "", 2.3) +
     row("PIX", "R$ 40,00", "hl", 2.7) + row("Dinheiro", "R$ 24,27", "hl", 3.1) + row(f"{CHECK} Pago", "troco R$ 0,00", "ok", 3.5) + '</div>'),
    ("Na compra, o XML do fornecedor dá entrada no estoque em segundos. E o código da caixa fechada já vende a quantidade certa.",
     title('Compra lançada<br><span class="v">em segundos.</span>', 0, "m") +
     '<div class="panel in" style="--d:.4s"><div class="ph"><b>XML da nota do fornecedor</b>' + tag("Importado", "g", 1.0) + '</div>' +
     row("Leite 1 L · caixa", "+12 un", "", 1.2) + row("Café 500 g · fardo", "+20 un", "", 1.7) + row("Arroz 5 kg · fardo", "+6 un", "", 2.2) + '</div>' +
     row(f"{CHECK} Estoque atualizado", "38 itens", "ok", 2.9) +
     row("Código da caixa no caixa", "= 12 un", "hl", 4.6, "bipou a caixa, vendeu 12")),
    ("E o painel mostra o dia da sua loja: quanto vendeu, o ticket médio e o que mais saiu.",
     title('O dia da loja<br><span class="v">num olhar.</span>', 0, "m") +
     '<div class="kps in" style="--d:.4s">'
     '<div class="kp"><small>Vendas hoje</small><b data-count="4812.6" data-from=".6" data-dur="1.6" data-money="1">R$ 0,00</b></div>'
     '<div class="kp"><small>Ticket médio</small><b data-count="38.5" data-from=".8" data-dur="1.6" data-money="1">R$ 0,00</b></div>'
     '<div class="kp"><small>Vendas</small><b data-count="125" data-from="1" data-dur="1.6">0</b></div></div>'
     '<div class="panel in" style="--d:1.6s"><div class="ph"><b>Mais vendidos hoje</b></div><div class="hb">'
     '<div><span>Café 500 g</span><i style="--w:100%;--d:1.9s"></i><b>42</b></div>'
     '<div><span>Pão francês kg</span><i style="--w:81%;--d:2.1s"></i><b>34</b></div>'
     '<div><span>Leite 1 L</span><i style="--w:64%;--d:2.3s"></i><b>27</b></div>'
     '<div><span>Arroz 5 kg</span><i style="--w:43%;--d:2.5s"></i><b>18</b></div></div></div>'
     + '<div class="ex in" style="--d:2.6s">valores de exemplo</div>'),
    end("NEXUS OS. Teste grátis por 7 dias, sem cartão. Acesse www.nexusos.app.br"),
])

AV = ''.join(f'<span class="av in" style="--d:{.6+i*.15}s;--h:{h}">{n}</span>' for i, (n, h) in enumerate([("A", 265), ("B", 200), ("C", 330), ("D", 160), ("E", 20)]))

def week():
    dias = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]
    pes = [("Ana", "1 1 1 1 1 2 F"), ("Bruno", "2 2 2 2 F 1 1"), ("Carla", "F F F F F F F"), ("Diego", "3 3 4 4 3 3 F")]
    h = '<div class="week in" style="--d:.5s"><span class="h"></span>' + ''.join(f'<span class="h c">{d}</span>' for d in dias)
    k = 0
    for nome, s in pes:
        h += f'<span class="h">{nome}</span>'
        for x in s.split():
            cls = "f" if x == "F" else "t" + x
            txt = "férias" if x == "F" and nome == "Carla" and k % 7 == 3 else ("F" if x == "F" else x + "º")
            h += f'<span class="c {cls} in" style="--d:{.8 + k * .04:.2f}s">{txt}</span>'
            k += 1
    return h + '</div>'

V2 = dict(slug="2", nome="Equipe sob controle", scenes=[
    ("Você conhece cada produto do seu estoque. Mas conhece a sua equipe?",
     title('Você conhece<br>o seu estoque.', 0) + title('E a sua <span class="v">equipe?</span>', 1.6, "m") +
     f'<div class="avs">{AV}</div>'),
    ("No NEXUS, o ponto é batido no próprio sistema, com a hora certa, e o banco de horas fecha sozinho.",
     title('Ponto e banco<br>de horas <span class="g">em dia.</span>', 0, "m") +
     '<div class="panel in" style="--d:.4s"><div class="ph"><b>Ponto de hoje</b>' + tag("Entrada", "v", .5) + '</div>' +
     row("Ana", f"07:58 {CHECK}", "", .9) + row("Bruno", f"08:01 {CHECK}", "", 1.4) + row("Carla", "08:15 · atraso 15 min", "warn", 1.9) + row("Diego", f"07:55 {CHECK}", "", 2.4) + '</div>' +
     row("Banco de horas do mês", '<span data-count="6.33" data-from="3" data-dur="1.4" data-hours="1">+0h00</span>', "hl", 2.9)),
    ("Monte a escala da semana com até quatro horários, já mostrando quem está de férias.",
     title('A escala da semana<br><span class="v">pronta.</span>', 0, "m") + week() +
     '<div class="chips">' + chip("1º 2º 3º 4º horário", 2.4) + chip("Férias na escala", 2.8, "on") + chip("Imprimir por setor", 3.2) + '</div>'),
    ("A folha vem calculada: salário bruto, INSS, imposto de renda, FGTS e o valor líquido de cada um.",
     title('A folha vem<br><span class="g">calculada.</span>', 0, "m") +
     '<div class="panel in" style="--d:.4s"><div class="ph"><b>Ana · Operadora de caixa</b>' + tag("Exemplo", "v", .5) + '</div>' +
     row("Salário bruto", "R$ 2.400,00", "", .9) + row("INSS", "− R$ 193,23", "", 1.6) + row("Imposto de renda", "R$ 0,00", "", 2.3, "isento até R$ 5 mil") +
     row("FGTS (pago pela empresa)", "R$ 192,00", "", 3.0) +
     '<div class="tot in" style="--d:3.8s"><span>Líquido</span><b data-count="2206.77" data-from="3.8" data-dur="1.2" data-money="1">R$ 0,00</b></div></div>'),
    ("As metas da loja e de cada vendedor aparecem no dia a dia. Você vê na hora quem está batendo o combinado.",
     title('Metas que a equipe<br><span class="v">enxerga.</span>', 0, "m") +
     '<div class="panel in" style="--d:.4s"><div class="ph"><b>Meta do mês por vendedor</b></div><div class="hb goal">'
     '<div><span>Ana</span><i style="--w:100%;--d:.9s" class="g"></i><b>112%</b></div>'
     '<div><span>Bruno</span><i style="--w:87%;--d:1.2s"></i><b>87%</b></div>'
     '<div><span>Carla</span><i style="--w:64%;--d:1.5s" class="y"></i><b>64%</b></div>'
     '<div><span>Diego</span><i style="--w:93%;--d:1.8s"></i><b>93%</b></div></div></div>' +
     row("Meta da loja", '<span data-count="91" data-from="2.4" data-dur="1.2" data-suf="% atingida">0</span>', "hl", 2.3)),
    ("E o Radar Organizacional mostra o perfil comportamental da equipe, o clima e quem pode estar perto de sair.",
     title('Radar <span class="v">Organizacional</span>', 0, "m") +
     '<div class="kps in" style="--d:.3s">'
     '<div class="kp"><small>Clima</small><b data-count="82" data-from=".5" data-dur="1.4">0</b></div>'
     '<div class="kp"><small>Faltas</small><b>2,8%</b></div>'
     '<div class="kp"><small>Risco de saída</small><b class="yy">2 pessoas</b></div></div>'
     '<div class="panel in" style="--d:1.2s"><div class="ph"><b>Perfil comportamental (DISC)</b></div><div class="hb disc">'
     '<div><span>Dominância</span><i style="--w:70%;--d:1.5s;--c:#f87171"></i><b>24%</b></div>'
     '<div><span>Influência</span><i style="--w:100%;--d:1.7s;--c:#facc15"></i><b>34%</b></div>'
     '<div><span>Estabilidade</span><i style="--w:79%;--d:1.9s;--c:#34d399"></i><b>27%</b></div>'
     '<div><span>Conformidade</span><i style="--w:44%;--d:2.1s;--c:#60a5fa"></i><b>15%</b></div></div></div>'
     + '<div class="ex in" style="--d:2.4s">valores de exemplo</div>'),
    end("RH e Radar estão nos planos Completo e Rede. Teste grátis por 7 dias, sem cartão, em www.nexusos.app.br", "Planos Completo e Rede"),
])

def ramo(nome, sub, d, h):
    return f'<div class="ramo in" style="--d:{d}s;--h:{h}"><b>{nome}</b><small>{sub}</small></div>'

def grade():
    tam = ["P", "M", "G", "GG"]
    cores = [("Preto", "#111827", [4, 7, 5, 2]), ("Branco", "#f3f4f6", [3, 6, 0, 1]), ("Vinho", "#7f1d1d", [2, 5, 4, 3])]
    h = '<div class="grade in" style="--d:.4s"><span class="h"></span>' + ''.join(f'<span class="h c">{t}</span>' for t in tam)
    k = 0
    for nome, cor, q in cores:
        h += f'<span class="h"><i class="dot" style="background:{cor}"></i>{nome}</span>'
        for x in q:
            h += f'<span class="c {"z" if x == 0 else ""} in" style="--d:{.7 + k * .06:.2f}s">{x}</span>'
            k += 1
    return h + '</div>'

def mesas():
    st = [("1", "livre", ""), ("2", "45 min", "o"), ("3", "livre", ""), ("4", "pedido na cozinha", "c"), ("5", "conta", "y"), ("6", "20 min", "o")]
    return '<div class="mesas">' + ''.join(f'<div class="ms {c} in" style="--d:{.5 + i * .15:.2f}s"><b>Mesa {n}</b><small>{s}</small></div>' for i, (n, s, c) in enumerate(st)) + '</div>'

V3 = dict(slug="3", nome="Do jeito do seu ramo", scenes=[
    ("Mercado, loja de roupa ou restaurante? O NEXUS se ajusta ao seu ramo e mostra só o que você usa.",
     title('Do jeito do<br><span class="v">seu ramo.</span>', 0) +
     '<div class="ramos">' + ramo("Mercado", "balança, etiqueta, validade", .9, 160) + ramo("Moda", "grade, crediário, trocas", 1.4, 300) + ramo("Restaurante", "mesas, cozinha, delivery", 1.9, 30) + '</div>'),
    ("No mercado: balança, etiquetas de preço, controle de validade e sugestão de compra.",
     title('<span class="v">Mercado</span>', 0, "m") +
     '<div class="label in" style="--d:.4s"><small>CAFÉ TORRADO 500 G</small><b>R$ 18,90</b><span>R$ 37,80 / kg</span><i class="bars"></i></div>' +
     '<div class="chips">' + chip("Balança", 1.2, "on") + chip("Etiquetas de preço", 1.5, "on") + '</div>' +
     row("Validade", "Iogurte vence em 3 dias", "warn", 2.6) + row("Sugestão de compra", "Café 500 g · 24 un", "hl", 3.4)),
    ("Na moda: grade de tamanho e cor, crediário, condicional e trocas com vale.",
     title('<span class="v">Moda</span>', 0, "m") +
     '<div class="panel in" style="--d:.3s"><div class="ph"><b>Vestido midi · grade</b>' + tag("Estoque", "v", .4) + '</div>' + grade() + '</div>' +
     '<div class="chips">' + chip("Crediário", 2.0, "on") + chip("Condicional", 2.5, "on") + chip("Troca com vale", 3.0, "on") + '</div>'),
    ("No restaurante: mesas e comandas, pedido direto na cozinha, cardápio por QR code e delivery.",
     title('<span class="v">Restaurante</span>', 0, "m") + mesas() +
     row("Cozinha · Mesa 4", "2× X-salada · preparando", "hl", 1.8) +
     '<div class="chips">' + chip("Cardápio por QR code", 2.8, "on") + chip("Delivery", 3.3, "on") + '</div>'),
    ("O NEXUS CLUB traz o cliente de volta: preço de clube, promoções e carteirinha digital com QR code.",
     title('<span class="v">NEXUS CLUB</span>', 0, "m") +
     '<div class="card in" style="--d:.4s"><div><small>NEXUS CLUB · carteirinha</small><b>Maria S.</b><span>cliente desde 2026</span></div><div class="mini">{{QRS}}</div></div>' +
     row("Preço de clube · Café 500 g", '<s>R$ 18,90</s> R$ 16,90', "ok", 1.6) +
     row("Promoção da semana", "Leite 1 L · R$ 4,79", "hl", 2.5) +
     '<div class="chips">' + chip("Loja online com entrega ou retirada", 3.4) + '</div>'),
    ("E a IA NEXUS responde até por voz. Pergunte o que mais vendeu hoje, e ela olha os seus números na hora.",
     '<div class="orb in" style="--d:0s"><i></i></div>' + title('<span class="v">IA NEXUS</span>', .2, "m") +
     '<div class="bub me in" style="--d:1.4s">O que mais vendeu hoje?</div>' +
     '<div class="bub ia in" style="--d:3.2s">Café 500 g: 42 unidades, R$ 793,80. Em seguida, pão francês e leite.</div>'
     + '<div class="ex in" style="--d:3.4s">valores de exemplo</div>'),
    end("NEXUS OS. Teste grátis por 7 dias, sem cartão. Acesse www.nexusos.app.br"),
])

VIDEOS = [V1, V2, V3]
