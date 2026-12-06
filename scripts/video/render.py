"""Renderiza video.html fotograma a fotograma y lo mezcla con music.wav.

    python render.py                 -> caulky-lanzamiento.mp4 + .srt
    python render.py --stills 5 13   -> JPG de esos segundos en stills/

Antes: serve_demo.py + capture.py (capturas reales en data/shots), narration.py
(timeline.json), music.py y narration.py --mix (mezcla.wav, voz + música).
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
FPS = 30


def build_page():
    html = (HERE / "video.html").read_text(encoding="utf-8")
    boxes = (HERE / "data" / "boxes.json").read_text(encoding="utf-8")
    # capturas que nombra el vídeo (cualquier 'nombre' entre comillas con su PNG en data/shots)
    names = sorted(n for n in set(re.findall(r"'([a-z][a-z-]*)'", html))
                   if (HERE / "data" / "shots" / f"{n}.png").exists())
    timeline = (HERE / "timeline.json").read_text(encoding="utf-8")
    html = (html.replace("__BOXES__", boxes).replace("__IMGS__", json.dumps(names))
            .replace("__TIMELINE__", timeline))
    out = HERE / "_build.html"
    out.write_text(html, encoding="utf-8")
    return out


def srt_time(s):
    ms = int(round(s * 1000))
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stills", nargs="*", type=float)
    ap.add_argument("--out", default="caulky-lanzamiento.mp4")
    args = ap.parse_args()

    page_file = build_page()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1920, "height": 1080})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("window.__RENDERING__ = true")
        page.goto(page_file.as_uri())
        page.evaluate("document.fonts.ready")
        page.evaluate("READY")
        root = page.locator("#root")

        def frame(t):
            page.evaluate(f"render({t})")
            return root.screenshot(type="jpeg", quality=93, animations="disabled", caret="initial")

        if args.stills is not None:
            (HERE / "stills").mkdir(exist_ok=True)
            for t in args.stills:
                (HERE / "stills" / f"t{t:05.2f}.jpg").write_bytes(frame(t))
            print("stills ok", errors or "")
            return

        subs = page.evaluate("SUBS")
        with open(HERE / Path(args.out).with_suffix(".srt"), "w", encoding="utf-8") as f:
            for i, (a, b, s) in enumerate(subs, 1):
                f.write(f"{i}\n{srt_time(a)} --> {srt_time(b)}\n{s}\n\n")

        duration = page.evaluate("DURATION")
        proc = subprocess.Popen(
            [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
             "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "mjpeg", "-i", "-",
             "-i", str(HERE / ("mezcla.wav" if (HERE / "mezcla.wav").exists() else "music.wav")),
             "-vf", "scale=in_range=full:out_range=tv,format=yuv420p", "-color_range", "tv",
             "-c:v", "libx264", "-preset", "slow", "-crf", "17",
             "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart",
             str(HERE / args.out)],
            stdin=subprocess.PIPE,
        )
        total = int(duration * FPS)
        for i in range(total):
            proc.stdin.write(frame(i / FPS))
            if i % 150 == 0:
                print(f"{i}/{total}", flush=True)
        proc.stdin.close()
        proc.wait()
        browser.close()
        print("hecho", HERE / args.out, errors or "")
        sys.exit(proc.returncode)


if __name__ == "__main__":
    main()
