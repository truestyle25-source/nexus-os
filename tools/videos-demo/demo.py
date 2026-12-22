# Monta um vídeo de demonstração (Reels 1080×1920) com telas reais do app gravadas pelo capture.
# Uso: python3 demo.py roupas   → /tmp/demo/out/roupas/{studio.html, voz.wav, tl.json}
import sys, os, json, subprocess, importlib, shutil

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
VOZES = os.path.join(AQUI, '..', 'videos-site')
VOICE = os.environ.get('VOZ', 'pt-BR-ThalitaMultilingualNeural')
LEAD, TAIL = 0.35, 0.55
CAP = '/tmp/demo/cap'
W, H = 1280, 880           # tamanho da tela gravada (px CSS)
JW, JH = 512, 548          # janela da tela no vídeo (px CSS do quadro 540×960)

SAY = [("www.nexusos.app.br", "nexus ó ésse ponto app ponto bê érre"), ("NEXUS OS", "Nexus ó ésse"), ("NEXUS", "Nexus")]


def falar(t):
    for a, b in SAY:
        t = t.replace(a, b)
    return t


def dur(f):
    return float(subprocess.check_output(['ffprobe', '-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).strip())


def centro(b):
    return (b['x'] + b['w'] / 2, b['y'] + b['h'] / 2) if b else None


def peso(lbl):
    if lbl.endswith(':antes'): return .55
    if lbl.endswith(':fim'): return .45
    if any(lbl.startswith(p) for p in ('busca', 'bip', 'cor', 'valor', 'meta')) and ':' not in lbl: return .11
    return 1.0


def segmentos(sc, t0, t1):
    """Distribui os quadros gravados no tempo da cena, com câmera e cursor."""
    shots = json.load(open(f"{CAP}/{sc['cap']}/shots.json"))
    q = sc.get('quadros') or list(range(len(shots)))
    idx = [e[0] if isinstance(e, tuple) else e for e in q]
    ext = [e[1] if isinstance(e, tuple) else {} for e in q]
    ws = [ext[k].get('peso', sc.get('pesos', {}).get(i, .4 if k == 0 else peso(shots[i]['label']))) for k, i in enumerate(idx)]
    fixo = sum(w for w in ws if w < .2)
    livre = (t1 - t0) - fixo - .2
    escala = livre / max(.01, sum(w for w in ws if w >= .2))
    segs = []; t = t0 + .1; cam = sc.get('inicio', (W / 2, H / 2, .45)); cur = None
    for k, i in enumerate(idx):
        s = shots[i]; d = ws[k] if ws[k] < .2 else ws[k] * escala
        at = s['at']
        lbl = s['label']
        if not lbl.endswith(':antes') and k > 0 and idx[k - 1] != i and shots[idx[k - 1]]['label'] == lbl + ':antes':
            at = shots[idx[k - 1]]['at']  # depois do clique a tela pode ter rolado: o cursor fica onde clicou
        c = centro(at)
        if c: cur = c
        if 'cam' in ext[k]:
            cam = ext[k]['cam']
        elif i in sc.get('cam', {}):
            cam = sc['cam'][i]
        elif c:
            cam = (c[0], c[1], sc.get('zoom', 1.0))
        hl = ext[k].get('hl') or sc.get('hl', {}).get(i) or s.get('hl')
        segs.append(dict(t0=round(t, 3), t1=round(t + d, 3), img=os.path.basename(s['f']), dir=sc['cap'],
                         cam=[round(v, 3) for v in cam], cur=[round(v, 1) for v in cur] if cur and not sc.get('semcursor') else None,
                         click=bool(s.get('click')), hl=hl, som=sc.get('sons', {}).get(i), tipo='digita' if (any(lbl.startswith(p) for p in ('busca', 'bip', 'cor', 'valor', 'meta')) and ':' not in lbl) else ''))
        t += d
    if k == 0 or segs: segs[-1]['t1'] = round(t1 + .05, 3)
    return segs


def main(nome):
    cfg = importlib.import_module(nome)
    out = f'/tmp/demo/out/{nome}'; os.makedirs(out, exist_ok=True)
    imgs = f'{out}/img'; os.makedirs(imgs, exist_ok=True)
    t = 0.0; cenas = []; html = []; segs = []
    for i, sc in enumerate(cfg.CENAS):
        mp3 = f'{out}/s{i}.mp3'
        if not os.path.exists(mp3) or os.environ.get('REFAZ'):
            subprocess.check_call(['python3', os.path.join(VOZES, 'tts.py'), falar(sc['fala']), VOICE, mp3, '+6%'])
        ad = dur(mp3); words = json.load(open(mp3 + '.json'))
        sd = max(3.0, LEAD + ad + TAIL) + sc.get('extra', 0)
        cenas.append(dict(s=round(t, 3), e=round(t + sd, 3), cap=sc['fala'], a0=round(t + LEAD + (words[0][0] if words else 0), 3),
                          a1=round(t + LEAD + (words[-1][1] if words else ad), 3), at=round(t + LEAD, 3), mp3=mp3,
                          tela=bool(sc.get('cap')), titulo=sc.get('titulo', '')))
        if sc.get('cap'):
            for sg in segmentos(sc, t, t + sd):
                src = f"{CAP}/{sg['dir']}/{sg['img']}"; dst = f"{imgs}/{sg['dir']}-{sg['img']}"
                if not os.path.exists(dst): shutil.copy(src, dst)
                sg['src'] = f"img/{sg['dir']}-{sg['img']}"; segs.append(sg)
            html.append(f'<section class="scene tela" style="--s:{t:.3f}s;--e:{t + sd:.3f}s"><div class="kick in">{sc.get("tag", "")}</div><div class="tt in" style="--d:.1s">{sc["titulo"]}</div></section>')
        else:
            html.append(f'<section class="scene" style="--s:{t:.3f}s;--e:{t + sd:.3f}s">{sc["html"]}</section>')
        t += sd
    total = round(t, 3)
    css = open(os.path.join(AQUI, 'demo.css')).read(); js = open(os.path.join(AQUI, 'demo.js')).read()
    qr = cfg.qr() if hasattr(cfg, 'qr') else ''
    page = f'''<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>{css}</style></head><body>
<div class="frame"><div class="bg"></div>
<header><span class="lg"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><b>NEXUS <span>OS</span></b><em>{cfg.RAMO}</em></header>
<main>{''.join(html).replace('{{QR}}', qr)}</main>
<div class="janela" id="jan"><div class="cam" id="cam"><img id="a"><img id="b"></div><div class="hl" id="hl"></div>
<svg class="cursor" id="cur" viewBox="0 0 24 24"><path d="M4 2l15 9.5-6.6 1.2 3.9 7.4-2.9 1.5-3.9-7.4L4 18.5z"/></svg><i class="rip" id="rip"></i>
<div class="ficticio">Loja fictícia · dados de exemplo</div></div>
<div class="cap" id="capt"></div>
</div>
<script>window.TL={json.dumps(dict(total=total, W=W, H=H, JW=JW, JH=JH, scenes=[{k: c[k] for k in ('s', 'e', 'cap', 'a0', 'a1', 'tela')} for c in cenas], segs=segs), ensure_ascii=False)};</script>
<script>{js}</script></body></html>'''
    open(f'{out}/studio.html', 'w').write(page)
    inputs = []; flt = []
    for k, c in enumerate(cenas):
        inputs += ['-i', c['mp3']]; ms = int(c['at'] * 1000)
        flt.append(f'[{k}:a]aresample=48000,adelay={ms}|{ms}[a{k}]')
    flt.append(f"{''.join(f'[a{k}]' for k in range(len(cenas)))}amix=inputs={len(cenas)}:normalize=0,apad=whole_dur={total},atrim=0:{total},loudnorm=I=-16:TP=-1.5:LRA=11[out]")
    subprocess.check_call(['ffmpeg', '-y', '-v', 'error'] + inputs + ['-filter_complex', ';'.join(flt), '-map', '[out]', '-ac', '2', '-ar', '48000', f'{out}/voz.wav'])
    json.dump(dict(total=total, scenes=[dict(s=c['s'], e=c['e']) for c in cenas]), open(f'{out}/tl.json', 'w'))
    print(nome, 'total', total, [round(c['e'] - c['s'], 1) for c in cenas])


if __name__ == '__main__':
    main(sys.argv[1])
