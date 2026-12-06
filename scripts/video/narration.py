"""Guion, voz del narrador y línea de tiempo del vídeo.

    python narration.py          -> data/voz/*.mp3 + timeline.json (escenas, frases y subtítulos)
    python narration.py --mix    -> voz.wav y mezcla.wav (voz + music.wav con la música agachada)

El guion manda: cada escena dura lo que tarda el narrador en decir sus frases,
redondeado a medio compás (96 BPM) para que los cortes caigan a tiempo.
video.html y music.py leen timeline.json. La voz sale de una locución grabada troceada con split_voice.py (ElevenLabs, voz
«Bosco»); sin ella, de es-ES-AlvaroNeural (edge-tts).
"""
import argparse
import asyncio
import hashlib
import json
import math
import subprocess
from pathlib import Path

import edge_tts
import imageio_ffmpeg
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

HERE = Path(__file__).parent
OUT = HERE / "data" / "voz"
VOICE = "es-ES-AlvaroNeural"
RATE = "+6%"
SR = 44100
BEAT = 60 / 96
BAR = BEAT * 4

# Intro: el ticket se imprime con las dos primeras frases, las líneas se reparten en
# columnas con la tercera y el logo entra (en compás) justo antes de la cuarta.
INTRO = [
    "Mercadona, la luz, la nómina, Netflix, el alquiler…",
    "Cada mes pasan decenas de movimientos por tu cuenta.",
    "¿Y si cada euro supiera a dónde va?",
    "Esto es Caulky. Tus finanzas personales, en tu propio servidor.",
]
# Locución grabada (ElevenLabs o tu voz) troceada por split_voice.py; si no existe, edge-tts.
RECORDED = HERE / "data" / "eleven" / "lineas.json"
SCENES = [
    ("inicio", ["Al entrar, lo que importa: lo que tienes, lo que entra y lo que sale.",
                "Con tus presupuestos y tus gráficos, colocados a tu gusto."]),
    ("movimientos", ["Tus movimientos, en calendario, en tabla o en kanban.",
                     "Y apuntar uno nuevo es cuestión de segundos."]),
    ("cuentas", ["Todas tus cuentas, tu patrimonio, y lo que vale hoy el coche."]),
    ("annual", ["El año entero, mes a mes y categoría a categoría."]),
    ("charts", ["Gráficos a tu medida…", "…y comparaciones entre un año y otro."]),
    ("gastos", ["Cómo evoluciona cada gasto, mes a mes.",
                "Y todas tus suscripciones: lo que pagas al mes, al año, y cuándo llega el próximo cobro."]),
    ("budgets", ["Presupuestos con su barra de progreso, y aviso si te pasas."]),
    ("huchas", ["Huchas con objetivo: cuánto apartar cada mes, y cuándo llegarás."]),
    ("deudas", ["Préstamos con su amortización: lo pagado, lo que queda y los intereses."]),
    ("inversiones", ["Tus fondos de inversión: lo aportado, lo que valen hoy y lo que ganas."]),
    ("analisis", ["Un análisis de tu salud financiera: tasa de ahorro, fondo de emergencia…",
                  "…y en qué se te va el dinero."]),
    ("proyeccion", ["Y hacia dónde vas: tu dinero a diez años, calculado con tus propios datos."]),
    ("tickets", ["Sube la foto del ticket de la compra, y Caulky lo desglosa por categorías."]),
    ("import", ["¿Vienes de otra app? Importa el Excel de tu banco y revísalo antes de guardar."]),
    ("menu", ["Y además: documentación, un consultor con IA y una calculadora siempre a mano."]),
    ("apariencia", ["Modo oscuro o claro, con un clic.", "En cinco idiomas, y con la moneda que uses."]),
    ("api", ["Y claves API, para conectarlo con tus propios scripts."]),
]
OUTRO = ["Con Docker, o con un ejecutable para Windows, Linux y macOS.", "Tus datos se quedan contigo."]
END_LINE = "Caulky. Cada euro, en su sitio."

LEAD = 0.45      # desde el corte hasta que empieza a hablar (el clic va antes)
GAP = 0.35       # entre frases de la misma escena
TAIL = 0.45      # desde que acaba de hablar hasta el siguiente corte
MIN_SCENE = 2.5


def decode(path):
    raw = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", str(path),
                          "-f", "s16le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.int16).astype(np.float64) / 32768
    idx = np.nonzero(np.abs(x) > 0.01)[0]   # sin el silencio del principio y del final
    return x[max(0, idx[0] - 200): idx[-1] + 2500] if len(idx) else x


async def synth(text):
    key = hashlib.sha1(f"{VOICE}|{RATE}|{text}".encode()).hexdigest()[:12]
    path = OUT / f"{key}.mp3"
    if not path.exists():
        await edge_tts.Communicate(text, VOICE, rate=RATE, pitch="-2Hz").save(str(path))
    return path


