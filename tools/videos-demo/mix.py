# Trilha 126 BPM + efeitos (cliques, digitação, cupom) sincronizados com a tela, e mix com a narração.
# python3 mix.py roupas → /tmp/demo/out/roupas/final.mp4
import sys, os, re, json, wave, subprocess
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'videos-site'))
_argv = sys.argv; sys.argv = sys.argv[:1]
import sons
sys.argv = _argv
import numpy as np
SR = sons.SR

def main(nome):
    d = f'/tmp/demo/out/{nome}'
    tl = json.loads(re.search(r'window\.TL=(\{.*?\});</script>', open(f'{d}/studio.html').read()).group(1))
    total = tl['total']; n = int(total * SR)
    voz = sons.ler_wav(f'{d}/voz.wav')[:n]; voz = np.pad(voz, (0, n - len(voz)))
    mus = sons.trilha(total) * sons.ducking(voz)
    fx = np.zeros(n + 3 * SR)
    def put(sig, t0, vol=1.0):
        o = int(t0 * SR)
        if o < 0 or o >= len(fx): return
        fx[o:o + len(sig)] += sig[:len(fx) - o] * vol
    for i, s in enumerate(tl['scenes']):
        if i > 0: put(sons.whoosh(), s['s'] - .25, .7)
    segs = tl['segs']; k = 0
    while k < len(segs):
        s = segs[k]
        if s.get('tipo') == 'digita':
            j = k
            while j + 1 < len(segs) and segs[j + 1].get('tipo') == 'digita': j += 1
            put(sons.digitar(max(.25, segs[j]['t1'] - s['t0'] - .1), True), s['t0'], .4); k = j + 1; continue
        if s.get('click'): put(sons.pop(), s['t0'] + .05, .45)
        if s.get('som'): put(sons.FX[s['som']](), s['t0'] + .05, .6)
        k += 1
    fim = tl['scenes'][-1]['s']
    put(sons.impacto(), fim + .05, .8); put(sons.brilho(), fim + .6, 1.0)
    fx = fx[:n]
    mix = voz * 1.0 + mus * .7 + fx * .5
    mix = mix / max(1e-9, np.abs(mix).max()) * .89
    st = np.stack([mix, mix], 1)
    with wave.open(f'{d}/mix.wav', 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((st * 32767).astype(np.int16).tobytes())
    subprocess.check_call(['ffmpeg', '-y', '-v', 'error', '-i', f'{d}/video.mp4', '-i', f'{d}/mix.wav', '-c:v', 'copy', '-af', 'loudnorm=I=-15:TP=-1.5:LRA=11',
                           '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', '-shortest', f'{d}/final.mp4'])
    print(nome, 'ok', round(total, 1))

if __name__ == '__main__':
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main(sys.argv[1])
