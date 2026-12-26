# -*- coding: utf-8 -*-
"""Render the tutorial scenes to animated GIFs.

Usage:
  python build/tutorial-gifs/make_gifs.py [scene-name ...] [--preview]

Frames are drawn on a <canvas> in headless Edge (Playwright) and encoded with
FFmpeg using a compact palette so the flat line-art style stays crisp and the
GIFs stay small enough to ship inside the app.
"""
import base64
import os
import shutil
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT_DIR = ROOT / "assets" / "tutorial"
TMP_ROOT = HERE / "frames"
FPS = 12
DURATION = 5.0
FRAMES = int(FPS * DURATION)


def render_scene(page, name, out_gif, preview=False):
    frame_dir = TMP_ROOT / name
    if frame_dir.exists():
        shutil.rmtree(frame_dir)
    frame_dir.mkdir(parents=True, exist_ok=True)

    for i in range(FRAMES):
        t = i / FPS
        data_url = page.evaluate(
            "([name, t]) => { window.renderFrame(name, t); return document.getElementById('cv').toDataURL('image/png'); }",
            [name, t],
        )
        png = base64.b64decode(data_url.split(",", 1)[1])
        (frame_dir / f"f{i:03d}.png").write_bytes(png)

    palette = frame_dir / "palette.png"
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-i", str(frame_dir / "f%03d.png"),
            "-vf", "palettegen=max_colors=64:stats_mode=diff",
            str(palette),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-framerate", str(FPS),
            "-i", str(frame_dir / "f%03d.png"),
            "-i", str(palette),
            "-lavfi", "paletteuse=dither=none:diff_mode=rectangle",
            "-loop", "0",
            str(out_gif),
        ],
        check=True,
    )
    size_kb = out_gif.stat().st_size / 1024
    print(f"[{name}] {out_gif.relative_to(ROOT)}  {size_kb:.1f} KB  ({FRAMES} frames @ {FPS} fps)")

    if preview:
        # contact sheet (6 evenly spaced frames) for quick visual review
        sheet_dir = HERE / "preview"
        sheet_dir.mkdir(exist_ok=True)
        picks = [0, 12, 24, 32, 44, 56]
        imgs = []
        from PIL import Image

        for idx in picks:
            im = Image.open(frame_dir / f"f{idx:03d}.png").convert("RGB")
            imgs.append(im)
        cols, rows = 3, 2
        cw, ch = imgs[0].size
        sheet = Image.new("RGB", (cw * cols, ch * rows), (246, 241, 233))
        for n, im in enumerate(imgs):
            sheet.paste(im, ((n % cols) * cw, (n // cols) * ch))
        sheet.save(sheet_dir / f"{name}.png")
        print(f"  preview -> build/tutorial-gifs/preview/{name}.png")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    preview = "--preview" in sys.argv[1:]
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page(viewport={"width": 600, "height": 360}, device_scale_factor=1)
        page.goto((HERE / "scene.html").as_uri())
        page.wait_for_function("() => typeof window.renderFrame === 'function'")
        names = args or page.evaluate("() => window.SCENE_NAMES")
        for name in names:
            render_scene(page, name, OUT_DIR / f"{name}.gif", preview=preview)
        browser.close()


if __name__ == "__main__":
    main()
