// Idea Atlas front end: canvas map with zoom-dependent level of detail, one floating
// Inspector window (decode + paper + ask) for one target at a time (paper | point | box),
// unified search (text / title / author), and a How-it-works tab. No build step.
"use strict";

// House palette (notes/house-style-web-2026-11-25.md). Hot red is reserved for the current target.
// Field hues: muted categorical set around the house blues and light red, validated with the dataviz
// validator on the cream surface (all pairs, with hot red added: normal-vision ΔE >= 15.5, CVD ΔE >= 6.3).
const HUES = ["#3959A6", "#468fcb", "#9e5fa3", "#11bfaf", "#027e64", "#e38382", "#b992eb", "#9a8a2a"];
const GREY = "#c9c8c4";
const INK = "#000000", MAPBG = "#FDFBF7", HALO = "#FBF9F4", HOT = "#B14434", DEEP = "#22336B";
const SERIF = "'Libre Baskerville', Georgia, serif";
const NEUTRAL_SUBFIELDS = new Set(["General Mathematics", "Other"]);
// Broad Scopus/ASJC fields (network-science people map) folded into 8 colour groups:
// 27 fields cannot get distinct colours, and recycled hues made unrelated fields look alike.
const FIELD_GROUPS = [
  ["Computer science", "#3959A6", ["Computer Science", "Decision Sciences"]],
  ["Mathematics", "#468fcb", ["Mathematics"]],
  ["Physics, materials & chemistry", "#9e5fa3", ["Physics and Astronomy", "Materials Science", "Chemistry"]],
  ["Engineering & energy", "#11bfaf", ["Engineering", "Energy", "Chemical Engineering"]],
  ["Life & environmental sciences", "#027e64", ["Biochemistry, Genetics and Molecular Biology", "Agricultural and Biological Sciences",
    "Immunology and Microbiology", "Pharmacology, Toxicology and Pharmaceutics", "Veterinary", "Environmental Science", "Earth and Planetary Sciences"]],
  ["Medicine & health", "#e38382", ["Medicine", "Nursing", "Health Professions", "Dentistry"]],
  ["Neuroscience & psychology", "#b992eb", ["Neuroscience", "Psychology"]],
  ["Social sciences, economics & business", "#9a8a2a", ["Social Sciences", "Economics, Econometrics and Finance",
    "Business, Management and Accounting", "Arts and Humanities"]],
];
let groups = null;   // [{name, colour, members:[subfield idx]}] when the map's subfields are ASJC fields
const PRESET_ORDER = ["topic", "title", "abstract", "questions"];

const $ = (id) => document.getElementById(id);
const cv = $("map"), ctx = cv.getContext("2d");
let META, N = 0, X, Y, LEVEL, SUB, YEAR, byLevel, levelEnd, density;
let subColour = [], hidden = new Set(), colourMode = "sub";
let view = { cx: 0, cy: 0, s: 1 }, s0 = 1, W = 0, H = 0, dpr = 1;
let drawn = null;           // grid hash of points drawn this frame
let hl = null;              // highlight set from a title search: Set(idx)
let hlQuery = "";           // the query behind hl (named in a box's title)
let drawnHl = null;         // screen grid of the drawn highlight dots (for picking)
let box = null;             // shift-drag rectangle while dragging (screen coords)
let hover = -1;
let yearMax = Infinity, yearLo = 0, yearHi = 0, yearC0 = 0;   // yearC0: colour-scale start (5th pct)   // map time slider: show papers up to yearMax
let mapPlay = 0;
const shown = (i) => !hidden.has(SUB[i]) && (yearMax >= yearHi || (YEAR[i] > 0 && YEAR[i] <= yearMax));
let author = null;          // author view: {id, name, idx[], year[], y0, y1, upto, set}
// cividis (perceptually uniform, colour-blind safe): dark blue = oldest, yellow = newest
const CIVIDIS = ["#00224e", "#1a386f", "#434e6c", "#61656f", "#7d7c78", "#9b9476", "#bcae6c", "#dec958", "#fee838"];
const CIV_RGB = CIVIDIS.map((h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16)));
function cividis(t) {
  t = Math.min(1, Math.max(0, t)) * (CIV_RGB.length - 1);
  const k = Math.min(CIV_RGB.length - 2, Math.floor(t)), f = t - k, a = CIV_RGB[k], b = CIV_RGB[k + 1];
  return `rgb(${a.map((v, j) => Math.round(v + f * (b[j] - v))).join(",")})`;
}

// The one current target of the Inspector:
// {kind: "point"|"paper"|"box", x, y (world), idx?, rect? {x0,x1,y0,y1,n}, ids?, label?,
//  neighbors: [{idx, w, title, year}], cache: Map(promptKey -> {text, info}), busy}
let target = null;
let chat = [];              // [{role, content}] with the current target
let preset = "topic", customPrompt = "";
const insp = { free: null, docked: false };   // free = {left, top} after the header was dragged

// ------------------------------------------------------------------ setup
// ------------------------------------------------------------------ loading progress
// The first load moves ~8 MB of points and builds the map in the browser (several seconds);
// a progress bar shows that the page is working.
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
// progress goes to the job strip (jobs.js); the loader card only hides the half-built map
let loadJob = null;
async function loadProgress(frac, text) {
  $("loader").hidden = false; $("loader").classList.remove("done");
  if (!loadJob) loadJob = Jobs.add("Loading the map");
  loadJob.set(text || "", frac);
  await nextFrame();                       // let the browser paint before the next heavy step
}
function loaded() {
  if (loadJob) { loadJob.done(); loadJob = null; }
  $("loader").classList.add("done"); setTimeout(() => ($("loader").hidden = true), 350);
}
function loadFailed(e) {
  (loadJob || Jobs.add("Loading the map")).fail(`${e.message}. Reload the page to try again.`);
  $("ld-step").textContent = `Could not load the map: ${e.message}. Reload the page to try again.`;
  $("ld-step").style.display = "block"; $("loader").classList.add("error");
}

async function init() {
  await loadProgress(0.02, "Connecting to the server…");
  META = await (await fetch("/api/meta")).json();
  $("corpus").textContent = `${META.data} · ${META.n.toLocaleString()} papers` + (META.model ? "" : " · model off");
  for (const l of META.layouts) $("layout").add(new Option(l === "le" ? "Laplacian Eigenmaps" : l.toUpperCase(), l));
  $("layout").value = META.layouts.includes("umap") ? "umap" : META.layouts[0];
  let h = 0;
  subColour = META.subfields.map((s) => (NEUTRAL_SUBFIELDS.has(s) ? GREY : HUES[h++ % HUES.length]));
  const gOf = new Map(); FIELD_GROUPS.forEach(([, , fs], g) => fs.forEach((f) => gOf.set(f, g)));
  if (META.subfields.filter((s) => gOf.has(s)).length >= META.subfields.length / 2) {
    groups = FIELD_GROUPS.map(([name, colour]) => ({ name, colour, members: [] }));
    const other = { name: "Other", colour: GREY, members: [] };
    META.subfields.forEach((s, k) => {
      const g = gOf.has(s) ? groups[gOf.get(s)] : other;
      g.members.push(k); subColour[k] = g.colour;
    });
    if (other.members.length) groups.push(other);
  }
  if (META.authors) document.querySelector('[data-scope="author"]').hidden = false;
  if (META.fulltext) {        // a package in the browser: no text embedding; word search over titles + abstracts
    const b = document.querySelector('[data-scope="text"]');
    b.textContent = "Words"; b.title = "Papers whose title or abstract contains every word or \"phrase\"";
    PLACEHOLDER.text = "Find papers whose title or abstract contains every word or \"phrase\"…";
    $("search").placeholder = PLACEHOLDER.text;
  }
  else $("how-corpus").hidden = true;
  buildLegend();
  buildChips();
  await Promise.all([loadPoints(), loadRegions()]);
  await loadProgress(0.98, "Drawing the map…");
  resize();
  window.addEventListener("resize", resize);
  // canvas text (region names, titles) needs the web fonts; redraw once they have arrived
  if (document.fonts) Promise.all([document.fonts.load(`700 13px ${SERIF}`), document.fonts.load(`11px ${SERIF}`)]).then(draw, () => {});
  bindMap();
  bindHeader();
  bindInspector();
  window.addEventListener("hashchange", route);
  route();
  loaded();
  let seen = false; try { seen = localStorage.getItem("atlas-hint") === "1"; } catch (e) { /* no storage */ }
  $("hint").hidden = seen;
}

