"""Record the how-to-use clips (web/img/guide/*.webp) from the real app: CDP screencast frames ->
animated WebP. The mouse is drawn by a cursor added to the page (a screencast has none).

    python scripts/record_guide.py PKG_URL web/img/guide [explore chat point loop conditions years compare]
PKG_URL: an atlas package (the clips were made on the SSIE atlas). Needs the app served on :8791 with the
hosted config.js (model files), e.g. scripts/serve_static.py plus that config; the model must load
(headless Chrome with WebGPU). The mouse positions fit a 1200x720 window on the SSIE map.
"""
import sys, io, base64, time, urllib.parse
from PIL import Image
from playwright.sync_api import sync_playwright

PKG = sys.argv[1]
OUT = sys.argv[2]
ONLY = sys.argv[3:]  # clip names
URL = "http://localhost:8791/helios.html?pkg=" + urllib.parse.quote(PKG, safe="")
W, H = 1200, 720

CURSOR = r"""
addEventListener('DOMContentLoaded', () => {
  const c = document.createElement('div');
  c.id = 'fake-cursor';
  c.innerHTML = '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 20 L7 15.5 L10.5 23 L13.5 21.6 L10 14.3 L16.5 14 Z" fill="#fff" stroke="#3a3128" stroke-width="1.6" stroke-linejoin="round"/></svg><span id="fc-k"></span>';
  c.style.cssText = 'position:fixed;left:-50px;top:-50px;z-index:99999;pointer-events:none;transition:none;';
  const k = c.querySelector('#fc-k');
  k.style.cssText = 'position:absolute;left:20px;top:18px;font:600 12px sans-serif;background:#3a3128;color:#fff;border-radius:4px;padding:1px 5px;display:none';
  document.body.appendChild(c);
  addEventListener('pointermove', (e) => { c.style.left = e.clientX - 2 + 'px'; c.style.top = e.clientY - 2 + 'px'; }, true);
  addEventListener('pointerdown', (e) => {
    const r = document.createElement('div');
    r.style.cssText = `position:fixed;left:${e.clientX - 14}px;top:${e.clientY - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #b5462f;z-index:99998;pointer-events:none;transition:transform .5s,opacity .5s;`;
    document.body.appendChild(r); requestAnimationFrame(() => { r.style.transform = 'scale(1.8)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 600);
  }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Shift') { k.textContent = 'Shift'; k.style.display = 'block'; } }, true);
  addEventListener('keyup', (e) => { if (e.key === 'Shift') k.style.display = 'none'; }, true);
});
"""


