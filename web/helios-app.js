// Idea Atlas on Helios Web (https://heliosweb.io): Helios draws the map (WebGPU, or WebGL2), its density
// layer contrasts two sets of papers, and its panels (colours, sizes, legends, camera) stay available.
// What Helios does not have is added here: the package (package.js: positions, search, paper texts, codes),
// the model (model.js: decoding and chat on the viewer's GPU), decoding a blank point or a box, the
// region names, and the job strip (jobs.js).
//
// window.atlas is a small scripting surface (set A/B, compare, open a paper, decode) for the console or an
// agent driving the page.
import HeliosNetwork, { AttributeType } from "helios-network";
import { Helios, HeliosUI, EVENTS } from "helios-web";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const qs = new URLSearchParams(location.search);

// ------------------------------------------------------------------ the windows over the page
// .veil: how to use, how it works, compare. One is open at a time; while it is open the page behind
// takes no clicks or keys (inert), and closing gives the focus back to where it was. This is set up before
// the package loads, so the two help links work, and the first visit shows "how to use", during the wait.
const SEEN = "atlas-guide-seen";   // set by "Don't show this again"
const seen = () => { try { return !!localStorage.getItem(SEEN); } catch (e) { return false; } };   // no storage: not seen
let veilFrom = null;
function closeVeil() {
  const v = document.querySelector(".veil:not([hidden])");
  if (!v) return false;
  if (v.id === "guide") try { $("guide-never").checked ? localStorage.setItem(SEEN, "1") : localStorage.removeItem(SEEN); } catch (e) { /* no storage */ }
  v.hidden = true; $("app").inert = false;
  veilFrom?.focus?.(); veilFrom = null;
  return true;
}
function openVeil(id, focus = "[data-close]") {
  const from = veilFrom || document.activeElement;
  closeVeil();
  if (id === "guide") { $("guide-never").checked = seen(); showStep(0); }
  veilFrom = from; $(id).hidden = false; $("app").inert = true;
  $(id).querySelector(id === "guide" ? ".veil-go" : focus)?.focus();
}
let veilDown = null;   // a click closes only if it also started on the veil (not a text selection that ends there)
document.addEventListener("pointerdown", (e) => { veilDown = e.target; });
document.addEventListener("click", (e) => {
  const v = e.target.closest?.(".veil");
  if (v && (e.target.closest("[data-close]") || e.target === v && veilDown === v)) closeVeil();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && closeVeil()) e.stopImmediatePropagation(); });
// how to use: one step at a time, each with a screen recording (loaded when its step, or the one before, shows)
const steps = [...document.querySelectorAll("#guide .step")];
let stepK = 0;
function showStep(k) {
  stepK = Math.max(0, Math.min(steps.length - 1, k));
  steps.forEach((el, i) => {
    el.hidden = i !== stepK;
    const img = el.querySelector("img[data-src]");
    if (img && i <= stepK + 1) { img.src = img.dataset.src; img.removeAttribute("data-src"); }
  });
  $("guide-n").textContent = `${stepK + 1} / ${steps.length}`;
  $("guide-back").disabled = stepK === 0;
  $("guide-next").textContent = stepK === steps.length - 1 ? "Start" : "Next";
}
$("guide-next").onclick = () => (stepK === steps.length - 1 ? closeVeil() : showStep(stepK + 1));
$("guide-back").onclick = () => showStep(stepK - 1);
document.addEventListener("keydown", (e) => {
  if ($("guide").hidden || e.target.closest?.("input, textarea, select")) return;
  if (e.key === "ArrowRight") { e.preventDefault(); $("guide-next").click(); }
  if (e.key === "ArrowLeft") { e.preventDefault(); showStep(stepK - 1); }
});
// the model downloads while the guide is read: it starts now (not after the atlas opens), and the
// guide shows how far it is
function guideModel() {
  const st = window.AtlasModel?.state, el = $("guide-model");
  if (!st) { el.hidden = true; return; }
  const gb = (x) => (x / 1e9).toFixed(2);
  el.hidden = false;
  el.innerHTML = st.phase === "download" && st.total
    ? `Downloading the language model while you read (only the first time): ${gb(st.got)} / ${gb(st.total)} GB<span class="gm-bar"><span style="width:${(100 * st.got / st.total).toFixed(1)}%"></span></span>`
    : st.phase === "init" ? "Starting the language model on your GPU…"
    : st.phase === "ready" ? "The language model is ready on your GPU."
    : st.phase === "error" ? "The language model cannot run in this browser (it needs WebGPU, as in a recent Chrome). The map, search and conditions still work."
    : "The language model (about 2 GB) downloads while you read.";
}
if (window.AtlasModel) { window.AtlasModel.on(guideModel); window.AtlasModel.start().catch(() => {}); }
guideModel();
$("guide-open").onclick = () => openVeil("guide");
$("how-open").onclick = () => openVeil("how");
if (!seen()) openVeil("guide");

// ------------------------------------------------------------------ the package
if (!(await window.atlasReady)) throw new Error("this page reads a package; the server app is at /");
const P = window.atlasPackage, N = P.N, GX = P.grid.X, GY = P.grid.Y;
const META = await (await fetch("/api/meta")).json();
$("field").textContent = P.man.field;
document.title = `Idea Atlas · ${P.man.field}`;

// Broad Scopus/ASJC fields folded into 8 colour groups; colours from seaborn "deep", warm-leaning, no green
const FIELD_GROUPS = [
  ["Computer science", "#DD8452", ["Computer Science", "Decision Sciences"]],
  ["Mathematics", "#8172B3", ["Mathematics"]],
  ["Physics, materials & chemistry", "#4C72B0", ["Physics and Astronomy", "Materials Science", "Chemistry"]],
  ["Engineering & energy", "#CCB974", ["Engineering", "Energy", "Chemical Engineering"]],
  ["Life & environmental sciences", "#937860", ["Biochemistry, Genetics and Molecular Biology", "Agricultural and Biological Sciences",
    "Immunology and Microbiology", "Pharmacology, Toxicology and Pharmaceutics", "Veterinary", "Environmental Science", "Earth and Planetary Sciences"]],
  ["Medicine & health", "#C44E52", ["Medicine", "Nursing", "Health Professions", "Dentistry"]],
  ["Neuroscience & psychology", "#DA8BC3", ["Neuroscience", "Psychology"]],
  ["Social sciences, economics & business", "#9E4A6B", ["Social Sciences", "Economics, Econometrics and Finance",
    "Business, Management and Accounting", "Arts and Humanities"]],
];
const SUBS = META.subfields || [];
const groupOf = new Map(); FIELD_GROUPS.forEach(([, , fs], g) => fs.forEach((f) => groupOf.set(f, g)));
const useGroups = SUBS.filter((x) => groupOf.has(x)).length >= SUBS.length / 2;
// category id per subfield index; the dictionary and colours per category id
const FIELDS = useGroups ? [...FIELD_GROUPS.map(([n, c]) => [n, c]), ["Other", "#BDB6AC"]]
  : SUBS.map((n, k) => [n, `hsl(${(k * 137.5) % 360} 55% 48%)`]);
const fieldOfSub = SUBS.map((n, k) => (useGroups ? (groupOf.has(n) ? groupOf.get(n) : FIELD_GROUPS.length) : k));

// map coordinates (package units, about ±1) -> Helios world units: wide enough that unit-sized dots
// leave the dense regions readable
let cx = 0, cy = 0, ext = 0;
{
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < N; i++) { x0 = Math.min(x0, GX[i]); x1 = Math.max(x1, GX[i]); y0 = Math.min(y0, GY[i]); y1 = Math.max(y1, GY[i]); }
  cx = (x0 + x1) / 2; cy = (y0 + y1) / 2; ext = Math.max(x1 - x0, y1 - y0);
}
const S = (6 * Math.sqrt(N)) / ext;
const toWorld = (x, y) => [(x - cx) * S, (y - cy) * S];
const fromWorld = (wx, wy) => [wx / S + cx, wy / S + cy];

const job = Jobs.add("Drawing the map with Helios");
const net = await HeliosNetwork.create({ directed: false });
net.addNodes(N);
// One invisible edge: with no edges at all, helios-network 0.10 has no edge buffers to hand the renderer
// and every frame fails ("attribute buffer lookup ... during buffer access").
net.addEdges([[0, 1]]);
net.defineNodeAttribute("_helios_visuals_position", AttributeType.Float, 3);
for (const a of ["year", "citations", "embedded", "A", "B", "rank"]) net.defineNodeAttribute(a, AttributeType.Float);
net.defineNodeAttribute("field", AttributeType.Category);
net.setNodeAttributeCategoryDictionary("field", FIELDS.map(([label], id) => ({ id, label })));   // before the codes
let yMin = 9999, yMax = 0;
let ord;   // paper indices, most prominent first (rank order)
net.withBufferAccess(() => {
  const pos = net.getNodeAttributeBuffer("_helios_visuals_position").view;
  const yr = net.getNodeAttributeBuffer("year").view, ci = net.getNodeAttributeBuffer("citations").view;
  const em = net.getNodeAttributeBuffer("embedded").view, fd = net.getNodeAttributeBuffer("field").view;
  for (let i = 0; i < N; i++) {
    const [x, y] = toWorld(GX[i], GY[i]);
    pos[3 * i] = x; pos[3 * i + 1] = y; pos[3 * i + 2] = 0;
    const Y = P.year[i];
    yr[i] = Y || NaN;
    if (Y) { yMin = Math.min(yMin, Y); yMax = Math.max(yMax, Y); }
    ci[i] = Math.log10(1 + P.cites[i]);
    em[i] = P.coded[i];
    fd[i] = fieldOfSub[P.sub[i]] ?? FIELDS.length - 1;
  }
  // rank: most prominent first (the package's zoom level, then citations); the Dots slider shows rank < n
  const pv = new DataView(P.pts.buffer, P.pts.byteOffset), lev = new Uint8Array(N);
  for (let i = 0; i < N; i++) lev[i] = pv.getUint8(12 * i + 8);
  ord = new Uint32Array(N).map((_, i) => i).sort((a, b) => lev[a] - lev[b] || P.cites[b] - P.cites[a]);
  const rk = net.getNodeAttributeBuffer("rank").view;
  for (let r = 0; r < N; r++) rk[ord[r]] = r;
});
// the slider and the year colours start here (older papers: the first colour); per atlas: the
// package's entry in config.js (catalog.json) may set yearMin, else 1999 (network science)
const pkgConf = ((window.ATLAS_CONFIG || {}).packages || []).find((c) => c.field === P.man.field) || {};
yMin = Math.max(yMin, pkgConf.yearMin ?? 1999);

const helios = new Helios(net, {
  // plain alpha blending: Helios' default "weighted" mode (where the GPU supports it) draws the nodes
  // afterwards as premultiplied colour, which turns translucent dots nearly white
  transparencyModeEdges: "alpha",
  container: $("helios"),
  mode: "2d",
  layout: { type: "static" },
  renderer: qs.get("renderer") || "webgl",   // WebGPU drew nothing in headless Chrome here; ?renderer=webgpu to try it
  background: [0.992, 0.984, 0.969, 1],
  storage: false,
  ui: false,
  startup: { layoutIterations: 0, layoutDurationMs: 0 },
});
await helios.ready;
window.helios = helios;
helios.edgeMapper.channel("opacity").constant(0).done();
helios.nodeOpacityScale?.(0.6);
try {   // no Helios labels (they show node numbers): titles are in the tooltip and the window
  helios.labels({ enabled: false });
  helios.getBehavior("hover")?.update({ hoverLabel: false });
  helios.getBehavior("labels")?.clearHoverPolicy?.({ silent: true });
} catch (e) { console.warn("labels", e); }
helios.edgeMapper.channel("width").constant(0).done();
const nm = helios.nodeMapper;
// year: plasma, cut before its pale yellow end (the paper is cream); size: log citations
const hex = (c) => { const e = document.createElement("i"); e.style.color = c; document.body.appendChild(e);
  const v = getComputedStyle(e).color.match(/\d+/g).slice(0, 3).map(Number); e.remove(); return [...v.map((x) => x / 255), 1]; };
let colourMode = "field";
function colourBy(mode) {
  colourMode = mode;
  if (mode === "grey") nm.channel("color").constant(GREY).done();
  else if (mode === "year") nm.channel("color").from("year").colormap("d3:interpolatePlasma", { domain: [yMin, yMax + (yMax - yMin) * 0.15], clamp: true }).default([0.75, 0.75, 0.75, 1]).done();
  else nm.channel("color").from("field").categorical(FIELDS.map((_, id) => id), FIELDS.map(([, c]) => hex(c))).default([0.75, 0.75, 0.75, 1]).done();
  document.querySelectorAll("#colour button").forEach((b) => b.classList.toggle("on", b.dataset.c === mode));
  styleMarked();
}
let colourBefore = null;      // the colouring to return to when the comparison is turned off
const GREY = [0.60, 0.57, 0.52, 1];   // warm grey on the cream paper (a little darker: the dots are translucent)
// the dots are a little translucent, so where they pile up the map reads darker (marked papers stay opaque)
const DOT_ALPHA = 0.6;
let markMul = 1.6;
const markedStyle = () => colourMode === "grey"
  // one grey map: the marked papers turn brick red (#B14434), so they stand out at a glance
  ? { ...MARKED_STYLE, sizeMul: markMul, colorMul: [0, 0, 0, 1], colorAdd: [0.694, 0.267, 0.204, 0] }
  : { ...MARKED_STYLE, sizeMul: markMul };
function styleMarked() {
  try { const st = markedStyle(); helios.nodeStateStyle("SELECTED", st); helios.nodeStateStyle("HIGHLIGHTED", st); }
  catch (e) { console.warn("state style", e); }
}
document.querySelectorAll("#colour button").forEach((b) => (b.onclick = () => colourBy(b.dataset.c)));

// ------------------------------------------------------------------ selected / highlighted dots
// Helios' nodeState(ids, state) sets those ids only; earlier ones are taken off here. While anything is
// marked, the other dots are washed out to a pale grey (they still draw the map's shape) and the marked
// ones keep their full colour, larger, so it is clear which papers they are.
const MARKED_STYLE = { sizeMul: 1.6, opacityMul: 1, outlineMul: 1.4, discard: false, forceMaxAlpha: true, colorMul: [0.8, 0.8, 0.8, 1], colorAdd: [0, 0, 0, 0] };
colourBy(["field", "year"].includes(qs.get("colour")) ? qs.get("colour") : "grey");   // grey by default
const marked = { SELECTED: [], HIGHLIGHTED: [] };
function mark(ids, st) {
  if (marked[st].length) helios.nodeState(marked[st], st, { mode: "remove" });
  marked[st] = Array.from(ids || []);
  if (marked[st].length) helios.nodeState(marked[st], st, { mode: "add" });
  // many marked papers: smaller marks, or a big set covers the whole map in one colour
  const n = marked.SELECTED.length + marked.HIGHLIGHTED.length, mul = n > 50000 ? 0.9 : n > 10000 ? 1.1 : n > 2000 ? 1.3 : 1.6;
  if (mul !== markMul) { markMul = mul; styleMarked(); }
  const any = marked.SELECTED.length + marked.HIGHLIGHTED.length > 0;
  try {
    helios.nodeNoStateStyle(any
      ? { sizeMul: 0.9, opacityMul: 1, outlineMul: 0, discard: false, colorMul: [0, 0, 0, 1], colorAdd: [0.72, 0.69, 0.64, 0] }
      : { sizeMul: 1, opacityMul: 1, outlineMul: 1, discard: false, colorMul: [1, 1, 1, 1], colorAdd: [0, 0, 0, 0] });
  } catch (e) { console.warn("style", e); }
}

// ------------------------------------------------------------------ the bar: years, dots, colour
// Years: the map as it was up to a year (Helios filter on "year"; the comparison is cut too).
// Dots: how many papers are drawn, most prominent first (filter on "rank"); the comparison uses all.
let yearCut = yMax, dotCount = N, playT = 0;
const yLo = Math.max(yMin, 1970);
const yearT = $("year-t"), ptsT = $("pts-t");
yearT.min = yLo; yearT.max = yMax; yearT.value = yMax;
const PMIN = Math.min(2000, N);
const dotsOf = (v) => Math.round(PMIN * Math.pow(N / PMIN, v / 1000));      // log scale
const valOf = (n) => Math.round((1000 * Math.log(Math.max(PMIN, n) / PMIN)) / Math.log(N / PMIN));
ptsT.value = 1000;
// Helios' setGraphFilter ignores "nodeRules" (0.10.9: only nodeQuery & co. are read), so the filter is a query.
// The dots are the most prominent n among the papers up to the year: the rank cut-off is where n of them are in.
function applyFilter() {
  const terms = [];
  if (yearCut < yMax) terms.push(`year <= ${yearCut}`);
  if (dotCount < N) {
    let cut = N;
    if (yearCut < yMax) {
      let c = 0;
      for (let r = 0; r < N; r++) if (P.year[ord[r]] <= yearCut && ++c >= dotCount) { cut = r + 1; break; }
    } else cut = dotCount;
    if (cut < N) terms.push(`rank < ${cut}`);
  }
  try {
    if (terms.length) helios.setGraphFilter({ nodeQuery: terms.join(" AND "), scope: "render" });
    else helios.clearGraphFilter();
  } catch (e) { console.warn("filter", e); }
  $("year-l").textContent = yearCut >= yMax ? "all years" : yearCut;
  $("pts-l").textContent = dotCount >= N ? `all ${N.toLocaleString()}` : dotCount.toLocaleString();
  yearT.value = yearCut; ptsT.value = valOf(dotCount);
}
let cmpTimer = 0;
function setYear(y, { recompare = true } = {}) {
  yearCut = y == null || y === "all" ? yMax : Math.max(yLo, Math.min(yMax, Math.round(+y)));
  applyFilter();
  if (recompare && comparing) { clearTimeout(cmpTimer); cmpTimer = setTimeout(compare, 120); }
}
function setDots(n) { dotCount = Math.max(PMIN, Math.min(N, Math.round(n <= 1 ? n * N : n))); applyFilter(); }
yearT.oninput = () => setYear(+yearT.value);
ptsT.oninput = () => setDots(dotsOf(+ptsT.value));
function stopPlay() { clearInterval(playT); playT = 0; $("play").textContent = "▶"; }
$("play").onclick = () => {
  if (playT) return stopPlay();
  if (yearCut >= yMax) setYear(yLo);
  $("play").textContent = "❚❚";
  playT = setInterval(() => { if (yearCut >= yMax) return stopPlay(); setYear(yearCut + 1); }, 450);
};
applyFilter();
nm.channel("size").from("citations").linear([0, 3.5], [3, 16]).done();
helios.frameNetwork({ animate: false, paddingRatio: 0.12 });   // room for the legend in the corner
job.done(`${N.toLocaleString()} papers (${helios.renderer?.device?.type || helios.renderer?.constructor?.name || "renderer"})`);

// Helios' own panels: colours and sizes (Mappers, which also holds the density controls), legends, camera
const ui = new HeliosUI({ helios, theme: "light", allowDrag: true });
// ?panels=1 adds them (they are many controls, each changed with Apply; the page sets what matters)
if (qs.get("panels") === "1") {
  for (const make of ["createMappersPanel", "createLegendsPanel", "createCameraPanel"]) {
    try { ui[make]({ dock: "right" }); } catch (e) { console.warn(make, e); }
  }
}
// compare by hand: a window over the page (#manual), opened from the side column
$("manual-open").onclick = () => openVeil("manual", "#manual .set .q");
// a comparison started: close the window to show the map
$("manual").addEventListener("click", (e) => { if (e.target.closest("#cmp-go, #cmp-swap, #cmp-presets button")) setTimeout(closeVeil, 0); });
// the paper / point / box window floats next to what was clicked (placeInsp), not in a dock
const insp = $("insp");
$("stage").appendChild(insp);
insp.hidden = true;
// legends: both bottom-right, on a light panel, in the page's serif (Helios puts the year bar top-left,
// on the map)
try {
  helios.legends({ placements: { nodeColor: "bottom-right", density: "bottom-right" }, showPanel: false, panelOpacity: 0, textOutline: true, textOutlineWidth: 3,
    continuousHeight: 90, fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--serif") || "Georgia, serif", fontSize: 11 });
} catch (e) { console.warn("legends", e); }
window.heliosUI = ui;

// ------------------------------------------------------------------ screen <-> map
function mat4Inv(m) {
  const a = m, o = new Float64Array(16);
  const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4];
  const b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
  const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12];
  const b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
  const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
  o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d;
  o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
  o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d;
  o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
  o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d;
  o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
  o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d;
  o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d;
  return o;
}
const mul = (m, v) => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
function viewProj() {
  const cam = helios.renderer.camera;
  cam.updateMatrices();
  return cam.viewProjectionMatrix;
}
const stageRect = () => $("helios").getBoundingClientRect();
// a point on the screen (px from the map's corner) -> package coordinates (the plane z = 0)
function screenToMap(px, py) {
  const r = stageRect(), inv = mat4Inv(viewProj());
  const nx = (2 * px) / r.width - 1, ny = 1 - (2 * py) / r.height;
  const p0 = mul(inv, [nx, ny, 0, 1]), p1 = mul(inv, [nx, ny, 1, 1]);
  const a = p0.map((v) => v / p0[3]), b = p1.map((v) => v / p1[3]);
  const t = Math.abs(b[2] - a[2]) < 1e-12 ? 0 : -a[2] / (b[2] - a[2]);
  return fromWorld(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]));
}
function mapToScreen(x, y, M = viewProj()) {
  const r = stageRect(), [wx, wy] = toWorld(x, y), c = mul(M, [wx, wy, 0, 1]);
  return [((c[0] / c[3] + 1) / 2) * r.width, ((1 - c[1] / c[3]) / 2) * r.height];
}

