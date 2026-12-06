"""Banda sonora del vídeo de lanzamiento de Caulky, sintetizada con numpy.

    python music.py  -> music.wav

No es la de Hermes/Paddock (120 BPM, Am-F-C-G, sintes oscuros): aquí va un
groove cálido a 96 BPM con swing, piano eléctrico FM, bajo redondo y sonido de
cosas de dinero (impresora de tickets, papel rasgado, caja registradora).

96 BPM -> 1 tiempo = 0,625 s, 1 compás = 2,5 s. Los tiempos salen de timeline.json:
  0-7,5 s    ticket imprimiéndose: impresora + acordes filtrados, sin batería
  7,5-10 s   las líneas se ordenan: riser y redoble suave
  10 s       caja registradora, logo, entra el groove
  ...        groove bajo las pantallas de la app, con un barrido en cada corte
  menú       repaso del menú: marimba en semicorcheas
  API        breakdown sin bombo + riser
  final      golpe, ticket final con impresora; acorde final y cola de 3 s
"""
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

import json
from pathlib import Path

SR = 44100
BPM = 96
BEAT = 60 / BPM
BAR = BEAT * 4
rng = np.random.default_rng(11)

# momentos de la imagen: los fijos de la intro y el resto de timeline.json (narration.py)
TL = json.loads((Path(__file__).parent / "timeline.json").read_text(encoding="utf-8"))
SC = {s["id"]: s for s in TL["scenes"]}
TOTAL = TL["total"]
N = int(SR * TOTAL)
PRINT_LINES = [0.55 + i * TL["print_step"] for i in range(13)]   # líneas del ticket inicial
SORT_AT = TL["sort"]
LOGO_AT = TL["logo"]
OUT_AT = TL["outro"]
OUTRO_LINES = [OUT_AT + 0.4 + i * 0.42 for i in range(7)]  # ticket final
MENU_AT, MENU_END = SC["menu"]["start"], SC["menu"]["end"]
BREAK_AT, DROP_AT = SC["api"]["start"], OUT_AT            # breakdown bajo la escena de la API
END_AT = TL["end"]
WHOOSHES = [TL["app"]] + [s["start"] for s in TL["scenes"][1:]] + [OUT_AT]


