"""Trilha e efeitos sintetizados por código (numpy/scipy), sem nenhum arquivo de biblioteca.
Uso: python3 sons.py 1 2 3  -> /tmp/vid2/vN/mix.wav (voz + música com ducking + efeitos)."""
import sys, json, re, wave
import numpy as np
from scipy.signal import butter, sosfilt

SR = 48000
rng = np.random.default_rng(7)

def t_(d): return np.arange(int(d * SR)) / SR
def env(n, a=.005, d=.2):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-t / d)
def bp(x, lo, hi, o=2): return sosfilt(butter(o, [lo, hi], 'band', fs=SR, output='sos'), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, 'high', fs=SR, output='sos'), x)
def lp(x, f, o=2): return sosfilt(butter(o, f, 'low', fs=SR, output='sos'), x)
def noise(d): return rng.standard_normal(int(d * SR))
def hz(m): return 440 * 2 ** ((m - 69) / 12)

# ---------- efeitos ----------
def beep():  # código de barras
    t = t_(.09); return .5 * np.sign(np.sin(2 * np.pi * 2900 * t)) * env(len(t), .002, .03) * .5
def caixa():  # sino metálico + gaveta
    t = t_(1.2)
    sino = sum(a * np.sin(2 * np.pi * f * t) for f, a in [(1568, .5), (2350, .3), (3920, .15), (4700, .08)]) * env(len(t), .002, .35)
    g = np.zeros(len(t)); gn = bp(noise(.25), 200, 1500) * env(int(.25 * SR), .01, .08)
    o = int(.18 * SR); g[o:o + len(gn)] += gn * .8
    return (sino * .5 + g * .5)
def glitch():  # wi-fi caindo
    d = .7; t = t_(d); f = 1800 * np.exp(-t * 4) + 80
    ph = np.cumsum(2 * np.pi * f / SR)
    s = np.sign(np.sin(ph)) * .3 + bp(noise(d), 300, 4000) * .5
    gate = (np.sin(2 * np.pi * 22 * t) > -.2).astype(float)
    return s * gate * env(len(t), .005, .35) * .6
def ding():  # sucesso, dois tons subindo
    out = np.zeros(int(.7 * SR))
    for i, f in enumerate([1318.5, 1975.5]):
        t = t_(.5); n = sum(a * np.sin(2 * np.pi * f * k * t) for k, a in [(1, 1), (2, .25), (3, .08)]) * env(len(t), .003, .18)
        o = int(i * .11 * SR); out[o:o + len(n)] += n * .45
    return out
def tique():
    t = t_(.03); return bp(noise(.03), 2000, 6000) * env(len(t), .001, .006) * .7
def carimbo():
    t = t_(.25); s = np.sin(2 * np.pi * (90 * np.exp(-t * 18) + 50) * t) * env(len(t), .001, .06)
    return (s + lp(noise(.25), 1200) * env(len(t), .001, .03) * .6) * .9
def tecla(suave=False):
    t = t_(.04); s = bp(noise(.04), 1500 if suave else 2500, 5000 if suave else 8000) * env(len(t), .001, .008 if suave else .012)
    return s * (.35 if suave else .55)
def digitar(d, suave=False, passo=.065):
    out = np.zeros(int((d + .1) * SR)); k = 0.0
    while k < d:
        c = tecla(suave) * rng.uniform(.6, 1.1); o = int(k * SR); out[o:o + len(c)] += c[:len(out) - o]
        k += passo * rng.uniform(.6, 1.4)
    return out
def tom(m, d=.45, v=.4):
    t = t_(d); return (np.sin(2 * np.pi * hz(m) * t) + .2 * np.sin(4 * np.pi * hz(m) * t)) * env(len(t), .005, .16) * v
def sino_balcao():
    t = t_(1.6); return sum(a * np.sin(2 * np.pi * f * t) for f, a in [(2093, .5), (2793, .25), (5600, .12), (7040, .06)]) * env(len(t), .001, .5) * .55
def moedas(n=7):
    out = np.zeros(int((n * .07 + .6) * SR))
    for i in range(n):
        t = t_(.35); f = rng.uniform(3800, 5200)
        c = (np.sin(2 * np.pi * f * t) + .5 * np.sin(2 * np.pi * f * 1.48 * t)) * env(len(t), .001, .07) * .25
        o = int((i * .07 + rng.uniform(0, .02)) * SR); out[o:o + len(c)] += c
    return out
def pop():
    t = t_(.12); f = 600 + 900 * (1 - np.exp(-t * 40)); return np.sin(2 * np.pi * np.cumsum(f) / SR) * env(len(t), .002, .04) * .35