// ------------------------------------------------------------------ overlay: region names, the target
const ov = $("overlay"), ctx = ov.getContext("2d");
const REGIONS = P.zip.has("regions.json") ? (await P.zip.json("regions.json")).sort((a, b) => b.n - a.n) : [];
let target = null, raf = 0;
const SERIF = getComputedStyle(document.documentElement).getPropertyValue("--serif") || "Georgia, serif";
const INK = getComputedStyle(document.documentElement).getPropertyValue("--ui-dark").trim() || "#5E4B39";   // region names: the UI's dark brown, not black
function drawOverlay() {
  raf = 0;
  const r = stageRect(), dpr = devicePixelRatio || 1;
  if (ov.width !== Math.round(r.width * dpr) || ov.height !== Math.round(r.height * dpr)) {
    ov.width = Math.round(r.width * dpr); ov.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  const M = viewProj();
  if (contrast) {                      // the contrast image spans [X0, X0+ext] x [Y0, Y0+ext] of the map
    // under it, the papers the contrast was computed from, in their set's colour (A deep blue, B yellow)
    if (cmpDots) {
      const [ox, oy] = mapToScreen(0, 0, M), [ux, uy] = mapToScreen(1, 0, M), [vx, vy] = mapToScreen(0, 1, M);
      const ax = ux - ox, ay = uy - oy, bx = vx - ox, by = vy - oy;   // the map is flat: screen = affine of (x, y)
      for (const [ids, col] of [[cmpDots.b, "rgba(200,169,0,.75)"], [cmpDots.a, "rgba(18,53,112,.75)"]]) {
        if (!ids) continue;
        const d = ids.length > 20000 ? 1.6 : ids.length > 3000 ? 2.2 : 3, h = d / 2;
        ctx.fillStyle = col; ctx.beginPath();
        for (let k = 0; k < ids.length; k++) {
          const i = ids[k], x = ox + ax * GX[i] + bx * GY[i], y = oy + ay * GX[i] + by * GY[i];
          if (x < -2 || y < -2 || x > r.width + 2 || y > r.height + 2) continue;
          ctx.rect(x - h, y - h, d, d);
        }
        ctx.fill();
      }
    }
    const [l, t] = mapToScreen(X0, Y0 + ext, M), [rr, bb] = mapToScreen(X0 + ext, Y0, M);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = cmpDots ? 0.8 : 1;
    ctx.drawImage(contrast, l, t, rr - l, bb - t);
    ctx.globalAlpha = 1;
  }
  // region names: the level whose regions are about 150-400 px apart at this zoom
  if (REGIONS.length && showRegions && !sax) {   // region names belong to the map's own layout
    const [ax] = mapToScreen(0, 0, M), [bx] = mapToScreen(0.1, 0, M), pxPerUnit = Math.abs(bx - ax) * 10;
    const levels = [...new Set(REGIONS.map((g) => g.level))].sort();
    let level = levels[0];
    for (const L of levels) { const n = REGIONS.filter((g) => g.level === L).length; if (pxPerUnit / Math.sqrt(n) > 140) level = L; }
    ctx.font = `700 13px ${SERIF}`; ctx.textBaseline = "middle"; ctx.textAlign = "center"; ctx.lineJoin = "round";
    const boxes = [];
    for (const g of REGIONS) {
      if (g.level !== level || !g.label) continue;
      const [a, b] = mapToScreen(g.x, g.y, M);
      if (a < 0 || b < 10 || a > r.width || b > r.height - 10) continue;
      const w = ctx.measureText(g.label).width, bb = [a - w / 2 - 4, b - 9, a + w / 2 + 4, b + 9];
      if (boxes.some((o) => !(bb[2] < o[0] || bb[0] > o[2] || bb[3] < o[1] || bb[1] > o[3]))) continue;
      boxes.push(bb);
      ctx.lineWidth = 5; ctx.strokeStyle = "rgba(253,251,247,.9)"; ctx.strokeText(g.label, a, b);
      ctx.fillStyle = INK; ctx.fillText(g.label, a, b);
    }
  }
  if (target && target.kind === "point") {
    const [a, b] = mapToScreen(target.x, target.y, M);
    ctx.strokeStyle = "#B14434"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(a, b, 9, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(a - 14, b); ctx.lineTo(a - 5, b); ctx.moveTo(a + 5, b); ctx.lineTo(a + 14, b);
    ctx.moveTo(a, b - 14); ctx.lineTo(a, b - 5); ctx.moveTo(a, b + 5); ctx.lineTo(a, b + 14); ctx.stroke();
  }
  if (target && target.kind === "box") {       // the loop that was drawn, following the map
    ctx.strokeStyle = "#B14434"; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); ctx.lineJoin = "round";
    ctx.beginPath();
    target.poly.forEach(([x, y], k) => { const [a, b] = mapToScreen(x, y, M); if (k) ctx.lineTo(a, b); else ctx.moveTo(a, b); });
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
  }
  if (ann.length) drawAnnotations(M, r);
}
let showRegions = true;
let sax = null;      // {x, y, report} while the papers sit on semantic axes (below)
let ann = [], layoutVer = 0;   // the agent's marks on the map (frames, labels, arrows; below); layoutVer: the papers moved
const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { drawOverlay(); placeInsp(); }); };
helios.on(EVENTS.CAMERA_MOVE, redraw);
helios.on(EVENTS.RESIZE, redraw);
helios.on(EVENTS.AFTER_RENDER, redraw);
redraw();

// ------------------------------------------------------------------ the two sets and the density contrast
const KINDS = { words: "Topic", titles: "Title", author: "Author", years: "Years", selection: "Box", all: "All papers" };
const PH = { words: 'a topic, e.g. epidemic', titles: "words in titles", author: "a name", years: "e.g. 2015-2025", selection: "(the box on the map)", all: "" };
const yNow = Math.min(yMax, new Date().getFullYear());
const sets = { A: { kind: "words", q: "", ids: null }, B: { kind: "words", q: "", ids: null } };
let lastBox = null;     // all papers in the last box (for "Box")
for (const el of document.querySelectorAll("#cmp .set")) {
  const s = el.dataset.s, kind = el.querySelector(".kind"), q = el.querySelector(".q");
  // Years: two year boxes (either may stay empty: "up to" / "from") instead of typing "1990-2005"
  const yrs = el.querySelector(".yrs"), y0 = el.querySelector(".y0"), y1 = el.querySelector(".y1");
  for (const y of [y0, y1]) { y.min = yLo; y.max = yMax; }
  y0.placeholder = yLo; y1.placeholder = yNow;
  const fromYears = () => { sets[s].q = y0.value || y1.value ? `${y0.value}-${y1.value}` : ""; sets[s].label = null; };
  // no "Box" to pick by hand (a box set by the chat still shows, as a hidden option)
  kind.innerHTML = Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${k === "selection" ? " hidden" : ""}>${v}</option>`).join("");
  const sync = () => {
    kind.value = sets[s].kind; q.value = sets[s].q; q.disabled = sets[s].kind === "selection" || sets[s].kind === "all";
    const isY = sets[s].kind === "years";
    q.hidden = isY; yrs.hidden = !isY;
    if (isY) { const m = (yearsFromText(sets[s].q || "") || "-").split("-"); y0.value = m[0]; y1.value = m[1]; }
    q.placeholder = s === "B" && sets[s].kind === "words" ? "another topic, or empty = all papers" : PH[sets[s].kind];
  };
  sets[s].sync = sync; sync();
  kind.onchange = () => { sets[s].kind = kind.value; if (kind.value === "selection" || kind.value === "all") sets[s].q = ""; sync(); };
  q.oninput = () => { sets[s].q = q.value; sets[s].label = null; };
  q.onkeydown = (e) => { if (e.key === "Enter") { sets[s].q = q.value; compare(); } };
  for (const y of [y0, y1]) { y.oninput = fromYears; y.onkeydown = (e) => { if (e.key === "Enter") { fromYears(); compare(); } }; }
}

// What a set can be, as text: the agent writes these and the panel accepts them too.
//   "epidemic" (topic words) · "years 1990-2005" · "years -1989" · "years 2010-" · "before 1990" · "after 1990"
//   "1990s" · "author Barabasi" · "title small world" · "box" · "all papers"
const SET_GRAMMAR = `"TOPIC WORDS" | "before YEAR" | "after YEAR" | "years FROM-TO" | "author NAME" | "title WORDS" | "box" (the box drawn on the map) | "all papers"`;
function yearsFromText(t) {
  t = t.trim().toLowerCase().replace(/^(papers?|research|work)\s+(published\s+)?/, "").replace(/^(in|from the)\s+(?=\d{4}s$)/, "");
  let m;
  if ((m = t.match(/^(?:years?\s+)?(\d{4})?\s*[-–—]\s*(\d{4})?$/)) && (m[1] || m[2])) return `${m[1] || ""}-${m[2] || ""}`;
  if ((m = t.match(/^(?:years?\s+|in\s+)?(\d{4})$/))) return `${m[1]}-${m[1]}`;
  if ((m = t.match(/^(?:years?\s+)?(?:from\s+)?(\d{4})\s+(?:to|until|through)\s+(\d{4})$/))) return `${m[1]}-${m[2]}`;
  if ((m = t.match(/^(?:the\s+)?(\d{3})0s$/))) return `${m[1]}0-${m[1]}9`;
  if ((m = t.match(/^(?:years?\s+)?(?:before|pre|prior to|earlier than)[\s-]*(\d{4})$/))) return `-${+m[1] - 1}`;
  if ((m = t.match(/^(?:years?\s+)?(?:until|up to|upto|to|through|till|by)\s+(\d{4})$/))) return `-${m[1]}`;
  if ((m = t.match(/^(?:years?\s+)?(?:after|post|later than)[\s-]*(\d{4})$/))) return `${+m[1] + 1}-`;
  if ((m = t.match(/^(?:years?\s+)?(?:since|from|starting)\s+(\d{4})$/))) return `${m[1]}-`;
  return null;
}
// a set definition from what was written: an object {kind, q}, or text in SET_GRAMMAR; an unreadable
// set throws, saying what is expected (the agent then gets that message back)
function readSet(x) {
  if (x && typeof x === "object") {
    const kind = String(x.kind || "words").toLowerCase(), q = String(x.q ?? x.value ?? "");
    if (kind === "words" || kind === "topic") return readSet(q);
    if (kind === "years" || kind === "year") return readSet(/^\s*years?\b/i.test(q) ? q : "years " + q);
    if (kind in KINDS) return { kind, q };
    throw new Error(`a set's kind is one of ${Object.keys(KINDS).join(", ")} (got “${kind}”)`);
  }
  const t = String(x ?? "").trim(), lo = t.toLowerCase();
  if (!t || /^(all|all papers|everything|every paper|the rest|others?)$/.test(lo)) return { kind: "all", q: "" };
  if (/^(the\s+)?(box|selection|selected|drawn box)$/.test(lo)) return { kind: "selection", q: "" };
  let m;
  if ((m = t.match(/^(?:author|by|papers by)[:\s]+(.+)$/i))) return { kind: "author", q: m[1].trim() };
  if ((m = t.match(/^(?:title|titles)[:\s]+(.+)$/i))) return { kind: "titles", q: m[1].trim() };
  const y = yearsFromText(t);
  if (y) return { kind: "years", q: y };
  if (/^years?\b/i.test(t) || /\b(before|after|since|until)\s+\d{4}\b/i.test(t))
    throw new Error(`years: write e.g. “years 1990-2005”, “years -1989” or “years 2010-” (got “${t}”)`);
  if ((m = t.match(/^(?:topic|words)[:\s]+(.+)$/i))) return { kind: "words", q: m[1].trim() };
  return { kind: "words", q: t };
}

// "A or B" inside one condition: the papers of either (one step); "A and B" for authors: papers by both
async function members(def, isB) {
  const q0 = String(def.q || "");
  if (def.kind !== "years" && /\s(or|OR|\|)\s/.test(q0)) {
    const parts = q0.split(/\s+(?:or|OR|\|)\s+/).map((t) => t.trim()).filter(Boolean), labels = [];
    const U = new Set();
    for (const t of parts) { const d = { kind: def.kind, q: t }; for (const i of (await members(d, isB)) || []) U.add(i); labels.push(d.label || t); }
    def.label = labels.join(" or ");
    return [...U];
  }
  if (def.kind === "author" && /\s(and|AND|&)\s/.test(q0)) {
    const parts = q0.split(/\s+(?:and|AND|&)\s+/).map((t) => t.trim()).filter(Boolean), labels = [];
    let S = null;
    for (const t of parts) { const d = { kind: "author", q: t }, ids = await members(d); labels.push(d.label || t); const T = new Set(ids); S = S === null ? [...T] : S.filter((i) => T.has(i)); }
    def.label = labels.join(" and ");
    return S || [];
  }
  if (def.kind === "words" && def.q && yearsFromText(def.q)) {   // "before 1990" typed as a topic is a span of years
    Object.assign(def, { kind: "years", q: yearsFromText(def.q) }); def.sync?.();
  }
  const q = (def.q || "").trim();
  if (def.kind === "all" || (isB && !q && def.kind !== "selection")) return null;   // null = every paper
  if (def.kind === "selection") {
    if (!lastBox) throw new Error("draw a loop on the map first (hold shift and drag around the papers)");
    return lastBox;
  }
  if (def.kind === "years") {
    const m = q.match(/^(\d{4})?\s*[-–—]\s*(\d{4})?$/) || q.match(/^(\d{4})$/);
    if (!m) throw new Error(`years: write e.g. 1990-2005, -2000 or 2010- (got “${q}”)`);
    const a = +(m[1] || 0), b = +(m[2] || (m.length === 2 ? m[1] : 9999)) || 9999;
    const ids = [];
    for (let i = 0; i < N; i++) if (P.year[i] >= a && P.year[i] <= b) ids.push(i);
    return ids;
  }
  if (!q) throw new Error(`${KINDS[def.kind]}: type something to match`);
  if (def.kind === "words" || def.kind === "titles") {
    return Jobs.track(`Finding papers: ${KINDS[def.kind].toLowerCase()} “${q}”`,
      fetch(`/api/${def.kind === "words" ? "word_ids" : "title_ids"}?q=${encodeURIComponent(q)}`).then((r) => r.json()), { quiet: 400 });
  }
  if (def.kind === "author") {
    // def.id: a person picked from a list (several people can share a name); else the best name match
    const id = def.id ?? (await (await fetch(`/api/authors?q=${encodeURIComponent(q)}`)).json())[0]?.id;
    if (id == null) throw new Error(`no author matches “${q}”`);
    const a = await (await fetch(`/api/author/${id}`)).json();
    def.label = a.name;
    return a.idx;
  }
  throw new Error(`unknown kind ${def.kind}`);
}
const filterName = (f) => f.name;
const yearsName = (q) => { const [a, b] = q.split("-"); return !a ? `up to ${b}` : !b ? `${a} on` : a === b ? a : `${a}–${b}`; };
const nameOf = (def) => def.kind === "years" && def.q.includes("-") ? `papers ${yearsName(def.q)}` : def.kind === "all" || (def.kind === "words" && !def.q) ? "all papers" : def.kind === "words" ? `“${def.q}”` : def.kind === "selection" ? "the box" : def.kind === "author" && def.label ? def.label : `${KINDS[def.kind].toLowerCase()} ${def.q}`;

// Each paper of a set weighs mass / (size of the set), so both sets carry the same total: Helios' log-ratio
// mode compares the raw densities, and a set with 3x the papers would otherwise look denser everywhere
// (most of all at the thin edges of the map, where only that excess is left).
function writeSet(attr, ids, mass) {
  const n = ids === null ? N : ids.length, w = mass / Math.max(1, n);
  net.withBufferAccess(() => {
    const v = net.getNodeAttributeBuffer(attr).view;
    if (ids === null) v.fill(w); else { v.fill(0); for (const i of ids) v[i] = w; }
  });
  net.bumpNodeAttributeVersion?.(attr);
}

