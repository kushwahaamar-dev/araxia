"""Screenshots of the static pages: python3 pages.py <shots-dir> <browser> <path>... 

Each path is taken at the five widths in light and dark. Checks that nothing scrolls sideways.
"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "http://localhost:42030"
shots = Path(sys.argv[1])
shots.mkdir(parents=True, exist_ok=True)
engine = sys.argv[2]
paths = sys.argv[3:]
SIZES = [(360, 640), (390, 844), (768, 1024), (1440, 900), (2560, 1440)]
bad = 0
with sync_playwright() as p:
    browser = getattr(p, engine).launch()
    for scheme in ("light", "dark"):
        for w, h in SIZES:
            ctx = browser.new_context(viewport={"width": w, "height": h}, color_scheme=scheme)
            page = ctx.new_page()
            for path in paths:
                page.goto(BASE + path)
                page.wait_for_timeout(700)
                over = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                name = (path.strip("/") or "home").replace("/", "-")
                page.screenshot(path=str(shots / f"{name}-{engine}-{w}x{h}-{scheme}.png"), full_page=path != "/")
                if over > 0:
                    bad += 1
                    print(f"SIDEWAYS SCROLL {over}px: {path} {w}x{h} {scheme}")
            ctx.close()
    browser.close()
print("done", "with sideways scroll" if bad else "no sideways scroll")
