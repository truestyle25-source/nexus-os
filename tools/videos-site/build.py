import sys, os, json, subprocess, re, io
sys.path.insert(0, '/tmp/vscripts')
from content import VIDEOS, SAY
import qrcode, qrcode.image.svg

OUT = '/tmp/vid2'
VOICE = os.environ.get('VOZ', 'pt-BR-ThalitaMultilingualNeural')
LEAD, TAIL = 0.45, 0.85

def qr_svg(url, cls):
    q = qrcode.QRCode(border=1, box_size=10, error_correction=qrcode.constants.ERROR_CORRECT_M)
    q.add_data(url); q.make()
    m = q.get_matrix(); n = len(m)
    p = ''.join(f'M{x},{y}h1v1h-1z' for y, r in enumerate(m) for x, v in enumerate(r) if v)
    return f'<svg class="{cls}" viewBox="0 0 {n} {n}" shape-rendering="crispEdges"><rect width="{n}" height="{n}" fill="#fff"/><path d="{p}" fill="#0b0b12"/></svg>'

QR = qr_svg('https://www.nexusos.app.br', 'qrimg')
QRS = qr_svg('NEXUS CLUB carteirinha exemplo', 'qrimg')

def speech(t):
    for a, b in SAY:
        t = t.replace(a, b)
    return t

def dur(f):
    return float(subprocess.check_output(['ffprobe', '-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).strip())

css = open('/tmp/vscripts/studio.css').read()
js = open('/tmp/vscripts/studio.js').read()

for v in VIDEOS:
    if len(sys.argv) > 1 and v['slug'] not in sys.argv[1:]:
        continue
    d = f"{OUT}/v{v['slug']}"; os.makedirs(d, exist_ok=True)
    t = 0.0; scenes = []; html = []
    for i, (cap, body) in enumerate(v['scenes']):
        mp3 = f'{d}/s{i}.mp3'
        if not os.path.exists(mp3) or os.environ.get('REFAZ'):
            subprocess.check_call(['python3', '/tmp/vscripts/tts.py', speech(cap), VOICE, mp3, '+4%'])
        ad = dur(mp3)
        words = json.load(open(mp3 + '.json'))
        sd = max(3.4, LEAD + ad + TAIL)
        if i == len(v['scenes']) - 1:
            sd += 1.6
        scenes.append(dict(s=round(t, 3), e=round(t + sd, 3), cap=cap, a0=round(t + LEAD + (words[0][0] if words else 0), 3),
                           a1=round(t + LEAD + (words[-1][1] if words else ad), 3), mp3=mp3, at=round(t + LEAD, 3)))
        body = body.replace('{{QR}}', QR).replace('{{QRS}}', QRS)
        html.append(f'<section class="scene" style="--s:{t:.3f}s;--e:{t + sd:.3f}s">{body}</section>')
        t += sd
    total = round(t, 3)
    dots = ''.join(f'<i style="--s:{s["s"]}s"></i>' for s in scenes)
    page = f'''<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>{css}</style></head><body>
<div class="frame"><div class="bg"></div>
<header><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS <span>OS</span></b><em>{v['nome']}</em></header>
<div class="dots">{dots}</div>
<main>{''.join(html)}</main>
<div class="cap" id="cap"></div>
</div>
<script>window.TL={json.dumps(dict(total=total, scenes=[dict(s=s['s'], e=s['e'], cap=s['cap'], a0=s['a0'], a1=s['a1']) for s in scenes]), ensure_ascii=False)};</script>
<script>{js}</script></body></html>'''
    open(f'{d}/studio.html', 'w').write(page)
    # trilha de áudio: cada fala no seu tempo
    inputs = []; flt = []
    for k, s in enumerate(scenes):
        inputs += ['-i', s['mp3']]
        ms = int(s['at'] * 1000)
        flt.append(f'[{k}:a]aresample=48000,adelay={ms}|{ms}[a{k}]')
    mix = ''.join(f'[a{k}]' for k in range(len(scenes)))
    flt.append(f'{mix}amix=inputs={len(scenes)}:normalize=0,apad=whole_dur={total},atrim=0:{total},loudnorm=I=-16:TP=-1.5:LRA=11[out]')
    subprocess.check_call(['ffmpeg', '-y', '-v', 'error'] + inputs + ['-filter_complex', ';'.join(flt), '-map', '[out]', '-ac', '2', '-ar', '48000', f'{d}/voz.wav'])
    json.dump(dict(total=total), open(f'{d}/tl.json', 'w'))
    print(v['slug'], 'total', total, 's', [round(s['e'] - s['s'], 1) for s in scenes])