// The contrast layer, computed here rather than with Helios' density layer: Helios smooths in screen pixels
// (colours change with zoom), compares raw rather than per-set densities, and leaves equal areas white.
// Here: counts on a grid over the map, a Gaussian blur in map units, each set divided by its size, then
// log(share of A / share of B); equal = transparent, faded where both sets are thin. One image in map
// coordinates, drawn under the region names, so zooming only magnifies it.
const CG = 512, RANGE = Math.log(4);          // grid cells per side; full colour at 4x either way
let contrast = null, smoothCells = 3;
// the papers of A and B drawn under the contrast (at most 40,000 of each, a fixed random sample)
var cmpDots = null, cmpPool = null;   // var: drawOverlay may run before this line
const sampleOf = (ids, n = 40000) => {
  if (ids === null) { const all = []; for (let i = 0; i < N; i++) all.push(i); ids = all; }
  if (ids.length <= n) return ids;
  const o = ids.slice();
  for (let k = 0; k < n; k++) { const j = k + Math.floor(Math.random() * (o.length - k)); [o[k], o[j]] = [o[j], o[k]]; }
  return o.slice(0, n);
};
const X0 = cx - ext / 2, Y0 = cy - ext / 2, CELL = ext / CG;
function gridOf(ids) {
  const h = new Float32Array(CG * CG), add = (i) => {
    const gx = Math.min(CG - 1, Math.max(0, ((GX[i] - X0) / CELL) | 0)), gy = Math.min(CG - 1, Math.max(0, ((GY[i] - Y0) / CELL) | 0));
    h[gy * CG + gx] += 1;
  };
  if (ids === null) for (let i = 0; i < N; i++) add(i); else for (const i of ids) add(i);
  return h;
}
function blur(h, sig) {
  const r = Math.ceil(3 * sig), k = new Float32Array(2 * r + 1);
  let t = 0; for (let j = -r; j <= r; j++) t += k[j + r] = Math.exp(-(j * j) / (2 * sig * sig));
  for (let j = 0; j < k.length; j++) k[j] /= t;
  const tmp = new Float32Array(h.length), out = new Float32Array(h.length);
  for (let y = 0; y < CG; y++) for (let x = 0; x < CG; x++) {
    let v = 0; for (let j = -r; j <= r; j++) { const xx = x + j; if (xx >= 0 && xx < CG) v += k[j + r] * h[y * CG + xx]; }
    tmp[y * CG + x] = v;
  }
  for (let y = 0; y < CG; y++) for (let x = 0; x < CG; x++) {
    let v = 0; for (let j = -r; j <= r; j++) { const yy = y + j; if (yy >= 0 && yy < CG) v += k[j + r] * tmp[yy * CG + x]; }
    out[y * CG + x] = v;
  }
  return out;
}
// cividis (colour-blind safe) used both ways from its grey middle: A (denser) toward deep blue, B toward yellow
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const CIVIDIS = ["#00224E", "#123570", "#3B496C", "#575D6D", "#707173", "#8A8779", "#A69D75", "#C4B56C", "#E4CF5B", "#FEE838"];
const RAMP_A = ["#7C7B78", "#575D6D", "#3B496C", "#123570", "#00224E"].map(hexRGB);
const RAMP_B = ["#7C7B78", "#A69D75", "#C4B56C", "#E4CF5B", "#FEE838"].map(hexRGB);
function rampAt(ramp, t) {     // t in [0, 1]
  const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), u = x - i;
  return [0, 1, 2].map((c) => Math.round(ramp[i][c] * (1 - u) + ramp[i + 1][c] * u));
}
function contrastImage(a, b, oneSided = false) {   // oneSided: B is all papers; show only where A stands out
  const na = a === null ? N : a.length, nb = b === null ? N : b.length;
  const dA = blur(gridOf(a), smoothCells), dB = blur(gridOf(b), smoothCells);
  // support: where both sets together have at least a few papers per kernel; below that, fade out
  const kernelArea = 2 * Math.PI * smoothCells * smoothCells;
  const img = new ImageData(CG, CG), px = img.data;
  for (let y = 0; y < CG; y++) for (let x = 0; x < CG; x++) {
    const k = y * CG + x, a1 = dA[k] / na, b1 = dB[k] / nb, eps = 0.5 / kernelArea / Math.max(na, nb);
    const s = Math.log((a1 + eps) / (b1 + eps)) / RANGE, f = Math.max(oneSided ? 0 : -1, Math.min(1, s));
    const papers = (dA[k] + dB[k]) * kernelArea, fade = Math.min(1, Math.max(0, (papers - 3) / 12));
    const c = rampAt(f > 0 ? RAMP_A : RAMP_B, Math.abs(f)), o = ((CG - 1 - y) * CG + x) * 4;   // image rows top-down: y flipped
    // the pale middle still shows where the papers are; the ends are nearly opaque
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = Math.round(255 * (0.35 + 0.55 * Math.pow(Math.abs(f), 0.6)) * fade);
  }
  const cv = document.createElement("canvas"); cv.width = CG; cv.height = CG;
  cv.getContext("2d").putImageData(img, 0, 0);
  return cv;
}
// the years slider also cuts the comparison: the map as it was up to that year
const upTo = (ids) => {
  if (yearCut >= yMax) return ids;
  const keep = (i) => P.year[i] > 0 && P.year[i] <= yearCut;
  if (ids === null) { const o = []; for (let i = 0; i < N; i++) if (keep(i)) o.push(i); return o; }
  return ids.filter(keep);
};
let scoped = null;        // the filter a comparison was taken inside (null: the whole map)
var comparing = false;   // var: colourBy reads it before this line runs
let compareError = null;
async function compare() {
  const msg = $("cmp-msg");
  compareError = null;
  try {
    if (sets.A.kind === "words" && !sets.A.q.trim()) throw new Error("type a topic for A");
    msg.innerHTML = `<div class="caption">Finding the papers…</div>`;
    let [a0, b0] = await Promise.all([members(sets.A), members(sets.B, true)]);
    // a span of years is taken inside the filter ("percolation", then "compare before and after 2000"),
    // and "all papers" against a span of years means all the filtered papers
    scoped = null;
    if (!recomputing) {   // a comparison started by hand or by the chat becomes the chain's comparison step
      chain = chain.filter((st) => st.type !== "compare");
      const keep = (d) => ({ kind: d.kind, q: d.q, label: d.label || null });
      chain.push({ id: ++stepNo, type: "compare", A: keep(sets.A), B: keep(sets.B) });
      filter = chainFilter(); renderChain();
      if (filter) mark([], "HIGHLIGHTED");   // the comparison is the picture: no marks over it
    }
    if (filter) {         // both sets are taken inside the papers the filters left; "all papers" is all of those
      const S = new Set(filter.ids), inF = (ids) => (ids === null ? filter.ids.slice() : ids.filter((i) => S.has(i)));
      a0 = inF(a0); b0 = inF(b0); scoped = filter;
    }
    sets.A.ids = a0; sets.B.ids = b0;
    const a = upTo(a0), b = upTo(b0);
    const na = a === null ? N : a.length, nb = b === null ? N : b.length;
    if (!na || !nb) throw new Error(`${!na ? "A" : "B"} has no papers${yearCut < yMax ? ` up to ${yearCut}` : ""}`);
    const vsAll = b0 === null;
    if (!comparing) colourBefore = colourMode;
    contrast = contrastImage(a, b, vsAll); comparing = true;
    cmpDots = { a: sampleOf(a), b: vsAll ? null : sampleOf(b) };
    // what a loop may take while comparing: the papers of A and B (B "all papers": whatever the filters leave)
    cmpPool = vsAll ? (filter ? filter.ids : null) : [...new Set([...(a === null ? [] : a), ...(b === null ? [] : b)])];
    if (a === null || (!vsAll && b === null)) cmpPool = filter ? filter.ids : null;
    colourBy("grey");                    // while comparing, the dots are grey: the colour is the contrast
    helios.nodeOpacityScale?.(0.3);
    redraw();
    const x = Math.exp(RANGE).toFixed(0);
    msg.innerHTML = `<div class="cbar"><span class="sw a"></span><b>A</b> ${esc(nameOf(sets.A))} <span class="muted">${na.toLocaleString()}</span></div>
      <div class="cbar"><span class="sw b"></span><b>B</b> ${esc(nameOf(sets.B))} <span class="muted">${nb.toLocaleString()}</span></div>
      <div class="cbar scale${vsAll ? " one" : ""}"><span>A ${x}×</span><i></i><span>${vsAll ? "as usual" : `${x}× B`}</span></div>
      <div class="caption">${vsAll ? `Blue: where A's papers are (up to ${x}×) more concentrated than papers in general.`
        : `Blue: A's papers are (up to ${x}×) more concentrated here than B's; yellow: the reverse; grey: the same.`}${yearCut < yMax ? ` Papers up to ${yearCut}.` : ""}${scoped ? ` Only ${esc(filterName(scoped))} (${scoped.ids.length.toLocaleString()}).` : ""}</div>`;
    return { na, nb };
  } catch (e) { compareError = e.message; msg.innerHTML = `<div class="warnline">${esc(e.message)}</div>`; return null; }
}
function compareOff() {
  if (!recomputing && chain.some((st) => st.type === "compare")) { chain = chain.filter((st) => st.type !== "compare"); renderChain(); }
  if (comparing) { helios.nodeOpacityScale?.(DOT_ALPHA); colourBy(colourBefore || "grey"); }
  contrast = null; cmpDots = null; cmpPool = null; comparing = false; redraw();
  $("cmp-msg").innerHTML = "";
}
$("cmp-go").onclick = compare;
$("cmp-off").onclick = compareOff;
$("cmp-swap").onclick = () => {
  const t = { ...sets.A }; Object.assign(sets.A, { kind: sets.B.kind, q: sets.B.q, label: sets.B.label });
  Object.assign(sets.B, { kind: t.kind, q: t.q, label: t.label });
  sets.A.sync(); sets.B.sync(); compare();
};
const PRESETS = [
  ["epidemic vs brain", { kind: "words", q: "epidemic" }, { kind: "words", q: "brain" }],
  ["\u201ctemporal networks\u201d vs all", { kind: "words", q: '"temporal networks"' }, { kind: "words", q: "" }],
  ["new vs old", { kind: "years", q: `${yNow - 9}-${yNow}` }, { kind: "years", q: `${yMin}-${yNow - 20}` }],
];
$("cmp-presets").innerHTML = PRESETS.map(([n], k) => `<button type="button" data-k="${k}" class="link">${n}</button>`).join(" · ");
$("cmp-presets").querySelectorAll("button").forEach((b) => (b.onclick = () => {
  const [, a, bb] = PRESETS[+b.dataset.k];
  Object.assign(sets.A, a, { label: null }); Object.assign(sets.B, bb, { label: null });
  sets.A.sync(); sets.B.sync(); compare();
}));

// ------------------------------------------------------------------ hover, click, box
const tip = $("tip");
const briefCache = new Map();
async function brief(i) {
  if (!briefCache.has(i)) briefCache.set(i, fetch(`/api/paper/${i}?brief=1`).then((r) => r.json()));
  return briefCache.get(i);
}
let hoverI = -1;
// Helios emits DOM events: the fields are in event.detail
helios.on(EVENTS.NODE_HOVER, async (ev) => {
  const d = ev.detail ?? ev;
  if (d.state === "out" || d.index == null || d.index < 0) { hoverI = -1; tip.hidden = true; return; }
  const i = d.index; hoverI = i;
  const r = stageRect();
  const p = await brief(i);
  if (hoverI !== i) return;
  tip.innerHTML = `<b>${esc(p.title)}</b><br><span class="muted">${P.year[i] || ""} · ${esc(p.journal || "")} · ${P.cites[i].toLocaleString()} citations${P.coded[i] ? "" : " · no embedding"}</span>`;
  tip.style.left = `${Math.min(r.width - 320, d.x + 14)}px`; tip.style.top = `${d.y + 12}px`; tip.hidden = false;
});
helios.on(EVENTS.GRAPH_CLICK, (ev) => {
  const d = ev.detail ?? ev;
  // Helios reports the click after an asynchronous pick, so the click that ends a shift-drag box arrives
  // after the box: shift-clicks belong to the box
  if (boxDrag || d.modifiers?.shiftKey) return;
  if (d.node >= 0) return openPaper(d.node);
  const [x, y] = screenToMap(d.x, d.y);
  openPoint(x, y);
});

// shift-drag: a free-hand loop around the papers (a lasso). Captured before Helios' camera sees the drag.
let boxDrag = null;
const host = $("stage"), lassoEl = $("lasso"), lassoPath = lassoEl.querySelector("path"), lassoCount = lassoEl.querySelector("text");
const lassoD = (pts) => pts.length ? `M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}Z` : "";
host.addEventListener("pointerdown", (e) => {
  if (!e.shiftKey || e.button !== 0 || e.target.closest("#insp")) return;
  e.stopPropagation(); e.preventDefault();
  const r = stageRect();
  boxDrag = { pts: [[e.clientX - r.left, e.clientY - r.top]] };
  host.setPointerCapture(e.pointerId);
}, true);
host.addEventListener("pointermove", (e) => {
  if (!boxDrag || boxDrag.done) return;     // a move that arrives after the release must not draw the loop again
  e.stopPropagation();
  const r = stageRect(), p = [e.clientX - r.left, e.clientY - r.top], q = boxDrag.pts[boxDrag.pts.length - 1];
  if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 3) return;
  boxDrag.pts.push(p);
  // the loop so far, closed back to the start: what is inside is what will be selected
  lassoPath.setAttribute("d", lassoD(boxDrag.pts)); lassoEl.removeAttribute("hidden");   // an SVG has no .hidden property
  const now = performance.now();
  if (now - (boxDrag.t || 0) > 120 && boxDrag.pts.length > 3) {     // how many papers are inside, as you draw
    boxDrag.t = now;
    const poly = boxDrag.pts.map(([x, y]) => screenToMap(x, y)), xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let n = 0;
    const pool = loopPool();
    if (pool) { for (const i of pool) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1 && inPoly(GX[i], GY[i], poly)) n++; }
    else for (let i = 0; i < N; i++) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1 && inPoly(GX[i], GY[i], poly)) n++;
    lassoCount.textContent = `${n.toLocaleString()} papers inside`;
  }
  lassoCount.setAttribute("x", p[0] + 14); lassoCount.setAttribute("y", p[1] - 10);
}, true);
// the drag is over (released, or taken away by the browser): the loop being drawn goes
function endLasso() {
  boxDrag.done = true;
  lassoEl.setAttribute("hidden", ""); lassoPath.setAttribute("d", ""); lassoCount.textContent = "";
  setTimeout(() => { boxDrag = null; }, 0);     // swallow the click that follows
}
host.addEventListener("pointercancel", () => { if (boxDrag && !boxDrag.done) endLasso(); }, true);
host.addEventListener("pointerup", (e) => {
  if (!boxDrag || boxDrag.done) return;
  e.stopPropagation();
  const pts = boxDrag.pts; endLasso();
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  if (pts.length < 4 || Math.max(...xs) - Math.min(...xs) < 8 || Math.max(...ys) - Math.min(...ys) < 8) return;
  selectLoop(pts.map(([x, y]) => screenToMap(x, y)));
}, true);
// the papers a loop may take: while comparing, those of A and B; else those the conditions leave (null: all);
// with the years slider moved, only those up to its year (the dots on show)
const loopPool = () => { const p = (comparing && cmpPool) ? cmpPool : filter ? filter.ids : null; return yearCut < yMax ? upTo(p) : p; };
// is (x, y) inside the polygon (even-odd rule)
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const MAX_MIX = 128;
function selectBox(x0, x1, y0, y1) { return selectLoop([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); }
function selectLoop(poly) {               // poly: map coordinates
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const inside = [];
  // with conditions set, the loop takes only the papers they leave
  const pool0 = loopPool();
  if (pool0) { for (const i of pool0) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1 && inPoly(GX[i], GY[i], poly)) inside.push(i); }
  else for (let i = 0; i < N; i++) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1 && inPoly(GX[i], GY[i], poly)) inside.push(i);
  if (!inside.length) return flash(pool0 ? "None of the papers on show is inside the loop." : "No papers inside the loop.");
  lastBox = inside;
  mark(inside, "SELECTED");
  const pool = inside.filter((i) => P.coded[i]);
  if (!pool.length) return flash("No paper in the box has an embedding in this package.");
  let ids = pool;
  if (pool.length > MAX_MIX) {                 // an even sample over a random order: an unbiased mean
    const sh = pool.slice();
    for (let k = sh.length - 1; k > 0; k--) { const j = (Math.random() * (k + 1)) | 0; [sh[k], sh[j]] = [sh[j], sh[k]]; }
    ids = sh.slice(0, MAX_MIX);
  }
  setTarget({ kind: "box", rect: { x0, x1, y0, y1, n: inside.length }, poly, ids, members: inside });
}

// ------------------------------------------------------------------ the inspector: a window by the target
// where the target is on the screen: a paper's dot, the clicked point, or the box's right edge
function anchorOf(t) {
  if (t.kind === "set") {                       // papers selected by topic: their centre
    let x = 0, y = 0; for (const i of t.members) { x += GX[i]; y += GY[i]; }
    return mapToScreen(x / t.members.length, y / t.members.length);
  }
  if (t.kind === "paper") return mapToScreen(GX[t.idx], GY[t.idx]);
  if (t.kind === "point") return mapToScreen(t.x, t.y);
  const [a, b] = mapToScreen(t.rect.x1, t.rect.y1), [, d] = mapToScreen(t.rect.x1, t.rect.y0);
  const [c] = mapToScreen(t.rect.x0, t.rect.y0);
  return [Math.max(a, c), (b + d) / 2, Math.min(a, c)];
}
// beside the target (right if there is room, else left), inside the map; it follows the target as the map
// moves until the window is dragged by its head
function placeInsp() {
  if (!target || insp.hidden || insp.classList.contains("moved")) return;
  const r = stageRect(), w = insp.offsetWidth, h = insp.offsetHeight, gap = 18;
  const [ax, ay, axLeft = ax] = anchorOf(target);
  let x = ax + gap;
  if (x + w > r.width - 8) x = axLeft - gap - w;
  x = Math.max(8, Math.min(r.width - w - 8, x));
  const y = Math.max(8, Math.min(r.height - h - 8, ay - 40));
  insp.style.left = `${x}px`; insp.style.top = `${y}px`;
}
new ResizeObserver(() => placeInsp()).observe(insp);
{ // drag by the head
  const head = insp.querySelector(".insp-head");
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    const x0 = e.clientX - insp.offsetLeft, y0 = e.clientY - insp.offsetTop;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => { insp.classList.add("moved"); insp.style.left = `${ev.clientX - x0}px`; insp.style.top = `${ev.clientY - y0}px`; };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", () => head.removeEventListener("pointermove", move), { once: true });
  });
  $("insp-x").onclick = () => closeTarget();
}
const PRESET_NAME = { topic: "Topic", title: "Title", abstract: "Abstract", questions: "Questions", custom: "Custom…" };
let preset = "topic", customPrompt = "", decodeAbort = null, chatAbort = null, chat = [];
$("chips").innerHTML = Object.entries(PRESET_NAME).map(([p, n]) => `<button type="button" data-p="${p}">${n}</button>`).join("");
$("chips").querySelectorAll("button").forEach((b) => (b.onclick = () => {
  preset = b.dataset.p;
  $("custom-form").hidden = preset !== "custom";
  if (preset === "custom") { $("custom-prompt").focus(); markChip(); return; }
  decodeTarget();
}));
$("custom-form").onsubmit = (e) => { e.preventDefault(); customPrompt = $("custom-prompt").value.trim(); if (customPrompt) decodeTarget(); };
const markChip = () => $("chips").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.p === preset));
const promptKey = () => (preset === "custom" ? `custom:${customPrompt}` : preset);
const promptBody = () => (preset === "custom" ? { prompt: customPrompt } : { preset });

function closeTarget() {
  if (decodeAbort) decodeAbort.abort();
  if (chatAbort) chatAbort.abort();
  target = null; insp.hidden = true;
  mark([], "SELECTED");
  redraw();
}
function setTarget(t) {
  if (decodeAbort) decodeAbort.abort();
  if (chatAbort) chatAbort.abort();
  target = { cache: new Map(), neighbors: [], ...t };
  chat = []; $("chat-log").innerHTML = ""; $("out").innerHTML = ""; $("warn").hidden = true;
  $("mix").hidden = true; $("abs").hidden = true;
  insp.hidden = false; insp.classList.remove("moved");
  renderHead(); redraw(); placeInsp();
  if (t.kind !== "paper" && preset === "custom" && !customPrompt) preset = "topic";
  // "Abstract" only for one paper: for a loop, a set or a point the small model invents the details
  const absChip = $("chips").querySelector('[data-p="abstract"]');
  if (absChip) absChip.hidden = t.kind !== "paper";
  if (t.kind !== "paper" && preset === "abstract") preset = "topic";
  decodeTarget();
}
function renderHead() {
  const t = target;
  $("insp-badge").textContent = t.kind === "paper" ? "Paper" : t.kind === "box" ? "Loop" : t.kind === "set" ? "Set" : "Point";
  $("insp-title").innerHTML = t.kind === "paper" ? (t.paper ? `${esc(t.paper.title)} <span class="muted">(${t.paper.year || "?"})</span>` : "…")
    : t.kind === "box" ? `${t.rect.n.toLocaleString()} papers inside the loop; the mean of ${t.ids.length.toLocaleString()} with an embedding`
    : t.kind === "set" ? `${t.members.length.toLocaleString()} ${esc(t.q.replace(/^papers /, "papers "))}; the mean of ${t.ids.length.toLocaleString()} with an embedding`
      : t.neighbors.length ? `A blank point, mixed from ${t.neighbors.length} papers around it` : "A blank point";
}
function openPoint(x, y) { mark([], "SELECTED"); setTarget({ kind: "point", x, y }); }
async function openPaper(i) {
  mark([i], "SELECTED");
  setTarget({ kind: "paper", idx: i, ids: [i] });
  const t = target;
  const p = await (await fetch(`/api/paper/${i}`)).json();
  if (target !== t) return;
  t.paper = p; renderHead();
  $("abs").hidden = false;
  $("abs-text").innerHTML = `${esc(p.abstract || "(no abstract)")}<div class="caption">${esc(p.journal)} · ${p.cites.toLocaleString()} citations
    ${p.authors.length ? `· ${p.authors.slice(0, 8).map((a) => esc(a.name)).join(", ")}${p.authors.length > 8 ? " …" : ""}` : ""}
    · <a href="${p.openalex}" target="_blank" rel="noopener">OpenAlex</a>${p.doi ? ` · <a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener">DOI</a>` : ""}</div>`;
}

function decodeTarget() {
  const t = target, key = promptKey();
  markChip();
  if (decodeAbort) decodeAbort.abort();
  const out = $("out");
  const hit = t.cache.get(key);
  if (hit) { out.innerHTML = md(clean(hit.text)); showInfo(hit.info); return; }
  const body = t.kind === "point" ? { x: t.x, y: t.y, weight_mode: "affine", ...promptBody() } : { ids: t.ids, ...promptBody() };
  streamDecode(t, key, body);
}
const clean = (s) => s.replace(/^\s*\*\*[^*\n]{1,30}:?\*\*:?\s*/, "");
function jobTitle(t, what) {
  const of = t.kind === "paper" ? (t.paper ? `“${t.paper.title.slice(0, 40)}${t.paper.title.length > 40 ? "…" : ""}”` : "a paper")
    : t.kind === "box" ? `a loop of ${t.rect.n.toLocaleString()} papers` : t.kind === "set" ? t.q : "a blank point";
  return `${what} of ${of}`;
}
// one answer = one job in the strip, from the request to the last token
function progress(textEl, title) {
  const job = Jobs.add(title), t0 = performance.now();
  let label = "Sending…", live = true, ntok = 0, short = "";
  const upd = () => { if (live) textEl.innerHTML = `<span class="stage-t">${esc(short || label)} ${((performance.now() - t0) / 1000).toFixed(1)} s</span>`; };
  upd(); job.set(label);
  const tick = setInterval(upd, 100);
  return {
    stage(d) {
      label = d.text ? d.text : d.stage === "queued" ? "Waiting for the model (another answer is being written)…"
        : d.stage === "embed" ? (d.n ? `Mixing ${d.n.toLocaleString()} paper${d.n === 1 ? "" : "s"}…` : "Preparing…")
          : d.stage === "generate" ? "Writing…" : label;
      short = d.stage === "model" ? "Waiting for the model (progress at the top)…" : d.stage === "queued" ? "Waiting for the model to finish another answer…" : "";
      if (d.stage === "queued" || d.stage === "model") job.wait(label); else job.set(label, null);
      upd();
    },
    relabel(t) { job.label(t); },
    token() {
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
async function streamDecode(t, key, body) {
  const ac = new AbortController(); decodeAbort = ac;
  const out = $("out");
  out.innerHTML = "";
  const what = PRESET_NAME[preset] === "Custom…" ? "Custom prompt" : PRESET_NAME[preset];
  const pr = progress(out, jobTitle(t, what));
  let raw = "", info = null, err = "";
  try {
    await sse("/api/decode", body, ac.signal, {
      stage: (d) => pr.stage(d),
      info: (d) => {
        info = d; pr.relabel(jobTitle(t, what));
        if (t.kind === "point") { t.neighbors = d.neighbors; if (target === t) renderHead(); }
        if (target === t) showInfo(d);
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
}
function showInfo(d) {
  if (!d || !target) return;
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

function chatTarget() {
  const t = target;
  if (!t) return null;
  if (t.kind === "paper") return { ids: [t.idx], mode: "adapter" };
  if (t.kind === "box" || t.kind === "set") return { ids: t.ids, weights: t.ids.map(() => 1 / t.ids.length) };
  if (!t.neighbors.length) return null;
  return { ids: t.neighbors.map((n) => n.idx), weights: t.neighbors.map((n) => n.w) };
}
$("chat-form").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("chat-in").value.trim(), t = target, ct = chatTarget();
  if (!q || !t) return;
  if (!ct) return flash("Wait for the point to be decoded first.");
  $("chat-in").value = "";
  if (chatAbort) chatAbort.abort();
  const hit = t.cache.get(promptKey());
  if (!chat.length && hit && hit.text) chat.push({ role: "user", content: hit.info ? hit.info.prompt : "", decode: true }, { role: "assistant", content: hit.text, decode: true });
  chat.push({ role: "user", content: q }, { role: "assistant", content: "" });
  const skip = chat[0].decode ? 2 : 0;
  $("chat-log").innerHTML = chat.slice(skip).map((m) => `<div class="msg ${m.role}">${md(m.content)}</div>`).join("");
  const msgs = chat.slice(0, -1).map(({ role, content }) => ({ role, content })), last = chat[chat.length - 1];
  const txt = $("chat-log").lastElementChild;
  const pr = progress(txt, `Answer: “${q.slice(0, 40)}${q.length > 40 ? "…" : ""}”`);
  const ac = new AbortController(); chatAbort = ac;
  let err = "";
  try {
    await sse("/api/chat", { ids: ct.ids, weights: ct.weights, messages: msgs, mode: ct.mode || "adapter" }, ac.signal, {
      stage: (d) => pr.stage(d),
      token: (tk) => { pr.token(); last.content += tk; if (target === t) txt.innerHTML = md(last.content); },
      text: (v) => { last.content = v; if (target === t) txt.innerHTML = md(last.content); },
    });
  } catch (e2) {
    err = e2.name === "AbortError" ? "stopped" : e2.message;
    if (e2.name !== "AbortError" && target === t) txt.textContent = `${last.content}\n\n[error: ${e2.message}]`;
  }
  pr.end(err);
  if (chatAbort === ac) chatAbort = null;
};

// ------------------------------------------------------------------ the chain of conditions (top right)
// Every condition the user or the chat sets is a step, kept in order: "papers by Naoki Masuda", then
// "on percolation", then "compare before and after 2000". Each step works on what the steps before it left:
// the filters narrow the papers, and a comparison splits what is left into A and B. Removing a step (its ×)
// takes it out of the chain and the map is computed again from the rest. Conditions added with "+" stack:
// author Masuda then author Holme leaves their joint papers ("Masuda or Holme" in one step is either).
// The chat replaces its own condition of the same kind (a new topic replaces the old topic); one comparison
// at a time.
let chain = [], stepNo = 0, chainSelect = false;
let filter = null;          // the papers the filters leave: {name, ids}, or null for every paper
const SCOPE_OF = { words: "words", titles: "titles", author: "authors", years: "words" };
const stepName = (st) => st.type === "compare" ? `compare ${nameOf(st.A)} with ${nameOf(st.B)}`
  : st.def.kind === "author" ? `by ${st.def.label || st.def.q}` : st.def.kind === "titles" ? `title “${st.def.q}”`
  : st.def.kind === "years" ? nameOf(st.def) : `on “${st.def.q}”`;
function chainFilter() {
  const fs = chain.filter((st) => st.type === "filter");
  if (!fs.length) return null;
  let S = new Set(fs[0].ids);
  for (const st of fs.slice(1)) { const T = new Set(st.ids); S = new Set([...S].filter((i) => T.has(i))); }
  return { name: `papers ${fs.map(stepName).join(", ")}`, ids: [...S] };
}
function renderChain() {
  const el = $("chain");
  el.innerHTML = chain.map((st, k) => `<div class="step" data-id="${st.id}"><span class="n">${k + 1}</span>
    <span class="t">${st.type === "compare" ? `compare <span class="sw a"></span>${esc(nameOf(st.A))} with <span class="sw b"></span>${esc(nameOf(st.B))}` : esc(stepName(st))}${st.type === "filter" ? ` <span class="c">${(st.left ?? st.ids.length).toLocaleString()}</span>` : ""}</span>
    <button type="button" class="x" title="Take this step out" aria-label="Remove">×</button></div>`).join("");
  el.querySelectorAll(".step .x").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); removeStep(+b.closest(".step").dataset.id); }));
  $("filter-x").hidden = !chain.length;
  $("chain-empty").hidden = chain.length > 0;
  $("search-form").classList.toggle("on", chain.length > 0);
}
// the map from the chain: the papers left are marked; the comparison (if any) is taken inside them
let recomputing = false;
async function recompute({ frame = false } = {}) {
  filter = chainFilter();
  // how many papers are left after each filter step, for the list
  let S = null;
  for (const st of chain) if (st.type === "filter") {
    const T = new Set(st.ids); S = S === null ? [...T] : S.filter((i) => T.has(i)); st.left = S.length;
  }
  const cmpStep = chain.some((st) => st.type === "compare");
  if (filter && cmpStep) { mark([], "HIGHLIGHTED"); if (target?.kind === "set") closeTarget(); }   // the comparison is the picture
  else if (filter) {
    // selected: also marked as the papers the conditions leave, so they stay red when their window closes
    // or a loop is drawn among them
    if (chainSelect && filter.ids.length) { mark(filter.ids, "HIGHLIGHTED"); selectTopic(filter.name, filter.ids); }
    else { mark(filter.ids, "HIGHLIGHTED"); if (target?.kind === "set") closeTarget(); }
    if (frame) frameOn(filter.ids);
  } else { mark([], "HIGHLIGHTED"); if (target?.kind === "set") closeTarget(); }
  const cmp = chain.find((st) => st.type === "compare");
  recomputing = true;
  try {
    if (cmp) { Object.assign(sets.A, cmp.A); Object.assign(sets.B, cmp.B); sets.A.sync(); sets.B.sync(); await compare(); }
    else if (comparing) compareOff();
  } finally { recomputing = false; }
  renderChain();
  return filter;
}
async function addFilter(def, { select = false, replace = false } = {}) {
  const ids = await members(def);
  if (ids === null) throw new Error("that is every paper; name a topic, an author, a title or years");
  if (replace) chain = chain.filter((st) => !(st.type === "filter" && st.def.kind === def.kind));
  chain.push({ id: ++stepNo, type: "filter", def: { kind: def.kind, q: def.q, label: def.label || null }, ids: Array.from(ids) });
  chainSelect = select;
  if (dotCount < N || yearCut < yMax) { setDots(N); setYear("all", { recompare: false }); }   // the papers must not be cut out
  return recompute({ frame: true });
}
function removeStep(id) {
  const st = chain.find((x) => x.id === id);
  chain = chain.filter((x) => x.id !== id);
  if (st?.type === "compare" && comparing) compareOff();
  return recompute({ frame: true });
}
function clearChain() { chain = []; chainSelect = false; $("results").hidden = true; return recompute(); }
// kept for the callers: the filter as one step
const clearFilter = clearChain;
async function applyFilterDef(def) { const f = await addFilter(def); return f ? f.ids : []; }
$("filter-x").onclick = () => clearChain();
async function search() {
  const q = $("search").value.trim(), scope = $("scope").value, res = $("results");
  if (!q) return;
  res.hidden = false; res.innerHTML = `<div class="caption">Searching…</div>`;
  try {
    if (scope === "authors") {
      const hits = await (await fetch(`/api/authors?q=${encodeURIComponent(q)}`)).json();
      if (!hits.length) { res.innerHTML = `<div class="caption">No author matches.</div>`; return; }
      const pick = async (a) => {
        res.innerHTML = `<div class="caption">Finding the papers by ${esc(a.name)}…</div>`;
        const ids = await applyFilterDef({ kind: "author", q: a.name, id: a.id }); addOpen(false);
        res.innerHTML = `<div class="res-h">${ids.length.toLocaleString()} papers left, highlighted on the map</div>`;
        setTimeout(() => { res.hidden = true; }, 1500);
      };
      if (hits.length === 1) return pick(hits[0]);
      res.innerHTML = `<div class="res-h">Which author?</div>` + hits.map((a) => `<div class="hit" data-a="${a.id}">${esc(a.name)} <span class="muted">${a.n} papers · ${a.y0}–${a.y1}</span></div>`).join("");
      res.querySelectorAll(".hit").forEach((h) => {
        const a = hits.find((x) => String(x.id) === h.dataset.a);
        h.onclick = (e) => { e.stopPropagation(); pick(a); };
      });
      return;
    }
    if (scope === "years") {
      const y = yearsFromText(q) || (/^\s*\d{4}?\s*[-–]\s*\d{4}?\s*$/.test(q) ? q.replace(/\s+/g, "") : null);
      if (!y) { res.innerHTML = `<div class="warnline">Years: e.g. 1990-2005, before 2000, after 2010, 1990s</div>`; return; }
      const ids = await applyFilterDef({ kind: "years", q: y }); addOpen(false);
      res.innerHTML = `<div class="res-h">${ids.length.toLocaleString()} papers left</div>`; setTimeout(() => { res.hidden = true; }, 1500);
      return;
    }
    const ids = await applyFilterDef({ kind: scope, q }); addOpen(false);
    const top = ids.slice().sort((a, b) => P.cites[b] - P.cites[a]).slice(0, 30);
    const items = await Promise.all(top.map(async (i) => ({ i, ...(await brief(i)) })));
    res.innerHTML = `<div class="res-h">${ids.length.toLocaleString()} papers left, highlighted on the map; the most cited:</div>`
      + items.map((p) => `<div class="hit" data-i="${p.i}">${esc(p.title)} <span class="muted">(${P.year[p.i] || "?"}) · ${P.cites[p.i].toLocaleString()} cites</span></div>`).join("");
    res.querySelectorAll(".hit").forEach((h) => (h.onclick = () => { focusPaper(+h.dataset.i); res.hidden = true; }));
  } catch (e) { res.innerHTML = `<div class="warnline">${esc(e.message)}</div>`; }
}
$("search-form").onsubmit = (e) => { e.preventDefault(); search(); };
// "+ add a condition" opens a row (what to match, the words); Enter adds it as the next step
function addOpen(on) {
  $("add-row").hidden = !on; $("add-cond").hidden = on;
  $("search").value = "";
  if (on) $("search").focus();
}
$("add-cond").onclick = () => addOpen(true);
$("add-x").onclick = () => { addOpen(false); $("results").hidden = true; };
$("scope").onchange = () => {
  $("search").placeholder = { words: 'words, "a phrase"…', titles: "words in titles…", authors: "an author's name…", years: "1990-2005, before 2000, 1990s…" }[$("scope").value];
};
document.addEventListener("click", (e) => { if (!$("search-form").contains(e.target)) $("results").hidden = true; });
function focusPaper(i) {
  openPaper(i);
  try { helios.cameraTargetNodes?.([i]); } catch (e) { /* keep the view */ }
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { closeTarget(); $("results").hidden = true; }
});


// ------------------------------------------------------------------ chat with the map: LFM drives the page
// Two steps, because the model is small: (1) the message becomes a list of actions (JSON, base model, no
// adapter) that the page runs: the same controls as the bar and the panels; (2) if the message also asks
// something, the model answers with the selected papers' adapter loaded (a paper, a box, a topic selection,
// a clicked point), as in the paper window.
// The model is small: asked for a whole plan at once it copies examples and mixes things up. So the page
// walks it along rails: which control first, then each of that control's settings, one question per call,
// each answered by picking from a fixed list (AtlasModel.choose) or by copying words from the message
// (AtlasModel.extract). Values the message settles by itself (years, numbers) are taken without asking.
// the controls the model picks from (the key is what it writes, so it says what the control does)
const CONTROLS = {
  answer: "no change to the map: a question to answer in words (what, who, why, how...), or tell, explain, summarize",
  highlight: "highlight papers on the map and zoom to them: a topic, an author's papers, a title, a span of years (show, find, where are...)",
  select: "select papers so that the questions are answered from them",
  compare: "compare where two sets of papers concentrate on the map: two topics, two spans of years, an author or a topic against all papers",
  year: "show the map as it was in a year (only the papers up to that year), or all years again",
  dots: "draw only the N most cited papers as dots, or draw more or fewer dots",
  colour: "colour the dots by field or by year",
  open: "open one paper by its title",
  stop_compare: "turn the comparison off",
  reset: "back to the whole map, nothing selected or compared",
};
const CONTROL_DO = { answer: "none", highlight: "find", year: "years" };
// With the planner's own adapter (model/tool_lora.bin, trained on these prompts: exps/2026-11-27-tool-lora) the
// rails also offer two outcomes the plain model is not asked for: "nothing" (a greeting, thanks, an aside) and
// "cannot" (a request no control does: export, undo, ...). Without the adapter the rails are as before.
const CANNOT = "something this map cannot do: export, download, save, undo, repeat an earlier step, hide or exclude papers, filter by journal or citations, other colours, sizes or counts";
const NOTHING = "neither: a greeting, thanks, a remark or a reason given in passing; nothing to change or answer";
// rail: the context of one plan. tool: the adapter is used (and the prompts above); log: every step's
// prompt and choice; oracle: the gold choice of every step, per part (teacher forcing, for training data)
let rail = { tool: false, log: null, oracle: null, part: 0, set: null, unreach: [], mwBias: 2 };
// worked examples, shown to the model as earlier turns (their answers are control names only, so nothing
// in them can be copied into a setting)
const CONTROL_SHOTS = [
  ["what is a scale-free network?", "answer"],
  ["where are the papers about cascades?", "highlight"],
  ["pick the papers on motifs so I can ask about them", "select"],
  ["tell me what these papers have in common", "answer"],
  ["compare rich-club papers with core-periphery papers", "compare"],
  ["how did the map look in 1985?", "year"],
  ["keep only the 1000 most cited papers", "dots"],
  ["who wrote the first paper on small worlds?", "answer"],
  ["colour the map by publication year", "colour"],
  ["colour by field", "colour"],
  ["papers by Watts against everything else", "compare"],
  ["how does the 1970s differ from the 1980s?", "compare"],
  ["Holme's papers", "highlight"],
];
const KIND_OPTS = {
  topic: "papers whose text has some topic words",
  author: "the papers by a person",
  title: "papers whose title has some words",
  years: "the papers of a span of years",
  box: "the papers inside the loop (the box) drawn on the map",
  all: "all papers (everything else)",
};
// worked examples for the kind of a set (set B is read with set A's words masked)
const KIND_SHOTS = [
  ["papers by Watts", "author"],
  ["where is the work on cascades?", "topic"],
  ["highlight the 1970s", "years"],
  ["everything by Petra Holme", "author"],
  ["papers with cascade in the title", "title"],
  ["the papers in the box", "box"],
  ["select Strogatz's papers", "author"],
  ["show the literature on network games", "topic"],
];
const KIND_SHOTS_B = [
  ["compare [set A] with papers on cascades", "topic"],
  ["[set A] against everything else", "all"],
  ["compare [set A] with the 1980s", "years"],
  ["compare [set A] and Holme's papers", "author"],
  ["how does [set A] differ from the rest?", "all"],
  ["compare [set A] with papers by Watts", "author"],
  ["[set A] versus network games", "topic"],
];
// a kind is offered only when the message could mean it (a year is named, a name is written, ...)
function kindsFor(q0, kinds) {
  const k = { ...kinds }, q = q0.replace(/(?:\bpapers\s+)?(?:\bby\s+)?\[set A\](?:['’]s)?/gi, " ");
  if (!rail.tool && !/\b(titles?|titled|called|named)\b|["“”]/i.test(q)) delete k.title;
  if (!/\b(box|boxed|drawn|drew|region|area|rectangle|loop|looped|lasso|lassoed|circled?|outlined?|shape)\b/i.test(q)) delete k.box;
  if (!/\b(1[89]\d\d|20\d\d)s?\b|['’]?\b[2-9]0s\b/.test(q)) delete k.years;
  if (!rail.tool && !/\bby\b|['’]s\b|\bauthor|\s[A-Z]\p{L}+/u.test(q)) delete k.author;
  return k;
}
let railTrace = [];
const railAsk = (q, decided, ask, opts) => [{ role: "user", content:
  `You operate a map of ${N.toLocaleString()} research papers in ${P.man.field}.\nThe user's message: "${q}"\n` +
  (decided.length ? `Already decided: ${decided.join("; ")}.\n` : "") + ask +
  (opts ? "\nOptions:\n" + Object.entries(opts).map(([k, v]) => v ? `- ${k}: ${v}` : `- ${k}`).join("\n") + "\nAnswer with one option." : "") }];