class Rec:
    def __init__(self, pg):
        self.cdp = pg.context.new_cdp_session(pg)
        self.frames = []
        self.on = False
        self.cdp.on("Page.screencastFrame", self._frame)

    def _frame(self, ev):
        if self.on:
            self.frames.append((ev["metadata"]["timestamp"], ev["data"]))
        try:
            self.cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})
        except Exception:
            pass

    def start(self):
        self.frames = []
        self.on = True
        self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 85, "maxWidth": W, "maxHeight": H, "everyNthFrame": 1})

    def stop(self, name, crop=None, width=760, fps=10, hold=1.5):
        self.on = False
        self.cdp.send("Page.stopScreencast")
        fr = self.frames
        t0, t1 = fr[0][0], fr[-1][0]
        # resample at fixed fps (the screencast only sends frames when something changes)
        out, durs, j = [], [], 0
        n = int((t1 - t0) * fps) + 1
        for i in range(n):
            t = t0 + i / fps
            while j + 1 < len(fr) and fr[j + 1][0] <= t:
                j += 1
            out.append(j)
        imgs, last = [], None
        for j in out:
            if j == last:
                durs[-1] += 1000 // fps
                continue
            im = Image.open(io.BytesIO(base64.b64decode(fr[j][1]))).convert("RGB")
            if crop:
                im = im.crop(crop)
            im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
            imgs.append(im); durs.append(1000 // fps); last = j
        durs[-1] += int(hold * 1000)
        imgs[0].save(f"{OUT}/{name}.webp", save_all=True, append_images=imgs[1:], duration=durs, loop=0, quality=72, method=5)
        print(name, len(imgs), "frames", round(sum(durs) / 1000, 1), "s")


def glide(pg, pts, steps=12, pause=0):
    for x, y in pts:
        pg.mouse.move(x, y, steps=steps)
        if pause:
            pg.wait_for_timeout(pause)


def want(n):
    return not ONLY or n in ONLY


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=gl-egl", "--enable-unsafe-webgpu"])
    ctx = b.new_context(viewport={"width": W, "height": H})
    ctx.add_init_script(CURSOR)
    pg = ctx.new_page()
    pg.goto(URL)
    pg.wait_for_function("+document.getElementById('year-t').max>0", timeout=180000)
    pg.wait_for_function("document.body.innerText.includes('model ready')", timeout=600000)
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(1500)
    R = Rec(pg)

    def reset():
        pg.keyboard.press("Escape"); pg.keyboard.press("Escape")
        pg.evaluate("window.atlas && window.atlas.tools && 0")
        pg.goto(URL); pg.wait_for_function("+document.getElementById('year-t').max>0", timeout=180000)
        pg.wait_for_function("document.body.innerText.includes('model ready')", timeout=600000)
        pg.keyboard.press("Escape"); pg.wait_for_timeout(1500)
        pg.mouse.move(700, 650)

    MAP = (330, 0, 1200, 720)

    if want("explore"):
        reset(); R.start(); pg.wait_for_timeout(600)
        glide(pg, [(760, 330)], steps=15)
        for _ in range(4):
            pg.mouse.wheel(0, -260); pg.wait_for_timeout(180)
        pg.wait_for_timeout(500)
        pg.mouse.down(); glide(pg, [(660, 400)], steps=20); pg.mouse.up(); pg.wait_for_timeout(500)
        # hover and click a paper: the dot nearest the screen centre
        pg.mouse.move(700, 380, steps=10); pg.wait_for_timeout(700)
        pg.mouse.click(700, 380); pg.wait_for_timeout(2500)
        R.stop("guide-explore", crop=MAP)

    if want("chat"):
        reset(); R.start(); pg.wait_for_timeout(500)
        glide(pg, [(160, 316)], steps=15); pg.mouse.click(160, 316)
        pg.keyboard.type("papers by Mark Poliks", delay=55); pg.wait_for_timeout(300); pg.keyboard.press("Enter")
        pg.wait_for_function("document.getElementById('talk-log').innerText.includes('highlighted')", timeout=60000)
        pg.wait_for_timeout(2500)
        R.stop("guide-chat", crop=(0, 0, 1200, 720))

    if want("point"):
        # fewer dots first (the dots slider), so the place clicked is plainly empty; (564, 230) is the
        # largest gap there after two zoom steps (found by a distance transform of a screenshot)
        reset(); R.start(); pg.wait_for_timeout(500)
        sl = pg.locator("#pts-t").bounding_box(); y = sl["y"] + sl["height"] / 2
        glide(pg, [(sl["x"] + sl["width"] - 6, y)], steps=15); pg.mouse.down()
        glide(pg, [(sl["x"] + 6 + (sl["width"] - 12) * 0.15, y)], steps=20); pg.mouse.up()
        pg.evaluate("const t=document.getElementById('pts-t'); t.value=150; t.dispatchEvent(new Event('input')); t.dispatchEvent(new Event('change'))")
        pg.wait_for_timeout(900)
        glide(pg, [(564, 229)], steps=15)
        for _ in range(2):
            pg.mouse.wheel(0, -260); pg.wait_for_timeout(250)
        pg.wait_for_timeout(900)
        glide(pg, [(564, 230)], steps=4); pg.wait_for_timeout(300); pg.mouse.click(564, 230)
        pg.wait_for_timeout(2000)
        pg.wait_for_function("!document.querySelector('.busy-cursor') && !document.body.innerText.includes('Mixing')", timeout=60000)
        pg.wait_for_timeout(2500)
        R.stop("guide-point", fps=8)

    if want("loop"):
        reset(); R.start(); pg.wait_for_timeout(500)
        glide(pg, [(600, 260)], steps=15); pg.keyboard.down("Shift"); pg.wait_for_timeout(300); pg.mouse.down()
        glide(pg, [(700, 230), (760, 290), (740, 360), (650, 380), (590, 330), (600, 270)], steps=8)
        pg.mouse.up(); pg.keyboard.up("Shift")
        pg.wait_for_timeout(2000)
        pg.wait_for_function("!document.querySelector('.busy-cursor') && !document.body.innerText.includes('Mixing')", timeout=60000)
        pg.wait_for_timeout(2500)
        R.stop("guide-loop", crop=MAP, fps=6)

    if want("conditions"):
        reset(); R.start(); pg.wait_for_timeout(500)
        glide(pg, [(845, 95)], steps=15); pg.mouse.click(845, 95); pg.wait_for_timeout(500)
        pg.select_option("#scope", "years"); pg.wait_for_timeout(400)
        box = pg.locator("#search").bounding_box(); pg.mouse.click(box["x"] + 40, box["y"] + box["height"] / 2)
        pg.keyboard.type("2010-2020", delay=80); pg.keyboard.press("Enter"); pg.wait_for_timeout(1500)
        glide(pg, [(845, 140)], steps=10)
        a = pg.locator("#add-cond").bounding_box(); pg.mouse.move(a["x"] + 60, a["y"] + 12, steps=10); pg.mouse.click(a["x"] + 60, a["y"] + 12); pg.wait_for_timeout(400)
        pg.select_option("#scope", "words"); box = pg.locator("#search").bounding_box(); pg.mouse.click(box["x"] + 40, box["y"] + box["height"] / 2)
        pg.keyboard.type("energy", delay=80); pg.keyboard.press("Enter"); pg.wait_for_timeout(2500)
        R.stop("guide-conditions", crop=MAP)

    if want("years"):
        reset(); R.start(); pg.wait_for_timeout(500)
        glide(pg, [(195, 610)], steps=15); pg.mouse.click(195, 610); pg.wait_for_timeout(1200)
        glide(pg, [(40, 515)], steps=12); pg.mouse.click(40, 515)   # play
        pg.wait_for_timeout(9000)
        R.stop("guide-years", crop=(0, 0, 1200, 720), fps=8)

    if want("compare"):
        reset(); R.start(); pg.wait_for_timeout(500)
        glide(pg, [(100, 656)], steps=15); pg.mouse.click(100, 656); pg.wait_for_timeout(700)
        q = pg.locator("#cmp .set[data-s=A] .q").bounding_box(); pg.mouse.move(q["x"] + 30, q["y"] + 15, steps=10); pg.mouse.click(q["x"] + 30, q["y"] + 15)
        pg.keyboard.type("health", delay=70); pg.wait_for_timeout(300)
        q = pg.locator("#cmp .set[data-s=B] .q").bounding_box(); pg.mouse.move(q["x"] + 30, q["y"] + 15, steps=10); pg.mouse.click(q["x"] + 30, q["y"] + 15)
        pg.keyboard.type("manufacturing", delay=70); pg.wait_for_timeout(300)
        g = pg.locator("#cmp-go").bounding_box(); pg.mouse.move(g["x"] + 30, g["y"] + 12, steps=10); pg.mouse.click(g["x"] + 30, g["y"] + 12)
        pg.wait_for_timeout(3000)
        pg.keyboard.press("Escape"); pg.wait_for_timeout(2200)
        # a set can also be a span of years: before 2000 vs since 2015
        glide(pg, [(100, 656)], steps=15); pg.mouse.click(100, 656); pg.wait_for_timeout(700)
        for s_, y_, v in (("A", "y1", "1999"), ("B", "y0", "2015")):
            k = pg.locator(f"#cmp .set[data-s={s_}] .kind").bounding_box(); pg.mouse.move(k["x"] + 30, k["y"] + 15, steps=10); pg.mouse.click(k["x"] + 30, k["y"] + 15)
            pg.select_option(f"#cmp .set[data-s={s_}] .kind", "years"); pg.wait_for_timeout(400)
            q = pg.locator(f"#cmp .set[data-s={s_}] .{y_}").bounding_box(); pg.mouse.move(q["x"] + 25, q["y"] + 15, steps=10); pg.mouse.click(q["x"] + 25, q["y"] + 15)
            pg.keyboard.type(v, delay=90); pg.wait_for_timeout(300)
        g = pg.locator("#cmp-go").bounding_box(); pg.mouse.move(g["x"] + 30, g["y"] + 12, steps=10); pg.mouse.click(g["x"] + 30, g["y"] + 12)
        pg.wait_for_timeout(3000)
        pg.keyboard.press("Escape"); pg.wait_for_timeout(2500)
        R.stop("guide-compare", crop=(0, 0, 1200, 720))
    b.close()
