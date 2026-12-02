"""Headless check of the author view (scope switch, year pill with play) and title search.
    python scripts/screenshot_author.py OUT_DIR [port] [name]"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
port = sys.argv[2] if len(sys.argv) > 2 else "8765"
name = sys.argv[3] if len(sys.argv) > 3 else "masuda"
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1500, "height": 900})
    logs = []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(f"http://localhost:{port}/")
    pg.wait_for_timeout(3000)
    pg.click('#scope button[data-scope="author"]')
    pg.fill("#search", name)
    pg.press("#search", "Enter")
    pg.wait_for_timeout(1500)
    tag = name.replace(' ', '_')
    pg.screenshot(path=out / f"author_{tag}_list.png")
    if pg.is_visible("#results li"):
        pg.click("#results li >> nth=0")
    pg.wait_for_timeout(1500)
    pg.screenshot(path=out / f"author_{tag}.png")
    # year pill: play a few years from the start of the career
    pg.click("#year-play")
    pg.wait_for_timeout(3000)
    pg.click("#year-play")
    pg.screenshot(path=out / f"author_{tag}_play.png")
    lo, hi = int(pg.get_attribute("#year-t", "min")), int(pg.get_attribute("#year-t", "max"))
    pg.eval_on_selector("#year-t", f"e => {{ e.value = {(lo + hi) // 2}; e.dispatchEvent(new Event('input')); }}")
    pg.wait_for_timeout(800)
    pg.screenshot(path=out / f"author_{tag}_mid.png")
    # click one of the author's dots
    i = pg.evaluate("() => author.idx.find((i) => author.set.get(i) <= author.upto)")
    m = pg.locator("#map").bounding_box()
    qx, qy = pg.evaluate(f"() => [sx(X[{i}]), sy(Y[{i}])]")
    pg.mouse.click(m["x"] + qx, m["y"] + qy)
    pg.wait_for_timeout(4000)
    pg.screenshot(path=out / f"author_{tag}_paper.png")
    pg.click("#author-x")
    pg.keyboard.press("Escape")
    pg.click('#scope button[data-scope="title"]')
    pg.fill("#search", "emergence scaling")
    pg.press("#search", "Enter")
    pg.wait_for_timeout(2000)
    pg.screenshot(path=out / "title_search.png")
    pg.click("#results li >> nth=0")
    pg.wait_for_timeout(4000)
    pg.screenshot(path=out / "title_search_paper.png")
    pg.keyboard.press("Escape")
    pg.click('#scope button[data-scope="text"]')
    pg.fill("#search", "Cascading failures in interdependent power grids and communication networks")
    pg.press("#search", "Enter")
    pg.wait_for_timeout(8000)
    pg.screenshot(path=out / "text_search.png")
    # map year pill: play
    pg.keyboard.press("Escape"); pg.keyboard.press("Escape")
    pg.eval_on_selector("#year-t", "e => { e.value = 1995; e.dispatchEvent(new Event('input')); }")
    pg.click("#year-play")
    pg.wait_for_timeout(2000)
    pg.click("#year-play")
    pg.screenshot(path=out / "year_play.png")
    print("year label:", pg.inner_text("#year-l"))
    print("\n".join(logs) or "no console messages")
