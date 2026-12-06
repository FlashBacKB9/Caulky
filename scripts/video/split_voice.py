"""Trocea una locución grabada de una sola toma (ElevenLabs, o tu voz) en las frases del guion.

    python split_voice.py data/eleven/bosco.wav data/eleven/words.json
        -> data/eleven/lineas/NN.wav + data/eleven/lineas.json ({frase: archivo})

words.json son las palabras con tiempos que saca Whisper (data/asr_words.py). Se alinea el
texto del guion con lo transcrito y cada corte cae en el punto más silencioso entre frases.
"""
import difflib
import json
import re
import sys
import unicodedata
from pathlib import Path

import numpy as np
from scipy.io import wavfile

import narration

HERE = Path(__file__).parent


def norm(w):
    w = unicodedata.normalize("NFD", w.lower())
    w = "".join(c for c in w if unicodedata.category(c) != "Mn")
    w = re.sub(r"[^a-z0-9]", "", w)
    return {"caulky": "kaulki", "cualki": "kaulki", "kalki": "kaulki", "uchas": "huchas", "macos": "macos"}.get(w, w)


def main(wav_path, words_path):
    lines = [t for _, t in narration.INTRO] + [t for _, ts in narration.SCENES for t in ts] \
        + narration.OUTRO + [narration.END_LINE]
    words = json.loads(Path(words_path).read_text(encoding="utf-8"))
    sr, x = wavfile.read(wav_path)
    x = x.astype(np.float64) / 32768
    if x.ndim > 1:
        x = x.mean(1)

    script = [(i, norm(w)) for i, line in enumerate(lines) for w in line.split() if norm(w)]
    heard = [norm(w[2]) for w in words]
    sm = difflib.SequenceMatcher(a=[w for _, w in script], b=heard, autojunk=False)
    first, last = {}, {}
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            li = script[a + k][0]
            first.setdefault(li, b + k)
            last[li] = b + k
    missing = [lines[i] for i in range(len(lines)) if i not in first]
    if missing:
        raise SystemExit(f"no encuentro en la grabación: {missing}")

    # energía en ventanas de 10 ms para cortar en el silencio entre frases
    hop = sr // 100
    env = np.sqrt(np.convolve(x ** 2, np.ones(hop) / hop, mode="same"))[::hop]
    cuts = [0.0]
    for i in range(len(lines) - 1):
        a = words[last[i]][1]
        b = words[first[i + 1]][0]
        ia, ib = int(a * 100), max(int(a * 100) + 1, int(b * 100))
        cuts.append((ia + int(np.argmin(env[ia:ib]))) / 100 if ib > ia else (a + b) / 2)
    cuts.append(len(x) / sr)

    out = HERE / "data" / "eleven" / "lineas"
    out.mkdir(parents=True, exist_ok=True)
    mapping = {}
    for i, line in enumerate(lines):
        seg = x[int(cuts[i] * sr): int(cuts[i + 1] * sr)]
        on = np.nonzero(np.abs(seg) > 0.012)[0]          # fuera el silencio de los bordes
        seg = seg[max(0, on[0] - int(0.03 * sr)): on[-1] + int(0.12 * sr)]
        fade = int(0.01 * sr)
        seg[:fade] *= np.linspace(0, 1, fade)
        seg[-fade:] *= np.linspace(1, 0, fade)
        name = f"{i:02}.wav"
        wavfile.write(out / name, sr, (seg * 32767).astype(np.int16))
        mapping[line] = str(out / name)
        print(f"{i:02} {len(seg) / sr:5.2f}s  {line}")
    (HERE / "data" / "eleven" / "lineas.json").write_text(json.dumps(mapping, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