const traceScores = () => {
  const sc = window.AtlasModel.lastScores;
  return sc ? `  [${Object.entries(sc).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(", ")}]` : "";
};
async function railChoose(q, decided, ask, opts, turns, bias, tag = "", meta = null) {
  const keys = Object.keys(opts);
  turns = turns || railAsk(q, decided, ask, opts);
  let r, gold;
  if (rail.oracle) {
    gold = railGold(tag, keys, meta);
    if (gold === undefined || !keys.includes(gold)) { rail.unreach.push({ tag, part: rail.part, set: rail.set, gold, options: keys }); gold = undefined; }
    r = gold === undefined ? keys[0] : gold;
  } else r = keys.length === 1 ? keys[0] : await window.AtlasModel.choose({ turns, options: keys, bias, tool: rail.tool });
  if (rail.log && keys.length > 1) rail.log.push({ type: "choose", tag, part: rail.part, set: rail.set, turns, prefix: 'Answer: "', options: keys, bias: bias || null, gold, picked: r,
    scores: rail.oracle ? null : window.AtlasModel.lastScores });
  railTrace.push(`${ask.split("\n")[0]} → ${r}` + (keys.length > 1 && !rail.oracle ? traceScores() : ""));
  return r;
}
// the gold choice of a step in oracle mode (undefined: the gold is not one of the options)
const reFull = (re, t) => { try { return new RegExp(`^(?:${re})$`, "iu").test(t.trim().replace(/^["“”]+|["“”]+$/g, "").trim()); } catch (e) { return false; } };
function railGold(tag, keys, meta) {
  const g = rail.oracle[rail.part], st = g && rail.set && g.sets ? g.sets[rail.set] : null;
  if (!g) return undefined;
  if (tag === "mw") return g.role;
  if (tag === "control") return g.control;
  if (tag === "kind") return st && st.kind;
  if (tag === "more") return g.sets && g.sets.q2 ? "yes" : "no";
  if (tag === "person") return st && (st.kind === "author" ? "a person's name" : st.kind === "topic" ? "topic words" : undefined);
  if (tag === "span") return st && keys.find((k) => meta[k] === st.span);
  if (tag === "grow") return st && keys.find((k) => reFull(st.re, k));
  if (tag === "dots") return g.how;
  if (tag === "colour") return g.by;
  return undefined;
}
// the gold words to copy: the longest stretch of one piece that starts and ends at word edges and that the
// label's pattern matches in full
function oracleCopy(pieces, re, endOk) {
  const isW = (ch) => /[\p{L}\p{N}]/u.test(ch || " ");
  let best = "";
  for (const p of pieces) for (let i = 0; i < p.length; i++) {
    if (!isW(p[i]) || isW(p[i - 1])) continue;
    for (let j = p.length; j > i + best.length; j--) {
      if (!isW(p[j - 1]) || isW(p[j])) continue;
      const t = p.slice(i, j);
      if ((!endOk || endOk(t)) && reFull(re, t)) { best = t; break; }
    }
  }
  return best;
}
// which control, in two steps: does the part change the map at all (or is it a question to answer in
// words)? then which control. Each: the options once, then worked examples as earlier turns, then this part.
const MAP_OR_WORDS = {
  map: "a request to change what the map shows: show, highlight, where are, select, compare, colour, open, reset, the map in a year, dots",
  words: "a question to answer in words: what is, who, why, how; what papers are about, their topics, results or methods; tell, explain, summarize",
};
const WORDS_SHOTS = [
  ["what is a scale-free network?", "words"],
  ["where are the papers about cascades?", "map"],
  ["tell me what they found", "words"],
  ["pick the papers on motifs", "map"],
  ["what are their main results?", "words"],
  ["how did the map look in 1985?", "map"],
  ["who wrote the first paper on small worlds?", "words"],
  ["colour by field", "map"],
  ["explain the main ideas of these papers", "words"],
  ["what are the key results on cascades?", "words"],
  ["who works on cascades?", "words"],
];
async function railShots(part, decided, ask, opts, shots, bias, tag = "", whole = null) {
  const head = `You operate a map of ${N.toLocaleString()} research papers in ${P.man.field}. For each message of the user, ${ask}\nOptions:\n` +
    Object.entries(opts).map(([k, v]) => `- ${k}: ${v}`).join("\n") + "\nAnswer with one option.";
  const turns = [{ role: "user", content: head }, { role: "assistant", content: "Understood." }];
  // with context (the adapter's map/words and control steps): the whole message, this part, what was decided
  const say = (m, p) => (whole != null ? `Message: "${m}"\nThis part: "${p}"` : `Message: "${p}"`);
  if (!rail.noShots) for (const [m, a] of shots) if (a in opts) turns.push({ role: "user", content: say(m, m) }, { role: "assistant", content: `Answer: "${a}"` });
  turns.push({ role: "user", content: say(whole, part) +
    (decided.length ? `\nAlready done for the earlier parts: ${decided.join("; ")}.` : "") });
  return railChoose(part, decided, ask, opts, turns, bias, tag);
}
const WORDS_SHOTS_T = [...WORDS_SHOTS.slice(0, 6), ["thanks, that is really helpful", "nothing"], ...WORDS_SHOTS.slice(6), ["I am preparing a lecture on this", "nothing"]];
const CONTROL_SHOTS_T = [...CONTROL_SHOTS.slice(0, 7), ["download these papers as a spreadsheet", "cannot"], ...CONTROL_SHOTS.slice(7), ["undo that", "cannot"]];
async function railControl(part, whole, decided, opts) {
  // the model leans to "map": on the test messages, map requests win by 3 or more (log-probability),
  // questions by less than 1 (questions about the papers just selected are the close ones)
  const mw = rail.tool
    ? await railShots(part, rail.context ? decided : [], rail.context ? "say whether this part of it asks to change the map, asks for an answer in words, or neither." : "say whether it asks to change the map, asks for an answer in words, or neither.",
        { ...MAP_OR_WORDS, nothing: NOTHING }, WORDS_SHOTS_T, rail.mwBias ? { words: rail.mwBias } : null, "mw", rail.context ? whole : null)
    : await railShots(part, [], "say whether it asks to change the map or asks for an answer in words.", MAP_OR_WORDS, WORDS_SHOTS, { words: 2 }, "mw");
  if (mw === "words") return "answer";
  if (mw === "nothing") return "nothing";
  const o2 = { ...opts }; delete o2.answer;
  if (rail.tool) o2.cannot = CANNOT;
  // a control the part gives no sign of is not offered (no paper to open without "open"/"paper"/a quote)
  if (!rail.tool && !/\b(open|read|paper)\b|["“]/i.test(part)) delete o2.open;
  if (!rail.tool && !/\bcolou?r/i.test(part)) delete o2.colour;
  return rail.tool && rail.context
    ? railShots(part, decided, "say which map control this part of it asks for.", o2, CONTROL_SHOTS_T, null, "control", whole)
    : railShots(part, [], "say which map control it asks for.", o2, rail.tool ? CONTROL_SHOTS_T : CONTROL_SHOTS, null, "control");
}
// words that cannot start or end a copied set ("papers on", "the")
const EDGE_WORDS = /^(the|a|an|of|on|in|at|about|over|with|by|to|for|and|or|from|papers?|works?|research|literature|articles?|titles?|titled|called|named|everything|all|me|show|find|highlight|select|compare|compared|open|how|what|where|who|why|do|does|did|is|are|was|were|sit|sits|look|looks|differ|differs|move|moved|change|changed|'s|’s)$/i;
const edgeOk = (t) => { const w = t.split(/\s+/); return !EDGE_WORDS.test(w[w.length - 1]) && !EDGE_WORDS.test(w[0]); };
// a set's words stay inside one piece of the message: they never run over "with", "and", "up to", ...
function piecesOf(q, kind) {
  if (rail.tool && rail.set === "q" && kind !== "title" && kind !== "open")
    return q.split(/\s*(?:\b(?:with|versus|vs\.?|against|and|compared (?:to|with)|than|up to|until|before|after|since|from|then|in the (?:years?|box)|in \d{4}|the papers in|everyone|everything|all papers)\b|[,;:?!.()"“”]|\[set A\]|\b\d{4}s?\b)\s*/i).map((t) => t.trim()).filter(Boolean);
  const cut = kind === "open" ? /\s*(?:\b(?:in the title|in their titles?|titled|called|named|the paper|open)\b|["“”]|\[set A\])\s*/i
    : kind === "title"
    ? /\s*(?:\b(?:with|in the title|in their titles?|titled|called|named|the paper|open)\b|["“”]|\[set A\])\s*/i
    : /\s*(?:\b(?:with|versus|vs\.?|against|and|or|compared (?:to|with)|than|up to|until|before|after|since|from|then|in the (?:years?|box)|in \d{4}|the papers in|everyone|everything|all papers)\b|[,;:?!.()"“”]|\[set A\]|\b\d{4}s?\b)\s*/i;
  return q.split(cut).map((t) => t.trim()).filter(Boolean);
}
async function railCopy(q, decided, ask, kind, avoid = "") {
  let pieces = piecesOf(q, kind);
  if (avoid) { const p2 = pieces.filter((t) => !t.toLowerCase().includes(avoid.toLowerCase())); if (p2.length) pieces = p2; }
  const turns = railAsk(q, decided, ask + "\nCopy the words exactly from the message."), endOk = kind === "open" ? null : edgeOk;
  let r, gold;
  if (rail.oracle) {
    const g = rail.oracle[rail.part], re = kind === "open" ? g && g.open_re : g && g.sets && g.sets[rail.set] && g.sets[rail.set].re;
    gold = re ? oracleCopy(pieces, re, endOk) : "";
    if (!gold) rail.unreach.push({ tag: kind === "open" ? "open" : "copy", part: rail.part, set: rail.set, re, pieces });
    r = gold;
  } else r = await window.AtlasModel.extract({ turns, source: q, sources: pieces, endOk, tool: rail.tool });
  if (rail.log) rail.log.push({ type: "extract", tag: kind === "open" ? "open" : "copy", part: rail.part, set: rail.set, turns, prefix: 'Answer: "', source: q, sources: pieces,
    edge: !!endOk, gold, picked: r });
  railTrace.push(`${ask} → "${r}"`);
  return kind === "open" ? r : r.replace(/^(?:(?:the|papers?|on|about|by|of)\s+)+/i, "").trim();
}
// the copy runs on over up to two words on either side inside its piece, up to a filler word
// ("compare temporal networks" -> not just "networks"; "papers on scale-free networks differ" -> "scale-free networks")
function tailOf(q, v, kind, avoid) {
  const p = piecesOf(q, kind).filter((t) => !avoid || !t.toLowerCase().includes(avoid.toLowerCase()))
    .find((t) => (" " + t.toLowerCase() + " ").includes(" " + v.toLowerCase() + " "));
  if (!p) return v;
  const w = p.split(/\s+/), lo = w.map((x) => x.toLowerCase()), vw = v.toLowerCase().split(/\s+/);
  let i = 0;
  while (i <= w.length - vw.length && lo.slice(i, i + vw.length).join(" ") !== vw.join(" ")) i++;
  if (i > w.length - vw.length) return v;
  let a = i, b = i + vw.length;
  while (b < w.length && b - i - vw.length < 2 && !EDGE_WORDS.test(w[b])) b++;
  while (a > 0 && i - a < 2 && !EDGE_WORDS.test(w[a - 1])) a--;
  return w.slice(a, b).join(" ");
}
// the copy may stop a word short ("network" of "network robustness"): offer it one word longer on either
// side, inside its piece of the message, until the model keeps it as it is
async function railGrow(q, decided, which, v, kind, avoid = "") {
  const pieces = piecesOf(q, kind).filter((t) => !avoid || !t.toLowerCase().includes(avoid.toLowerCase()));
  for (let n = 0; n < 4; n++) {
    const p = pieces.find((t) => (" " + t.toLowerCase() + " ").includes(" " + v.toLowerCase() + " "));
    if (!p) break;
    const w = p.split(/\s+/), vw = v.split(/\s+/), lo = w.map((x) => x.toLowerCase());
    let i = 0;
    while (i <= w.length - vw.length && lo.slice(i, i + vw.length).join(" ") !== v.toLowerCase()) i++;
    const opts = { [v]: "" };
    if (i > 0 && !EDGE_WORDS.test(w[i - 1])) opts[w.slice(i - 1, i + vw.length).join(" ")] = "";
    if (i + vw.length < w.length && !EDGE_WORDS.test(w[i + vw.length])) opts[w.slice(i, i + vw.length + 1).join(" ")] = "";
    if (Object.keys(opts).length === 1) break;
    const pick = await railChoose(q, decided, `Which words name ${which}?`, opts, null, null, "grow");
    if (pick === v) break;
    v = pick;
  }
  return v;
}
// spans of years one could mean, from the years the message names: {words: span}
function spanOptions(q) {
  const o = {};
  for (const y of new Set((q.match(/\b(1[89]\d\d|20\d\d)(?=s?\b)/g) || []).map(Number))) {
    if (y % 10 === 0) o[`the ${y}s`] = `${y}-${y + 9}`;
    o[`up to ${y}`] = `-${y}`; o[`before ${y}`] = `-${y - 1}`; o[`from ${y} on`] = `${y}-`; o[`after ${y}`] = `${y + 1}-`;
  }
  for (const m of q.matchAll(/\b(\d{4})\s*(?:-|–|to)\s*(\d{4})\b/g)) o[`${m[1]} to ${m[2]}`] = `${m[1]}-${m[2]}`;
  return o;
}
const spanWords = (y) => { const [a, b] = y.split("-"); return !a ? `up to ${b}` : !b ? `from ${a} on` : +b - +a === 9 && /0$/.test(a) ? `the ${a}s` : `${a} to ${b}`; };
const NEGATED = /\b(not|except|excluding|without|other than|leave out|minus)\b|n['’]t\b/i;
// a negation governs a span when it is among the 5 words before it, in the same clause ("not the ones before 2000")
const negBefore = (q, text) => {
  const i = q.toLowerCase().indexOf(String(text).toLowerCase());
  if (i < 0) return false;
  return NEGATED.test(q.slice(0, i).split(/[,;:]|\bbut\b(?!\s+not)/i).pop().trim().split(/\s+/).slice(-5).join(" "));
};
// the other side of an open span of years ("-1999" <-> "2000-"); a closed span has no single other side
const invertSpan = (y) => { const m = y.match(/^(\d{4})?-(\d{4})?$/); return !m ? null : !m[1] && m[2] ? `${+m[2] + 1}-` : m[1] && !m[2] ? `-${+m[1] - 1}` : null; };
async function railSet(q, decided, which, kinds0, other = "", key = "q") {
  rail.set = key;
  const kinds = kindsFor(q, kinds0);
  if (/^box$/.test(other)) delete kinds.box;
  if (other && "all" in kinds && !/\b(all|every\w*|else|rest|others?|overall|whole|entire)\b/i.test(q)
      && (spansSaid(q).length || /\b(with|vs\.?|versus|against|and|than)\s+\S/i.test(q.replace(/\[set A\]/, "")))) delete kinds.all;
  let kind = await railShots(q, decided, `say what kind of set ${which} is.`, Object.fromEntries(Object.keys(kinds).map((k) => [k, KIND_OPTS[k]])), other ? KIND_SHOTS_B : KIND_SHOTS, null, "kind");
  railSet.said = "";
  if (kind === "all") return "all papers";
  if (kind === "box") { railSet.said = (q.match(/\b(?:(?:the\s+)?papers\s+in\s+)?(?:the\s+)?(?:drawn\s+)?box\b/i) || [""])[0]; return "box"; }
  if (kind === "years") {
    // the spans the message spells out ("the 2000s", "before 1990", "1990-2005"), in order; else any span
    // its years could mean; never the other set's span
    const used = (other.match(/^years (.+)$/) || [])[1];
    let spans = Object.fromEntries(spansSaid(q).filter((y) => y !== used).map((y) => [spanWords(y), y]));
    if (rail.tool) for (const sp of spansSaid(q, true)) if (negBefore(q, sp.text)) { const v = invertSpan(sp.y); if (v && v !== used) spans[spanWords(v)] = v; }
    if (!Object.keys(spans).length) spans = Object.fromEntries(Object.entries(spanOptions(q)).filter(([, y]) => y !== used));
    if (!Object.keys(spans).length) throw new Error("say which years, e.g. before 1990, the 2000s, 1990-2005");
    const pick = await railChoose(q, decided.concat(`${which} is a span of years`), `Which years are ${which}?`, Object.fromEntries(Object.keys(spans).map((k) => [k, ""])), null, null, "span", spans);
    railSet.said = (spansSaid(q, true).find((s) => s.y === spans[pick]) || {}).text || "";
    return "years " + spans[pick];
  }
  const what = { topic: "the topic words", author: "the person's name", title: "the title words" }[kind];
  let v = await railCopy(q, decided.concat(`${which} is ${KIND_OPTS[kind]}`), `What are ${what} for ${which}?`, kind, other.replace(/^(topic|author|title) /, ""));
  const avoid = other.replace(/^(topic|author|title) /, "");
  if (v && kind !== "title" && !rail.tool) v = tailOf(q, v, kind, avoid);
  if (v) v = await railGrow(q, decided.concat(`${which} is ${KIND_OPTS[kind]}`), which, v, kind, avoid);
  // a name written with capitals, or an author's name: one more check, person or topic?
  if (v && ((kind === "author" && !/\p{Lu}/u.test(v)) || (kind === "topic" && "author" in kinds0 && /\p{Lu}/u.test(v) && !q.startsWith(v)))) {
    const pk = await railChoose(q, decided, `Is "${v}" a person's name or topic words?`, { "a person's name": "", "topic words": "" }, null, null, "person");
    kind = pk === "topic words" ? "topic" : "author";
  }
  if (!v && other && "all" in kinds) { railTrace.push("(nothing to copy: set B is all papers)"); return "all papers"; }
  if (!v) throw new Error(`could not find ${what} for ${which} in the message`);
  railSet.said = v;
  return `${kind} ${v}`;
}
// the parts of a message, one control each: parts start where a new instruction does ("…, and show…")
// the parts of a message with the words that separated each from the one before ({text, sep})
const PART_VERB = "show|colou?r|highlight|select|pick|compare|find|open|tell|explain|summari[sz]e|describe|what|which|who|how|why|zoom|reset|go|make|draw|give|list|turn|stop|only" +
  "|export|save|share|undo|redo|sort|download|print|hide|remove|exclude|ask|say|send|email|copy|filter|count|drop|switch|add|set|forget|put|mark|flag|cut";
function railPartsX(q) {
  const VERB = PART_VERB;
  // commas inside a quoted title, or in a title after "open"/"called"/"titled", do not split ("open Networks, crowds, and markets")
  const KEEP = "\u0001";
  q = q.replace(/["“][^"“”]*["”]/g, (m) => m.replace(/,/g, KEEP))
    .replace(new RegExp(`\\b(open|called|titled|named)\\s+(.*)$`, "i"), (m) => m.replace(new RegExp(`,(?!\\s*(?:(?:and\\s+)?(?:${VERB}|then|also|please|pls|thanks?|thx|cheers|and\\s+(?:${VERB}))\\b))`, "gi"), KEEP));
  const SEP = new RegExp(`\\s*(?:;|,(?!(?<=\\d,)\\d{3}\\b)|(?<=[.?!])(?<!\\b(?:vs|e\\.g|i\\.e|cf|al|etc)\\.)\\s+|(?:\\band\\s+)?\\bthen\\b|\\band\\s+also\\b|(?:\\band\\b|\\bn\\b|&)(?=\\s+(?:${VERB})\\b))\\s*`, "gi");
  const raw = [];
  let last = 0, sep = "", m;
  while ((m = SEP.exec(q))) {
    if (!m[0].length) { SEP.lastIndex++; continue; }
    raw.push({ text: q.slice(last, m.index), sep }); sep = m[0].trim() || " "; last = m.index + m[0].length;
  }
  raw.push({ text: q.slice(last), sep });
  const out = [];
  let carry = "";
  for (const r of raw) {
    const text = r.text.replaceAll(KEEP, ",").trim(), sp = (carry + " " + r.sep).trim();
    if (text.length <= 2 || /^(and|then|also|so|or|plus|but|ok|okay|n)$/i.test(text)) { carry = (sp + " " + text).trim(); continue; }
    carry = "";
    // "select them", "and highlight those": the object is the part before; one part
    if (out.length && /^(?:(?:and|n|&|then|also)\s+)?(?:please\s+|pls\s+)?(?:select|slct|sel|highlight|hl|find|fnd|show|open|pick|mark)\s+(?:them|it|those|these|that|this|em)(?:\s+(?:please|pls|too|as well|now|again|for me))?[.!?]*$/i.test(text)) {
      const pr = out[out.length - 1]; pr.text = `${pr.text}${/^[,;]/.test(sp) ? sp : " " + sp} ${text}`.replace(/\s+/g, " "); continue;
    }
    out.push({ text, sep: sp });
  }
  return out;
}
function railParts(q) { return railPartsX(q).map((x) => x.text); }
// o: {tool, log, oracle, mwBias} (see rail); tool defaults to "the adapter is loaded"
async function railPlan(q0, job, o = {}) {
  railTrace = [];
  rail = { tool: o.tool ?? !!(window.AtlasModel && window.AtlasModel.hasTool), log: o.log || o.oracle ? [] : null, oracle: o.oracle || null, part: 0, set: null, unreach: [],
    mwBias: o.mwBias ?? (o.tool ?? !!(window.AtlasModel && window.AtlasModel.hasTool) ? 0 : 2), noShots: o.shots === false, context: o.context !== false };
  let q = q0;
  const kNum = (s) => s.replace(/\b(\d+(?:\.\d+)?)\s*(?:k|thousand)\b/gi, (_, x) => String(Math.round(+x * 1000)));   // "3k", "n=5k", "2 thousand"
  const acts = [], decided = [], numsSaid = (s) => kNum(s).replace(/\b(1[89]\d\d|20\d\d)s?\b/g, "").match(/\b\d[\d,]*\b/g);
  const PX = railPartsX(q), parts = PX.map((x) => x.text);
  q = q0;
  const asks = [], dropped = [], cant = [], nothing = [];
  for (const [k, part] of parts.entries()) {
    rail.part = k; rail.set = null;
    job.set(`Reading the request: part ${k + 1} of ${parts.length}…`);
    // a second highlight / select (another condition) only where the part is joined on ("then", "and", "but", ...)
    const joined = /\b(then|and|also|plus|but|n|&)\b|^;/i.test(PX[k].sep) || /^(?:and|also|now|only|but|plus|then|just|not|except|excluding|without|of (?:those|these|them)|among (?:those|these|them))\b/i.test(part);
    const opts = Object.fromEntries(Object.entries(CONTROLS).filter(([c]) => c === "answer" || (rail.tool && joined && (c === "highlight" || c === "select")) || !acts.some((a) => a.key === c)));
    const key = await railControl(part, q0, decided, opts), c = CONTROL_DO[key] || key;
    if (c === "none") { asks.push(part); continue; }
    if (c === "nothing") { nothing.push(part); continue; }
    if (c === "cannot") { cant.push(part); continue; }
    q = part;
    try {
    const a = { do: c, key }, yearsSaid = q.match(/\b(1[89]\d\d|20\d\d)\b/g), nums = numsSaid(q);
    if (c === "compare") {
      // "... up to 2012" at the end, the only span of years said: the cut of the map, not a set
      const cut = q.match(/\s*\b(?:up to|until|through|till|to|as of|cut(?:ting)?(?: the map)? at)\s+(?:the\s+)?(?:year\s+)?(\d{4})\s*[?.!]*\s*$/i);
      if (cut && spansSaid(q).length <= 1 && !/\d{4}\s*$/.test(q.slice(0, cut.index))) { a.to = +cut[1]; q = q.slice(0, cut.index); }
      const prevSet = [...acts].reverse().find((x) => (x.do === "find" || x.do === "select") && typeof x.q === "string" && x.q !== "box");
      const pron = rail.tool && prevSet ? q.match(/^\s*(?:(?:and|then|now)\s+)*(?:compare|contrast|cmp|put)\s+(it|them|those|these|that|this)\b/i) : null;
      if (pron) { a.a = prevSet.q; railSet.said = ""; railTrace.push(`(set A is the set just highlighted: ${a.a})`); }
      else a.a = await railSet(q, decided, "set A (the first set)", Object.fromEntries(Object.entries(KIND_OPTS).filter(([k2]) => k2 !== "all")), "", "A");
      // set B is read from the message with set A's words taken out ("compare [set A] with all papers")
      const said = railSet.said, upto = q.match(/\b(?:up to|until|through|till)\s+(\d{4})\b/i);
      let qb = pron ? q.slice(0, pron.index + pron[0].length - pron[1].length) + "[set A]" + q.slice(pron.index + pron[0].length)
        : said ? q.replace(new RegExp(said.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "[set A]") : q;
      if (upto && !/^years/.test(a.a)) qb = qb.replace(upto[0], " ").replace(/\s+/g, " ").trim();   // the cut of the map, not a set
      a.b = await railSet(qb, decided.concat(`set A is ${a.a}`), "set B (the second set)", KIND_OPTS, a.a, "B");
      // set A is the one the message names first ("compare the box with percolation": A is the box)
      const posB = railSet.said ? qb.toLowerCase().indexOf(railSet.said.toLowerCase()) : -1;
      if (posB >= 0 && posB < qb.indexOf("[set A]")) { [a.a, a.b] = [a.b, a.a]; railTrace.push("(set B is named first: swapped)"); }
      // "before 1990 ... after 1990": the two spans meet, no year falls between them
      const m1 = a.a.match(/^years -(\d{4})$/), m2 = a.b.match(/^years (\d{4})-$/);
      if (m1 && m2 && +m2[1] === +m1[1] + 2) a.b = `years ${+m1[1] + 1}-`;
      const m3 = a.a.match(/^years (\d{4})-$/), m4 = a.b.match(/^years -(\d{4})$/);   // "after 2015 ... before 2015"
      if (m3 && m4 && +m3[1] === +m4[1] + 2) a.a = `years ${+m4[1] + 1}-`;
      if (upto && a.to == null && !/^years/.test(a.a) && !/^years/.test(a.b)) a.to = +upto[1];
      decided.push(`compare ${a.a} with ${a.b}`);
    } else if (c === "find" || c === "select") {
      a.q = await railSet(q, decided, `the set of papers to ${c === "find" ? "highlight" : "select"}`, Object.fromEntries(Object.entries(KIND_OPTS).filter(([k2]) => k2 !== "all")));
      decided.push(`${c} ${a.q}`);
      const said1 = railSet.said;
      if (rail.tool) {
        const pos = (t) => { const i = t ? q.toLowerCase().indexOf(String(t).toLowerCase()) : -1; return i < 0 ? 1e9 : i; };
        const extra = [{ a, at: pos(said1) }];
        // a span said in the same part (not when the first set is itself a span)
        const sps = !/^years/.test(a.q) ? spansSaid(q, true) : [];
        let spanText = "";
        if (sps.length === 1) {
          const y = negBefore(q, sps[0].text) ? invertSpan(sps[0].y) || sps[0].y : sps[0].y;
          spanText = sps[0].text; extra.push({ a: { do: c, key: c + "+years", q: `years ${y}` }, at: pos(spanText) });
          railTrace.push(`(and the span said: years ${y})`);
        }
        // a second condition: the rest of the part, the first set and the span masked, still names something
        const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        let rest = said1 ? q.replace(new RegExp(esc(said1), "i"), "[set A]") : "";
        if (rest && spanText) rest = rest.replace(new RegExp(esc(spanText), "i"), " ");
        const tail = rest.replace(/\[set A\]/g, " ");
        if (said1 && tail.split(/[\s,.;:!?]+/).some((w) => w.length > 2 && !EDGE_WORDS.test(w) && !/^(papers?|ones?|stuff|work|please|pls|map|them|me|you|can|could|would|the|set|articles?|only|just|also|now)$/i.test(w))) {
          const more = await railChoose(q, decided, "Does this part name a second condition for the same papers?", { no: "one set of papers", yes: "two conditions: e.g. a person's papers on a topic" }, null, null, "more");
          if (more === "yes") {
            const k1 = /^(\w+)/.exec(a.q)[1], K2 = Object.fromEntries(Object.entries(KIND_OPTS).filter(([k2]) => k2 !== "all" && k2 !== "years" && k2 !== k1));
            try {
              const q2 = await railSet(rest, decided, "the second condition", K2, a.q, "q2");
              extra.push({ a: { do: c, key: c + "+2", q: q2 }, at: pos(railSet.said) });
            } catch (e) { if (e.modelFault) throw e; railTrace.push(`(second condition: ${e.message})`); }
          }
        }
        if (extra.length > 1) {
          extra.sort((x, y) => x.at - y.at);
          for (const x of extra) { acts.push(x.a); if (x.a !== a) decided.push(`${c} ${x.a.q}`); }
          continue;
        }
      }
    } else if (c === "years") {
      a.to = yearsSaid ? +yearsSaid[yearsSaid.length - 1] : "all";
      if (yearsSaid && new RegExp(`\\b(?:before|prior to|pre-?)\\s*${a.to}\\b`, "i").test(q)) a.to -= 1;
      decided.push(`years up to ${a.to}`);
    } else if (c === "dots") {
      // "dots 2000", "the top 2000 papers": a year-like number is a count here, unless it reads as a year ("up to 2000")
      const n4 = kNum(q).replace(/\b(?:in|since|before|after|until|till|through|up to|from|of|by|as of|around)\s+(?:the\s+)?(?:year\s+)?(1[89]\d\d|20\d\d)s?\b|\b(1[89]\d\d|20\d\d)s\b/gi, "").match(/\b\d[\d,]*\b/g);
      if (nums || n4) a.n = +(nums || n4)[0].replace(/,/g, "");
      else {
        const how = await railChoose(q, decided, "Fewer or more dots?", { all: "every paper, all the dots again", more: "more dots", fewer: "fewer dots" }, null, null, "dots");
        a.n = how === "all" ? "all" : how === "fewer" ? Math.max(PMIN, Math.round(dotCount / 4)) : Math.min(N, dotCount * 4);
      }
      decided.push(`dots ${a.n}`);
    } else if (c === "colour") {
      a.by = await railChoose(q, decided, "Colour the dots by what?", { field: "the research field", year: "the publication year" }, null, null, "colour");
      decided.push(`colour by ${a.by}`);
    } else if (c === "open") {
      a.q = await railCopy(q, decided, "What are the title words of the paper to open?", "open");
      if (!a.q) continue;
      decided.push(`open “${a.q}”`);
    } else if (c === "stop_compare") { a.do = "compare_off"; decided.push("comparison off"); }
    else decided.push(c);
    acts.push(a);
    } catch (e) {
      if (e.modelFault) throw e;      // the model failed (model.js already retried without the cache): not this part's fault
      // one part that cannot be read (nothing to copy, no years) is dropped; the other parts still run
      if (isQuestion(part)) { railTrace.push(`(${e.message}: a question, answered in words)`); asks.push(part); }
      else { railTrace.push(`(${e.message}: part dropped)`); dropped.push(e.message); }
    }
  }
  // the parts that change nothing on the map are the question, answered in words
  if (!acts.length && !asks.length && !cant.length && dropped.length) throw new Error(dropped[0]);   // nothing left: say why
  for (let i = 0; i + 1 < acts.length; i++) {
    const x = acts[i], y = acts[i + 1];
    if (x.do === "compare" && x.to == null && y.do === "years" && typeof y.to === "number" && !/^years/.test(x.a) && !/^years/.test(x.b)) { x.to = y.to; acts.splice(i + 1, 1); }
  }
  return { acts: acts.map(({ key, ...a }) => a), question: asks.join(", "), cant, nothing };
}
// railPlan, and on a model fault with the adapter the same message planned by the rails without it
async function railPlanSafe(q, job, o = {}) {
  try { return await railPlan(q, job, o); }
  catch (e) {
    const tool = o.tool ?? !!(window.AtlasModel && window.AtlasModel.hasTool);
    if (!e.modelFault || !tool || o.oracle) throw e;
    console.warn(`planner: ${e.message}; planned again without the adapter`);
    const t0 = railTrace.slice();
    const r = await railPlan(q, job, { ...o, tool: false });
    railTrace = t0.concat(`(model fault with the adapter: ${e.message}; planned again without the adapter)`, railTrace);
    return { ...r, fallback: e.message };
  }
}
// spans of years the message names, in order ("before 1990 and after" -> before 1990, after 1990)
function spansSaid(q, withText = false) {
  const out = [], re = /\b(?:(between)\s+)?(?:from\s+)?(\d{4})\s*(?:-|–|to|until|till|through|(and))\s*(\d{4})\b|\b(before|until|up to|prior to|after|since|from|pre|post)[\s-]+(?:the\s+)?(?:years?\s+)?(\d{4})\b|\b(?:the\s+)?(\d{3})0s\b|\b(?:the\s+)?['’]?([2-9])0s\b|\b(?:and|vs\.?|versus|with)\s+(after|before|later|earlier)\b(?!\s+(?:the\s+)?(?:years?\s+)?\d)/gi;
  let m, last = null;
  while ((m = re.exec(q))) {
    let y;
    if (m[2]) { if (m[3] && !m[1]) { re.lastIndex = m.index + m[0].indexOf(m[2]) + 4; continue; } y = `${m[2]}-${m[4]}`; }   // "1990 and 2000" alone is two years
    else if (m[6]) { y = yearsFromText(`${m[5]} ${m[6]}`); last = +m[6]; }
    else if (m[7]) y = `${m[7]}0-${m[7]}9`;
    else if (m[8]) y = `19${m[8]}0-19${m[8]}9`;
    else if (m[9] && last) y = /after|later/i.test(m[9]) ? `${last}-` : `-${last - 1}`;
    if (y) out.push(withText ? { y, text: m[0] } : y);
  }
  return out;
}
// a "question" that is the request itself (no question mark, no question word) is not a question
const isQuestion = (t) => /\?\s*$/.test(t) || /^(what|which|who|why|how|when|where|is|are|does|do|can|could|tell|explain|summari[sz]e|describe|list|give)\b/i.test(t.trim());
async function idsFor(q, kind = "words") {
  return (await fetch(`/api/${kind === "titles" ? "title_ids" : "word_ids"}?q=${encodeURIComponent(q)}`)).json();
}
function frameOn(ids) {
  if (!ids.length) return;
  try { helios.frameNetwork({ nodeIndices: ids.length > 20000 ? ids.filter((_, k) => k % Math.ceil(ids.length / 20000) === 0) : ids, animate: true, paddingRatio: 0.15 }); }
  catch (e) { console.warn("frame", e); }
}
function selectTopic(q, ids) {
  const pool = ids.filter((i) => P.coded[i]);
  if (!pool.length) throw new Error(`none of the ${q} has an embedding in this package`);
  let pick = pool;
  if (pool.length > MAX_MIX) {
    const sh = pool.slice();
    for (let k = sh.length - 1; k > 0; k--) { const j = (Math.random() * (k + 1)) | 0; [sh[k], sh[j]] = [sh[j], sh[k]]; }
    pick = sh.slice(0, MAX_MIX);
  }
  mark(ids, "SELECTED");
  setTarget({ kind: "set", q, members: ids, ids: pick });
}
// run one action; returns a short line for the log
async function act(a) {
  const d = String(a.do || "").toLowerCase();
  if (d === "years") {
    setYear(a.to === "all" || a.to == null ? "all" : +a.to);
    if (a.to !== "all" && a.to != null && +a.to < yLo) { act.early = +a.to; return `papers up to ${yearCut} (the time slider starts at ${yLo})`; }
    return a.to === "all" ? "all years" : `papers up to ${yearCut}`;
  }
  if (d === "dots") { setDots(a.n === "all" ? N : +a.n || N); return `${dotCount.toLocaleString()} dots`; }
  if (d === "colour" || d === "color") {
    const by = /year/i.test(a.by) ? "year" : "field";
    if (comparing) colourBefore = by; else colourBy(by);
    return `colour by ${by}${comparing ? " (after the comparison)" : ""}`;
  }
  if (d === "compare") {
    const A = readSet(a.a), B = readSet(a.b ?? "");
    if (A.kind === "all") throw new Error(`set a cannot be all papers; a is one of ${SET_GRAMMAR}`);
    if (a.to != null && A.kind !== "years" && B.kind !== "years") { setYear(a.to === "all" ? "all" : +a.to, { recompare: false }); if (a.to !== "all" && +a.to < yLo) act.early = +a.to; }
    else if (A.kind === "years" || B.kind === "years") setYear("all", { recompare: false });   // a span of years is cut by itself
    Object.assign(sets.A, A, { label: null }); Object.assign(sets.B, B, { label: null });
    sets.A.sync(); sets.B.sync();
    if (!(await compare())) throw new Error(compareError);
    return `compare ${nameOf(sets.A)} with ${nameOf(sets.B)}${scoped ? `, only ${filterName(scoped)}` : ""}`;
  }
  if (d === "compare_off") { compareOff(); return "comparison off"; }
  if (d === "find" || d === "select") {
    const def = readSet(a.q);
    if (def.kind === "selection") {    // the box: not a step of the chain
      const ids = Array.from(await members(def));
      if (d === "find") { mark(ids, "HIGHLIGHTED"); return `${ids.length.toLocaleString()} papers in the box highlighted`; }
      selectTopic("the box", ids); return `selected ${ids.length.toLocaleString()} papers in the box`;
    }
    const before = chain.length;
    const f = await addFilter(def, { select: d === "select", replace: true });
    const n = f ? f.ids.length : 0, own = chain[chain.length - 1].ids.length;
    const name = `papers ${stepName(chain[chain.length - 1])}`;
    if (!own) { chain.pop(); await recompute(); return `no ${name}`; }
    const within = chain.filter((st) => st.type === "filter").length > 1 ? ` (${n.toLocaleString()} left after the other conditions)` : "";
    return d === "find" ? `${own.toLocaleString()} ${name} highlighted${within}` : `selected ${own.toLocaleString()} ${name}${within} (the LLM answers from them)`;
  }
  if (d === "open") {
    let ids = await idsFor(String(a.q || ""), "titles");
    if (!ids.length) ids = await idsFor(String(a.q || ""));
    if (!ids.length) return `no paper titled “${a.q}”`;
    const i = ids.reduce((b, j) => (P.cites[j] > P.cites[b] ? j : b), ids[0]);
    focusPaper(i);
    return `opened paper ${i}`;
  }
  if (d === "reset") {
    compareOff(); setYear("all"); setDots(N); closeTarget(); await clearChain();
    helios.frameNetwork({ animate: true, paddingRatio: 0.12 });
    return "whole map";
  }
  return `(unknown action ${d})`;
}
const talkLog = $("talk-log");
function talkLine(cls, html) {
  // a new request: everything before it becomes the past (faded, flowing up)
  if (cls === "user") talkLog.querySelectorAll(".msg:not(.old), .hello").forEach((m) => m.classList.add("old"));
  const el = document.createElement("div"); el.className = `msg ${cls}`; el.innerHTML = html;
  talkLog.appendChild(el); talkLog.scrollTop = talkLog.scrollHeight; return el;
}
async function waitForModel(job) {
  const M = window.AtlasModel;
  if (!M) throw new Error("no model on this page");
  if (M.state.phase === "error") throw new Error(`the model could not start: ${M.state.error}`);
  if (M.state.phase !== "ready") job.wait("waiting for the model (progress at the top)");
  await M.start();
}
let talkBusy = false, lastPlan = "";
async function talk(q) {
  if (talkBusy) return;
  talkBusy = true;
  talkLine("user", esc(q));
  const job = Jobs.add(`Map chat: “${q.slice(0, 40)}${q.length > 40 ? "…" : ""}”`);
  const line = talkLine("acts", `<span class="stage-t">reading the request…</span>`);
  try {
    await waitForModel(job);
    job.set("Reading the request (base model)…");
    // rails: the model makes one small decision at a time, each from a fixed list or copied from the message
    const { acts: acts0, question: q2, cant, nothing } = await railPlanSafe(q, job);
    const acts = talkOrder(acts0);
    const chainBefore = new Set(chain.filter((st) => st.type === "filter").map((st) => st.id));
    act.early = null;
    lastPlan = railTrace.join("\n");
    const done = [], failed = [];
    for (const a of acts) { job.set(`Doing: ${a.do}`); try { done.push(await act(a)); } catch (e) { done.push(`${a.do}: ${e.message}`); failed.push(e.message); } }
    line.innerHTML = done.length ? done.map((d) => `→ ${esc(d)}`).join("<br>") : `<span class="muted">(no change to the map)</span>`;
    if (act.early != null) {
      const y = act.early;
      offer(`The time slider starts at ${yLo}, so the map now shows everything up to ${yLo}.`, [[`highlight the papers up to ${y}`, () => act({ do: "find", q: `years -${y}` })]]);
    }
    const added = chain.filter((st) => st.type === "filter" && !chainBefore.has(st.id)), old = chain.filter((st) => st.type === "filter" && chainBefore.has(st.id));
    if (added.length && old.length && acts.some((a) => a.do === "find" || a.do === "select"))
      offer(`On top of: papers ${old.map(stepName).join(", ")} (from before).`, [[`only papers ${added.map(stepName).join(", ")}`, () => { chain = chain.filter((st) => !chainBefore.has(st.id)); return recompute({ frame: true }); }]]);
    for (const t of nothing || []) if (looksLikeRequest(t)) talkLine("assistant", `I did not act on: “${esc(t)}”.`);
    for (const c of cant || []) talkLine("assistant", `I can't do that on this map: “${esc(c)}”. The map can highlight or select papers, compare two sets, ` +
      `show the map up to a year, change the number of dots, colour by field or year, open a paper, or reset.`);
    const question = q2;
    // not understood: ask back with choices instead of guessing (a name the map does not know, or a message
    // that is neither an instruction nor a question)
    const ask = await clarify(q, acts, failed, question);
    if (ask) { askBack(ask.text, ask.options); job.done(); return; }
    if (question) {
      let ct = chatTarget();
      if (!ct && filter && filter.ids.length) {    // nothing selected: the papers the conditions leave are the context
        const pool = filter.ids.filter((i) => P.coded[i]);
        const pick = pool.length > MAX_MIX ? pool.slice().sort(() => Math.random() - 0.5).slice(0, MAX_MIX) : pool;
        if (pick.length) ct = { ids: pick, weights: pick.map(() => 1 / pick.length), about: filter.name };
      }
      const out = talkLine("assistant", `<span class="stage-t">${ct ? "mixing the selected papers…" : "answering…"}</span>`);
      let text = "";
      job.set(ct ? "Answering with the selected papers' adapter…" : "Answering (no papers selected: base model)…");
      if (ct) {
        // say what the user is looking at, so "his", "they", "these" have something to point to
        const about = ct.about || (target?.kind === "set" ? target.q : target?.kind === "box" ? "the papers inside the loop" : target?.kind === "paper" ? `the paper “${target.paper?.title || ""}”` : null);
        const content = (about ? `(I am looking at ${about} on the map.) ${question}` : question)
          + "\n\nAnswer directly, from what these papers are about.";
        // a question that asks for several things (open problems, three questions, …) starts as a list
        const listy = /\b(list|name|give|suggest|propose|what are|which|open|\d+|two|three|four|five|several|some)\b[^?]*\b(questions?|problems?|directions?|ideas?|gaps?|challenges?|topics?|methods?|themes?|limitations?|applications?)\b/i.test(question);
        await sse("/api/chat", { ids: ct.ids, weights: ct.weights, messages: [{ role: "user", content }], mode: ct.mode || "adapter", prefix: listy ? "1." : "" }, null, {
          stage: (d) => { if (d.stage === "generate" && !text) out.innerHTML = `<span class="stage-t">writing…</span>`;
            if (d.stage === "think" && !text) out.innerHTML = `<span class="stage-t">${esc(d.text.toLowerCase())}</span>`; },
          token: (tk) => { text += tk; out.innerHTML = md(text); talkLog.scrollTop = talkLog.scrollHeight; },
          text: (t) => { text = t; out.innerHTML = md(text); },
        });
      } else {
        await window.AtlasModel.generate({ mix: null, turns: [{ role: "user", content: `${question}\n\nAnswer directly and briefly.` }], maxTokens: 300, think: true,
          onThink: (r) => { if (!text) out.innerHTML = `<span class="stage-t">thinking… ${r.split(/\s+/).length} words</span>`; },
          onToken: (t) => { text = t; out.innerHTML = md(text) + `<div class="caption">No papers selected: the base model answered.</div>`; talkLog.scrollTop = talkLog.scrollHeight; } });
      }
    }
    job.done();
  } catch (e) {
    line.innerHTML = `<span class="warnline">${esc(e.message)}</span>`; job.fail(e.message);
  } finally { talkBusy = false; }
}
// What to ask back, or null. Rules, not the model: the small model guesses rather than doubting itself.
async function clarify(q, acts, failed, question) {
  // an author the package does not know: offer the names that share the surname
  for (const m of failed) {
    const who = (m.match(/no author matches “(.+)”/) || [])[1];
    if (!who) continue;
    const last = who.trim().split(/\s+/).pop();
    let hits = [];
    // the whole name with typos allowed, then anyone with that surname
    for (const qq of [who, last]) {
      if (hits.length) break;
      try { hits = (await (await fetch(`/api/authors?fuzzy=1&q=${encodeURIComponent(qq)}`)).json()).slice(0, 4); } catch (e) { /* none */ }
    }
    const options = hits.map((a) => [`${a.name} (${a.n} papers)`, `papers by ${a.name}`]);
    options.push([`papers that mention “${who}”`, `find papers on "${who}"`]);
    return { text: hits.length ? `No author named “${who}” in this map. Did you mean…` : `I could not find an author named “${who}”.`, options };
  }
  // nothing to do on the map and not a question: a bare name or topic ("Jesus Gonzares", "percolation")
  if (!acts.length && question && !isQuestion(q)) {
    const t = q.replace(/[.!]+$/, "").trim();
    const nameLike = /^\p{Lu}[\p{L}.'-]*(\s+\p{Lu}[\p{L}.'-]*){1,3}$/u.test(t);
    const options = nameLike
      ? [[`papers by ${t}`, `papers by ${t}`], [`papers that mention “${t}”`, `find papers on "${t}"`], [`tell me about ${t}`, `who is ${t}?`]]
      : [[`highlight papers on “${t}”`, `find papers on ${t}`], [`select them and ask about them`, `select papers on ${t}`], [`explain “${t}”`, `what is ${t}?`]];
    return { text: `What would you like to do with “${t}”?`, options };
  }
  return null;
}
// the acts of one message, as the app runs them: two sets of the same kind become one condition (their union);
// time cuts and dot counts after the set acts (a highlight resets both)
function talkOrder(acts) {
  const out = [], seen = new Map();
  for (const a of acts) {
    if ((a.do === "find" || a.do === "select") && typeof a.q === "string") {
      const d = readSet(a.q);
      if (["words", "author", "titles"].includes(d.kind)) {
        const k = `${a.do}|${d.kind}`;
        if (seen.has(k)) { const b = seen.get(k), bd = readSet(b.q); b.q = { kind: bd.kind, q: `${bd.q} or ${d.q}` }; continue; }
        const c = { ...a }; seen.set(k, c); out.push(c); continue;
      }
    }
    out.push(a);
  }
  const later = (a) => a.do === "years" || a.do === "dots";
  return out.some((a) => a.do === "find" || a.do === "select") ? [...out.filter((a) => !later(a)), ...out.filter(later)] : out;
}
// a part the planner left alone that reads like a request (a control word, or an instruction verb first)
const looksLikeRequest = (t) => !/^\W*(hi|hello|hey|thanks?|thank you|thx|cheers|good (morning|evening|afternoon|day)|sorry|ok(ay)?|cool|great|nice|wow|interesting)\b/i.test(t)
  && (new RegExp(`^\\W*(?:please\\s+|pls\\s+|can you\\s+|could you\\s+)?(?:${PART_VERB})\\b`, "i").test(t) || /\b(dots?|years?|yrs|colou?r|reset|compar\w*|highlight|select|loop|box)\b/i.test(t));
// a reply with buttons that run page actions directly (not a new message)
function offer(text, options) {
  const el = talkLine("assistant ask", `${esc(text)}<div class="ask-opts">${options.map(([label], k) =>
    `<button type="button" class="ask-opt" data-k="${k}">${esc(label)}</button>`).join("")}</div>`);
  el.querySelectorAll(".ask-opt").forEach((b) => (b.onclick = async () => { el.querySelectorAll(".ask-opt").forEach((x) => (x.disabled = true)); await options[+b.dataset.k][1](); }));
}
function askBack(text, options) {
  const el = talkLine("assistant ask", `${esc(text)}<div class="ask-opts">${options.map(([label, msg]) =>
    `<button type="button" class="ask-opt" data-q="${esc(msg)}">${esc(label)}</button>`).join("")}</div>`);
  el.querySelectorAll(".ask-opt").forEach((b) => (b.onclick = () => { el.querySelectorAll(".ask-opt").forEach((x) => (x.disabled = true)); talk(b.dataset.q); }));
}
$("talk-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("talk-in").value.trim();
  if (!q) return;
  $("talk-in").value = ""; talk(q);
  $("talk-in").placeholder = "Ask, or tell the map what to show…";
};

// ------------------------------------------------------------------ utils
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
      if (ev === "done") return;
      const v = JSON.parse(data);
      if (ev === "error") throw new Error(v);
      if (on[ev]) on[ev](v);
    }
  }
}
function md(s) { return esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\*([^*\n]+)\*/g, "<i>$1</i>").replace(/\n/g, "<br>"); }
function flash(msg) { Jobs.note("flash", msg); setTimeout(() => Jobs.note("flash", null), 4000); }

// ------------------------------------------------------------------ scripting surface (console / agents)
window.atlasDebug = { mapToScreen: (x, y) => mapToScreen(x, y), screenToMap, GX, GY };
// ------------------------------------------------------------------ semantic axes: the papers moved to their scores
// semaxis.js scores every paper on an axis described in words (cos with mean(pos texts) - mean(neg texts)). Here the
// papers move there: x = the score on axis x (left: neg, right: pos), y = on axis y (down: neg, up: pos), or the
// map's own y when there is one axis. The 0.5th-99.5th percentile of the scores spans 80% of the map's extent.
// GX, GY (the package's grid arrays) are changed in place, so selection, boxes and decoding follow the new layout.
const ORIG = { X: Float32Array.from(GX), Y: Float32Array.from(GY) };
let saxAnim = 0;
function writePositions() {
  net.withBufferAccess(() => {
    const pos = net.getNodeAttributeBuffer("_helios_visuals_position").view;
    for (let i = 0; i < N; i++) { const [x, y] = toWorld(GX[i], GY[i]); pos[3 * i] = x; pos[3 * i + 1] = y; }
  });
  helios.visuals?.markPositionsDirty?.(); helios.scheduler?.requestGeometry?.(); helios.scheduler?.requestRender?.();
}
function moveTo(NX, NY, ms = 900) {
  cancelAnimationFrame(saxAnim);
  const X0 = Float32Array.from(GX), Y0 = Float32Array.from(GY), t0 = performance.now();
  return new Promise((res) => {
    const frame = () => {
      const t = Math.min(1, (performance.now() - t0) / ms), e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      for (let i = 0; i < N; i++) { GX[i] = X0[i] + (NX[i] - X0[i]) * e; GY[i] = Y0[i] + (NY[i] - Y0[i]) * e; }
      layoutVer++; writePositions(); redraw();
      if (t < 1) { saxAnim = requestAnimationFrame(frame); return; }
      P.rebuildGrid(); res();
    };
    frame();
  });
}
function spread(v, orig, lo0, hi0) {           // scores -> map units over the original extent; NaN: where the paper was
  const f = Array.from(v).filter(Number.isFinite).sort((a, b) => a - b);
  const lo = f[Math.floor(0.005 * f.length)], hi = f[Math.max(0, Math.ceil(0.995 * f.length) - 1)], w = hi - lo || 1;
  return Float32Array.from(v, (s, i) => (Number.isFinite(s) ? lo0 + ((s - lo) / w) * (hi0 - lo0) : orig[i]));
}
const short = (ts) => ts.join("; ");
function saxLabels(r, rel = false) {
  const lab = $("sax-lab"), [x, y] = [r.axes[0], r.axes[1]];
  lab.querySelector(".l").textContent = `← ${short(x.neg)}`; lab.querySelector(".r").textContent = `${short(x.pos)} →`;
  lab.querySelector(".t").textContent = y ? `↑ ${short(y.pos)}` : rel ? "↑ related to either end" : "";
  lab.querySelector(".b").textContent = y ? `↓ ${short(y.neg)}` : rel ? "↓ unrelated to both" : "";
  lab.querySelector(".t").hidden = lab.querySelector(".b").hidden = !y && !rel;
  lab.hidden = false;
}
// x, y: {pos, neg} (texts or arrays); k: papers listed at each end; move: false scores and reports without moving
// anything (to try candidate axes); scope "filter": stats and ends over the papers the conditions leave
// a pole entry: text, "papers: SET" (SET_GRAMMAR, e.g. "papers: author Olaf Sporns", "papers: box"), {papers: SET or
// [ids]} or {ids}: those papers' mean embedding
async function poleOf(p) {
  const one = async (t) => {
    if (t && typeof t === "object" && (t.papers != null || t.ids)) {
      const src = t.papers ?? t.ids;
      const ids = Array.isArray(src) ? src.map(Number) : Array.from(await idsOf(src));
      return { ids, label: t.label || (Array.isArray(src) ? `${ids.length} papers` : `papers: ${src}`) };
    }
    const m = String(t).match(/^\s*papers?\s*:\s*(.+)$/i);
    if (m) { const ids = Array.from(await idsOf(m[1].trim())); return { ids, label: `papers: ${m[1].trim()}` }; }
    return String(t);
  };
  const list = Array.isArray(p) ? p : p && typeof p === "object" ? [p] : String(p ?? "").split(/[;\n]/).map((t) => t.trim()).filter(Boolean);
  const out = [];
  for (const t of list) out.push(await one(t));
  return out;
}
const defOf = async (d) => (!d ? null : d.factor != null ? { factor: +d.factor, m: +d.m || 8 } : d.component != null ? { component: +d.component } : { pos: await poleOf(d.pos), neg: await poleOf(d.neg) });
const FIELD_LABELS = { names: FIELDS.map(([n]) => n), of: (i) => fieldOfSub[P.sub[i]] ?? FIELDS.length - 1 };
// view (one axis): "relevance" (default): x = similarity to pos - to neg, y = similarity to pos + to neg, so papers
// unrelated to both poles sink to the bottom instead of piling up in the middle; "map": y = the map's own y
async function semaxis({ x, y = null, k = 8, move = true, scope = "filter", centre = true, diagnose = true, view = "relevance" } = {}) {
  if (!x) throw new Error("give at least x: {pos, neg} or {component: j}");
  const job = Jobs.add(`Semantic axes${move ? "" : " (a trial: nothing moves)"}`);
  let rep;
  try {
    job.set("embedding the poles in your browser");
    const [X, Y] = [await defOf(x), await defOf(y)];
    job.set(diagnose ? "scoring the papers, and checks (random poles, wording, fields)" : "scoring the papers");
    rep = await window.SemAxis.report({ x: X, y: Y, k, ids: scope === "filter" && filter ? filter.ids : null, labels: FIELD_LABELS, centre, diagnose });
    job.done(rep.axes.map((a) => `${a.axis}: sd ${a.stats.sd}`).join(", "));
  } catch (e) { job.fail(e.message); throw e; }
  const { scores, sides, ...plain } = rep;
  if (move) {
    const xr = [cx - 0.4 * ext, cx + 0.4 * ext], yr = [cy - 0.4 * ext, cy + 0.4 * ext];   // 80% of the map's extent: stays in view
    const rel = !scores.y && view !== "map" && sides && sides.x;
    let NX, NY;
    if (rel) {
      const sp = sides.x.pos, sn = sides.x.neg;
      NX = spread(Float32Array.from(sp, (a, i) => a - sn[i]), ORIG.X, ...xr);
      NY = spread(Float32Array.from(sp, (a, i) => a + sn[i]), ORIG.Y, ...yr);
    } else {
      NX = spread(scores.x, ORIG.X, ...xr); NY = scores.y ? spread(scores.y, ORIG.Y, ...yr) : Float32Array.from(ORIG.Y);
    }
    sax = { x, y, report: plain, rel: !!rel };
    await moveTo(NX, NY);
    saxLabels(plain, !!rel); $("sax-reset").disabled = false;
    if (comparing) compare();
    plain.next = "name the ends with describe {of: [idx of the top papers]} (and of the bottom ones); frame a cluster you see and describe it {of: frame id}";
    plain.layout = rel
      ? `x: similarity to ${short(plain.axes[0].pos)} minus similarity to ${short(plain.axes[0].neg)} (left: ${short(plain.axes[0].neg)}; right: ${short(plain.axes[0].pos)}); y: relevance, the two similarities summed (top: related to either pole; bottom: unrelated to both)`
      : `x: score on axis x (left: ${short(plain.axes[0].neg)}; right: ${short(plain.axes[0].pos)}); `
        + (scores.y ? `y: score on axis y (down: ${short(plain.axes[1].neg)}; up: ${short(plain.axes[1].pos)})` : "y: the map's own layout");
  }
  return plain;
}
async function semaxisReset() {
  if (!sax) return false;
  sax = null; $("sax-lab").hidden = true; $("sax-reset").disabled = true;
  await moveTo(ORIG.X, ORIG.Y);
  if (comparing) compare();
  return true;
}
// the panel
{
  const form = $("sax"), out = $("sax-out");
  const def = (n, p) => ($(n).value.trim() && $(p).value.trim() ? { neg: $(n).value, pos: $(p).value } : null);
  const li = (r) => `<li><button type="button" data-i="${r.idx}">${esc(r.title || `paper ${r.idx}`)}</button>${r.year ? ` (${r.year})` : ""} <span class="sc">${r.score.toFixed(3)}</span></li>`;
  // the report a step at a time: the ends first; more papers, the papers along the axis, names for the ends and
  // the checks open on a click (the checks and the names are computed only then)
  const det = (title, body, attrs = "") => `<details ${attrs}><summary>${title}</summary><div class="sax-d">${body}</div></details>`;
  function show(r, args) {
    out.innerHTML = r.axes.map((a, k) => {
      const bad = a.poleScores.filter((p) => (p.pole === "pos" ? p.score <= 0 : p.score >= 0));
      return `<h4>${a.axis}: ${esc(short(a.neg))} ↔ ${esc(short(a.pos))}</h4>
        ${bad.length ? `<div class="warn">lands on the wrong side: ${bad.map((p) => esc(p.text)).join("; ")}</div>` : ""}
        <div>most toward <i>${esc(short(a.pos))}</i>:</div><ol>${a.top.slice(0, 3).map(li).join("")}</ol>
        <div>most toward <i>${esc(short(a.neg))}</i>:</div><ol>${a.bottom.slice(0, 3).map(li).join("")}</ol>
        ${det("more papers at each end", `<div>toward <i>${esc(short(a.pos))}</i>:</div><ol start="4">${a.top.slice(3).map(li).join("")}</ol><div>toward <i>${esc(short(a.neg))}</i>:</div><ol start="4">${a.bottom.slice(3).map(li).join("")}</ol>`)}
        ${a.along ? det("papers along the axis (5%, 25%, 50%, 75%, 95%)", `<ol>${a.along.map(li).join("")}</ol>`) : ""}
        ${det("what the ends are about (the small model reads them)", "<i>reading…</i>", `data-name="${k}"`)}
        ${det("checks: is this axis any good?", "<i>computing (random poles, other wordings, fields)…</i>", `data-check="${k}"`)}`;
    }).join("") + (r.corr_xy !== undefined && Math.abs(r.corr_xy) > 0.8 ? `<div class="warn">x and y correlate (${r.corr_xy}): the two axes measure much the same</div>` : "");
    out.querySelectorAll("button[data-i]").forEach((b) => (b.onclick = () => openPaper(+b.dataset.i)));
    out.querySelectorAll("details[data-name]").forEach((d) => (d.ontoggle = async () => {
      if (!d.open || d.dataset.done) return; d.dataset.done = 1;
      const a = r.axes[+d.dataset.name], box = d.querySelector(".sax-d");
      try {
        const one = async (rows, side) => { const x = await window.atlas.tools.call("describe", { of: rows.map((p) => p.idx), as: "topic", k: 0 }, "panel"); return `<div><i>${esc(side)}</i> end: ${esc(x.text)}</div>`; };
        box.innerHTML = (await one(a.top, short(a.pos))) + (await one(a.bottom, short(a.neg))) + '<div class="note">Model output from the mean of the papers at each end: check it against their titles.</div>';
      } catch (e) { box.innerHTML = `<div class="warn">${esc(e.message)}</div>`; delete d.dataset.done; }
    }));
    out.querySelectorAll("details[data-check]").forEach((d) => (d.ontoggle = async () => {
      if (!d.open || d.dataset.done) return; d.dataset.done = 1;
      const box = d.querySelector(".sax-d");
      try {
        const full = r.full || (r.full = await window.atlas.tools.call("semaxis", { ...args, move: false, diagnose: true }, "panel"));
        const a = full.axes[+d.dataset.check], wd = a.wording, fl = a.fields, rp = full.randomPoles;
        box.innerHTML = `${a.poleSimilarityCentred != null ? `<div>poles' similarity ${a.poleSimilarityCentred} (centred; raw ${a.poleSimilarity})${a.poleSimilarityCentred > 0.7 ? ' <span class="warn">(the two ends say much the same)</span>' : ""}</div>` : ""}
          ${wd ? `<div>wording: the order of the papers with one text per pole correlates ${wd.mean} (min ${wd.min}) with the full axis${wd.min < 0.7 ? ' <span class="warn">(it depends on the wording)</span>' : ""}</div>` : "<div>wording: give two or three wordings per end (separated by ;) to check this</div>"}
          ${fl ? `<div>fields toward <i>${esc(short(a.pos))}</i>: ${fl.towardPos.map((f) => esc(f.field)).join(", ")}; toward <i>${esc(short(a.neg))}</i>: ${fl.towardNeg.map((f) => esc(f.field)).join(", ")} (fields explain ${(100 * fl.eta2).toFixed(0)}% of the scores)</div>` : ""}
          ${rp ? `<div class="note">For reference, ${rp.poles} pairs of random paper titles as poles give spread ${rp.sd.join("–")} and fields explaining ${rp.eta2.map((x) => (100 * x).toFixed(0)).join("–")}%: numbers in that range do not show that an axis means something. Judge it by the papers at the ends and along it, and by whether it survives other wordings.</div>` : ""}`;
      } catch (e) { box.innerHTML = `<div class="warn">${esc(e.message)}</div>`; delete d.dataset.done; }
    }));
  }
  // the data's own axes (PCA, or varimax-rotated factors): each with the papers at both ends; a click puts it on x or y
  async function dataAxes(kind) {
    const box = $("sax-data-out"), b1 = $("sax-pca"), b2 = $("sax-fa");
    b1.disabled = b2.disabled = true; box.innerHTML = `<i>${kind === "pca" ? "principal components" : "factors (varimax)"} of the papers' embeddings…</i>`;
    try {
      const r = kind === "pca" ? (await window.atlas.tools.call("components", { m: 6, k: 4 }, "panel")).components : (await window.atlas.tools.call("factors", { m: 8, k: 4 }, "panel")).factors;
      const name = kind === "pca" ? "component" : "factor";
      box.innerHTML = r.map((c, n) => {
        const j = c.component ?? c.factor, fl = c.fields;
        return `<details${n === 0 ? " open" : ""}><summary>${name} ${j} · ${(100 * c.explained).toFixed(1)}% of the variance${fl ? ` · ${esc(fl.towardNeg[0]?.field || "")} ↔ ${esc(fl.towardPos[0]?.field || "")}` : ""}</summary><div class="sax-d">
          <div>− end:</div><ol>${c.bottom.slice(0, 3).map(li).join("")}</ol><div>+ end:</div><ol>${c.top.slice(0, 3).map(li).join("")}</ol>
          <div class="sax-row"><button type="button" data-on="x" data-j="${j}">on x</button><button type="button" data-on="y" data-j="${j}">on y</button><button type="button" data-name="${j}">name the ends</button></div>
          <div class="sax-nm"></div></div></details>`;
      }).join("") + `<div class="note">The spectrum is flat (each direction holds a few % of the variance): these are some of many directions, not the field's structure.</div>`;
      box.querySelectorAll("button[data-i]").forEach((b) => (b.onclick = () => openPaper(+b.dataset.i)));
      const defOfJ = (j) => (kind === "pca" ? { component: j } : { factor: j, m: 8 });
      box.querySelectorAll("button[data-on]").forEach((b) => (b.onclick = async () => {
        const j = +b.dataset.j, cur = sax ? { x: sax.x, y: sax.y } : {};
        const args = b.dataset.on === "x" ? { x: defOfJ(j), y: cur.y && cur.x ? cur.y : null } : { x: cur.x || defOfJ(j === 1 ? 2 : 1), y: defOfJ(j) };
        b.disabled = true;
        try { show(await semaxis({ ...args, diagnose: false }), args); } catch (e) { $("sax-out").innerHTML = `<div class="warn">${esc(e.message)}</div>`; } finally { b.disabled = false; }
      }));
      box.querySelectorAll("button[data-name]").forEach((b) => (b.onclick = async () => {
        const c = r.find((x) => (x.component ?? x.factor) === +b.dataset.name), nm = b.closest(".sax-d").querySelector(".sax-nm");
        b.disabled = true; nm.innerHTML = "<i>reading…</i>";
        try {
          const one = async (rows, side) => `<div><i>${side}</i> end: ${esc((await window.atlas.tools.call("describe", { of: rows.map((p) => p.idx), k: 0 }, "panel")).text)}</div>`;
          nm.innerHTML = (await one(c.bottom, "−")) + (await one(c.top, "+"));
        } catch (e) { nm.innerHTML = `<div class="warn">${esc(e.message)}</div>`; b.disabled = false; }
      }));
    } catch (e) { box.innerHTML = `<div class="warn">${esc(e.message)}</div>`; }
    finally { b1.disabled = b2.disabled = false; }
  }
  $("sax-pca").onclick = () => dataAxes("pca");
  $("sax-fa").onclick = () => dataAxes("fa");
  $("sax-open").onclick = () => { form.hidden = !form.hidden; if (!form.hidden) $("sax-xn").focus(); };
  $("sax-x").onclick = () => { form.hidden = true; };
  $("sax-reset").onclick = () => semaxisReset();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const x = def("sax-xn", "sax-xp");
    if (!x) { out.innerHTML = '<div class="warn">Fill in both ends of x.</div>'; return; }
    $("sax-go").disabled = true; out.textContent = "embedding the texts and scoring the papers…";
    const args = { x, y: def("sax-yn", "sax-yp") };
    try { show(await semaxis({ ...args, diagnose: false }), args); }
    catch (err) { out.innerHTML = `<div class="warn">${esc(err.message)}</div>`; }
    finally { $("sax-go").disabled = false; }
  };
}

// ------------------------------------------------------------------ marks on the map: frames, labels, arrows
// Drawn by agents (window.atlas.tools, the pairing relay) and kept until erased. Where a mark stands is given in map
// coordinates, on the screen (px from the map's top-left corner; converted once), by papers (the mark follows them
// when they move, e.g. onto semantic axes) or by another mark.
const ANN_COL = { red: "#B14434", blue: "#123570", green: "#3D7A4A", orange: "#C77A1E", purple: "#6B4C9A", brown: INK, grey: "#8A8178", black: "#2B2623" };
const annColor = (c) => ANN_COL[String(c || "red").toLowerCase()] || (/^#[0-9a-f]{3,8}$/i.test(c || "") ? c : ANN_COL.red);
let annSeq = 0;
function quantile(v, q) { return v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))]; }
function boxOfIds(ids, trim) {                 // the box holding the papers, without the `trim` share at each edge
  const step = Math.max(1, Math.ceil(ids.length / 20000)), xs = [], ys = [];
  for (let k = 0; k < ids.length; k += step) { xs.push(GX[ids[k]]); ys.push(GY[ids[k]]); }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const x0 = quantile(xs, trim), x1 = quantile(xs, 1 - trim), y0 = quantile(ys, trim), y1 = quantile(ys, 1 - trim);
  const pad = 0.01 * ext;
  return [x0 - pad, x1 + pad, y0 - pad, y1 + pad];
}
// where most of the papers are: a 48 x 48 histogram (smoothed), the cell with the most papers, and the cells
// around it holding at least `level` of that peak, connected to it; the frame is their bounding box
function coreBox(ids, level) {
  const step = Math.max(1, Math.ceil(ids.length / 50000)), xs = [], ys = [];
  for (let k = 0; k < ids.length; k += step) { xs.push(GX[ids[k]]); ys.push(GY[ids[k]]); }
  const sx = xs.slice().sort((a, b) => a - b), sy = ys.slice().sort((a, b) => a - b);
  const x0 = quantile(sx, 0.01), x1 = quantile(sx, 0.99), y0 = quantile(sy, 0.01), y1 = quantile(sy, 0.99);
  const G = 48, w = (x1 - x0) / G || 1e-9, h = (y1 - y0) / G || 1e-9, c = new Float32Array(G * G), sm = new Float32Array(G * G);
  for (let k = 0; k < xs.length; k++) {
    const i = Math.floor((xs[k] - x0) / w), j = Math.floor((ys[k] - y0) / h);
    if (i >= 0 && i < G && j >= 0 && j < G) c[j * G + i]++;
  }
  // smoothing relative to the papers' own density: the share of all papers per cell, not the counts
  // (a set spread over the whole map has no core: its frame is then most of the map, which is the truth)
  let peak = 0, at = 0;
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    let v = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const ii = i + a, jj = j + b; if (ii >= 0 && ii < G && jj >= 0 && jj < G) v += c[jj * G + ii] * (a || b ? 0.5 : 1); }
    sm[j * G + i] = v; if (v > peak) { peak = v; at = j * G + i; }
  }
  const seen = new Uint8Array(G * G), stack = [at]; seen[at] = 1;
  let i0 = G, i1 = -1, j0 = G, j1 = -1;
  while (stack.length) {
    const q = stack.pop(), i = q % G, j = (q - i) / G;
    i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + a, jj = j + b, r = jj * G + ii;
      if (ii >= 0 && ii < G && jj >= 0 && jj < G && !seen[r] && sm[r] >= level * peak) { seen[r] = 1; stack.push(r); }
    }
  }
  return [x0 + i0 * w, x0 + (i1 + 1) * w, y0 + j0 * h, y0 + (j1 + 1) * h];
}
function annBox(o) {                            // frame -> [x0, x1, y0, y1] in map coordinates, now
  if (o.box) return o.box;
  if (o._ver !== layoutVer) { o._bb = o.fit === "all" ? boxOfIds(o.ids, o.trim) : coreBox(o.ids, o.level); o._ver = layoutVer; }
  return o._bb;
}
function annPoint(p) {                          // anchor -> [x, y] in map coordinates, now
  if (p.xy) return p.xy;
  if (p.paper != null) return [GX[p.paper], GY[p.paper]];
  if (p.frame) {
    const f = ann.find((o) => o.id === p.frame);
    if (!f) return null;
    const [x0, x1, y0, y1] = annBox(f);
    return [(x0 + x1) / 2, (y0 + y1) / 2];
  }
  if (p.ids) {                                  // the papers' median point
    if (p._ver !== layoutVer) {
      const step = Math.max(1, Math.ceil(p.ids.length / 20000)), xs = [], ys = [];
      for (let k = 0; k < p.ids.length; k += step) { xs.push(GX[p.ids[k]]); ys.push(GY[p.ids[k]]); }
      xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
      p._xy = [quantile(xs, 0.5), quantile(ys, 0.5)]; p._ver = layoutVer;
    }
    return p._xy;
  }
  return null;
}
function haloText(t, a, b, col, font, align = "left") {
  ctx.font = font; ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round";
  ctx.lineWidth = 5; ctx.strokeStyle = "rgba(253,251,247,.92)"; ctx.strokeText(t, a, b);
  ctx.fillStyle = col; ctx.fillText(t, a, b);
}
function drawAnnotations(M, r) {
  for (const o of ann) {
    const col = annColor(o.color);
    if (o.kind === "frame") {
      const [x0, x1, y0, y1] = annBox(o), [l, t] = mapToScreen(x0, y1, M), [rr, bb] = mapToScreen(x1, y0, M);
      const L = Math.min(l, rr), T = Math.min(t, bb), W = Math.abs(rr - l), H = Math.abs(bb - t);
      ctx.save();
      ctx.globalAlpha = 0.07; ctx.fillStyle = col; ctx.fillRect(L, T, W, H); ctx.globalAlpha = 1;
      ctx.strokeStyle = col; ctx.lineWidth = 2; if (o.dashed) ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(L, T, W, H, 6) : ctx.rect(L, T, W, H); ctx.stroke();
      ctx.restore();
      if (o.label) haloText(o.label, L + 4, T - 6, col, `italic 600 14px ${SERIF}`);
    } else if (o.kind === "label") {
      const q = annPoint(o.at); if (!q) continue;
      const [a, b] = mapToScreen(q[0], q[1], M);
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(a, b, 3, 0, 2 * Math.PI); ctx.fill();
      haloText(o.text, a + 7, b - 5, col, `600 ${o.size || 15}px ${SERIF}`);
    } else if (o.kind === "arrow") {
      const p = annPoint(o.from), q = annPoint(o.to); if (!p || !q) continue;
      let [a, b] = mapToScreen(p[0], p[1], M), [c, d] = mapToScreen(q[0], q[1], M);
      const len = Math.hypot(c - a, d - b) || 1, ux = (c - a) / len, uy = (d - b) / len;
      a += ux * 6; b += uy * 6; c -= ux * 6; d -= uy * 6;
      ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(c, d); ctx.lineTo(c - 11 * ux + 5 * uy, d - 11 * uy - 5 * ux); ctx.lineTo(c - 11 * ux - 5 * uy, d - 11 * uy + 5 * ux); ctx.closePath(); ctx.fill();
      if (o.text) haloText(o.text, (a + c) / 2 + 6, (b + d) / 2 - 6, col, `italic 600 14px ${SERIF}`);
    }
  }
}
// what the agent wrote -> papers: [ids], a set in SET_GRAMMAR ("epidemic", "author Newman", "years 1990-2000"),
// {kind, q}, or {ids: [...]}
async function idsOf(x) {
  if (Array.isArray(x)) return Int32Array.from(x.map(Number).filter((i) => i >= 0 && i < N));
  if (x && typeof x === "object" && Array.isArray(x.ids)) return idsOf(x.ids);
  const def = readSet(x), ids = await members(def);
  if (ids === null) return Int32Array.from({ length: N }, (_, i) => i);
  if (!ids.length) throw new Error(`no papers for ${JSON.stringify(x)}`);
  return Int32Array.from(ids);
}
// where a mark stands -> an anchor: [x, y] or {x, y} (map), {screen: [px, py]}, {paper: i}, {frame: id} or "f1",
// or papers (see idsOf: their median point, following them)
async function anchorOfArg(x) {
  if (Array.isArray(x) && x.length === 2 && x.every((v) => typeof v === "number")) return { xy: [+x[0], +x[1]] };
  if (x && typeof x === "object") {
    if (typeof x.x === "number" && typeof x.y === "number") return { xy: [x.x, x.y] };
    if (Array.isArray(x.screen)) return { xy: screenToMap(+x.screen[0], +x.screen[1]) };
    if (x.paper != null) return { paper: +x.paper };
    if (x.frame) return { frame: String(x.frame) };
  }
  if (typeof x === "string" && ann.some((o) => o.id === x)) return { frame: x };
  return { ids: await idsOf(x) };
}
// a frame's extent: {box: [x0, x1, y0, y1]} (map), {screen: [left, top, right, bottom]} (px), or papers (idsOf)
async function frameOfArg(x) {
  if (x && typeof x === "object" && Array.isArray(x.box)) { const [a, b, c, d] = x.box.map(Number); return { box: [Math.min(a, b), Math.max(a, b), Math.min(c, d), Math.max(c, d)] }; }
  if (x && typeof x === "object" && Array.isArray(x.screen)) {
    const [l, t, rr, bb] = x.screen.map(Number), [a, b] = screenToMap(l, bb), [c, d] = screenToMap(rr, t);
    return { box: [Math.min(a, c), Math.max(a, c), Math.min(b, d), Math.max(b, d)] };
  }
  return { ids: await idsOf(x) };
}
function papersIn([x0, x1, y0, y1]) {
  const out = [];
  for (let i = 0; i < N; i++) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1) out.push(i);
  return out;
}
const mostCited = (ids, k) => Array.from(ids).sort((a, b) => P.cites[b] - P.cites[a]).slice(0, k);
async function titlesOf(ids) { return Promise.all(ids.map((i) => fetch(`/api/paper/${i}`).then((r) => r.json()).then((d) => ({ idx: i, title: d.title, year: d.year })).catch(() => ({ idx: i })))); }
function annPublic(o) {
  const out = { id: o.id, kind: o.kind, color: o.color || "red" };
  if (o.kind === "frame") {
    const [x0, x1, y0, y1] = annBox(o);
    let inside;
    if (o.ids) { inside = 0; for (const i of o.ids) if (GX[i] >= x0 && GX[i] <= x1 && GY[i] >= y0 && GY[i] <= y1) inside++; }
    Object.assign(out, { label: o.label || "", box: [x0, x1, y0, y1].map((v) => +v.toFixed(4)), papers: o.ids ? o.ids.length : undefined,
      share_inside: o.ids ? +(inside / o.ids.length).toFixed(3) : undefined, follows: o.ids ? "its papers" : "the map" });
  }
  if (o.kind === "label") { const q = annPoint(o.at); Object.assign(out, { text: o.text, at: q && q.map((v) => +v.toFixed(4)) }); }
  if (o.kind === "arrow") { const p = annPoint(o.from), q = annPoint(o.to); Object.assign(out, { text: o.text || "", from: p && p.map((v) => +v.toFixed(4)), to: q && q.map((v) => +v.toFixed(4)) }); }
  return out;
}
function addAnn(o) {
  if (o.id) ann = ann.filter((a) => a.id !== o.id);          // the same id: the mark is replaced
  else o.id = `${o.kind[0]}${++annSeq}`;
  ann.push(o); redraw();
  return annPublic(o);
}
// the n densest places among the papers on the screen (those the conditions leave): a 32 x 32 grid of counts,
// smoothed; the highest cell, then the next one at least 6 cells away, ... Each: the papers of its 3 x 3 cells
function findClusters(n) {
  const [x0, x1, y0, y1] = viewBox().box, G = 48, c = new Float64Array(G * G), cell = new Array(G * G);
  const pool = filter ? filter.ids : null, each = (f) => { if (pool) for (const i of pool) f(i); else for (let i = 0; i < N; i++) f(i); };
  each((i) => { const gx = Math.floor(((GX[i] - x0) / (x1 - x0)) * G), gy = Math.floor(((GY[i] - y0) / (y1 - y0)) * G);
    if (gx < 0 || gy < 0 || gx >= G || gy >= G) return; const k = gy * G + gx; c[k]++; (cell[k] = cell[k] || []).push(i); });
  const sm = new Float64Array(G * G);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) { let t = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < G && yy < G) t += c[yy * G + xx]; } sm[y * G + x] = t; }
  const out = [], taken = [];
  for (let r = 0; r < n; r++) {
    let best = -1, bk = -1;
    for (let k = 0; k < G * G; k++) { const x = k % G, y = (k / G) | 0; if (sm[k] > best && !taken.some(([tx, ty]) => Math.max(Math.abs(tx - x), Math.abs(ty - y)) < 6)) { best = sm[k]; bk = k; } }
    if (bk < 0 || best < 20) break;
    const bx = bk % G, by = (bk / G) | 0, ids = [];
    taken.push([bx, by]);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = bx + dx, yy = by + dy; if (xx >= 0 && yy >= 0 && xx < G && yy < G && cell[yy * G + xx]) ids.push(...cell[yy * G + xx]); }
    out.push(ids);
  }
  return out;
}
function viewBox() {                            // the part of the map on the screen, map coordinates
  const r = stageRect(), [a, b] = screenToMap(0, r.height), [c, d] = screenToMap(r.width, 0);
  return { box: [a, c, b, d].map((v) => +v.toFixed(4)), screen: [Math.round(r.width), Math.round(r.height)] };
}

window.atlas = {
  helios, network: net, package: P,
  semaxis, semaxisReset, get semaxisState() { return sax && sax.report; },
  setA: (kind, q = "") => { Object.assign(sets.A, { kind, q, label: null }); sets.A.sync(); return compare(); },
  setB: (kind, q = "") => { Object.assign(sets.B, { kind, q, label: null }); sets.B.sync(); return compare(); },
  compare, compareOff, setYear, setDots, colourBy, talk, act, get lastPlan() { return lastPlan; },
  // how many papers are marked red, and what the window is on (for tests)
  marks: () => ({ selected: marked.SELECTED.length, highlighted: marked.HIGHLIGHTED.length, target: target && target.kind }),
  // the rails alone (no action, no answer): {acts, question, trace}, for tests
  // o: {split: true} the parts only; {log: true} every step's {turns, prefix, options, picked}; {oracle: [per part gold]}
  // gold choices instead of the model's (teacher forcing; no model call); {tool: false} the rails without the adapter
  plan: async (q, o = {}) => {
    if (o.split) { const px = railPartsX(q); return { parts: px.map((x) => x.text), seps: px.map((x) => x.sep) }; }
    const extra = () => (rail.log ? { steps: rail.log, unreach: rail.unreach } : {});
    try { const r = await railPlanSafe(q, { set() {} }, o); return { ...r, trace: railTrace.slice(), ...extra() }; }
    catch (e) { return { acts: [], question: "", error: e.message, trace: railTrace.concat(`ERROR ${e.message}`), ...extra() }; } },
  smoothing: (cells) => { smoothCells = cells; return compare(); },
  openPaper, openPoint, focusPaper,
  box: (x0, x1, y0, y1) => selectBox(x0, x1, y0, y1),
  screenToMap, mapToScreen, placeInsp, get target() { return target; },
  regions: (on) => { showRegions = on !== false; redraw(); },
};
// the first comparison waits for Helios' first frames (starting it during them hung headless Chrome)
if (qs.get("a")) { Object.assign(sets.A, { kind: "words", q: qs.get("a") }); Object.assign(sets.B, { kind: "words", q: qs.get("b") || "" });
  sets.A.sync(); sets.B.sync(); setTimeout(() => requestAnimationFrame(() => compare()), 800); }

// examples: faint, inside the empty chat box, taking turns until the first message
{
  const EX = ["e.g. compare epidemic with brain up to 2010", "e.g. select papers on community detection and tell me the open problems",
    "e.g. papers by Mark Newman", "e.g. colour by year"];
  let k = 0;
  const t = setInterval(() => {
    const el = $("talk-in");
    if (talkLog.querySelector(".msg")) { clearInterval(t); return; }
    k = (k + 1) % EX.length; el.placeholder = EX[k];
  }, 4000);
}

// ------------------------------------------------------------------ pairing: an agent on the viewer's machine drives the page
// "pair an agent" (or helios.html?pair=8790): the page asks the relay at http://localhost:PORT for work
// (web/atlas_pair.py, standard library only; instructions for the agent in web/pair.md). Only localhost is
// ever asked. Each command is {id, cmd, args}; the reply {id, ok, result} or {id, ok: false, error}.
{
  let regionOf = null;
  const REG1 = REGIONS.filter((g) => g.level === 1 && g.label);
  function where(ids, k = 5) {     // the map's named regions a set of papers falls in, largest share first
    if (!REG1.length || !ids || !ids.length) return [];
    if (!regionOf) {               // the nearest level-1 region of every paper, once
      regionOf = new Int16Array(N);
      for (let i = 0; i < N; i++) {
        let best = 0, bd = Infinity;
        for (let r = 0; r < REG1.length; r++) { const dx = ORIG.X[i] - REG1[r].x, dy = ORIG.Y[i] - REG1[r].y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = r; } }
        regionOf[i] = best;
      }
    }
    const c = new Map(); for (const i of ids) c.set(regionOf[i], (c.get(regionOf[i]) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([r, n]) => ({ region: REG1[r].label, share: +(n / ids.length).toFixed(3), n }));
  }
  const state = () => ({
    // what the user sees (the agent cannot see the map)
    shown: comparing ? "the comparison: deep blue where A is denser, yellow where B is denser, grey where equal; dots grey"
      : marked.SELECTED.length + marked.HIGHLIGHTED.length ? "the papers the conditions leave, as brick-red dots over a pale grey map" : "the whole map, grey dots",
    where: { conditions: filter ? where(filter.ids) : null,
      A: comparing && sets.A.ids ? where(sets.A.ids) : null, B: comparing && sets.B.ids ? where(sets.B.ids) : null },
    filter: filter && { name: filter.name, n: filter.ids.length },
    chain: chain.map((st, k) => ({ step: k + 1, id: st.id, type: st.type, what: stepName(st), left: st.left })),
    comparing, sets: comparing ? { A: nameOf(sets.A), B: nameOf(sets.B), scoped: scoped && filterName(scoped) } : null,
    year: yearCut >= yMax ? "all" : yearCut, dots: dotCount, colour: colourMode,
    semaxis: sax ? { layout: sax.report.layout, axes: sax.report.axes.map((a) => ({ axis: a.axis, pos: a.pos, neg: a.neg })) } : null,
    marks: ann.map(annPublic), view: viewBox(),
    selected: marked.SELECTED.length, highlighted: marked.HIGHLIGHTED.length,
    target: target && { kind: target.kind, q: target.q, n: target.members?.length },
    log: Array.from(talkLog.querySelectorAll(".msg")).slice(-8).map((m) => ({ who: m.classList.contains("user") ? "user" : m.classList.contains("acts") ? "map" : "assistant", text: m.innerText })),
  });
    // ---------------------------------------------------------------- the agent's tools
    // One set of tools for every agent: a browser extension (window.atlas.tools, or the "atlas:call" DOM event from an
    // extension's isolated content script), the pairing relay (cmd = tool name), the console. Each tool that changes
    // what the user sees writes one line into the chat column, so the user can follow what the agent does.
    const at = (x) => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
    const TOOLS = {
      help: { does: "this list: every tool, what it does, its arguments", quiet: true, run: () => manifest() },
      state: { does: "what the user sees: conditions, comparison, semantic axes, marks, the part of the map on screen, the last chat lines", quiet: true, run: () => state() },
      semaxis: { does: "semantic axes: score every paper on axes described in words (cos with mean(pos texts) - mean(neg texts)) and move the papers there: x left = neg, right = pos; y down = neg, up = pos. The reply says whether the axis is any good (see pair.md, 'Reading an axis'): randomPoles (what random title pairs give: spread and field share like a real axis, so those do not show meaning), wording (does the order survive one text per pole), fields (which fields sit at each end; eta2 = how much the fields explain), poleScores (pos > 0, neg < 0), poleSimilarityCentred, top/bottom (simPos/simNeg tell 'between' from 'unrelated'), along (papers at 5-95%), corr_xy",
        args: { x: "{pos, neg}: each a text, texts separated by ';', a list, or papers (\"papers: SET\", e.g. \"papers: author Olaf Sporns\", \"papers: box\"; or {papers: SET or [ids]}: their mean embedding); or {component: j}: the data's j-th principal axis (see components)",
          y: "optional, as x", view: "one axis: \"relevance\" (default; y = similarity to either pole, so unrelated papers sink to the bottom) or \"map\" (y = the map's own y)", k: "papers listed at each end (8)", move: "false: a trial, nothing moves (true)", centre: "subtract the corpus' mean embedding before scoring (true)", diagnose: "random-pole baseline and wording stability (true)" },
        run: (a) => semaxis(a || {}), say: (a, r) => `semantic axes${a && a.move === false ? " (a trial)" : ""}: ${r.axes.map((x) => `${x.axis} = ${x.neg.join("; ")} ↔ ${x.pos.join("; ")}`).join(", ")}` },
      components: { does: "the data's own axes: the first m principal directions of the papers' embeddings, each with the papers and fields at both ends (name it from them) and its share of the variance. Place the papers on one with semaxis {x: {component: j}}",
        args: { m: "how many (5)", k: "papers at each end (5)" }, quiet: true,
        run: async (a = {}) => ({ components: await window.SemAxis.components({ m: +a.m || 5, k: +a.k || 5, ids: filter ? filter.ids : null, labels: FIELD_LABELS }),
          next: "name each end: describe {of: [the idx of its top (or bottom) papers]}; lay the papers on one: semaxis {x: {component: j}}" }) },
      factors: { does: "factor analysis of the papers' embeddings, in the browser: the first m principal directions rotated by varimax so that each factor is easier to name (the same space as components, cut differently). Each factor with the papers and fields at both ends and its share of the variance. Place the papers on one with semaxis {x: {factor: j, m}}",
        args: { m: "how many factors (8; 2-30)", k: "papers at each end (5)" }, quiet: true,
        run: async (a = {}) => ({ factors: await window.SemAxis.factors({ m: +a.m || 8, k: +a.k || 5, ids: filter ? filter.ids : null, labels: FIELD_LABELS }),
          next: "name each end: describe {of: [the idx of its top (or bottom) papers]}; lay the papers on one: semaxis {x: {factor: j, m}}",
          note: "computed on the papers' stored 256-dimension summary (the semaxis file, already in the browser): no embeddings to download" }) },
      semaxis_reset: { does: "the papers back to the map's own layout", run: () => semaxisReset(), say: () => "papers back to the map's layout" },
      frame: { does: "draw a frame (a box) on the map, with a label above it. Around papers it follows them when they move (e.g. onto semantic axes)",
        args: { of: `papers: [ids], a set (${SET_GRAMMAR}) or {kind, q}; or {box: [x0, x1, y0, y1]} in map coordinates; or {screen: [left, top, right, bottom]} in px from the map's top-left corner`,
          label: "text above the frame", color: Object.keys(ANN_COL).join(" | ") + " | #hex (red)", dashed: "true: a dashed line",
          fit: "around papers: \"core\" (default): where they concentrate (the densest place and the area around it holding at least `level` of its density, 0.3); \"all\": all of them, leaving out `trim` (0.02) at each edge",
          id: "reuse an id to replace that mark" },
        run: async (a = {}) => { const f = await frameOfArg(a.of ?? a.papers ?? a.q ?? (a.box ? { box: a.box } : a.screen ? { screen: a.screen } : undefined));
          return addAnn({ kind: "frame", ...f, label: a.label ? String(a.label) : "", color: a.color, dashed: !!a.dashed, fit: a.fit === "all" ? "all" : "core", level: +a.level || 0.3, trim: a.trim ?? 0.02, id: a.id }); },
        say: (a, r) => `frame ${r.id}${r.label ? ` “${r.label}”` : ""}${r.papers ? ` where ${r.papers.toLocaleString()} papers ${a.fit === "all" ? "lie" : "concentrate"}` : ""}` },
      label: { does: "write a label on the map at a point; at papers, it follows them",
        args: { text: "the label", at: "[x, y] map coordinates; {screen: [px, py]}; {paper: i}; a frame id (its centre); or papers (their median point: [ids] or a set)", color: "as frame", size: "font px (15)", id: "reuse an id to replace" },
        run: async (a = {}) => { if (!a.text) throw new Error("label: give text"); return addAnn({ kind: "label", text: String(a.text), at: await anchorOfArg(a.at), color: a.color, size: +a.size || 0, id: a.id }); },
        say: (a, r) => `label ${r.id} “${r.text}”` },
      arrow: { does: "draw an arrow from one point to another (points as label's `at`), with optional text at its middle",
        args: { from: "a point (as label's at)", to: "a point", text: "optional", color: "as frame", id: "reuse an id to replace" },
        run: async (a = {}) => addAnn({ kind: "arrow", from: await anchorOfArg(a.from), to: await anchorOfArg(a.to), text: a.text ? String(a.text) : "", color: a.color, id: a.id }),
        say: (a, r) => `arrow ${r.id}${r.text ? ` “${r.text}”` : ""}` },
      marks: { does: "the marks on the map (frames, labels, arrows) with where they stand now", quiet: true, run: () => ann.map(annPublic) },
      erase: { does: "take marks off the map", args: { id: "a mark's id, a list of ids, or \"all\"" },
        run: (a = {}) => { const id = a.id ?? a; const ids = id === "all" ? ann.map((o) => o.id) : [].concat(id).map(String);
          const n = ann.length; ann = ann.filter((o) => !ids.includes(o.id)); redraw(); return { erased: n - ann.length, left: ann.length }; },
        say: (a, r) => `erased ${r.erased} mark${r.erased === 1 ? "" : "s"}` },
      inside: { does: "the papers inside a frame or a box, as they lie now: how many, and the most cited with titles (nothing changes on the page)",
        args: { of: "a frame id, {box: [x0, x1, y0, y1]} or {screen: [left, top, right, bottom]}", k: "titles to list (10)" }, quiet: true,
        run: async (a = {}) => { const of = a.of ?? a.id ?? a; const f = typeof of === "string" ? ann.find((o) => o.id === of && o.kind === "frame") : await frameOfArg(of);
          if (!f) throw new Error(`no frame ${of}`); const box = annBox(f), ids = papersIn(box);
          return { box: box.map((v) => +v.toFixed(4)), n: ids.length, regions: where(ids), most_cited: await titlesOf(mostCited(ids, +a.k || 10)) }; } },
      annotate: { does: "annotate clusters: frame a group of papers, ask the page's small model what it is about (as describe), and write the answer as the frame's label. With `auto: n` it finds the n densest clusters among the papers on the screen and annotates each",
        args: { of: "papers, a frame id, a box, the user's loop (\"box\"), as describe's `of`", auto: "instead of `of`: how many clusters to find on the screen (1-8)", as: "title (default, short) or topic", color: "the frames' colour (red)" },
        say: (a, r) => `annotated ${r.clusters.length} cluster${r.clusters.length === 1 ? "" : "s"}: ${r.clusters.map((c) => `“${c.label}”`).join(", ")}`,
        run: async (a = {}) => {
          const as = a.as === "topic" ? "topic" : "title", groups = [];
          if (a.auto) groups.push(...findClusters(Math.max(1, Math.min(8, +a.auto || 3))));
          else groups.push(a.of ?? a.papers ?? a.ids);
          if (!groups.length) throw new Error("no clusters among the papers on the screen");
          const out = [];
          for (const g of groups) {
            const existing = typeof g === "string" ? ann.find((o) => o.id === g && o.kind === "frame") : null;
            const f = existing ? annPublic(existing) : await TOOLS.frame.run({ of: g, color: a.color, label: "…" });
            const d = await TOOLS.describe.run({ of: Array.isArray(g) ? g : f.id, as, k: 5 });   // a found cluster: its own papers
            const label = d.text.replace(/[*_#`]+/g, "").replace(/^["“”'\s]+|["“”'\s.]+$/g, "").split(/\n/)[0].slice(0, 70);
            const o = ann.find((x) => x.id === f.id);
            if (o) { o.label = label; redraw(); }
            out.push({ frame: f.id, label, n: d.n, text: d.text, most_cited: d.most_cited });
          }
          return { clusters: out, note: "labels are the small model's reading of the mean of the papers: check them against most_cited" };
        } },
      describe: { does: "what a group of papers is about, as the page does when the user draws a loop: the small model reads the mean of their embeddings and writes a topic (or a title, or the questions they ask). Opens the window on the map (the user sees it) and waits for the text. Use it to name clusters, the ends of an axis or a component, or a frame",
        args: { of: "papers: a set (\"author ...\", \"title ...\", \"box\" = the loop the user drew), a frame id (the papers inside it now), {box: [x0, x1, y0, y1]}, {screen: [l, t, r, b]}, [ids], or {x, y}: a point of the map",
          as: "topic (default), title or questions", k: "most-cited titles to list as well (8)" },
        say: (a) => `describing ${typeof a?.of === "string" ? a.of : "papers"}`,
        run: async (a = {}) => {
          const of = a.of ?? a.papers ?? a.ids ?? a, as = a.as || "topic";
          if (!PRESET_NAME[as] || as === "custom" || as === "abstract") throw new Error("as: topic, title or questions");
          let ids = null;
          if (of && typeof of === "object" && !Array.isArray(of) && of.x != null && of.y != null) { preset = as; openPoint(+of.x, +of.y); }
          else {
            const frame = typeof of === "string" ? ann.find((o) => o.id === of && o.kind === "frame") : null;
            if (frame) ids = papersIn(annBox(frame));
            else if (Array.isArray(of)) ids = of.map(Number);
            else { const f = await frameOfArg(of); ids = f.box ? papersIn(f.box) : Array.from(f.ids); }
            if (!ids.length) throw new Error("no papers there");
            preset = as;
            selectTopic(typeof of === "string" ? of : `${ids.length.toLocaleString()} papers`, ids);
          }
          const t = target, key = promptKey(), t0 = Date.now();
          while (!t.cache.has(key)) {
            if (target !== t) throw new Error("the window was closed or replaced before the text was written");
            if (Date.now() - t0 > 600000) throw new Error("no text after 10 minutes");
            await new Promise((r) => setTimeout(r, 300));
          }
          const hit = t.cache.get(key);
          return { n: ids ? ids.length : null, as, text: clean(hit.text).trim(), mixed: hit.info?.n ?? null,
            ...(ids ? { most_cited: await titlesOf(mostCited(ids, +a.k || 8)) } : { neighbors: (hit.info?.neighbors || []).slice(0, 8).map((p) => p.title) }),
            note: "model output from the mean of the papers: a summary to check against the titles, not a quotation" };
        } },
      highlight: { does: "colour papers brick red over a pale map (no condition is added; `clear: true` takes the colour off)",
        args: { papers: "[ids] or a set (as frame's of)", clear: "true: none" },
        run: async (a = {}) => { const ids = a.clear ? [] : Array.from(await idsOf(a.papers ?? a.q ?? a.ids)); mark(ids, "HIGHLIGHTED"); return { n: ids.length }; },
        say: (a, r) => (r.n ? `${r.n.toLocaleString()} papers highlighted` : "highlight off") },
      zoom: { does: "move the view onto papers, a frame or a box (\"all\": the whole map)", args: { to: "papers (as frame's of), a frame id, {box: [...]}, or \"all\"" },
        run: async (a = {}) => { const to = a.to ?? a;
          if (to === "all") { helios.frameNetwork({ animate: true, paddingRatio: 0.12 }); return viewBox(); }
          const f = typeof to === "string" && ann.some((o) => o.id === to) ? ann.find((o) => o.id === to) : await frameOfArg(to);
          const ids = f.ids ? Array.from(f.ids) : papersIn(annBox(f)); frameOn(ids); return { n: ids.length }; },
        say: () => "view moved" },
      act: { does: "one map action as the chat does it: {do: find | select | compare | compare_off | years | dots | colour | open | reset, ...}; find/select add a condition",
        args: { do: "the action", q: "find/select/open: a set", a: "compare: set a", b: "compare: set b", to: "years: a year or all", n: "dots", by: "colour: field | year" },
        run: (a) => act(a), say: (a, r) => String(r) },
      filter: { does: "add a condition {kind: words | titles | author | years, q}; no q: clear every condition", args: { kind: "words", q: "what to match" },
        run: async (a) => { if (!a || !a.q) { await clearChain(); return null; }
          const ids = await applyFilterDef({ kind: a.kind === "authors" ? "author" : a.kind || "words", q: a.q }); return ids.length; },
        say: (a, r) => (a && a.q ? `condition ${a.kind || "words"} “${a.q}”: ${(r || 0).toLocaleString()} papers` : "conditions cleared") },
      unstep: { does: "take a condition out by its id (state.chain)", args: { id: "the step's id" }, run: async (a) => { await removeStep(+(a && a.id != null ? a.id : a)); return state(); }, say: () => "condition removed" },
      ids: { does: "the paper indices the conditions leave (or the marked ones)", args: { limit: "1000" }, quiet: true,
        run: (a) => (filter ? filter.ids.slice(0, (a && a.limit) || 1000) : marked.SELECTED.concat(marked.HIGHLIGHTED).slice(0, (a && a.limit) || 1000)) },
      paper: { does: "one paper: title, year, venue, field, citations, abstract", args: { i: "its index" }, quiet: true, run: (a) => fetch(`/api/paper/${+(a && a.i != null ? a.i : a)}`).then((r) => r.json()) },
      open: { does: "open a paper's window on the map (the user sees it)", args: { i: "its index" }, run: (a) => openPaper(+(a && a.i != null ? a.i : a)), say: (a) => `opened paper ${+(a && a.i != null ? a.i : a)}` },
      say: { does: "write a note into the chat column (**bold**, *italic*)", args: { text: "the note" }, quiet: true,
        run: (a) => { talkLine("assistant agent", md(String(a && a.text != null ? a.text : a))); return true; } },
      talk: { does: "as if the user typed it in the chat box (the page's own small model plans the actions)", args: { q: "the request" },
        run: async (a) => { await talk(String(a && a.q != null ? a.q : a)); return state(); } },
      plan: { does: "what the chat would do with a request, without doing it", args: { q: "the request" }, quiet: true, run: (a) => window.atlas.plan(String(a && a.q != null ? a.q : a)) },
    };
    function manifest() {
      return { page: "Idea Atlas: a map of papers, one dot per paper; map coordinates are the package's (see state().view)",
        start: "Exploring what the map holds: 1) components {m: 5}: the main directions along which the papers differ; 2) name what you find with describe: the ends of a component (describe {of: [idx of its top papers]}), a cluster you frame (describe {of: \"f1\"}), the loop the user drew (describe {of: \"box\"}); annotate {auto: 4} frames and labels the densest clusters on the screen in one go; the page's small model writes the topic from the mean of the papers, as the user's lasso (shift-drag) does; 3) then test your own axes with semaxis and name their ends with describe too. Read pair.md 'Reading an axis' before trusting an axis.",
        call: "window.atlas.tools.call(name, args) -> Promise of the result; or document.dispatchEvent(new CustomEvent('atlas:call', {detail: JSON.stringify({id, tool, args})})) and listen for 'atlas:result' (detail: JSON {id, ok, result | error}); or the pairing relay (see static/pair.md)",
        tools: Object.entries(TOOLS).map(([name, t]) => ({ name, does: t.does, args: t.args || {} })) };
    }
    async function callTool(name, args, via = "agent") {
      const t = TOOLS[name];
      if (!t) throw new Error(`unknown tool ${name}; one of ${Object.keys(TOOLS).join(", ")}`);
      const r = await t.run(args);
      if (!t.quiet && via !== "panel") { try { talkLine("acts agent", esc(t.say ? t.say(args, r) : `${name} ${at(args)}`)); } catch (e) { /* the log line is a courtesy */ } }
      return r;
    }
    window.atlas.tools = { list: () => manifest(), help: () => manifest(), call: callTool,
      ...Object.fromEntries(Object.keys(TOOLS).map((n) => [n, (a) => callTool(n, a)])) };
    window.atlas.marks = () => ann.map(annPublic);
    // a browser extension's content script shares the DOM, not window: it calls through DOM events (JSON text)
    document.addEventListener("atlas:call", async (e) => {
      let m = {};
      try { m = typeof e.detail === "string" ? JSON.parse(e.detail) : e.detail || {}; } catch (err) { m = {}; }
      let reply;
      try { reply = { id: m.id, ok: true, result: await callTool(m.tool || m.cmd, m.args) }; }
      catch (err) { reply = { id: m.id, ok: false, error: String(err.message || err) }; }
      document.dispatchEvent(new CustomEvent("atlas:result", { detail: JSON.stringify(reply) }));
    });
    { // the tools, readable in the page itself (for agents that read the DOM)
      const el = document.createElement("script"); el.type = "application/json"; el.id = "atlas-tools";
      el.textContent = JSON.stringify(manifest()); document.body.appendChild(el);
      document.documentElement.dataset.agentTools = "window.atlas.tools";
    }
    const CMDS = Object.fromEntries(Object.keys(TOOLS).map((n) => [n, (a) => callTool(n, a, "relay")]));
    const PAIR_DOC = new URL("static/pair.md", location.href).href;
    const tag = $("pair-tag"), pop = $("pair-pop");
    let port = 0, live = false;
    const show = (st) => { tag.dataset.st = st; tag.textContent = st === "on" ? "Agent paired" : st === "wait" ? "Waiting for the agent…" : "Pair an agent"; };
    async function loop() {
      let wait = 1000;
      while (port) {
        const base = `http://localhost:${port}`;
        try {
          const r = await fetch(`${base}/page/next`, { cache: "no-store" });
          live = true; show("on"); wait = 1000;
          if (r.status !== 200) continue;
          const m = await r.json(), f = CMDS[m.cmd];
          let reply;
          try {
            if (!f) throw new Error(`unknown cmd ${m.cmd}; one of ${Object.keys(CMDS).join(", ")}`);
            reply = { id: m.id, ok: true, result: await f(m.args) };
          } catch (e) { reply = { id: m.id, ok: false, error: String(e.message || e) }; }
          await fetch(`${base}/page/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reply) });
        } catch (e) {
          live = false; show("wait");
          await new Promise((res) => setTimeout(res, wait)); wait = Math.min(10000, wait * 1.5);
        }
      }
    }
    function pair(p) { if (port) return; port = +p || 8790; show("wait"); loop(); }
    // first the browser-extension way (nothing to run on the computer); the terminal relay behind a button, and the
    // page asks the relay for work only once that is chosen
    $("pair-ext-copy").textContent = `This page (Idea Atlas) has tools for agents. First read ${PAIR_DOC} (from "From a browser extension" on, and "Reading an axis"). Then use the tools by running JavaScript in this page: await window.atlas.tools.help() lists them (begin with its \"start\" note), await window.atlas.tools.call(name, args) runs one. To learn what a cluster is about, use describe (what my lasso does). Tell me what you find.`;
    $("pair-copy").textContent = `Read ${PAIR_DOC} and pair with my Idea Atlas page.`;
    tag.onclick = () => { pop.hidden = !pop.hidden; };
    $("pair-term").onclick = () => { $("pair-term-box").hidden = false; $("pair-term").hidden = true; pair(8790); };
    $("pair-ext-btn").onclick = () => navigator.clipboard?.writeText($("pair-ext-copy").textContent);
    $("pair-copy-btn").onclick = () => navigator.clipboard?.writeText($("pair-copy").textContent);
    $("pair-stop").onclick = () => { port = 0; show("off"); pop.hidden = true; $("pair-term-box").hidden = true; $("pair-term").hidden = false; };
    document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== tag) pop.hidden = true; });
    show("off");
    if (qs.get("pair")) pair(qs.get("pair"));
}

