// Idea Atlas in the browser: answers the app's /api/... requests from an atlas package (one zip per
// field, docs/package-format.md) instead of the server. Nothing is unpacked: entries are read by byte
// range from a local File (File.slice) or a URL (HTTP Range requests).
//
// Loaded before app.js. If the page was served by the Python server (GET /api/meta answers) and no
// ?pkg= is given, every request passes through and the app works as before. Otherwise the page asks
// for a package (a file, a URL, or an entry of catalog.json next to the page) and window.fetch is
// wrapped so /api/... is served from it.
"use strict";

(() => {
  const realFetch = window.fetch.bind(window);
  const qs = new URLSearchParams(location.search);

  // ---------------------------------------------------------------- byte sources
  function fileSource(file) {
    return {
      name: file.name, size: file.size,
      async read(off, len) { return new Uint8Array(await file.slice(off, off + len).arrayBuffer()); },
    };
  }

  async function urlSource(url, sizeHint = 0) {
    const r = await realFetch(url, { headers: { Range: "bytes=0-0" } });
    if (r.status !== 206) throw new Error(`${url}: the server does not answer byte-range requests (HTTP ${r.status})`);
    const cr = r.headers.get("Content-Range") || "";
    const size = +cr.split("/")[1] || sizeHint;
    if (!size) throw new Error(`${url}: no size in Content-Range (is it exposed to scripts by CORS?)`);
    await r.arrayBuffer();
    return {
      name: url.split("/").pop(), size,
      async read(off, len, onBytes) {
        const res = await realFetch(url, { headers: { Range: `bytes=${off}-${off + len - 1}` } });
        if (res.status !== 206) throw new Error(`range read: HTTP ${res.status}`);
        if (!onBytes || !res.body) return new Uint8Array(await res.arrayBuffer());
        const out = new Uint8Array(len), rd = res.body.getReader();
        let got = 0;
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          out.set(value, got); got += value.length; onBytes(got, len);
        }
        return out;
      },
    };
  }

  // ---------------------------------------------------------------- zip (central directory, ZIP64)
  async function openZip(src) {
    const tailLen = Math.min(src.size, 65557 + 20);
    const tail = await src.read(src.size - tailLen, tailLen);
    const tv = new DataView(tail.buffer);
    let e = -1;
    for (let k = tail.length - 22; k >= 0; k--) if (tv.getUint32(k, true) === 0x06054b50) { e = k; break; }
    if (e < 0) throw new Error(`${src.name}: not a zip file`);
    let count = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdOff = tv.getUint32(e + 16, true);
    if (e >= 20 && tv.getUint32(e - 20, true) === 0x07064b50) {            // ZIP64 end-of-directory locator
      const z64 = Number(tv.getBigUint64(e - 20 + 8, true));
      const r = new DataView((await src.read(z64, 56)).buffer);
      if (r.getUint32(0, true) !== 0x06064b50) throw new Error("bad ZIP64 directory record");
      count = Number(r.getBigUint64(32, true)); cdSize = Number(r.getBigUint64(40, true)); cdOff = Number(r.getBigUint64(48, true));
    }
    const cd = await src.read(cdOff, cdSize), dv = new DataView(cd.buffer), td = new TextDecoder();
    const entries = new Map();
    for (let p = 0, k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory");
      const method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      let off = dv.getUint32(p + 42, true);
      const name = td.decode(cd.subarray(p + 46, p + 46 + nlen));
      for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {             // ZIP64 extra field
        const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (off === 0xffffffff) { off = Number(dv.getBigUint64(q, true)); }
        }
        x += 4 + sz;
      }
      entries.set(name, { name, method, csize, usize, off, data: null });
      p += 46 + nlen + xlen + clen;
    }
    async function dataStart(en) {          // the local header's own name/extra lengths may differ
      if (en.data === null) {
        const h = new DataView((await src.read(en.off, 30)).buffer);
        en.data = en.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      }
      return en.data;
    }
    const zip = {
      src, entries,
      has: (name) => entries.has(name),
      async bytes(name, onBytes) {
        const en = entries.get(name);
        if (!en) throw new Error(`${name}: not in the package`);
        const raw = await src.read(await dataStart(en), en.csize, onBytes);
        if (en.method === 0) return raw;
        if (en.method !== 8) throw new Error(`${name}: compression method ${en.method}`);
        const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return new Uint8Array(await new Response(ds).arrayBuffer());
      },
      async json(name) { return JSON.parse(td.decode(await zip.bytes(name))); },
      async range(name, off, len) {          // stored entries only (codes.bin, basis.bin)
        const en = entries.get(name);
        if (en.method !== 0) throw new Error(`${name}: compressed, no byte ranges`);
        return src.read((await dataStart(en)) + off, len);
      },
    };
    return zip;
  }

  // ---------------------------------------------------------------- text helpers (as on the server)
  const fold = (s) => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const normWords = (s) => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
  const tokens = (s) => fold(s).match(/[a-z0-9]+/g) || [];
  const STOP = new Set(`a an the of in on at to for from by with and or as is are was were be been this that
    these those it its we our their which what when where how than then into over under about between
    through via using based new two one also not no can may`.split(/\s+/));
  function fnv1a(s) {
    let h = 0x811c9dc5;
    for (const b of new TextEncoder().encode(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
    return h >>> 0;
  }
  // a query: "quoted phrases" and single words
  function parseQuery(q) {
    const phrases = [...q.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const words = q.replace(/"[^"]*"/g, " ").split(/\s+/).filter(Boolean);
    return { phrases, words };
  }
  const intersect = (a, b) => {               // sorted Int32Arrays
    const out = []; let i = 0, j = 0;
    while (i < a.length && j < b.length) { if (a[i] < b[j]) i++; else if (a[i] > b[j]) j++; else { out.push(a[i]); i++; j++; } }
    return Int32Array.from(out);
  };

  // ---------------------------------------------------------------- the package
  const P = {
    zip: null, man: null, N: 0, pts: null, year: null, sub: null, order: null, cites: null,
    titles: null, titleKey: null, shards: new Map(), searchShards: new Map(), authors: null,
    codeRow: null, coded: null, grid: null, basis: null,
  };
  const mb = (n) => (n / 1e6).toFixed(1);
  let openJob = null;
  const status = (t, f = null) => openJob.set(t, f);

  async function load(src) {
    openJob = Jobs.add(`Opening the atlas ${src.name}`);
    try { await loadParts(src); openJob.done(`${P.N.toLocaleString()} papers, ${P.man.n_coded.toLocaleString()} with an embedding`); }
    catch (e) { openJob.fail(e.message); throw e; }
  }
  async function loadParts(src) {
    status("Reading the list of files in the package…");
    P.zip = await openZip(src);
    P.man = await P.zip.json("manifest.json");
    if (P.man.format !== "idea-atlas-package") throw new Error("not an Idea Atlas package");
    const pb = await P.zip.bytes("points.bin", (g, t) => status(`Paper positions ${mb(g)} / ${mb(t)} MB`, g / t));
    P.pts = pb; P.N = pb.byteLength / 12;
    const dv = new DataView(pb.buffer);
    P.year = new Uint16Array(P.N); P.sub = new Uint8Array(P.N); P.maxLevel = 0;
    for (let i = 0; i < P.N; i++) {
      P.sub[i] = dv.getUint8(12 * i + 9); P.year[i] = dv.getUint16(12 * i + 10, true);
      P.maxLevel = Math.max(P.maxLevel, dv.getUint8(12 * i + 8));
    }
    status("Paper index and citation counts…");
    const [ord, cit] = await Promise.all([P.zip.bytes("order.bin"), P.zip.bytes("cites.bin")]);
    P.order = new Int32Array(ord.buffer); P.cites = new Uint32Array(cit.buffer);
    status("Which papers carry an embedding…");
    const cr = await P.zip.bytes("code_row.bin");
    P.codeRow = new Int32Array(cr.buffer);
    P.coded = new Uint8Array(P.N);
    for (let i = 0; i < P.N; i++) P.coded[i] = P.codeRow[i] >= 0;
    buildGrid();
    document.title = `Idea Atlas · ${P.man.field}`;
    startModel();
  }

  // ---------------------------------------------------------------- coded papers: 2-D neighbours
  // A blank point is decoded from the coded papers around it (uncoded papers have no embedding here).
  // keep = true: the points' current X, Y (the same arrays: the map moved them, e.g. to semantic axes), else the package's
  function buildGrid(keep = false) {
    const dv = new DataView(P.pts.buffer), G = 512;
    const X = keep ? P.grid.X : new Float32Array(P.N), Y = keep ? P.grid.Y : new Float32Array(P.N);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < P.N; i++) {
      if (!keep) { X[i] = dv.getFloat32(12 * i, true); Y[i] = dv.getFloat32(12 * i + 4, true); }
      if (!P.coded[i]) continue;
      x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); y0 = Math.min(y0, Y[i]); y1 = Math.max(y1, Y[i]);
    }
    const cw = (x1 - x0) / G + 1e-9, ch = (y1 - y0) / G + 1e-9;
    const cell = (x, y) => Math.min(G - 1, Math.max(0, Math.floor((x - x0) / cw))) + G * Math.min(G - 1, Math.max(0, Math.floor((y - y0) / ch)));
    const start = new Uint32Array(G * G + 1);
    for (let i = 0; i < P.N; i++) if (P.coded[i]) start[cell(X[i], Y[i]) + 1]++;
    for (let k = 0; k < G * G; k++) start[k + 1] += start[k];
    const fill = start.slice(0, G * G), items = new Int32Array(start[G * G]);
    for (let i = 0; i < P.N; i++) if (P.coded[i]) items[fill[cell(X[i], Y[i])]++] = i;
    P.grid = { G, x0, y0, cw, ch, start, items, X, Y };
  }
  function nearestCoded(x, y, k, exclude = -1) {   // k nearest coded papers: [idx], [dist]
    const g = P.grid, G = g.G;
    const cx = Math.min(G - 1, Math.max(0, Math.floor((x - g.x0) / g.cw))), cy = Math.min(G - 1, Math.max(0, Math.floor((y - g.y0) / g.ch)));
    let best = [];
    for (let r = 0; r < G; r++) {
      for (let yy = cy - r; yy <= cy + r; yy++) for (let xx = cx - r; xx <= cx + r; xx++) {
        if (xx < 0 || yy < 0 || xx >= G || yy >= G || (Math.abs(xx - cx) !== r && Math.abs(yy - cy) !== r)) continue;
        const c = xx + G * yy;
        for (let q = g.start[c]; q < g.start[c + 1]; q++) {
          const i = g.items[q];
          if (i !== exclude) best.push([Math.hypot(g.X[i] - x, g.Y[i] - y), i]);
        }
      }
      if (best.length >= k) {                     // done once the ring is farther than the k-th hit
        best.sort((a, b) => a[0] - b[0]); best = best.slice(0, k);
        if (best[k - 1][0] <= r * Math.min(g.cw, g.ch)) break;
      }
    }
    best.sort((a, b) => a[0] - b[0]);
    return [best.map((b) => b[1]), best.map((b) => b[0])];
  }
  function simplexProject(v) {
    const u = [...v].sort((a, b) => b - a);
    let css = 0, rho = 0, cssR = 0;
    for (let k = 0; k < u.length; k++) { css += u[k]; if (u[k] - (css - 1) / (k + 1) > 0) { rho = k; cssR = css; } }
    const th = (cssR - 1) / (rho + 1);
    return v.map((x) => Math.max(x - th, 0));
  }
  function solve(A, b) {                         // small dense system, Gaussian elimination
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
    return x;
  }
  // as server/app.py local_linear: weights that rebuild the click from its k nearest (coded) papers
  function localLinear(x, y, k = 8, mode = "affine", reg = 1e-3) {
    const g = P.grid, [nb, dist] = nearestCoded(x, y, k);
    k = nb.length;
    let w;
    if (dist[0] < 1e-9) { w = nb.map((_, j) => (j === 0 ? 1 : 0)); }
    else {
      const Px = nb.map((i) => g.X[i]), Py = nb.map((i) => g.Y[i]);
      const mx = Px.reduce((a, b) => a + b) / k, my = Py.reduce((a, b) => a + b) / k;
      const s2 = Math.max(Px.reduce((a, v, j) => a + (v - mx) ** 2 + (Py[j] - my) ** 2, 0), 1e-12);
      const Ax = Px.map((v) => v - x), Ay = Py.map((v) => v - y);
      const G = nb.map((_, i) => nb.map((_, j) => Ax[i] * Ax[j] + Ay[i] * Ay[j] + (i === j ? reg * s2 : 0)));
      if (mode === "affine") { w = solve(G, new Array(k).fill(1)); const t = w.reduce((a, b) => a + b); w = w.map((v) => v / t); }
      else {
        let lmax = 0; for (let i = 0; i < k; i++) lmax = Math.max(lmax, G[i].reduce((a, v) => a + Math.abs(v), 0));   // >= top eigenvalue
        const dm = dist.reduce((a, b) => a + b) / k;
        w = dist.map((d) => Math.exp(-((d / dm) ** 2))); const t = w.reduce((a, b) => a + b); w = w.map((v) => v / t);
        for (let it = 0; it < 500; it++) w = simplexProject(w.map((v, i) => v - (G[i].reduce((a, gij, j) => a + gij * w[j], 0)) / lmax));
      }
    }
    const [nn] = nearestCoded(g.X[nb[0]], g.Y[nb[0]], k, nb[0]);
    const spacing = nn.reduce((a, i) => a + Math.hypot(g.X[i] - g.X[nb[0]], g.Y[i] - g.Y[nb[0]]), 0) / nn.length + 1e-12;
    return { ids: nb, w, far: dist[0] / spacing };
  }

  // ---------------------------------------------------------------- codes -> the head's inputs
  const SLOT_ROW = [], SLOT_J = [];
  [16, 16, 16, 16, 16, 16, 16, 16, 8, 8, 8, 8, 8, 8, 8, 8].forEach((n, l) => { for (let j = 0; j < n; j++) { SLOT_ROW.push(l); SLOT_J.push(j); } });
  async function ensureBasis() {
    if (!P.basis) P.basis = (async () => {
      const b = await Jobs.track("Loading the embedding basis (4 MB)", P.zip.bytes("basis.bin"), { quiet: 300 });
      const f = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
      const mean = f.slice(0, 16 * 512), basis = f.slice(16 * 512);
      const Btm = new Float32Array(16 * 128), mm = new Float32Array(16);    // basis^T mean, |mean|^2
      for (let l = 0; l < 16; l++) {
        for (let d = 0; d < 512; d++) {
          const m = mean[l * 512 + d]; mm[l] += m * m;
          const row = (l * 512 + d) * 128;
          for (let c = 0; c < 128; c++) Btm[l * 128 + c] += basis[row + c] * m;
        }
      }
      window.AtlasModel.setBasis(mean, basis);
      return { Btm, mm };
    })();
    return P.basis;
  }
  // codes of papers (a Map idx -> Float32Array(192*128)); rows close in the file are read together
  async function readCodes(ids) {
    const R = P.man.code.row_bytes, rows = ids.map((i) => [P.codeRow[i], i]).filter(([r]) => r >= 0).sort((a, b) => a[0] - b[0]);
    const out = new Map(), runs = [];
    for (const ri of rows) {
      const last = runs[runs.length - 1];
      if (last && ri[0] - last[last.length - 1][0] <= 32) last.push(ri); else runs.push([ri]);
    }
    await Promise.all(runs.map(async (run) => {
      const r0 = run[0][0], r1 = run[run.length - 1][0];
      const b = await P.zip.range("codes.bin", r0 * R, (r1 - r0 + 1) * R);
      for (const [r, i] of run) out.set(i, dequant(b, (r - r0) * R));
    }));
    return out;
  }
  function dequant(b, off) {                     // 768 fp16 scales, then int4 pairs (low nibble first)
    const c = new Float32Array(24576), dv = new DataView(b.buffer, b.byteOffset + off);
    for (let g = 0; g < 768; g++) {
      const h = dv.getUint16(2 * g, true), e = (h >> 10) & 31, m = h & 1023;
      const sc = (h & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15));
      for (let k = 0; k < 16; k++) {
        const q = b[off + 1536 + g * 16 + k];
        c[g * 32 + 2 * k] = ((q & 15) - 8) * sc; c[g * 32 + 2 * k + 1] = ((q >> 4) - 8) * sc;
      }
    }
    return c;
  }
  // sum_p w_p z_p with z_p = (mean + B c_p) / |mean + B c_p|  ->  s [16,16], chat [16,16,128]
  async function mixOf(ids, w) {
    const { Btm, mm } = await ensureBasis(), codes = await readCodes(ids);
    const s = new Float32Array(256), chat = new Float32Array(256 * 128);
    ids.forEach((i, p) => {
      const c = codes.get(i);
      if (!c) return;
      for (let k = 0; k < 192; k++) {
        const l = SLOT_ROW[k], slot = l * 16 + SLOT_J[k], o = k * 128;
        let dm = 0, cc = 0;
        for (let d = 0; d < 128; d++) { const v = c[o + d]; dm += Btm[l * 128 + d] * v; cc += v * v; }
        const f = w[p] / Math.sqrt(mm[l] + 2 * dm + cc);
        s[slot] += f;
        for (let d = 0; d < 128; d++) chat[slot * 128 + d] += f * c[o + d];
      }
    });
    return { s, chat };
  }

  // the model starts downloading as soon as an atlas is open (its progress is a job in the strip)
  function startModel() {
    if (window.AtlasModel) window.AtlasModel.start().catch(() => {});
  }

  // map labels and tooltips: title + journal only, from small Morton-ordered title shards when the
  // package has them (format v1 packages built before 2026-11-26 do not: they fall back to the text)
  function titleShard(k) {
    if (!P.tshards) P.tshards = new Map();
    if (!P.tshards.has(k)) P.tshards.set(k, Jobs.track("Reading titles (80 KB)", P.zip.json(`titles/${String(k).padStart(5, "0")}.json`), { quiet: 400 })
      .catch((e) => { P.tshards.delete(k); throw e; }));
    return P.tshards.get(k);
  }
  async function paperBrief(i) {
    const S = P.man.title_shard_size;
    let title, journal;
    if (S) [title, journal] = (await titleShard(Math.floor(P.order[i] / S)))[P.order[i] % S];
    else { const t = await paperText(i); title = t.t; journal = t.j; }
    return { idx: i, title, year: P.year[i], journal: journal || "", subfield: P.man.subfields[P.sub[i]], cites: P.cites[i] };
  }

  async function textShard(k) {
    if (!P.shards.has(k)) P.shards.set(k, Jobs.track("Reading abstracts (250 KB)", P.zip.json(`text/${String(k).padStart(5, "0")}.json`), { quiet: 400 })
      .catch((e) => { P.shards.delete(k); throw e; }));
    return P.shards.get(k);
  }
  async function paperText(i) {
    const r = P.order[i], S = P.man.text_shard_size;
    return (await textShard(Math.floor(r / S)))[r % S];
  }

  async function ensureTitles() {
    if (!P.titles) P.titles = (async () => {
      const j = Jobs.add("Loading all titles for title search", { quiet: 300 });
      let t;
      try {
        const b = await P.zip.bytes("titles.json", (g, n) => j.set(`${mb(g)} / ${mb(n)} MB (once)`, g / n));
        j.set("Indexing…", null);
        t = JSON.parse(new TextDecoder().decode(b));
      } catch (e) { j.fail(e.message); P.titles = null; throw e; }
      j.done();
      P.titleKey = t.map((s) => " " + normWords(s) + " ");
      return t;
    })();
    return P.titles;
  }
  const brief = (i, titles) => ({ idx: i, title: titles ? titles[i] : "", year: P.year[i], journal: "",
    subfield: P.man.subfields[P.sub[i]], cites: P.cites[i] });
  const byCites = (ids) => Array.from(ids).sort((a, b) => P.cites[b] - P.cites[a]);

  async function titleMatch(q) {
    const titles = await ensureTitles();
    const { phrases, words } = parseQuery(fold(q));
    const terms = [...phrases, ...words].map(normWords).filter(Boolean).map((t) => " " + t);
    if (!terms.length) return [];
    const ids = [];
    for (let i = 0; i < P.N; i++) if (terms.every((t) => P.titleKey[i].includes(t))) ids.push(i);
    return [titles, byCites(ids)];
  }

  // full-text index: shard = u32 count, then per term u16 len, term, u32 n, u32 nbytes, varint deltas
  async function searchShard(h) {
    if (!P.searchShards.has(h)) P.searchShards.set(h, (async () => {
      const b = await Jobs.track("Reading the word index (0.6 MB)", P.zip.bytes(`search/${String(h).padStart(3, "0")}.bin`), { quiet: 400 });
      const dv = new DataView(b.buffer), td = new TextDecoder(), m = new Map();
      for (let p = 4, k = dv.getUint32(0, true); k > 0; k--) {
        const tl = dv.getUint16(p, true), term = td.decode(b.subarray(p + 2, p + 2 + tl));
        const n = dv.getUint32(p + 2 + tl, true), nb = dv.getUint32(p + 6 + tl, true);
        m.set(term, { n, at: p + 10 + tl, nb });
        p += 10 + tl + nb;
      }
      return { b, m };
    })().catch((e) => { P.searchShards.delete(h); throw e; }));
    return P.searchShards.get(h);
  }
  async function posting(term) {             // sorted paper ids, or null when the term is not indexed
    const { b, m } = await searchShard(fnv1a(term) % P.man.search_shards);
    const e = m.get(term);
    if (!e) return null;
    const out = new Int32Array(e.n);
    let p = e.at, prev = -1;
    for (let k = 0; k < e.n; k++) {
      let d = 0, s = 0, c;
      do { c = b[p++]; d |= (c & 0x7f) << s; s += 7; } while (c & 0x80);
      prev += d; out[k] = prev;
    }
    return out;
  }
  // a phrase = all its adjacent word pairs (pairs with a stop word are not indexed: their other
  // words are required instead). A pair missing from the index (seen in < 3 papers) falls back to
  // its two words, so the hits are then a superset.
  async function wordMatch(q) {
    const { phrases, words } = parseQuery(q);
    const lists = [];
    for (const w of words) for (const t of tokens(w)) lists.push(posting(t));
    for (const ph of phrases) {
      const ts = tokens(ph);
      if (ts.length === 1) { lists.push(posting(ts[0])); continue; }
      for (let k = 0; k + 1 < ts.length; k++) {
        const [a, b] = [ts[k], ts[k + 1]];
        if (STOP.has(a) || STOP.has(b)) { for (const t of [a, b]) if (!STOP.has(t)) lists.push(posting(t)); continue; }
        lists.push(posting(`${a} ${b}`).then((p) => p || Promise.all([posting(a), posting(b)])
          .then(([x, y]) => (x && y ? intersect(x, y) : new Int32Array(0)))));
      }
    }
    if (!lists.length) return [];
    const got = (await Promise.all(lists)).map((p) => p || new Int32Array(0)).sort((a, b) => a.length - b.length);
    let ids = got[0];
    for (const p of got.slice(1)) ids = intersect(ids, p);
    return byCites(ids);
  }

  async function ensureAuthors() {
    if (!P.authors) P.authors = (async () => {
      const [list, pa] = await Jobs.track("Loading the author table (2.5 MB)",
        Promise.all([P.zip.json("authors.json"), P.zip.bytes("paper_authors.bin")]), { quiet: 300 });
      const pairs = new Int32Array(pa.buffer), byId = new Map(list.map((a, k) => [a.id, k]));
      const papersOf = list.map(() => []), authorsOf = new Map();
      for (let k = 0; k < pairs.length; k += 2) {
        const i = pairs[k], a = byId.get(pairs[k + 1]);
        if (a === undefined) continue;
        papersOf[a].push(i);
        if (!authorsOf.has(i)) authorsOf.set(i, []);
        authorsOf.get(i).push(a);
      }
      papersOf.forEach((l) => l.sort((x, y) => x - y));
      return { list, byId, papersOf, authorsOf, key: list.map((a) => fold(a.name)) };
    })();
    return P.authors;
  }

  // ---------------------------------------------------------------- the api
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  const PRESETS = ["topic", "title", "abstract", "questions"];

  const PRESET_TEXT = {
    topic: ["In a few words, name the research topic of this document. Reply with only the topic.", 48],
    abstract: ["Write a detailed abstract (four to six sentences) describing this research topic: its problem, methods, and findings.", 260],
    title: ["Write a plausible title for a research paper on this topic. Reply with only the title.", 40],
    questions: ["List three open research questions suggested by this work, one per line.", 200],
  };
  const MAX_TEXT_PAPERS = 6;    // papers whose abstracts go into a prompt (the GPU reads ~200 tokens/s)

  // Server-sent events, written by an async function as the app's /api/decode and /api/chat expect
  function sse(work, signal) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(ctl) {
        const send = (name, d) => ctl.enqueue(enc.encode((name ? `event: ${name}\n` : "") + `data: ${JSON.stringify(d)}\n\n`));
        try { await work(send); send("done", {}); }
        catch (e) { if (e.name !== "AbortError") send("error", e.message); send("done", {}); }
        ctl.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  async function waitModel(send) {
    const M = window.AtlasModel;
    if (M.state.phase === "ready") return;
    if (M.state.phase === "error") throw new Error(`the model could not start: ${M.state.error}`);
    const upd = (s) => send("stage", { stage: "model", text: s.phase === "download"
      ? `Downloading the model (only the first time) ${(s.got / 1e9).toFixed(2)} / ${(s.total / 1e9).toFixed(2)} GB…`
      : s.phase === "init" ? "Starting the model on your GPU…" : "Preparing the model…" });
    upd(M.state);
    const t = setInterval(() => upd(M.state), 500);
    try { await M.start(); } catch (e) { throw new Error(`the model could not start: ${e.message}`); }
    finally { clearInterval(t); }
  }
  async function briefs(ids, w) {
    const out = [];
    for (let k = 0; k < Math.min(ids.length, 60); k++) {
      out.push({ ...(await paperBrief(ids[k])), w: w[k] });
    }
    return out;
  }
  async function preamble(ids, withAbstracts) {
    const lines = [];
    for (let k = 0; k < ids.length; k++) {
      const t = await paperText(ids[k]);
      lines.push(`[${k + 1}] ${t.t} (${P.year[ids[k]]})`);
      if (withAbstracts && t.a) lines.push(t.a.slice(0, 1500));
    }
    return `You are discussing a set of ${ids.length} research papers selected on a map of ${P.man.field}. `
      + "Treat them as a group of papers, not a single document. Refer to papers by their [number]. Answer from "
      + "what the papers say; when they do not say something, reason from their content and say that you are doing so.\n\n"
      + lines.join("\n");
  }
  // stream the model's answer as token events (the app appends them)
  // guard: the small model sometimes narrates a search of "the document" ("Let me locate…", "Wait, I see…")
  // instead of answering. Stop at the first such line and keep what came before; when nothing useful came
  // before, ask again with the answer's start written for the model (e.g. "1." for a list) and a plainer prompt.
  const META = /(?:^|\n|[.:]\s)\s*(?:[-*]\s*)?(?:Let me\b|Wait\b|I need to\b|I should (?:find|look|check|re-?read)|Scanning\b|Scrolling\b|Looking (?:at|for|through)\b|Actually, (?:after|I|there)|Maybe (?:earlier|there)|Re-?reading\b|Hmm\b|The (?:document|text) (?:lists|includes|mentions|says)\b)/;
  async function answer(send, mix, turns, maxTokens, signal, note = "", { prefix = "", guard = false, think = false } = {}) {
    if (note) { send("", note); }
    const run = async (turns, prefix) => {
      let sent = "";
      if (prefix) send("", prefix);
      let tw = 0;
      const t = await window.AtlasModel.generate({ mix, turns, maxTokens, signal, prefix, think,
        onThink: (r) => { const n = r.split(/\s+/).length; if (n - tw >= 5) { tw = n; send("stage", { stage: "think", text: `Thinking… ${n} words` }); } },
        stop: guard ? (t) => META.test(prefix + t) : undefined,
        onStage: (s) => send("stage", { stage: s === "waiting" ? "queued" : "generate" }),
        onToken: (t) => { if (t.startsWith(sent)) send("", t.slice(sent.length)); else send("", t); sent = t; } });
      const all = prefix + t, m = guard ? all.match(META) : null;
      return m ? { text: all.slice(0, m.index + (/^[.:]/.test(m[0]) ? 1 : 0)).replace(/\n\s*\d+\.\s*$/, "").trim(), cut: true } : { text: all, cut: false };
    };
    let r = await run(turns, prefix);
    if (!r.cut) return;
    if (r.text.replace(/^\s*1\.\s*$/, "").length >= 40) { send("text", note + r.text); return; }
    send("text", note);
    const last = turns[turns.length - 1];
    const plain = turns.slice(0, -1).concat({ role: "user", content: last.content.replace(/\n\nAnswer directly[^\n]*$/, "")
      + "\n\nWrite only the answer, in your own words. Do not quote, search or describe any text." });
    r = await run(plain, prefix || "In short, ");
    send("text", note + r.text);
  }

  function decode(b, signal) {
    return sse(async (send) => {
      await waitModel(send);        // first: until the model is in, its download uses the connection
      const [ptext, mt] = PRESET_TEXT[b.preset] || PRESET_TEXT.topic;
      const prompt = b.prompt || ptext, maxTokens = b.max_tokens || (b.prompt ? 260 : mt);
      let ids, w, far = 0;
      if (b.ids && b.ids.length) {
        ids = b.ids.slice(0, 128);
        w = b.weights ? b.weights.slice(0, ids.length) : ids.map(() => 1);
      } else ({ ids, w, far } = localLinear(b.x, b.y, b.k || 8, b.weight_mode || "affine"));
      if (ids.length === 1 && !P.coded[ids[0]]) {          // a paper without a code: the model reads its text
        send("info", { neighbors: [], n: 1, far: 0, prompt, neg: 0 });
        const t = await paperText(ids[0]);
        const turns = [{ role: "user", content: `Title: ${t.t}\n\nAbstract: ${t.a || "(none)"}\n\n${prompt}` }];
        return answer(send, null, turns, maxTokens, signal, "*This paper has no embedding in the package; the model read its abstract.*\n\n");
      }
      const keep = ids.map((i, k) => [i, w[k]]).filter(([i]) => P.coded[i]);
      if (!keep.length) throw new Error("none of these papers has an embedding in the package");
      ids = keep.map((x) => x[0]); w = keep.map((x) => x[1]);
      const tot = w.reduce((a, v) => a + v, 0); w = w.map((v) => v / tot);
      send("stage", { stage: "load", text: "Reading the papers…" });
      send("info", { neighbors: await briefs(ids, w), n: ids.length, far, prompt, neg: -w.filter((v) => v < 0).reduce((a, v) => a + v, 0) });
      send("stage", { stage: "embed", n: ids.length });
      const mix = await mixOf(ids, w);
      send("stage", { stage: "generate" });
      await answer(send, mix, [{ role: "user", content: prompt }], maxTokens, signal);
    }, signal);
  }

  function chat(b, signal) {
    return sse(async (send) => {
      await waitModel(send);
      let ids = (b.ids || []).slice(0, 128), mode = b.mode || "adapter", w;
      if (!ids.length) throw new Error("select at least one paper");
      if (b.weights) { w = b.weights.slice(0, ids.length); mode = "adapter"; } else w = ids.map(() => 1 / ids.length);
      const keep = ids.map((i, k) => [i, w[k]]).filter(([i]) => P.coded[i]);
      let note = "";
      if (!keep.length && mode !== "text") { mode = "text"; note = "*No embedding in the package for this; the model read the abstract.*\n\n"; }
      const turns = (b.messages || []).filter((m) => m.role === "user" || m.role === "assistant").slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));
      if (mode !== "adapter" && turns.length) {
        const pre = await preamble(ids.slice(0, MAX_TEXT_PAPERS), mode === "text" || mode === "adapter+text");
        turns[0] = { role: "user", content: pre + "\n\nQuestion: " + turns[0].content };
      }
      let mix = null;
      if (mode !== "text") {
        const tot = keep.reduce((a, x) => a + x[1], 0);
        send("stage", { stage: "embed", n: keep.length });
        mix = await mixOf(keep.map((x) => x[0]), keep.map((x) => x[1] / tot));
      }
      send("stage", { stage: "generate" });
      await answer(send, mix, turns, b.max_tokens || 400, signal, note, { prefix: b.prefix || "", guard: true, think: b.think !== false });
    }, signal);
  }

  async function api(url, init) {
    const u = new URL(url, location.href), p = u.pathname.replace(/^.*\/api\//, ""), q = u.searchParams.get("q") || "";
    const body = init && init.body ? JSON.parse(init.body) : {};
    if (p === "meta") return json({ n: P.N, layouts: P.man.layouts, subfields: P.man.subfields, presets: PRESETS,
      max_level: P.maxLevel, model: !!window.AtlasModel, data: P.man.field, authors: !!P.man.has_authors, fulltext: true, package: true });
    if (p === "points") return new Response(P.pts, { headers: { "Content-Type": "application/octet-stream" } });
    if (p === "regions") return P.zip.has("regions.json") ? json(await P.zip.json("regions.json")) : json(null, 404);
    if (p.startsWith("paper/")) {
      const i = +p.slice(6);
      if (!(i >= 0 && i < P.N)) return json(null, 404);
      if (u.searchParams.has("brief")) return json(await paperBrief(i));
      const t = await paperText(i);
      let authors = [];
      if (P.man.has_authors) {
        const A = await ensureAuthors();
        authors = (A.authorsOf.get(i) || []).map((a) => ({ id: A.list[a].id, name: A.list[a].name }));
      }
      return json({ idx: i, title: t.t, year: P.year[i], journal: t.j || "", subfield: t.s, cites: P.cites[i],
        abstract: t.a, doi: t.d || null, authors, openalex: `https://openalex.org/W${t.o}` });
    }
    if (p === "titles" || p === "title_ids") {
      const r = await titleMatch(q);
      if (!r.length) return json([]);
      const [titles, ids] = r;
      return json(p === "title_ids" ? ids : ids.slice(0, 500).map((i) => brief(i, titles)));
    }
    if (p === "words" || p === "word_ids") {
      const ids = await wordMatch(q);
      if (p === "word_ids") return json(ids);
      const titles = await ensureTitles();
      return json(ids.slice(0, 500).map((i) => brief(i, titles)));
    }
    if (p === "authors") {
      const A = await ensureAuthors(), ws = fold(q).split(/\s+/).filter(Boolean);
      if (!ws.length) return json([]);
      // a query word matches a name word it begins (or sits inside), or an initial ("Mark" ~ "M."); at least
      // one word must match in full, so "Mark Newman" finds "M. E. J. Newman" but "Mark" alone not every M.
      const hits = [], score = new Map();
      A.key.forEach((k, a) => {
        const ts = k.split(/[\s.\-]+/).filter(Boolean);
        // the whole name (4), every word a whole name word (3: "Xin Wang" before "Yuxin Wang"), inside words (2)
        if (ts.join(" ") === ws.join(" ")) { hits.push(a); score.set(a, 4); return; }
        if (ws.every((w) => ts.includes(w))) { hits.push(a); score.set(a, 3); return; }
        if (ws.every((w) => k.includes(w))) { hits.push(a); score.set(a, 2); return; }
        let full = 0;
        const ok = ws.every((w) => {
          if (ts.some((t) => t.length > 1 && t.startsWith(w))) { full++; return true; }
          return ts.some((t) => t.length === 1 && w.replace(/\./g, "")[0] === t);
        });
        if (ok && full) { hits.push(a); score.set(a, 1); }
      });
      hits.sort((a, b) => score.get(b) - score.get(a) || A.papersOf[b].length - A.papersOf[a].length);
      // ?fuzzy=1 and nothing found: names whose words are a typo or two away ("Gonzares" ~ "Gonzalez")
      if (!hits.length && u.searchParams.get("fuzzy") === "1") {
        const lev = (x, y) => { let p0 = Array.from({ length: y.length + 1 }, (_, j) => j);
          for (let i = 1; i <= x.length; i++) { const p1 = [i]; for (let j = 1; j <= y.length; j++) p1[j] = Math.min(p0[j] + 1, p1[j - 1] + 1, p0[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); p0 = p1; }
          return p0[y.length]; };
        const qw = ws.filter((w) => w.replace(/\./g, "").length > 2);
        A.key.forEach((k, a) => {
          const ts = k.split(/[\s.\-]+/).filter((t) => t.length > 2);
          let d = 0;
          for (const w of qw) { const best = Math.min(99, ...ts.map((t) => lev(w, t))); d += best; if (best > Math.max(1, Math.floor(w.length / 4))) { d = 99; break; } }
          if (qw.length && d < 99) { hits.push(a); score.set(a, -d); }
        });
        hits.sort((a, b) => score.get(b) - score.get(a) || A.papersOf[b].length - A.papersOf[a].length);
      }
      return json(hits.slice(0, 20).map((a) => {
        const ys = A.papersOf[a].map((i) => P.year[i]).filter((y) => y > 0);
        return { id: A.list[a].id, name: A.list[a].name, n: A.papersOf[a].length,
          y0: ys.length ? Math.min(...ys) : 0, y1: ys.length ? Math.max(...ys) : 0, orcid: A.list[a].orcid };
      }));
    }
    if (p.startsWith("author/")) {
      const A = await ensureAuthors(), a = A.byId.get(+p.slice(7));
      if (a === undefined) return json(null, 404);
      const idx = A.papersOf[a].filter((i) => P.year[i] > 0);
      return json({ id: A.list[a].id, name: A.list[a].name, idx, year: idx.map((i) => P.year[i]) });
    }
    if (p === "decode") return decode(body, init && init.signal);
    if (p === "chat") return chat(body, init && init.signal);
    return json({ detail: `${p}: not available in a package` }, 404);
  }

  // ---------------------------------------------------------------- choosing a package
  function picker(err) {
    return new Promise((resolve) => {
      const d = document.createElement("div");
      d.id = "pkg-pick";
      d.innerHTML = `<div class="pk-card">
        <div class="pk-title">Open an atlas</div>
        <p>An atlas is one file per field: the map, the papers and their codes. It is read in this
          browser; nothing is sent to a server.</p>
        <div id="pk-cat"></div>
        <label class="pk-row">From this computer <input type="file" id="pk-file" accept=".zip"></label>
        <form class="pk-row" id="pk-url-f"><input id="pk-url" placeholder="or the URL of a package (.zip)…"><button>Open</button></form>
        <div class="pk-err" id="pk-err"></div></div>`;
      document.body.appendChild(d);
      if (err) d.querySelector("#pk-err").textContent = err;
      const done = (src) => { d.remove(); resolve(src); };
      d.querySelector("#pk-file").onchange = (e) => e.target.files[0] && done(fileSource(e.target.files[0]));
      d.querySelector("#pk-url-f").onsubmit = (e) => {
        e.preventDefault();
        const v = d.querySelector("#pk-url").value.trim();
        if (v) done(v);
      };
      const conf = (window.ATLAS_CONFIG || {}).packages;
      (conf ? Promise.resolve(conf) : realFetch("catalog.json").then((r) => (r.ok ? r.json() : []))).then((cat) => {
        d.querySelector("#pk-cat").innerHTML = cat.map((c, k) => `<button type="button" class="pk-item" data-k="${k}">
          <b>${c.field}</b><span>${(c.papers || 0).toLocaleString()} papers · ${(c.bytes / 1e9).toFixed(1)} GB</span></button>`).join("");
        d.querySelectorAll(".pk-item").forEach((b) => (b.onclick = () => done(new URL(cat[+b.dataset.k].url, location.href).href)));
      }).catch(() => {});
    });
  }

  async function openPackage() {
    let choice = qs.get("pkg"), err = "";
    if (!choice) {   // a single atlas on offer (this one): open it straight away, no picker
      try {
        const conf = (window.ATLAS_CONFIG || {}).packages;
        const cat = conf || await realFetch("catalog.json").then((r) => (r.ok ? r.json() : []));
        if (cat.length === 1) choice = new URL(cat[0].url, location.href).href;
      } catch (e) { /* fall back to the picker */ }
    }
    for (;;) {
      if (!choice) choice = await picker(err);
      try {
        const known = ((window.ATLAS_CONFIG || {}).packages || []).find((c) => new URL(c.url, location.href).href === choice);
        const src = typeof choice === "string" ? await urlSource(choice, known ? known.bytes : 0) : choice;
        await load(src);
        if (typeof choice === "string" && qs.get("pkg") !== choice) {
          qs.set("pkg", choice); history.replaceState(null, "", `?${qs}${location.hash}`);
        }
        return;
      } catch (e) {
        err = `Could not open it: ${e.message}`; choice = null;
      }
    }
  }

  // ---------------------------------------------------------------- mode: server or package
  const ready = (async () => {
    if (!qs.has("pkg")) {
      try {
        const r = await realFetch("/api/meta");
        if (r.ok && (r.headers.get("Content-Type") || "").includes("json")) return false;   // the server answers
      } catch (e) { /* no server */ }
    }
    await openPackage();
    return true;
  })();

  window.fetch = async (url, init) => {
    const s = typeof url === "string" ? url : url.url;
    if (!/^\/api\//.test(s)) return realFetch(url, init);
    if (!(await ready)) return realFetch(url, init);
    try { return await api(s, init); } catch (e) { return json({ detail: e.message }, 500); }
  };
  P.rebuildGrid = () => buildGrid(true);   // after the map moved the points (helios-app.js, semantic axes)
  window.atlasPackage = P;
  window.atlasReady = ready;     // resolves true once a package is open (false: a server answers /api)
})();