function route() {
  const how = location.hash === "#/how";
  $("view-map").hidden = how; $("view-how").hidden = !how;
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", (a.dataset.tab === "how") === how));
  if (!how) resize();   // the canvas may have been resized while hidden
}

async function loadPoints() {
  await loadProgress(0.05, "Downloading paper positions…");
  const res = await fetch(`/api/points?layout=${$("layout").value}`);
  if (!res.ok) throw new Error(`points: HTTP ${res.status}`);
  const total = +res.headers.get("Content-Length") || 0;
  let buf;
  if (total && res.body) {                 // stream so the bar can follow the download
    const bytes = new Uint8Array(total), reader = res.body.getReader();
    let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value, got); got += value.length;
      if (got - last > total / 50) {
        last = got;
        await loadProgress(0.05 + 0.65 * got / total, `Downloading paper positions… ${(got / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`);
      }
    }
    buf = bytes.buffer;
  } else buf = await res.arrayBuffer();
  await loadProgress(0.72, `Reading ${(buf.byteLength / 12).toLocaleString()} papers…`);
  const dv = new DataView(buf), rec = 12;
  N = buf.byteLength / rec;
  X = new Float32Array(N); Y = new Float32Array(N);
  LEVEL = new Uint8Array(N); SUB = new Uint8Array(N); YEAR = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    const o = i * rec;
    X[i] = dv.getFloat32(o, true); Y[i] = dv.getFloat32(o + 4, true);
    LEVEL[i] = dv.getUint8(o + 8); SUB[i] = dv.getUint8(o + 9); YEAR[i] = dv.getUint16(o + 10, true);
  }
  await loadProgress(0.82, "Ordering papers by prominence…");
  // papers sorted by level (most prominent first); levelEnd[z] = number of papers with level <= z.
  // Levels are small integers, so a counting sort (linear time) replaces a comparison sort.
  levelEnd = new Uint32Array(256);
  for (let i = 0; i < N; i++) levelEnd[LEVEL[i]]++;
  for (let z = 1; z < 256; z++) levelEnd[z] += levelEnd[z - 1];
  byLevel = new Uint32Array(N);
  const fill = new Uint32Array(256); for (let z = 1; z < 256; z++) fill[z] = levelEnd[z - 1];
  for (let i = 0; i < N; i++) byLevel[fill[LEVEL[i]]++] = i;
  // year percentiles from a histogram (also linear time)
  const hist = new Uint32Array(65536); let nd = 0;
  for (let i = 0; i < N; i++) if (YEAR[i] > 0) { hist[YEAR[i]]++; nd++; }
  const pct = (q) => { const k = Math.floor(q * (nd - 1)); let c = 0; for (let y = 1; y < 65536; y++) { c += hist[y]; if (c > k) return y; } return 0; };
  yearLo = pct(0.005); yearHi = pct(1); yearC0 = pct(0.05);   // older than yearC0 share the darkest colour
  yearMax = Math.min(yearMax, yearHi);
  await loadProgress(0.9, "Shading the paper density…");
  buildDensity(); syncYearPill();
}

// ------------------------------------------------------------------ year pill (map years, or the author's years)
function syncYearPill() {
  const t = $("year-t"), pill = $("year-pill");
  pill.classList.toggle("author", !!author);
  if (author) {
    t.min = author.year[0]; t.max = author.y1; t.value = author.upto;
    const n = author.year.filter((v) => v <= author.upto).length;
    $("year-l").textContent = author.upto >= author.y1 ? `all ${n} papers` : `≤ ${author.upto} · ${n} papers`;
    pill.title = `${author.name}: papers up to a year`;
  } else {
    t.min = yearLo; t.max = yearHi; t.value = yearMax;
    if (yearMax >= yearHi) $("year-l").textContent = "all years";
    else {
      let n = 0; for (let i = 0; i < N; i++) if (YEAR[i] > 0 && YEAR[i] <= yearMax) n++;
      $("year-l").textContent = `≤ ${yearMax} · ${n.toLocaleString()} papers`;
    }
    pill.title = "Show the map as it was in a given year (papers up to that year)";
  }
  $("year-play").textContent = mapPlay ? "❚❚" : "▶";
}
function setYear(y) {
  if (author) author.upto = y;
  else { yearMax = y; buildDensity(); }
  syncYearPill(); draw();
}
function startPlay() {
  const lo = author ? author.year[0] : yearLo, hi = author ? author.y1 : yearHi;
  if ((author ? author.upto : yearMax) >= hi) setYear(lo);
  mapPlay = setInterval(() => {
    const cur = author ? author.upto : yearMax, end = author ? author.y1 : yearHi;
    if (cur >= end) stopPlay(); else setYear(cur + 1);
  }, author ? 450 : 400);
  syncYearPill();
}
function stopPlay() { clearInterval(mapPlay); mapPlay = 0; $("year-play").textContent = "▶"; }

let densityMax = 1;
// every paper, binned once into a 1024 x 1024 grey density image (the map's backdrop)
function buildDensity() {
  const R = 1024;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < N; i++) { x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); y0 = Math.min(y0, Y[i]); y1 = Math.max(y1, Y[i]); }
  const cnt = new Float32Array(R * R);
  const all = yearMax >= yearHi;
  for (let i = 0; i < N; i++) {
    if (!all && !(YEAR[i] > 0 && YEAR[i] <= yearMax)) continue;
    const a = Math.min(R - 1, ((X[i] - x0) / (x1 - x0) * R) | 0), b = Math.min(R - 1, ((y1 - Y[i]) / (y1 - y0) * R) | 0);
    cnt[b * R + a]++;
  }
  let mx = 0; for (const c of cnt) mx = Math.max(mx, c);
  if (all) densityMax = mx; else mx = densityMax;     // fixed scale: the map visibly fills up over time
  const oc = document.createElement("canvas"); oc.width = oc.height = R;
  const g = oc.getContext("2d"), img = g.createImageData(R, R);
  for (let k = 0; k < R * R; k++) {
    if (!cnt[k]) continue;
    img.data[k * 4] = 40; img.data[k * 4 + 1] = 40; img.data[k * 4 + 2] = 40;
    img.data[k * 4 + 3] = 40 + 160 * Math.log1p(cnt[k]) / Math.log1p(mx);
  }
  g.putImageData(img, 0, 0);
  density = { canvas: oc, x0, x1, y0, y1 };
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  const r = cv.getBoundingClientRect();
  if (!r.width) return;
  W = r.width; H = r.height;
  cv.width = W * dpr; cv.height = H * dpr;
  const first = s0 === 1;
  s0 = Math.min(W, H) * 0.92;
  if (first) view.s = s0;
  draw();
}

