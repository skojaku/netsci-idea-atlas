"""Headless check of the map-wide year slider.
    python scripts/screenshot_years.py OUT_DIR [port] [year ...]"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
port = sys.argv[2] if len(sys.argv) > 2 else "8765"
years = [int(y) for y in sys.argv[3:]] or [1995, 2005, 2015]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1500, "height": 900})
    logs = []
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(f"http://localhost:{port}/")
    pg.wait_for_timeout(3000)
    for y in years:
        pg.eval_on_selector("#year-t", f"e => {{ e.value = {y}; e.dispatchEvent(new Event('input')); }}")
        pg.wait_for_timeout(1500)
        pg.screenshot(path=out / f"year_{y}.png")
    print("\n".join(logs) or "no page errors")
