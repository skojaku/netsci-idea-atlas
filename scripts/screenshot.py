"""Headless check of the UI: load, zoom in, click a blank spot (decode with progress),
switch preset chip, ask a question, Esc, click a paper, shift-drag a box, open How it works.
    python scripts/screenshot.py OUT_DIR [port]"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
port = sys.argv[2] if len(sys.argv) > 2 else "8765"


def wait_text(pg, sel, timeout=30000):
    """Wait until the element has streamed text (not just the stage line) and the stream ended."""
    pg.wait_for_function(f"""() => {{ const e = document.querySelector('{sel}');
        return e && e.textContent.trim() && !e.querySelector('.stage-t') && !document.querySelector('{sel}.busy-cursor, {sel} .busy-cursor'); }}""",
                         timeout=timeout)


with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1500, "height": 900})
    logs, stages = [], []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    pg.goto(f"http://localhost:{port}/")
    pg.wait_for_timeout(3000)
    pg.screenshot(path=out / "1_overview.png")
    box = pg.locator("#map").bounding_box()
    # zoom towards the paper at the median position, so the clicks land among papers
    px, py = pg.evaluate("""() => { const o = Array.from(X.keys()).sort((a, b) => X[a] - X[b]);
        const i = o[(o.length / 2) | 0]; return [sx(X[i]), sy(Y[i])]; }""")
    cx, cy = box["x"] + px, box["y"] + py
    pg.mouse.move(cx, cy)
    for _ in range(4):
        pg.mouse.wheel(0, -300); pg.wait_for_timeout(150)
    pg.wait_for_timeout(1500)
    pg.screenshot(path=out / "2_zoomed.png")
    # blank point: find an empty spot near the centre (no drawn paper within 12 px)
    bx, by = pg.evaluate("""([cx, cy]) => { for (let r = 30; r < 300; r += 7) for (let a = 0; a < 6.28; a += 0.4) {
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a); if (pickIn(x, y, 144, () => true) < 0) return [x, y]; } return [cx + 37, cy - 23]; }""",
                         [px, py])
    pg.mouse.click(box["x"] + bx, box["y"] + by)
    pg.wait_for_timeout(250)
    stages.append(pg.inner_text("#out"))
    pg.screenshot(path=out / "3a_point_progress.png")
    wait_text(pg, "#out")
    pg.screenshot(path=out / "3b_point_topic.png")
    pg.click('#chips button[data-p="abstract"]')
    pg.wait_for_timeout(300)
    stages.append(pg.inner_text("#out"))
    wait_text(pg, "#out")
    pg.click("#mix summary")
    pg.screenshot(path=out / "3c_point_abstract.png")
    pg.click('#chips button[data-p="topic"]')      # cached: no new request
    pg.wait_for_timeout(200)
    pg.fill("#chat-in", "What would a follow-up study on this topic look at? Two sentences.")
    pg.press("#chat-in", "Enter")
    pg.wait_for_timeout(400)
    pg.screenshot(path=out / "3d_chat_progress.png")
    wait_text(pg, "#chat-log .msg.assistant:last-child .txt", 60000)
    pg.screenshot(path=out / "3e_chat.png")
    pg.keyboard.press("Escape")      # first Esc leaves the chat input, second closes
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(300)
    assert pg.is_hidden("#insp"), "Esc should close the window"
    # click a paper
    i = pg.evaluate("() => { for (const v of drawn.values()) if (v.length) return v[0]; return -1; }")
    qx, qy = pg.evaluate(f"() => [sx(X[{i}]), sy(Y[{i}])]")
    pg.mouse.click(box["x"] + qx, box["y"] + qy)
    wait_text(pg, "#out")
    pg.wait_for_timeout(500)
    pg.screenshot(path=out / "4_paper.png")
    # shift-drag a box
    pg.keyboard.down("Shift")
    pg.mouse.move(cx - 150, cy - 100); pg.mouse.down(); pg.mouse.move(cx + 50, cy + 60, steps=8)
    pg.screenshot(path=out / "5a_box_drag.png")
    pg.mouse.up(); pg.keyboard.up("Shift")
    pg.wait_for_timeout(300)
    stages.append(pg.inner_text("#out"))
    pg.screenshot(path=out / "5b_box_progress.png")
    wait_text(pg, "#out", 60000)
    pg.screenshot(path=out / "5c_box.png")
    pg.click("#gear")
    pg.wait_for_timeout(200)
    pg.screenshot(path=out / "6_gear.png")
    pg.keyboard.press("Escape")
    pg.click('.tabs a[data-tab="how"]')
    pg.wait_for_timeout(500)
    pg.set_viewport_size({"width": 1500, "height": 4200})
    pg.wait_for_timeout(300)
    pg.screenshot(path=out / "7_how.png")
    pg.set_viewport_size({"width": 1500, "height": 900})
    pg.click('.tabs a[data-tab="map"]')
    pg.wait_for_timeout(800)
    pg.screenshot(path=out / "8_back_to_map.png")
    print("stage texts seen:", stages)
    print("\n".join(logs) or "no console messages")
    b.close()