// ------------------------------------------------------------------ geometry
const sx = (x) => (x - view.cx) * view.s + W / 2;
const sy = (y) => H / 2 - (y - view.cy) * view.s;
const wx = (px) => (px - W / 2) / view.s + view.cx;
const wy = (py) => (H / 2 - py) / view.s + view.cy;
const zoomLevel = () => Math.log2(view.s / s0);
const maxLevelShown = () => Math.floor(zoomLevel()) + 4 + +$("density").value;
const dotR = () => Math.max(2, Math.min(4.5, 2 + zoomLevel() * 0.4));

function colourOf(i) {
  if (colourMode === "year") {
    // cividis over the map's year range, the same scale family as the author view
    return YEAR[i] > 0 ? cividis((YEAR[i] - yearC0) / Math.max(1, yearHi - yearC0)) : GREY;
  }
  return subColour[SUB[i]];
}

// the committed box target, in screen coordinates
function boxRect() {
  if (!target || target.kind !== "box") return null;
  const b = target.rect;
  return { x: sx(b.x0), y: sy(b.y1), w: (b.x1 - b.x0) * view.s, h: (b.y1 - b.y0) * view.s };
}
const inRect = (a, b, R) => R && a >= R.x && a <= R.x + R.w && b >= R.y && b <= R.y + R.h;

// ------------------------------------------------------------------ drawing
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }

// light veil over the whole map, or over everything outside one rectangle
function veil(exceptRect, alpha = 0.72) {
  ctx.beginPath(); ctx.rect(0, 0, W, H);
  if (exceptRect) ctx.rect(exceptRect.x, exceptRect.y, exceptRect.w, exceptRect.h);
  ctx.fillStyle = `rgba(253,251,247,${alpha})`; ctx.fill("evenodd");
}

function dot(a, b, r, fill, edge, lw) {
  ctx.beginPath(); ctx.arc(a, b, r, 0, 6.2832);
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = lw; ctx.strokeStyle = edge; ctx.stroke();
}