def whoosh():
    d = .55; t = t_(d); n = noise(d)
    lo = bp(n, 400, 1200); hi = bp(n, 1500, 5000); mixf = np.sin(np.pi * t / d)
    return (lo * (1 - t / d) + hi * (t / d)) * mixf ** 2 * .45
def impacto():
    t = t_(1.8); s = np.sin(2 * np.pi * (55 * np.exp(-t * 3) + 32) * t) * env(len(t), .002, .5) * 1.1
    s += lp(noise(1.8), 300) * env(len(t), .001, .12) * .5
    return s
def brilho():
    t = t_(1.4); return sum(np.sin(2 * np.pi * f * t + i) for i, f in enumerate([2637, 3136, 3951, 5274])) * env(len(t), .03, .45) * .09

FX = dict(beep=beep, caixa=caixa, glitch=glitch, ding=ding, tique=tique, carimbo=carimbo, pop=pop, whoosh=whoosh,
          impacto=impacto, brilho=brilho, sino=sino_balcao, moedas=moedas)

def ev_digitar(d, suave=False): return lambda: digitar(d, suave)
def ev_tom(m): return lambda: tom(m)
def relogio(n): return lambda: np.concatenate([np.pad(tique(), (0, int(.25 * SR) - len(tique()))) for _ in range(n)])

# eventos por vídeo: {cena: [(tempo local, efeito)]}
EV = {
 '1': {0: [(.9, 'glitch')],
       1: [(.95, 'beep'), (1.55, 'beep'), (2.15, 'beep'), (2.75, 'beep'), (3.2, 'caixa'), (4.4, 'ding')],
       2: [(.1, 'ding'), (1.25, 'pop'), (1.95, 'pop'), (2.65, 'pop'), (3.35, 'ding')],
       3: [(.65, 'pop'), (1.25, 'pop'), (1.85, 'pop'), (3.55, 'caixa')],
       4: [(1.05, 'pop'), (1.25, 'beep'), (1.75, 'beep'), (2.25, 'beep'), (2.95, 'ding'), (4.65, 'beep')],
       5: [(.6, ev_digitar(1.4)), (1.95, ev_tom(69)), (2.15, ev_tom(72)), (2.35, ev_tom(76)), (2.55, ev_tom(79))]},
 '2': {0: [(.65, 'pop'), (.8, 'pop'), (.95, 'pop'), (1.1, 'pop'), (1.25, 'pop')],
       1: [(.4, relogio(2)), (.95, 'carimbo'), (1.45, 'carimbo'), (1.95, 'carimbo'), (2.45, 'carimbo'), (3.0, ev_digitar(1.2))],
       2: [(.8, ev_digitar(1.2, True)), (2.45, 'pop'), (2.85, 'pop'), (3.25, 'pop')],
       3: [(.9, ev_digitar(.5)), (1.6, ev_digitar(.5)), (2.3, ev_digitar(.5)), (3.0, ev_digitar(.5)), (3.8, ev_digitar(1.1)), (5.0, 'ding')],
       4: [(.95, ev_tom(69)), (1.25, ev_tom(72)), (1.55, ev_tom(76)), (1.85, ev_tom(79)), (2.4, 'ding')],
       5: [(.5, ev_digitar(1.2, True)), (1.55, ev_tom(72)), (1.75, ev_tom(76)), (1.95, ev_tom(79)), (2.15, ev_tom(84))]},
 '3': {0: [(.95, 'pop'), (1.45, 'pop'), (1.95, 'pop')],
       1: [(.45, 'beep'), (1.25, 'pop'), (1.55, 'pop'), (2.65, 'pop'), (3.45, 'ding')],
       2: [(.75, ev_digitar(.8, True)), (2.05, 'pop'), (2.55, 'pop'), (3.05, 'pop')],
       3: [(.55, 'pop'), (.85, 'pop'), (1.15, 'pop'), (1.85, 'sino'), (2.85, 'pop'), (3.35, 'pop')],
       4: [(.45, 'brilho'), (1.65, 'moedas'), (2.55, 'pop'), (3.45, 'pop')],
       5: [(.1, 'brilho'), (1.45, 'pop'), (3.25, ev_digitar(1.5, True))]},
}