def midi(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def tt(dur):
    return np.arange(int(SR * dur)) / SR


def lp(x, fc, order=2):
    return sosfilt(butter(order, min(fc, SR * 0.45), btype="low", fs=SR, output="sos"), x)


def hp(x, fc, order=2):
    return sosfilt(butter(order, fc, btype="high", fs=SR, output="sos"), x)


def bp(x, lo, hi, order=2):
    return sosfilt(butter(order, [lo, hi], btype="band", fs=SR, output="sos"), x)


def add(buf, sig, start, gain=1.0):
    i = int(start * SR)
    if i >= len(buf) or i + len(sig) <= 0:
        return
    if i < 0:
        sig, i = sig[-i:], 0
    j = min(len(buf), i + len(sig))
    buf[i:j] += gain * sig[: j - i]


def swing(beat_pos):
    """Posición en tiempos -> segundos, con swing en las semicorcheas pares."""
    whole = np.floor(beat_pos * 2) / 2
    frac = beat_pos - whole
    return (whole + (frac * 1.16 if frac > 0 else 0)) * BEAT


# ------------------------------------------------------------- progresión
# Fmaj9 | Em7 | Dm9 | G13sus  (IV iii ii V en Do), un acorde por compás
CHORDS = [
    (41, [57, 60, 64, 67]),   # Fmaj9: A C E G sobre F
    (40, [55, 59, 62, 67]),   # Em7:   G B D G
    (38, [57, 60, 64, 65]),   # Dm9:   A C E F
    (43, [57, 60, 65, 64]),   # G13sus: A C F E sobre G
]


def chord_at(t):
    return CHORDS[int(t // BAR) % 4]


# ------------------------------------------------------------- instrumentos
def epiano(f, dur, vel=1.0):
    """Piano eléctrico FM (tipo Rhodes): portadora + moduladora 1:1 que se apaga."""
    t = tt(dur + 0.8)
    idx = 1.6 * np.exp(-t / 0.35) + 0.25
    mod = np.sin(2 * np.pi * f * t)
    car = np.sin(2 * np.pi * f * t + idx * mod)
    tine = np.sin(2 * np.pi * f * 7.0 * t) * np.exp(-t / 0.04) * 0.25
    env = np.exp(-t / 1.6) * np.minimum(1, t / 0.004)
    rel = np.clip((dur + 0.8 - t) / 0.8, 0, 1)
    trem = 1 + 0.12 * np.sin(2 * np.pi * 4.6 * t)
    return (car + tine) * env * rel * trem * vel


def bass(f, dur, vel=1.0):
    t = tt(dur + 0.05)
    s = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) + 0.12 * np.sin(2 * np.pi * 3 * f * t)
    env = np.minimum(1, t / 0.006) * np.exp(-t / 0.9) * np.clip((dur + 0.05 - t) / 0.05, 0, 1)
    return np.tanh(1.4 * s * env) * vel


def kick(vel=1.0):
    t = tt(0.45)
    f = 48 + 95 * np.exp(-t / 0.035)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return (np.sin(ph) * np.exp(-t / 0.18) + 0.25 * np.exp(-t / 0.004) * rng.standard_normal(len(t))) * vel


def rim(vel=1.0):
    t = tt(0.12)
    s = np.sin(2 * np.pi * 1650 * t) * np.exp(-t / 0.012) + bp(rng.standard_normal(len(t)), 1800, 6000) * np.exp(-t / 0.02) * 0.6
    return s * vel


def clap(vel=1.0):
    t = tt(0.35)
    n = bp(rng.standard_normal(len(t)), 900, 5200)
    e = np.zeros(len(t))
    for d in (0, 0.009, 0.019, 0.03):
        e += np.where(t >= d, np.exp(-(t - d) / 0.012), 0)
    e += np.where(t >= 0.03, np.exp(-(t - 0.03) / 0.14), 0) * 0.6
    return n * e * vel


def hat(vel=1.0, open_=False):
    t = tt(0.3 if open_ else 0.07)
    n = hp(rng.standard_normal(len(t)), 7000, 4)
    return n * np.exp(-t / (0.09 if open_ else 0.018)) * vel


def shaker(vel=1.0):
    t = tt(0.09)
    n = bp(rng.standard_normal(len(t)), 4500, 11000)
    return n * np.sin(np.pi * np.clip(t / 0.09, 0, 1)) ** 2 * vel


def marimba(f, vel=1.0):
    t = tt(0.6)
    s = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 4 * f * t) * np.exp(-t / 0.03)
    return s * np.exp(-t / 0.22) * np.minimum(1, t / 0.002) * vel


def printer_line(dur=0.36):
    """Impresora térmica: zumbido de motor a pasos + rasgueo del papel."""
    t = tt(dur)
    steps = (np.sin(2 * np.pi * 410 * t) > 0.6).astype(float)
    motor = bp(steps + 0.2 * rng.standard_normal(len(t)), 300, 3000)
    paper = bp(rng.standard_normal(len(t)), 2500, 8000) * 0.35
    env = np.minimum(1, t / 0.01) * np.clip((dur - t) / 0.03, 0, 1)
    return (motor * 0.7 + paper) * env


def paper_tear():
    t = tt(0.55)
    n = rng.standard_normal(len(t))
    grains = (rng.random(len(t)) < 0.02).astype(float) * rng.standard_normal(len(t)) * 6
    s = bp(n * 0.5 + grains, 1200, 9000)
    return s * np.exp(-t / 0.22) * np.minimum(1, t / 0.01)


def register():
    """Caja registradora: chasquido del cajón + campanilla."""
    t = tt(2.2)
    out = np.zeros(len(t))
    clunk = lp(rng.standard_normal(len(t)), 900) * np.exp(-t / 0.03) * 2.2
    out += clunk
    for f, a, d in ((2093, 0.55, 0.9), (2637, 0.35, 0.7), (4186, 0.18, 0.4), (3136, 0.22, 0.6)):
        tb = np.clip(t - 0.06, 0, None)
        out += np.sin(2 * np.pi * f * tb) * np.exp(-tb / d) * a * (t >= 0.06)
    return out


def whoosh(dur=0.7, up=True):
    t = tt(dur)
    n = rng.standard_normal(len(t))
    out = np.zeros(len(t))
    seg = 512
    for i in range(0, len(t), seg):
        p = i / len(t)
        fc = 400 + (p if up else 1 - p) ** 2 * 7000
        out[i:i + seg] = bp(n[i:i + seg], fc * 0.7, min(fc * 1.4, 20000))
    env = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 2
    return out * env


def riser(dur):
    t = tt(dur)
    n = rng.standard_normal(len(t))
    out = np.zeros(len(t))
    seg = 1024
    for i in range(0, len(t), seg):
        fc = 300 + (i / len(t)) ** 2 * 9000
        out[i:i + seg] = bp(n[i:i + seg], fc * 0.8, min(fc * 1.25, 20000))
    tone = np.sin(2 * np.pi * np.cumsum(220 + 660 * (t / dur) ** 2) / SR) * 0.15
    return (out + tone) * (t / dur) ** 1.6


# ------------------------------------------------------------- pistas
keys = np.zeros(N)
bassb = np.zeros(N)
drums = np.zeros(N)
fx = np.zeros(N)
arp = np.zeros(N)


def groove_on(t):
    return LOGO_AT <= t < END_AT and not (BREAK_AT <= t < DROP_AT)


# piano eléctrico: en la intro acordes largos, luego ritmo sincopado
bar = 0
while bar * BAR < END_AT:
    t0 = bar * BAR
    root, notes = chord_at(t0 + 0.01)
    if t0 < LOGO_AT or BREAK_AT <= t0 < DROP_AT:
        for k, m in enumerate(notes):
            add(keys, epiano(midi(m), BAR * 0.95, 0.32), t0 + k * 0.025)
    else:
        # golpes: 1, "y" del 2, 4  (sincopado, con swing)
        for pos, dur, v in ((0, 0.9, 0.42), (1.5, 0.5, 0.3), (3.0, 0.7, 0.34), (3.5, 0.35, 0.2)):
            for k, m in enumerate(notes):
                add(keys, epiano(midi(m), dur, v), t0 + swing(pos) + k * 0.012)
    bar += 1
# acorde final
for k, m in enumerate([41, 53, 57, 60, 64, 67, 72]):
    add(keys, epiano(midi(m), 2.6, 0.38), END_AT + k * 0.03)

# filtro de la intro: los acordes suben de brillo hacia el logo
ti = np.arange(N) / SR
w = np.clip(ti / LOGO_AT, 0, 1) ** 2
keys = lp(keys, 600) * (1 - w) + lp(keys, 9000) * w

# bajo: raíz y quinta con notas de paso
BASS_PAT = [(0, 0, 0.55), (1.5, 0, 0.3), (2.0, 7, 0.4), (3.0, 12, 0.25), (3.5, 10, 0.3)]
bar = int(LOGO_AT // BAR)
while bar * BAR < END_AT:
    t0 = bar * BAR
    if not (BREAK_AT <= t0 < DROP_AT):
        root, _ = chord_at(t0 + 0.01)
        for pos, iv, dur in BASS_PAT:
            add(bassb, bass(midi(root + iv), dur, 0.8), t0 + swing(pos))
    bar += 1
add(bassb, bass(midi(29), 2.5, 0.9), END_AT)
# en la subida, un pulso de bajo en negras
for k in range(4):
    add(bassb, bass(midi(41 if k < 2 else 43), 0.3, 0.45 + k * 0.08), SORT_AT + k * BEAT)

# batería
beat = 0
while beat * BEAT < END_AT:
    t0 = beat * BEAT
    b4 = beat % 4
    if groove_on(t0):
        if b4 == 0 or (b4 == 2 and (beat // 4) % 2 == 1):
            add(drums, kick(0.95), t0)
        if b4 == 2 and (beat // 4) % 2 == 0:
            add(drums, kick(0.7), t0 + swing(0.5) - 0)
        if b4 in (1, 3):
            add(drums, clap(0.55), t0)
            add(drums, rim(0.25), t0 + 0.004)
        for s in (0, 0.5):
            add(drums, hat(0.22 if s == 0 else 0.32), t0 + swing(s))
        if b4 == 3:
            add(drums, hat(0.18, open_=True), t0 + swing(0.5))
        for s in (0.25, 0.75):
            add(drums, shaker(0.12), t0 + swing(s))
    beat += 1
# redoble suave en la subida (7,5-10)
for k in range(16):
    p = k / 16
    add(drums, rim(0.12 + 0.35 * p), SORT_AT + 1.25 + k * BEAT / 4 * 0.6 + p * 0.3)
add(drums, kick(1.0), LOGO_AT)
add(drums, kick(1.0), DROP_AT)
add(drums, clap(0.6), DROP_AT)
add(drums, kick(0.8), END_AT)

# marimba en el repaso del menú: arpegio del acorde en semicorcheas
k = 0
while MENU_AT + k * BEAT / 4 < MENU_END:
    t0 = MENU_AT + k * BEAT / 4
    _, notes = chord_at(t0 + 0.01)
    seq = notes + [notes[2] + 12, notes[1] + 12, notes[3]]
    add(arp, marimba(midi(seq[k % len(seq)] + 12), 0.3 if k % 2 else 0.42), t0 + (0.03 if k % 2 else 0))
    k += 1
# un eco de marimba en el ticket final
for i, tl in enumerate(OUTRO_LINES):
    add(arp, marimba(midi([72, 76, 79, 84, 79, 76, 81][i]), 0.22), tl + 0.05)

# efectos
for tl in PRINT_LINES:
    add(fx, printer_line(0.34), tl, 0.32)
for tl in OUTRO_LINES:
    add(fx, printer_line(0.3), tl, 0.26)
add(fx, paper_tear(), SORT_AT - 0.05, 0.55)
add(fx, riser(2.4), SORT_AT + 0.1, 0.35)
add(fx, register(), LOGO_AT - 0.04, 0.75)
for w in WHOOSHES:
    add(fx, whoosh(0.6, up=True), w - 0.45, 0.12)
add(fx, riser(DROP_AT - BREAK_AT - 0.1), BREAK_AT + 0.1, 0.32)
add(fx, register(), END_AT - 0.02, 0.45)


# ------------------------------------------------------------- mezcla
def reverb(x, secs=1.8, mix=0.18):
    t = tt(secs)
    ir = rng.standard_normal(len(t)) * np.exp(-t / (secs / 5))
    ir = lp(ir, 6000)
    ir /= np.sqrt(np.sum(ir ** 2))
    wet = fftconvolve(x, ir)[: len(x)]
    return x + mix * wet


# sidechain suave: el bombo empuja piano y bajo
duck = np.ones(N)
beat = 0
while beat * BEAT < END_AT:
    t0 = beat * BEAT
    if groove_on(t0):
        i = int(t0 * SR)
        n = int(0.25 * SR)
        j = min(N, i + n)
        duck[i:j] = np.minimum(duck[i:j], 1 - 0.35 * np.exp(-np.arange(j - i) / SR / 0.08))
    beat += 1

keys = reverb(keys, 2.2, 0.32) * duck
bassb = lp(bassb, 900) * duck
arp = reverb(arp, 1.6, 0.35)
drums = reverb(drums, 0.9, 0.08)
fx = reverb(fx, 1.4, 0.15)

mix = keys * 0.55 + bassb * 0.62 + drums * 0.62 + arp * 0.3 + fx * 0.75
# respiración lenta en el breakdown
mix = np.where((ti >= BREAK_AT) & (ti < DROP_AT), mix * (0.85 + 0.15 * (ti - BREAK_AT) / (DROP_AT - BREAK_AT)), mix)
# fundido final
mix *= np.clip((TOTAL - ti) / 2.2, 0, 1)
mix *= np.minimum(1, ti / 0.05)

mix = np.tanh(mix * 1.15) / np.tanh(1.15)
mix /= np.max(np.abs(mix)) / 0.89
stereo = np.stack([mix, np.roll(mix, int(0.0004 * SR)) * 0.98], axis=1)
wavfile.write(Path(__file__).parent / "music.wav", SR, (stereo * 32767).astype(np.int16))
print("music.wav", TOTAL, "s")