function render() {
  if (!W) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = MAPBG; ctx.fillRect(0, 0, W, H);
  const R = boxRect();
  const pulse = target && target.busy ? 0.675 + 0.325 * Math.cos(performance.now() / 1200 * 2 * Math.PI) : 1;

  // 1. density backdrop: every paper, pre-binned; fades out as the level-of-detail points take over
  ctx.globalAlpha = 0.55 * Math.min(1, Math.max(0.12, 1 - (zoomLevel() - 1) / 3));
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(density.canvas, sx(density.x0), sy(density.y1),
                (density.x1 - density.x0) * view.s, (density.y1 - density.y0) * view.s);
  ctx.globalAlpha = 1;

  // 2. level-of-detail points (important ones drawn last, on top)
  const L = maxLevelShown(), cell = 8, r = dotR();
  drawn = new Map();
  for (let j = levelEnd[Math.min(255, Math.max(0, L))] - 1; j >= 0; j--) {
    const i = byLevel[j];
    if (!shown(i)) continue;
    const a = sx(X[i]), b = sy(Y[i]);
    if (a < -5 || b < -5 || a > W + 5 || b > H + 5) continue;
    const fresh = !author && yearMax < yearHi && YEAR[i] === yearMax;   // the slider's year: larger (size only)
    dot(a, b, (fresh ? r + 1.5 : r) + (inRect(a, b, R) ? 0.5 : 0), colourOf(i), MAPBG, 1);
    const k = `${(a / cell) | 0},${(b / cell) | 0}`;
    if (!drawn.has(k)) drawn.set(k, []);
    drawn.get(k).push(i);
  }

  // 3. highlight set: veil the whole map, matching dots larger with an ink edge
  if (author) drawAuthor(r);
  else if (hl) {
    veil(null);
    drawnHl = new Map();     // hits are drawn even when deeper than this zoom's level: make them clickable
    for (const i of hl) {
      if (!shown(i)) continue;
      const a = sx(X[i]), b = sy(Y[i]);
      if (a < -10 || b < -10 || a > W + 10 || b > H + 10) continue;
      dot(a, b, r + 2, colourOf(i), INK, 1);
      const k = `${(a / cell) | 0},${(b / cell) | 0}`;
      if (!drawnHl.has(k)) drawnHl.set(k, []);
      drawnHl.get(k).push(i);
    }
  }

  // 4. box target: dim everything outside it
  if (R) veil(R);

  // 5. mixing lines (off by default)
  if ($("lines").checked && target && target.kind !== "box" && target.neighbors.length) {
    const a = sx(target.x), b = sy(target.y);
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(0,0,0,0.3)";
    for (const n of target.neighbors) { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(sx(X[n.idx]), sy(Y[n.idx])); ctx.stroke(); }
  }

  // 6. region names (model-named k-means regions) until zoomed in deep; then paper titles
  if (!author) {
    const zl = zoomLevel();
    if (REGIONS && zl < 3.5) drawRegions(zl < 1 ? 0 : zl < 2.2 ? 1 : 2, R);
    else drawLabels(L - 4, R);
  }

  // 7. hover
  if (hover >= 0) {
    const fill = author && author.set.has(hover) ? trajColour(author.set.get(hover)) : colourOf(hover);
    dot(sx(X[hover]), sy(Y[hover]), r + 2, fill, INK, 1.5);
  }

  // 8. the current target: one hollow ring (point / paper) or a solid rectangle (box)
  if (target) {
    ctx.globalAlpha = pulse;
    if (R) {
      ctx.lineWidth = 5; ctx.strokeStyle = HALO; ctx.strokeRect(R.x, R.y, R.w, R.h);
      ctx.lineWidth = 2; ctx.strokeStyle = HOT; ctx.strokeRect(R.x, R.y, R.w, R.h);
    } else {
      const a = sx(target.x), b = sy(target.y);
      ctx.beginPath(); ctx.arc(a, b, 9, 0, 6.2832); ctx.lineWidth = 5; ctx.strokeStyle = HALO; ctx.stroke();
      ctx.beginPath(); ctx.arc(a, b, 9, 0, 6.2832); ctx.lineWidth = 2.5; ctx.strokeStyle = HOT; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // 9. box being dragged
  if (box) {
    ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = HOT; ctx.fillStyle = "rgba(177,68,52,0.05)";
    ctx.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0); ctx.setLineDash([]);
  }
  placeInsp();
}

function trajColour(y) {
  return cividis(author.y1 > author.y0 ? (y - author.y0) / (author.y1 - author.y0) : 1);
}

// veil the map and draw every paper of the author, oldest first (recent work on top)
function drawAuthor(r) {
  veil(null, 0.78);
  const cell = 8, rr = r + 2;
  for (let k = 0; k < author.idx.length; k++) {
    const yk = author.year[k];
    if (yk > author.upto) break;                       // sorted by year: the year pill cuts here
    const i = author.idx[k], a = sx(X[i]), b = sy(Y[i]);
    if (a < -10 || b < -10 || a > W + 10 || b > H + 10) continue;
    const fresh = author.upto < author.y1 && yk === author.upto;   // the pill's current year: larger
    dot(a, b, fresh ? rr + 2.5 : rr, trajColour(yk), INK, 1);
    const key = `${(a / cell) | 0},${(b / cell) | 0}`;
    if (!drawn.has(key)) drawn.set(key, []);
    drawn.get(key).push(i);
  }
}

const titleCache = new Map();
async function brief(i) {
  if (!titleCache.has(i)) titleCache.set(i, fetch(`/api/paper/${i}?brief=1`).then((r) => r.json()));   // labels, tooltips
  return titleCache.get(i);
}
const labelText = new Map();  // idx -> title (filled asynchronously)
let labelPending = 0;           // label fetches in flight (capped so a dense view cannot flood the browser)

let REGIONS = null;   // [{level, x, y, n, label}] from pipeline/region_labels.py, or null
async function loadRegions() {
  const r = await fetch(`/api/regions?layout=${$("layout").value}`);
  REGIONS = r.ok ? (await r.json()).sort((a, b) => b.n - a.n) : null;
}
function drawRegions(level, R) {
  const boxes = [];
  ctx.font = `700 13px ${SERIF}`; ctx.textBaseline = "middle"; ctx.textAlign = "center";
  ctx.lineJoin = "round";
  for (const g of REGIONS) {
    if (g.level !== level || !g.label) continue;
    const a = sx(g.x), b = sy(g.y);
    if (a < 0 || b < 10 || a > W || b > H - 10) continue;
    const w = ctx.measureText(g.label).width, bb = [a - w / 2 - 4, b - 9, a + w / 2 + 4, b + 9];
    if (boxes.some((o) => !(bb[2] < o[0] || bb[0] > o[2] || bb[3] < o[1] || bb[1] > o[3]))) continue;
    boxes.push(bb);
    ctx.globalAlpha = R && !inRect(a, b, R) ? 0.45 : 1;
    ctx.lineWidth = 6; ctx.strokeStyle = HALO; ctx.strokeText(g.label, a, b);
    ctx.fillStyle = INK; ctx.fillText(g.label, a, b);
  }
  ctx.globalAlpha = 1; ctx.textAlign = "left";
}

function drawLabels(maxL, R) {
  const boxes = [];
  ctx.font = `11px ${SERIF}`; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  let n = 0;
  const end = maxL < 0 ? 0 : levelEnd[Math.min(255, maxL)];
  for (let j = 0; j < end && n < 45; j++) {
    const i = byLevel[j];
    if (!shown(i)) continue;
    const a = sx(X[i]) + 6, b = sy(Y[i]);
    if (a < 0 || b < 8 || a > W - 40 || b > H - 8) continue;
    const t = labelText.get(i);
    if (t === undefined) {
      if (labelPending >= 48) continue;
      labelPending++; labelText.set(i, null);
      brief(i).then((p) => { labelText.set(i, p.title); draw(); }).finally(() => labelPending--);
      continue;
    }
    if (!t) continue;
    const s = t.length > 42 ? t.slice(0, 40) + "…" : t;
    const w = ctx.measureText(s).width, bb = [a - 2, b - 7, a + w + 2, b + 7];
    if (boxes.some((o) => !(bb[2] < o[0] || bb[0] > o[2] || bb[3] < o[1] || bb[1] > o[3]))) continue;
    boxes.push(bb); n++;
    ctx.globalAlpha = R && !inRect(a, b, R) ? 0.45 : 1;
    ctx.lineWidth = 4; ctx.strokeStyle = HALO; ctx.strokeText(s, a, b);
    ctx.fillStyle = INK; ctx.fillText(s, a, b);
  }
  ctx.globalAlpha = 1;
}

function pick(px, py) {
  if (!drawn) return -1;
  // author view: their (large) dots win over the veiled papers underneath, within a wider radius
  if (author) { const i = pickIn(px, py, 196, (i) => author.set.get(i) <= author.upto); if (i >= 0) return i; }
  // title-search hits (large, ringed) likewise, including hits deeper than the current zoom
  if (hl && drawnHl) { const i = pickIn(px, py, 196, () => true, drawnHl); if (i >= 0) return i; }
  return pickIn(px, py, 49, () => true);
}
function pickIn(px, py, bd, ok, grid = drawn) {
  let best = -1;
  const c = 8, ci = (px / c) | 0, cj = (py / c) | 0;
  for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
    for (const i of grid.get(`${ci + di},${cj + dj}`) || []) {
      if (!ok(i)) continue;
      const d = (sx(X[i]) - px) ** 2 + (sy(Y[i]) - py) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
  }
  return best;
}

// ------------------------------------------------------------------ map interaction
function bindMap() {
  let down = null;
  cv.addEventListener("mousedown", (e) => {
    // a click that only closes an open popup (search results, settings) does not also decode
    const popOpen = !$("results").hidden || !$("gear-pop").hidden;
    down = { x: e.offsetX, y: e.offsetY, cx: view.cx, cy: view.cy, moved: false, shift: e.shiftKey, popOpen };
    closePops();
    $("tip").hidden = true;
  });
  window.addEventListener("mouseup", (e) => {
    if (!down) return;
    if (down.shift && box) selectBox();
    else if (!down.moved && !down.popOpen && e.target === cv) clickAt(e.offsetX, e.offsetY);
    down = null; box = null; draw();
  });
  cv.addEventListener("mousemove", (e) => {
    if (down) {
      const dx = e.offsetX - down.x, dy = e.offsetY - down.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) down.moved = true;
      if (down.shift) box = { x0: Math.min(down.x, e.offsetX), y0: Math.min(down.y, e.offsetY), x1: Math.max(down.x, e.offsetX), y1: Math.max(down.y, e.offsetY) };
      else { view.cx = down.cx - dx / view.s; view.cy = down.cy + dy / view.s; }
      draw(); return;
    }
    const i = pick(e.offsetX, e.offsetY);
    if (i !== hover) { hover = i; showTip(i, e.offsetX, e.offsetY); draw(); }
    else if (i >= 0) moveTip(e.offsetX, e.offsetY);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") { e.target.blur(); closePops(); return; }
    if (!$("gear-pop").hidden || !$("results").hidden) { closePops(); return; }
    resetAll();
  });
  cv.addEventListener("mouseleave", () => { hover = -1; $("tip").hidden = true; draw(); });
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0015), x0 = wx(e.offsetX), y0 = wy(e.offsetY);
    view.s = Math.min(s0 * 2 ** 14, Math.max(s0 * 0.5, view.s * f));
    view.cx = x0 - (e.offsetX - W / 2) / view.s; view.cy = y0 + (e.offsetY - H / 2) / view.s;
    draw();
  }, { passive: false });
}

// Esc: close the window, drop the highlight set and the author view
function resetAll() {
  closeTarget();
  hl = null;
  if (author) { stopPlay(); author = null; renderAuthorCard(); }
  draw();
}