# ---------- trilha 126 BPM, Am–F–C–G ----------
def trilha(total):
    bpm = 126; beat = 60 / bpm; bar = 4 * beat
    n = int(total * SR) + SR; out = np.zeros(n)
    acordes = [(57, [57, 60, 64]), (53, [53, 57, 60]), (48, [48, 52, 55]), (55, [55, 59, 62])]  # Am F C G
    def add(sig, t0, v=1.0):
        o = int(t0 * SR)
        if o >= n: return
        e = min(n, o + len(sig)); out[o:e] += sig[:e - o] * v
    kick = np.sin(2 * np.pi * np.cumsum(45 + 95 * np.exp(-t_(.35) * 30)) / SR) * env(int(.35 * SR), .001, .12)
    snare = (bp(noise(.2), 1000, 6000) * .6 + np.sin(2 * np.pi * 185 * t_(.2)) * .4) * env(int(.2 * SR), .001, .06)
    hat = hp(noise(.05), 7000) * env(int(.05 * SR), .001, .012)
    nb = int(total / bar) + 2
    for b in range(nb):
        root, ch = acordes[b % 4]; t0 = b * bar
        # pad suave
        pt = t_(bar + .3)
        pad = sum(np.sin(2 * np.pi * hz(m) * pt) + .3 * np.sin(2 * np.pi * hz(m) * 2.003 * pt) for m in ch)
        pad *= np.minimum(1, pt / .25) * np.minimum(1, (bar + .3 - pt) / .3)
        add(lp(pad, 1800), t0, .035)
        for k in range(4):
            tb = t0 + k * beat
            add(kick, tb, .55 if k in (0, 2) else (.35 if k == 3 and b % 2 else 0))
            if k in (1, 3): add(snare, tb, .22)
            add(hat, tb + beat / 2, .12); add(hat, tb, .06)
        for e8 in range(8):  # baixo em colcheias
            bt = t_(beat / 2 * .9); f = hz(root - 12 + (12 if e8 in (3, 7) else 0))
            s = sum(np.sin(2 * np.pi * f * h * bt) / h for h in range(1, 6))
            add(lp(s * env(len(bt), .004, .18), 900), t0 + e8 * beat / 2, .16)
        seq = [ch[0] + 12, ch[1] + 12, ch[2] + 12, ch[1] + 12]
        for s16 in range(16):  # arpejo em semicolcheias
            m = seq[s16 % 4] + (12 if s16 >= 8 and s16 % 4 == 2 else 0)
            at = t_(beat / 4 * 1.6)
            tri = 2 / np.pi * np.arcsin(np.sin(2 * np.pi * hz(m) * at))
            add(tri * env(len(at), .004, .09), t0 + s16 * beat / 4, .05)
            add(tri * env(len(at), .004, .09), t0 + s16 * beat / 4 + beat * .75, .018)  # eco
    out = out[:int(total * SR)]
    t = np.arange(len(out)) / SR
    out *= np.minimum(1, t / 1.5) * np.minimum(1, (total - t) / 2.0)  # fade de entrada e saída
    return out

def ler_wav(p):
    with wave.open(p) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, w.getnchannels()).astype(float) / 32768
    return x.mean(axis=1)

def ducking(voz):
    a = np.abs(voz); a = lp(a, 8, 1)
    falando = (a > .01).astype(float)
    g = np.zeros_like(falando); atk, rel = 1 - np.exp(-1 / (.06 * SR)), 1 - np.exp(-1 / (.45 * SR)); y = 0.0
    # envelope com ataque rápido e retorno lento (passo a passo em blocos para ser rápido)
    blk = 240; fb = falando[::blk]; gb = np.zeros(len(fb))
    for i, v in enumerate(fb):
        c = 1 - np.exp(-blk / ((.06 if v > y else .45) * SR)); y += (v - y) * c; gb[i] = y
    g = np.interp(np.arange(len(falando)), np.arange(len(gb)) * blk, gb)
    return 1 - .72 * g  # música cai ~11 dB sob a narração

def main(v):
    d = f'/tmp/vid2/v{v}'
    html = open(f'{d}/studio.html').read()
    tl = json.loads(re.search(r'window\.TL=(\{.*?\});</script>', html).group(1))
    total = tl['total']; n = int(total * SR)
    voz = ler_wav(f'{d}/voz.wav')[:n]; voz = np.pad(voz, (0, n - len(voz)))
    mus = trilha(total) * ducking(voz)
    fx = np.zeros(n + 3 * SR)
    def put(sig, t0, vol=1.0):
        o = int(t0 * SR); fx[o:o + len(sig)] += sig[:len(fx) - o] * vol
    for i, s in enumerate(tl['scenes']):
        if i > 0: put(whoosh(), s['s'] - .25, .8)
        for tt, f in EV[v].get(i, []):
            sig = FX[f]() if isinstance(f, str) else f()
            put(sig, s['s'] + tt, .55)
    fim = tl['scenes'][-1]['s']
    put(impacto(), fim + .05, .8); put(brilho(), fim + .6, 1.0)
    fx = fx[:n]
    mix = voz * 1.0 + mus * .7 + fx * .5
    mix = mix / max(1e-9, np.abs(mix).max()) * .89
    st = np.stack([mix, mix], 1)
    with wave.open(f'{d}/mix.wav', 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((st * 32767).astype(np.int16).tobytes())
    print(v, 'ok', round(total, 1))

for v in sys.argv[1:]:
    main(v)
