import subprocess, os
cores={'Azul':'#3b6fd8','Rosa':'#e77fa6','Preto':'#2b2b33','Jeans claro':'#8fb3dc','Jeans escuro':'#2f4f86','Branco':'#f3f1ec','Areia':'#d9c3a0','Verde':'#7fa58a','Branca':'#f5f5f2','Caramelo':'#b5743b'}
def dark(h,f=0.75):
    h=h.lstrip('#'); r,g,b=[int(h[i:i+2],16) for i in (0,2,4)]; return '#%02x%02x%02x'%(int(r*f),int(g*f),int(b*f))
shapes={
'VMF':lambda c:f'''<path d="M170 70 L230 70 L240 120 L300 330 Q200 350 100 330 L160 120 Z" fill="{c}"/><path d="M170 70 Q200 95 230 70" fill="none" stroke="{dark(c)}" stroke-width="6"/><rect x="158" y="128" width="84" height="10" rx="5" fill="{dark(c)}"/>{''.join(f'<circle cx="{x}" cy="{y}" r="7" fill="#fff" opacity=".75"/>' for x,y in [(150,200),(200,180),(240,230),(180,260),(130,290),(230,300),(270,290),(200,315)])}''',
'CJW':lambda c:f'''<path d="M140 60 L260 60 L280 340 L215 340 L200 150 L185 340 L120 340 Z" fill="{c}"/><rect x="140" y="60" width="120" height="18" fill="{dark(c)}"/><path d="M200 78 L200 150" stroke="{dark(c)}" stroke-width="4"/><circle cx="200" cy="69" r="5" fill="#d9b24c"/>''',
'BLI':lambda c:f'''<path d="M150 70 L250 70 L320 120 L295 165 L265 145 L265 320 L135 320 L135 145 L105 165 L80 120 Z" fill="{c}"/><path d="M170 70 Q200 110 230 70" fill="{dark(c,0.85)}"/>''',
'CSS':lambda c:f'''<path d="M150 70 L250 70 L320 120 L300 300 L270 300 L265 150 L265 330 L135 330 L135 150 L130 300 L100 300 L80 120 Z" fill="{c}"/><path d="M175 70 L200 110 L225 70 Z" fill="{dark(c,0.85)}"/><path d="M200 110 L200 330" stroke="{dark(c,0.8)}" stroke-width="3"/>{''.join(f'<circle cx="200" cy="{y}" r="4" fill="{dark(c,0.6)}"/>' for y in (140,180,220,260,300))}''',
'JJO':lambda c:f'''<path d="M140 70 L260 70 L330 130 L310 320 L270 320 L265 170 L265 330 L135 330 L135 170 L130 320 L90 320 L70 130 Z" fill="{c}"/><path d="M165 70 L200 130 L235 70" fill="none" stroke="{dark(c,0.6)}" stroke-width="8"/><path d="M200 130 L200 330" stroke="{dark(c,0.6)}" stroke-width="4"/><rect x="150" y="170" width="35" height="30" fill="none" stroke="{dark(c,0.6)}" stroke-width="4"/><rect x="215" y="170" width="35" height="30" fill="none" stroke="{dark(c,0.6)}" stroke-width="4"/>''',
'TCC':lambda c:f'''<path d="M70 250 Q90 170 170 160 L230 200 Q300 215 330 250 L335 285 L70 285 Z" fill="{c}" stroke="#c9c6bf" stroke-width="4"/><rect x="65" y="280" width="275" height="22" rx="10" fill="#d8d4cc"/><path d="M175 175 L215 205 M165 190 L205 220 M155 205 L195 235" stroke="#9a968d" stroke-width="5"/>''',
'BTR':lambda c:f'''<path d="M120 90 Q200 0 280 90" fill="none" stroke="{dark(c)}" stroke-width="8"/><rect x="110" y="150" width="180" height="150" rx="28" fill="{c}"/><path d="M110 190 Q200 230 290 190 L290 175 Q200 215 110 175 Z" fill="{dark(c)}"/><rect x="188" y="198" width="24" height="18" rx="4" fill="#d9b24c"/><line x1="120" y1="90" x2="120" y2="160" stroke="{dark(c)}" stroke-width="8"/><line x1="280" y1="90" x2="280" y2="160" stroke="{dark(c)}" stroke-width="8"/>''',
}
import json
vars=json.load(open('/tmp/demo/vars.json'))
done=set()
for v in vars:
    sku={'Vestido Midi Floral':'VMF','Calça Jeans Wide Leg':'CJW','Blusa de Linho':'BLI','Camisa Social Slim':'CSS','Jaqueta Jeans Oversized':'JJO','Tênis Casual Couro':'TCC','Bolsa Transversal':'BTR'}[v['nome']]
    key=f"{sku}-{v['cor']}"
    if key in done: continue
    done.add(key); c=cores[v['cor']]
    svg=f'''<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><radialGradient id="g" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#f6f2fb"/><stop offset="1" stop-color="#e2dbef"/></radialGradient></defs><rect width="400" height="400" fill="url(#g)"/><ellipse cx="200" cy="360" rx="120" ry="12" fill="#000" opacity=".08"/>{shapes[sku](c)}</svg>'''
    fn=key.replace(' ','-').lower()
    open(f'/tmp/demo/{fn}.svg','w').write(svg)
    subprocess.run(['rsvg-convert','-w','400',f'/tmp/demo/{fn}.svg','-o',f'/home/user/nexus-os/frontend/public/demo/{fn}.png']) if subprocess.run(['which','rsvg-convert'],capture_output=True).returncode==0 else None
print(len(done))