async function showTip(i, x, y) {
  const tip = $("tip");
  if (i < 0) { tip.hidden = true; cv.style.cursor = "crosshair"; return; }
  cv.style.cursor = "pointer";
  moveTip(x, y);
  const p = await brief(i);
  if (hover !== i) return;
  tip.innerHTML = `<b>${esc(p.title)}</b><br><span class="m">${p.year} · ${esc(p.journal || "")} · ${p.cites} cites</span>`;
  tip.hidden = false;
}
function moveTip(x, y) { const t = $("tip"); t.style.left = x + 14 + "px"; t.style.top = y + 10 + "px"; }

function clickAt(px, py) {
  const i = pick(px, py);
  if (i >= 0) return openPaper(i);
  openPoint(wx(px), wy(py));
}

// shift-drag: decode the mean latent (equal weights) of the papers in the box. Each latent is
// recomputed from text on the server, so a big box is represented by an even sample of MAX_MIX.
const MAX_MIX = 128;
function selectBox() {
  const x0 = wx(box.x0), x1 = wx(box.x1), y0 = wy(box.y1), y1 = wy(box.y0);
  const inside = [];
  for (let i = 0; i < N; i++) if (X[i] >= x0 && X[i] <= x1 && Y[i] >= y0 && Y[i] <= y1 && shown(i)
    && (!author || author.set.get(i) <= author.upto)    // author view: only their papers
    && (author || !hl || hl.has(i))) inside.push(i);    // title search: only the highlighted hits
  if (!inside.length) return flash("No papers in the box.");
  inside.sort((a, b) => LEVEL[a] - LEVEL[b]);           // most prominent first
  // a package in the browser embeds only part of the papers: the mean is taken over those
  const P = window.atlasPackage, pool = P && P.coded ? inside.filter((i) => P.coded[i]) : inside;
  if (!pool.length) return flash("No paper in the box has an embedding in this package.");
  let ids = pool;
  if (pool.length > MAX_MIX) {                          // even sample over a random order: unbiased mean
    const sh = pool.slice(); for (let k = sh.length - 1; k > 0; k--) { const j = (Math.random() * (k + 1)) | 0; [sh[k], sh[j]] = [sh[j], sh[k]]; }
    ids = sh.slice(0, MAX_MIX).sort((a, b) => LEVEL[a] - LEVEL[b]);
  }
  setTarget({ kind: "box", x: (x0 + x1) / 2, y: (y0 + y1) / 2, rect: { x0, x1, y0, y1, n: inside.length, by: author ? author.name : null,
    match: !author && hl ? hlQuery : null }, ids });
}

// ------------------------------------------------------------------ header: search, colour, gear
let scope = "text";
const PLACEHOLDER = {
  text: "Place a text on the map (paste a title or abstract)…",
  title: "Find papers whose title contains every word…",
  author: "Find an author by name…",
};
function bindHeader() {
  document.querySelectorAll("#scope button").forEach((b) => (b.onclick = () => {
    scope = b.dataset.scope;
    document.querySelectorAll("#scope button").forEach((o) => o.classList.toggle("on", o === b));
    $("search").placeholder = PLACEHOLDER[scope];
    $("results").hidden = true; $("search").focus();
  }));
  $("search-form").onsubmit = (e) => {
    e.preventDefault();
    if (scope === "text") searchText(); else if (scope === "title") searchTitles(); else searchAuthors();
  };
  $("search").addEventListener("focus", () => { if ($("results").innerHTML) $("results").hidden = false; });
  document.querySelectorAll("#colour button").forEach((b) => (b.onclick = () => {
    colourMode = b.dataset.c;
    document.querySelectorAll("#colour button").forEach((o) => o.classList.toggle("on", o === b));
    buildLegend(); draw();
  }));
  $("gear").onclick = (e) => { e.stopPropagation(); const p = $("gear-pop"); p.hidden = !p.hidden; $("gear").classList.toggle("on", !p.hidden); };
  document.addEventListener("mousedown", (e) => {
    if (!$("hint").hidden && !e.target.closest("#hint")) { $("hint").hidden = true; try { localStorage.setItem("atlas-hint", "1"); } catch (err) { /* no storage */ } }
    if (!$("gear-pop").hidden && !e.target.closest("#gear-pop, #gear")) closePops();
    if (!$("results").hidden && !e.target.closest("#search-form")) $("results").hidden = true;
  });
  $("layout").onchange = async () => { closeTarget(); await Promise.all([loadPoints(), loadRegions()]); loaded(); draw(); };
  $("density").oninput = draw;
  $("lines").onchange = draw;
  $("year-t").oninput = (e) => { stopPlay(); setYear(+e.target.value); };
  $("year-play").onclick = () => (mapPlay ? stopPlay() : startPlay());
}
function closePops() {
  $("gear-pop").hidden = true; $("gear").classList.remove("on");
  $("results").hidden = true;
}

function showResults(head, items, onPick, sub = "") {
  const r = $("results");
  r.innerHTML = `<div class="rh"><span>${head}</span><button type="button" id="res-clear">Clear</button></div>
    ${sub ? `<div class="rh caption">${sub}</div>` : ""}
    <ol>${items.map((h, k) => `<li data-k="${k}">${h}</li>`).join("")}</ol>`;
  r.hidden = false;
  r.querySelectorAll("li").forEach((li) => (li.onclick = () => { r.hidden = true; onPick(+li.dataset.k); }));
  $("res-clear").onclick = () => { r.innerHTML = ""; r.hidden = true; hl = null; draw(); };
}

