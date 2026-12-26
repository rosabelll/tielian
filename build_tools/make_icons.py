"""Render build_tools/icon.svg into the app/tray icon set.

Usage (needs Playwright + Pillow, e.g. WorkBuddy's venv python):
    python build_tools/make_icons.py

Outputs:
    assets/icon.png   256x256 app icon (used in the UI header / notifications)
    assets/icon.ico   multi-size Windows exe icon (taskbar, shortcut, installer)
    assets/tray.ico   multi-size tray icon (crisp at 16/20/24/32px and high DPI)
    assets/tray.png   32x32 PNG fallback for tray
"""

from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)
SVG_PATH = Path(__file__).resolve().parent / "icon.svg"
MASTER = 1024
APP_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
TRAY_SIZES = [(16, 16), (20, 20), (24, 24), (28, 28), (32, 32), (40, 40), (48, 48), (64, 64)]


def render_master() -> Image.Image:
    svg = SVG_PATH.read_text(encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page(viewport={"width": MASTER, "height": MASTER}, device_scale_factor=1)
        page.set_content(
            '<html><body style="margin:0;background:transparent">' + svg + "</body></html>"
        )
        png = page.screenshot(
            omit_background=True, clip={"x": 0, "y": 0, "width": MASTER, "height": MASTER}
        )
        browser.close()
    from io import BytesIO

    return Image.open(BytesIO(png)).convert("RGBA")


def main() -> None:
    master = render_master()

    app_icon = master.resize((256, 256), Image.Resampling.LANCZOS)
    app_icon.save(ASSETS / "icon.png")
    app_icon.save(ASSETS / "icon.ico", format="ICO", sizes=APP_SIZES)

    tray_icon = master.resize((32, 32), Image.Resampling.LANCZOS)
    tray_icon.save(ASSETS / "tray.png")
    # ICO keeps every DPI variant; Windows picks the closest one for the tray.
    master.save(ASSETS / "tray.ico", format="ICO", sizes=TRAY_SIZES)

    print("icons written", sorted(p.name for p in ASSETS.iterdir()))


if __name__ == "__main__":
    main()