def snap(x, step=BAR / 2):
    return math.ceil(x / step - 1e-6) * step


async def build():
    OUT.mkdir(parents=True, exist_ok=True)
    lines = []          # [t, dur, texto, archivo]

    recorded = json.loads(RECORDED.read_text(encoding="utf-8")) if RECORDED.exists() else None

    async def say(t, text):
        p = Path(recorded[text]) if recorded else await synth(text)
        d = len(decode(p)) / SR
        lines.append([round(t, 3), round(d, 3), text, str(p)])
        return d

    t = 0.5
    t += await say(t, INTRO[0]) + 0.25
    t += await say(t, INTRO[1])
    sort_at = max(7.5, t + 0.2)
    t = sort_at + 0.15 + await say(sort_at + 0.15, INTRO[2])
    logo_at = snap(max(10.0, t + 0.35), BAR)
    t = logo_at + 0.4 + await say(logo_at + 0.4, INTRO[3])
    APP_AT = snap(t + 0.45)
    print(f"intro: columnas {sort_at:.2f}  logo {logo_at:.2f}  app {APP_AT:.2f}")
    scenes = []
    t = APP_AT
    for sid, texts in SCENES:
        start = t
        cur = start + LEAD
        marks = []
        for i, text in enumerate(texts):
            if i:
                cur += GAP
            marks.append(round(cur - start, 3))
            cur += await say(cur, text)
        end = start + max(MIN_SCENE, snap(cur + TAIL - start))
        if sid == "api":            # el final entra en compás (tras el breakdown)
            end = APP_AT + snap(end - APP_AT, BAR)
        scenes.append({"id": sid, "start": round(start, 3), "end": round(end, 3), "lines": marks})
        print(f"{start:6.2f}-{end:6.2f}  {sid:12} {' | '.join(texts)}")
        t = end
    outro = t
    cur = outro + 0.5
    for i, text in enumerate(OUTRO):
        cur += (1.0 if i else 0) + await say(cur, text)
    end_at = outro + snap(max(5.0, cur + 0.3 - outro), BAR)
    await say(end_at + 0.25, END_LINE)
    total = round(end_at + 3.0, 3)

    lines.sort()
    subs = []
    for i, (lt, d, text, _) in enumerate(lines):
        nxt = lines[i + 1][0] if i + 1 < len(lines) else total
        subs.append([round(lt - 0.05, 3), round(min(lt + d + 0.35, nxt - 0.12), 3), text])
    timeline = {"total": total, "sort": round(sort_at, 3), "logo": logo_at,
                "print_step": round(min(0.62, (sort_at - 1.6) / 12), 3),
                "app": APP_AT, "outro": round(outro, 3), "end": round(end_at, 3),
                "scenes": scenes, "subs": subs, "voice": [[l[0], l[3]] for l in lines]}
    (HERE / "timeline.json").write_text(json.dumps(timeline, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"total {total:.2f} s  ·  timeline.json")


def mix():
    tl = json.loads((HERE / "timeline.json").read_text(encoding="utf-8"))
    sr, music = wavfile.read(HERE / "music.wav")
    music = music.astype(np.float64) / 32768
    n = len(music)
    voice = np.zeros(n)
    for t, name in tl["voice"]:
        x = decode(OUT / name)   # OUT / ruta absoluta = la ruta absoluta
        i = int(t * SR)
        j = min(n, i + len(x))
        voice[i:j] += x[: j - i]
    # voz: fuera graves de sobra, un poco de presencia y algo de compresión
    voice = sosfilt(butter(2, 90, "high", fs=SR, output="sos"), voice)
    voice += 0.22 * sosfilt(butter(2, [2500, 5000], "band", fs=SR, output="sos"), voice)
    voice = np.tanh(voice * 2.0) / np.tanh(2.0)
    voice /= np.max(np.abs(voice)) / 0.82
    # la música baja ~10 dB mientras habla, con entrada y salida suaves
    env = (np.abs(voice) > 0.02).astype(float)
    k = int(0.3 * SR)
    env = np.clip(np.convolve(env, np.ones(k) / k, mode="same") * 3, 0, 1)
    k2 = int(0.12 * SR)
    env = np.convolve(env, np.ones(k2) / k2, mode="same")
    duck = 1 - 0.7 * env
    out = music * duck[:, None] + voice[:, None]
    out /= max(1.0, np.max(np.abs(out)) / 0.95)
    wavfile.write(HERE / "voz.wav", SR, (voice * 32767).astype(np.int16))
    wavfile.write(HERE / "mezcla.wav", SR, (out * 32767).astype(np.int16))
    print("voz.wav y mezcla.wav")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mix", action="store_true")
    if ap.parse_args().mix:
        mix()
    else:
        asyncio.run(build())