// text search: embed the text, place it on the map, decode the landing spot like a blank point
async function searchText() {
  if (META.fulltext) return searchTitles("words");
  const text = $("search").value.trim();
  if (!text) return;
  showResults("Embedding your text…", [], () => {});
  const r = await fetch("/api/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, layout: $("layout").value }) });
  if (!r.ok) return showResults(`Search failed (${r.status})`, [], () => {});
  const d = await r.json();
  hl = null;
  view.cx = d.x; view.cy = d.y; view.s = Math.max(view.s, s0 * 8);
  showResults("Nearest papers to your text", d.hits.map((h) =>
    `<span class="w m">${h.sim.toFixed(2)}</span> ${esc(h.title)} <span class="m">(${h.year})</span>`), (k) => focusPaper(d.hits[k].idx));
  $("results").hidden = true;
  openPoint(d.x, d.y, "Your text's place on the map");
}

// title search: every word must appear in the title (case/accent-insensitive), most cited first
// kind "words" (package in the browser): title or abstract, from the package's word index
async function searchTitles(kind = "titles") {
  const q = $("search").value.trim();
  if (!q) return;
  const api = kind === "words" ? ["words", "word_ids"] : ["titles", "title_ids"];
  const what = kind === "words" ? "papers" : "titles";
  showResults("Searching…", [], () => {});
  const hits = await (await fetch(`/api/${api[0]}?q=${encodeURIComponent(q)}`)).json();
  if (!hits.length) { hl = null; draw(); return showResults(`No ${kind === "words" ? "paper" : "title"} contains “${esc(q)}”`, [], () => {},
    kind === "words" ? "Words match whole words (network does not find networks)." : ""); }
  const all = await (await fetch(`/api/${api[1]}?q=${encodeURIComponent(q)}`)).json();   // every hit, not just the listed 500
  hl = new Set(all); hlQuery = q;
  if (author) { stopPlay(); author = null; renderAuthorCard(); }
  showResults(`${all.length.toLocaleString()} ${what} matching “${esc(q)}”`, hits.map((h) =>
    `${esc(h.title)} <span class="m">(${h.year} · ${h.cites} cites)</span>`), (k) => focusPaper(hits[k].idx),
    `${all.length > hits.length ? `The ${hits.length} most cited are listed; all` : "Most cited first;"} highlighted on the map. A box (shift-drag) averages only these.`);
  if (hits.length === 1) focusPaper(hits[0].idx); else draw();
}

function focusPaper(i) {
  view.cx = X[i]; view.cy = Y[i]; view.s = Math.max(view.s, s0 * 16);
  openPaper(i);
}

async function searchAuthors() {
  const q = $("search").value.trim();
  if (!q) return;
  const hits = await (await fetch(`/api/authors?q=${encodeURIComponent(q)}`)).json();
  if (!hits.length) return showResults(`No author matches “${esc(q)}”`, [], () => {}, "Only the authors the corpus is built from are searchable.");
  showResults(`Authors matching “${esc(q)}”`, hits.map((h) =>
    `${esc(h.name)} <span class="m">· ${h.n} papers · ${h.y0}–${h.y1}${h.orcid ? " · ORCID" : ""}</span>`),
    (k) => showAuthor(hits[k].id), "OpenAlex sometimes splits one person over several IDs; each ID is listed.");
  if (hits.length === 1) { $("results").hidden = true; showAuthor(hits[0].id); }
}

// ------------------------------------------------------------------ author view
async function showAuthor(id) {
  const d = await (await fetch(`/api/author/${id}`)).json();
  if (!d.idx || !d.idx.length) return flash(`${d.name || "This author"} has no dated papers on this map.`);
  // colour scale: from the 2nd percentile year (a stray early record should not squash it) to the last
  const ys = [...d.year].sort((a, b) => a - b);
  const y0 = ys[Math.floor(0.02 * (ys.length - 1))], y1 = ys[ys.length - 1];
  const ord = d.idx.map((_, k) => k).sort((a, b) => d.year[a] - d.year[b]);   // draw order: oldest first
  stopPlay();
  hl = null;
  author = { id, name: d.name, idx: ord.map((k) => d.idx[k]), year: ord.map((k) => d.year[k]), y0, y1, upto: y1 };
  author.set = new Map(author.idx.map((i, k) => [i, author.year[k]]));   // idx -> year
  // fit the view to the author's papers
  let ax0 = Infinity, ax1 = -Infinity, ay0 = Infinity, ay1 = -Infinity;
  for (const i of author.idx) { ax0 = Math.min(ax0, X[i]); ax1 = Math.max(ax1, X[i]); ay0 = Math.min(ay0, Y[i]); ay1 = Math.max(ay1, Y[i]); }
  view.cx = (ax0 + ax1) / 2; view.cy = (ay0 + ay1) / 2;
  view.s = Math.min(s0 * 2 ** 10, Math.max(s0, 0.85 * Math.min(W / (ax1 - ax0 + 1e-6), H / (ay1 - ay0 + 1e-6))));
  renderAuthorCard(); draw();
}

function renderAuthorCard() {
  const c = $("author-card");
  $("legend").hidden = !!author;
  syncYearPill();
  if (!author) { c.hidden = true; return; }
  c.hidden = false;
  c.innerHTML = `<div class="nm">${esc(author.name)}</div>
    <div class="muted">${author.idx.length} papers on this map</div>
    <div class="ramp"><span>${author.y0 > author.year[0] ? "≤" : ""}${author.y0}</span><i style="background:linear-gradient(to right, ${CIVIDIS.join(",")})"></i><span>${author.y1}</span></div>
    <p>Coloured by year. The year slider below now shows this author's papers up to a year. Click a dot to read the paper.</p>
    <button type="button" class="icon x" id="author-x" title="Leave the author view">×</button>`;
  $("author-x").onclick = () => { stopPlay(); author = null; renderAuthorCard(); draw(); };
}

// ------------------------------------------------------------------ legend
function buildLegend() {
  const lg = $("legend");
  if (colourMode === "year") {
    lg.innerHTML = `<div class="ramp"><span>≤${yearC0}</span><i class="grad" style="background:linear-gradient(to right, ${CIVIDIS.join(",")})"></i><span>${yearHi}</span></div>`;
    return;
  }
  lg.innerHTML = "";
  const items = groups ? groups.map((g) => ({ name: g.name, colour: g.colour, members: g.members, title: g.members.map((k) => META.subfields[k]).join(" · ") }))
    : META.subfields.map((s, k) => ({ name: s, colour: subColour[k], members: [k], title: s }));
  for (const g of items) {
    const d = document.createElement("div"), off = g.members.every((k) => hidden.has(k));
    d.innerHTML = `<i style="background:${g.colour}"></i>${esc(g.name)}`;
    d.title = g.title; d.className = off ? "off" : "";
    d.onclick = () => { g.members.forEach((k) => (off ? hidden.delete(k) : hidden.add(k))); buildLegend(); draw(); };
    lg.appendChild(d);
  }
}

// ------------------------------------------------------------------ Inspector
let decodeAbort = null, chatAbort = null;

function buildChips() {
  const names = PRESET_ORDER.filter((p) => META.presets.includes(p)).concat(META.presets.filter((p) => !PRESET_ORDER.includes(p)));
  $("chips").innerHTML = names.map((p) => `<button type="button" data-p="${p}">${p[0].toUpperCase() + p.slice(1)}</button>`).join("")
    + `<button type="button" data-p="custom">Custom…</button>`;
  $("chips").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    if (b.dataset.p === "custom") {
      $("custom-form").hidden = false; $("custom-prompt").focus();
      if (!customPrompt) { markChip("custom"); return; }
    }
    else $("custom-form").hidden = true;
    preset = b.dataset.p;
    if (target) decodeTarget();
    else markChip(preset);
  }));
  markChip(preset);
}
function markChip(p) { $("chips").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.p === p)); }

function bindInspector() {
  $("insp-x").onclick = () => { closeTarget(); draw(); };
  $("insp-dock").onclick = () => {
    insp.docked = !insp.docked;
    $("insp").classList.toggle("docked", insp.docked);
    $("insp-dock").textContent = insp.docked ? "⇤" : "⇥";
    $("insp-dock").title = insp.docked ? "Float next to the target" : "Dock as a side panel";
    if (!insp.docked) insp.free = null;
    draw();
  };
  $("custom-form").onsubmit = (e) => {
    e.preventDefault();
    customPrompt = $("custom-prompt").value.trim();
    if (!customPrompt) return;
    preset = "custom";
    if (target) decodeTarget();
  };
  $("chat-form").onsubmit = (e) => { e.preventDefault(); sendChat(); };
  // drag the header: the window stops following its target
  const head = $("insp-head");
  head.addEventListener("mousedown", (e) => {
    if (insp.docked || e.target.closest("button, a")) return;
    e.preventDefault();
    const el = $("insp"), m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform) || [0, 0, 0];
    const start = { x: e.clientX, y: e.clientY, left: +m[1], top: +m[2] };
    const move = (ev) => {
      insp.free = { left: start.left + ev.clientX - start.x, top: start.top + ev.clientY - start.y };
      el.style.transform = `translate(${insp.free.left}px, ${insp.free.top}px)`;
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  });
  // hovering a mixed paper hovers it on the map
  $("mix-list").addEventListener("mouseover", (e) => { const li = e.target.closest("li"); if (li) { hover = +li.dataset.i; draw(); } });
  $("mix-list").addEventListener("mouseleave", () => { hover = -1; draw(); });
}

