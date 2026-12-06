"""Voz del narrador con Chatterbox multilingüe en la GPU (se ejecuta con data/ttsenv).

    data/ttsenv/Scripts/python tts_local.py muestras        -> data/voz_local/muestras/*.wav
    data/ttsenv/Scripts/python tts_local.py frases a.json   -> un wav por frase (lo llama narration.py)

«Caulky» se escribe «Cáulki» para que el modelo lo lea como se pronuncia.
"""
import json
import sys
from pathlib import Path

import torch
import torchaudio

HERE = Path(__file__).parent
OUT = HERE / "data" / "voz_local"


def say(text):
    return text.replace("Caulky", "Cáulki")


def load():
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    return ChatterboxMultilingualTTS.from_pretrained(device="cuda" if torch.cuda.is_available() else "cpu")


def gen(model, text, path, ref=None, exaggeration=0.5, cfg=0.5, seed=1):
    torch.manual_seed(seed)
    wav = model.generate(say(text), language_id="es", audio_prompt_path=ref,
                         exaggeration=exaggeration, cfg_weight=cfg)
    torchaudio.save(str(path), wav.cpu(), model.sr)


if __name__ == "__main__":
    mode = sys.argv[1]
    model = load()
    if mode == "muestras":
        d = OUT / "muestras"
        d.mkdir(parents=True, exist_ok=True)
        refs = sorted((HERE / "data" / "refs").glob("*.wav")) if (HERE / "data" / "refs").exists() else []
        texts = ["Esto es Caulky. Tus finanzas personales, en tu propio servidor.",
                 "Y todas tus suscripciones: lo que pagas al mes, al año, y cuándo llega el próximo cobro."]
        for ref in [None, *refs]:
            name = ref.stem if ref else "defecto"
            for ex in (0.4, 0.6):
                for i, t in enumerate(texts):
                    gen(model, t, d / f"{name}_ex{ex}_{i}.wav", ref=str(ref) if ref else None, exaggeration=ex)
                print(name, ex, flush=True)
    else:
        jobs = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
        for j in jobs:
            gen(model, j["text"], j["path"], ref=j.get("ref"), exaggeration=j.get("ex", 0.5),
                cfg=j.get("cfg", 0.5), seed=j.get("seed", 1))
            print(Path(j["path"]).name, flush=True)