// keep the window next to its target (called from render)
function placeInsp() {
  const el = $("insp");
  if (el.hidden || insp.docked || !target) return;
  const w = el.offsetWidth, h = el.offsetHeight;
  let left, top;
  if (insp.free) ({ left, top } = insp.free);
  else {
    const R = boxRect();
    const ax0 = R ? R.x : sx(target.x), ax1 = R ? R.x + R.w : sx(target.x);
    const ay0 = R ? R.y : sy(target.y), ay1 = R ? R.y + R.h : sy(target.y);
    left = ax1 + 16; top = R ? ay0 : ay0 - 22;
    if (left + w > W - 12) left = ax0 - 16 - w;           // flip left
    if (left < 12) {                                     // then below, or above
      left = (ax0 + ax1) / 2 - w / 2;
      top = ay1 + 16;
      if (top + h > H - 12) top = ay0 - 16 - h;
    }
  }
  left = Math.max(12, Math.min(W - w - 12, left));
  top = Math.max(12, Math.min(H - h - 12, top));
  el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function abortAll() {
  if (decodeAbort) decodeAbort.abort();
  if (chatAbort) chatAbort.abort();
  decodeAbort = chatAbort = null;
}

function closeTarget() {
  abortAll();
  stopBusy();
  target = null; chat = [];
  $("insp").hidden = true;
}

// a new target: same window, re-anchored, chat reset
function setTarget(t) {
  abortAll();
  target = Object.assign({ neighbors: [], cache: new Map(), busy: false }, t);
  chat = []; $("chat-log").innerHTML = "";
  insp.free = null;
  const el = $("insp");
  el.hidden = false;
  renderHead();
  $("abs").hidden = t.kind !== "paper";
  $("mix").hidden = true;
  $("warn").hidden = true;
  $("chat-in").placeholder = `Ask the model with ${{ point: "this point's", paper: "this paper's", box: "the box mean's" }[t.kind]} LoRA loaded…`;
  decodeTarget();
  draw();
}

function renderHead() {
  const t = target;
  $("insp-badge").textContent = { point: "Point", paper: "Paper", box: "Box" }[t.kind];
  if (t.kind === "point") {
    $("insp-title").innerHTML = `<div class="t">${t.label ? esc(t.label) : "Blank point"} · blend of ${t.neighbors.length || 8} papers</div>`;
  } else if (t.kind === "box") {
    $("insp-title").innerHTML = `<div class="t">Mean of ${t.rect.n.toLocaleString()} papers${t.rect.by ? ` by ${esc(t.rect.by)}` : ""}${t.rect.match ? ` matching “${esc(t.rect.match)}”` : ""}${t.ids.length < t.rect.n ? ` (sample of ${t.ids.length})` : ""}</div>`;
  } else {
    const p = t.paper;
    if (!p) { $("insp-title").innerHTML = `<div class="t">…</div>`; return; }
    $("insp-title").innerHTML = `<div class="t" title="${esc(p.title)}">${esc(p.title)}</div>
      <div class="meta">${p.year} · ${esc(p.journal || p.subfield)} · ${p.cites} cites</div>
      ${p.authors && p.authors.length ? `<div class="authors">${p.authors.slice(0, 12).map((a) => `<a data-a="${a.id}" title="Show this author's papers">${esc(a.name)}</a>`).join(", ")}${p.authors.length > 12 ? ` +${p.authors.length - 12}` : ""}</div>` : ""}`;
    $("insp-title").querySelectorAll(".authors a").forEach((el) => (el.onclick = () => showAuthor(+el.dataset.a)));
  }
}

function openPoint(x, y, label) { setTarget({ kind: "point", x, y, label }); }

async function openPaper(i) {
  setTarget({ kind: "paper", idx: i, x: X[i], y: Y[i], ids: [i] });
  const t = target;
  const p = await (await fetch(`/api/paper/${i}`)).json();
  if (target !== t) return;
  t.paper = p;
  renderHead();
  $("abs-text").innerHTML = `${esc(p.abstract || "(no abstract: embedded from the title only)")}
    <div class="links"><a href="${p.openalex}" target="_blank" rel="noopener">OpenAlex</a>${p.doi ? ` · <a href="${p.doi}" target="_blank" rel="noopener">DOI</a>` : ""} · ${esc(p.subfield)}</div>`;
  draw();
}

const promptKey = () => (preset === "custom" ? "custom:" + customPrompt : preset);
function promptBody() { return preset === "custom" ? { prompt: customPrompt } : { preset }; }

function decodeTarget() {
  const t = target, key = promptKey();
  markChip(preset);
  if (decodeAbort) decodeAbort.abort();
  const out = $("out");
  out.classList.toggle("topic", preset === "topic");
  const hit = t.cache.get(key);
  if (hit) { out.innerHTML = md(clean(hit.text)); showInfo(hit.info); return; }
  const body = t.kind === "point" ? { layout: $("layout").value, x: t.x, y: t.y, weight_mode: $("wmode").value, ...promptBody() }
    : { ids: t.ids, ...promptBody() };
  streamDecode(t, key, body);
}

const clean = (s) => s.replace(/^\s*\*\*[^*\n]{1,30}:?\*\*:?\s*/, "");

// One answer = one job in the job strip (jobs.js), from the request to the last token. The window shows
// the same stage in one muted line until the first token arrives (no bar of its own).
function progress(barHost, textEl, title) {
  const job = Jobs.add(title || "Answer");
  const t0 = performance.now();
  let label = "Sending…", live = true, ntok = 0;
  let short = "";               // the window's line: brief; the details are in the job strip
  const upd = () => { if (live) textEl.innerHTML = `<span class="stage-t">${short || label} ${((performance.now() - t0) / 1000).toFixed(1)} s</span>`; };
  upd(); job.set(label);
  const tick = setInterval(upd, 100);
  return {
    stage(d) {
      label = d.text ? d.text : d.stage === "queued" ? "Waiting for the model (another answer is being written)…"
        : d.stage === "embed" ? (d.n ? `Mixing ${d.n.toLocaleString()} paper${d.n === 1 ? "" : "s"}…` : "Preparing…")
        : d.stage === "generate" ? "Writing…" : label;
      short = d.stage === "model" ? "Waiting for the model (progress at the top)…" : d.stage === "queued" ? "Waiting for the model to finish another answer…" : "";
      if (d.stage === "queued" || d.stage === "model") job.wait(label);   // its own progress is the model's job
      else job.set(label, null);
      upd();
    },
    relabel(t) { job.label(t); },
    token() {                      // the first token ends the window's status line; the job goes on
      ntok++;
      if (live) { live = false; clearInterval(tick); textEl.innerHTML = ""; }
      if (ntok % 8 === 1) job.set(`Writing… ${ntok} tokens`, null);
    },
    end(err) {
      if (live) { live = false; clearInterval(tick); textEl.innerHTML = ""; }
      if (err === "stopped") job.done("stopped"); else if (err) job.fail(err); else job.done(`${ntok} tokens in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    },
  };
}
const PRESET_NAME = { topic: "Topic", title: "Title", abstract: "Abstract", questions: "Questions" };
function jobTitle(t, what) {
  const of = t.kind === "paper" ? (t.paper ? `“${t.paper.title.slice(0, 40)}${t.paper.title.length > 40 ? "…" : ""}”` : "a paper")
    : t.kind === "box" ? `a box of ${t.rect.n.toLocaleString()} papers` : "a blank point";
  return `${what} of ${of}`;
}

let busyTimer = 0, busyCount = 0;
function startBusy() { busyCount++; if (target) target.busy = true; if (!busyTimer) busyTimer = setInterval(draw, 66); }
function stopBusy(all) {
  busyCount = all === undefined ? 0 : Math.max(0, busyCount - 1);
  if (busyCount) return;
  clearInterval(busyTimer); busyTimer = 0;
  if (target) target.busy = false;
  draw();
}

async function streamDecode(t, key, body) {
  const ac = new AbortController(); decodeAbort = ac;
  const out = $("out");
  out.innerHTML = ""; out.classList.remove("busy-cursor");
  const pr = progress($("prog-slot"), out, jobTitle(t, preset === "custom" ? "Custom prompt" : PRESET_NAME[preset] || preset));
  startBusy();
  let raw = "", info = null, err = "";
  try {
    await sse("/api/decode", body, ac.signal, {
      stage: (d) => pr.stage(d),
      info: (d) => {
        info = d;
        pr.relabel(jobTitle(t, preset === "custom" ? "Custom prompt" : PRESET_NAME[preset] || preset));
        if (t.kind === "point") { t.neighbors = d.neighbors; renderHead(); }
        else if (t.kind === "box") t.neighbors = d.neighbors;
        showInfo(d); draw();
      },
      token: (tk) => {
        pr.token();
        if (target !== t) return;
        out.classList.add("busy-cursor");
        raw += tk; out.innerHTML = md(clean(raw));
      },
    });
    t.cache.set(key, { text: raw, info });
  } catch (e) {
    err = e.name === "AbortError" ? "stopped" : e.message;
    if (e.name !== "AbortError" && target === t) out.innerHTML = `<span class="warnline">Error: ${esc(e.message)}</span>`;
  }
  pr.end(err);
  if (decodeAbort === ac) decodeAbort = null;
  out.classList.remove("busy-cursor");
  stopBusy(1);
}

// warnings + the mixed papers (point / box)
function showInfo(d) {
  if (!d) return;
  const w = [];
  if (d.neg > 0.05) w.push(`Extrapolating: negative weights sum to −${d.neg.toFixed(2)}.`);
  if (d.far > 3) w.push(`Far from any paper (${d.far.toFixed(1)}× the local spacing).`);
  $("warn").textContent = w.join(" "); $("warn").hidden = !w.length;
  if (target.kind === "paper") { $("mix").hidden = true; return; }
  const n = d.n || d.neighbors.length;
  $("mix").hidden = false;
  $("mix").querySelector("summary").textContent = `Mixed papers (${n.toLocaleString()}${d.neighbors.length < n ? `, first ${d.neighbors.length} shown` : ""})`;
  $("mix-list").innerHTML = d.neighbors.map((p) =>
    `<li data-i="${p.idx}"><span class="w${p.w < 0 ? " neg" : ""}">${p.w.toFixed(2)}</span><span>${esc(p.title)} <span class="y">(${p.year})</span></span></li>`).join("");
  $("mix-list").querySelectorAll("li").forEach((li) => (li.onclick = () => openPaper(+li.dataset.i)));
}

// What Ask talks to: a paper (with the chosen Answer-from mode), or a point's / box's blend
function chatTarget() {
  const t = target;
  if (!t) return null;
  if (t.kind === "paper") return { ids: [t.idx], mode: $("cmode").value };
  if (t.kind === "box") return { ids: t.ids, weights: t.ids.map(() => 1 / t.ids.length) };
  if (!t.neighbors.length) return null;
  return { ids: t.neighbors.map((n) => n.idx), weights: t.neighbors.map((n) => n.w) };
}

function renderChat() {
  // the decode is the first exchange of the conversation; it is shown above, not repeated here
  const skip = chat.length && chat[0].decode ? 2 : 0;
  $("chat-log").innerHTML = chat.slice(skip).map((m) => `<div class="msg ${m.role}">${md(m.content)}</div>`).join("");
}

async function sendChat() {
  const q = $("chat-in").value.trim();
  const t = target, ct = chatTarget();
  if (!q || !t) return;
  if (!ct) return flash("Wait for the point to be decoded first.");
  $("chat-in").value = "";
  if (chatAbort) chatAbort.abort();
  const hit = t.cache.get(promptKey());
  if (!chat.length && hit && hit.text) {
    chat.push({ role: "user", content: hit.info ? hit.info.prompt : "", decode: true }, { role: "assistant", content: hit.text, decode: true });
  }
  chat.push({ role: "user", content: q }, { role: "assistant", content: "" });
  renderChat();
  const msgs = chat.slice(0, -1).map(({ role, content }) => ({ role, content })), last = chat[chat.length - 1];
  const el = $("chat-log").lastElementChild;
  el.innerHTML = "<div class='slot'></div><div class='txt'></div>";
  const txt = el.querySelector(".txt");
  const pr = progress(el.querySelector(".slot"), txt, `Answer: “${q.slice(0, 40)}${q.length > 40 ? "…" : ""}”`);
  let err = "";
  $("insp-body").scrollTop = $("insp-body").scrollHeight;
  const ac = new AbortController(); chatAbort = ac;
  startBusy();
  try {
    await sse("/api/chat", { ids: ct.ids, weights: ct.weights, messages: msgs, mode: ct.mode || "adapter" }, ac.signal, {
      stage: (d) => pr.stage(d),
      token: (tk) => {
        pr.token(); txt.classList.add("busy-cursor");
        last.content += tk; txt.innerHTML = md(last.content);
        const b = $("insp-body"); if (b.scrollHeight - b.scrollTop - b.clientHeight < 80) b.scrollTop = b.scrollHeight;
      },
      text: (v) => { last.content = v; txt.innerHTML = md(last.content); },
    });
  } catch (e) {
    err = e.name === "AbortError" ? "stopped" : e.message;
    if (e.name !== "AbortError" && target === t) { last.content += `\n\n[error: ${e.message}]`; txt.textContent = last.content; }
  }
  pr.end(err); txt.classList.remove("busy-cursor");
  if (chatAbort === ac) chatAbort = null;
  stopBusy(1);
}

// a short message in the window (or a new floating note when no window is open)
function flash(msg) {
  if (!$("insp").hidden) { $("warn").textContent = msg; $("warn").hidden = false; return; }
  const h = $("hint"); h.textContent = msg; h.hidden = false;
  setTimeout(() => (h.hidden = true), 3000);
}

// ------------------------------------------------------------------ utils
// Server-sent events over a POST. Named events go to on[name]; unnamed data lines are tokens.
async function sse(url, body, signal, on) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let k;
    while ((k = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, k); buf = buf.slice(k + 2);
      let ev = "token", data = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event: ")) ev = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (ev === "done") { if (on.done) on.done(); return; }
      const v = JSON.parse(data);
      if (ev === "error") throw new Error(v);
      if (on[ev]) on[ev](v);
    }
  }
}

function md(s) {
  if (window.marked && window.DOMPurify) return DOMPurify.sanitize(marked.parse(s));
  return esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
}
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

init().catch(loadFailed);
