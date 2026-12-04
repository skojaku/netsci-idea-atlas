// Semantic axes (SemAxis, An, Kwak & Ahn 2018) over the atlas, all in the viewer's browser.
//
// An axis is two poles, each one or more short texts: a = mean(embedding of the positive texts)
// - mean(embedding of the negative texts). A paper's score is cos(e, a), e its embedding: > 0 leans to the
// positive pole, < 0 to the negative one. Two axes give each paper new (x, y) coordinates.
//
//   pole texts  embedded here: AtlasModel.embed (model.js: the decoder's hidden states + the hypernet's encoder)
//   papers      <package>.semaxis.bin (pipeline/semaxis_pack.py): a PCA of every paper's embedding,
//               e ~ mu + W z (K = 256, int8 z) and the exact |e|, so e.a ~ mu.a + z.(W^T a). On the network-
//               science atlas the scores correlate 0.98 with the exact ones; the QQQ atlas: 0.9999.
//
// API (window.SemAxis): load() -> header; embed(text) -> Float32Array(8192) pooled as the papers are;
//   axis({pos: [..], neg: [..]}) -> {a, ...}; scores(axis) -> Float32Array(N) (NaN: no embedding);
//   report({x, y, ids, k}) -> what an agent reads to judge the axes (see below)
"use strict";

window.SemAxis = (() => {
  const CACHE = "atlas-semaxis-v1";
  let file = null, embCache = new Map();

  function urlOf() {
    const conf = window.ATLAS_CONFIG || {}, pkg = new URLSearchParams(location.search).get("pkg") || "";
    const known = (conf.packages || []).find((c) => new URL(c.url, location.href).href === pkg) || (conf.packages || [])[0];
    if (known && known.semaxis) return new URL(known.semaxis, location.href).href;
    const p = pkg || (known && new URL(known.url, location.href).href) || "";
    if (!/\.zip(\?|$)/.test(p)) throw new Error("no semaxis file for this atlas (config: packages[].semaxis)");
    return p.replace(/\.zip(\?|$)/, ".semaxis.bin$1");
  }

  async function fetchBytes(url, job) {
    try { const c = await caches.open(CACHE); const r = await c.match(url); if (r) return new Uint8Array(await r.arrayBuffer()); }
    catch (e) { /* no Cache Storage */ }
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url.split("/").pop()}: HTTP ${r.status}`);
    const total = +r.headers.get("Content-Length") || 0, rd = r.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value); got += value.length;
      if (total) job.set(`${(got / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`, got / total);
    }
    const b = new Uint8Array(got);
    let o = 0; for (const p of parts) { b.set(p, o); o += p.length; }
    try { await (await caches.open(CACHE)).put(url, new Response(b)); } catch (e) { console.warn(`semaxis cache: ${e.message}`); }
    return b;
  }

  // "SAX1", u32 header length, JSON header, pad to 4; mean f32[D], W f16[D,K], norm f32[N], scale f32[N], codes i8[N,K]
  function load() {
    if (!file) file = (async () => {
      const job = Jobs.add("Loading the papers' embeddings for semantic axes (once)");
      try {
        const b = await fetchBytes(urlOf(), job), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        if (String.fromCharCode(...b.subarray(0, 4)) !== "SAX1") throw new Error("not a semaxis file");
        const H = dv.getUint32(4, true), head = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + H)));
        const N = head.n, K = head.k, D = head.dim;
        if (window.atlasPackage && window.atlasPackage.N !== N) throw new Error(`semaxis file has ${N} points, the atlas ${window.atlasPackage.N}`);
        let o = 8 + H + ((4 - ((8 + H) % 4)) % 4);
        const f32 = (n) => { const a = new Float32Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + 4 * n)); o += 4 * n; return a; };
        const mean = f32(D);
        const Wh = new Uint16Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + 2 * D * K)); o += 2 * D * K;
        const W = new Float32Array(D * K);
        for (let i = 0; i < W.length; i++) W[i] = h2f(Wh[i]);
        const norm = f32(N), scale = f32(N);
        const codes = new Int8Array(b.buffer, b.byteOffset + o, N * K);   // a view: no second copy of the largest part
        job.done(`${N.toLocaleString()} papers, ${K} dimensions`);
        return { head, N, K, D, mean, W, norm, scale, codes };
      } catch (e) { job.fail(e.message); file = null; throw e; }
    })();
    return file;
  }
  const h2f = (h) => {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
    return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  };

  // one text -> its embedding, pooled like the papers' ("active" or "all" slots per layer)
  async function embed(text) {
    const F = await load(), key = `${F.head.pool}\u0000${text}`;
    if (!embCache.has(key)) {
      const p = window.AtlasModel.embed(text).then((r) => ({ v: F.head.pool === "all" ? r.all : r.active, nTokens: r.nTokens, truncated: r.truncated }));
      embCache.set(key, p);
      p.catch(() => embCache.delete(key));
    }
    return embCache.get(key);
  }
  const list = (x) => (Array.isArray(x) ? x : String(x || "").split(/[;\n]/)).map((s) => String(s).trim()).filter(Boolean);
  const dot = (u, v) => { let s = 0; for (let i = 0; i < u.length; i++) s += u[i] * v[i]; return s; };

  // {pos, neg} -> the axis vector and its projection on the PCA basis
  async function axis(def) {
    const F = await load(), pos = list(def.pos), neg = list(def.neg);
    if (!pos.length || !neg.length) throw new Error("an axis needs at least one text at each pole (pos and neg)");
    const E = async (ts) => Promise.all(ts.map((t) => embed(t)));
    const [ep, en] = [await E(pos), await E(neg)];          // one after the other: one GPU
    const mp = new Float32Array(F.D), mn = new Float32Array(F.D);
    for (const e of ep) for (let d = 0; d < F.D; d++) mp[d] += e.v[d] / ep.length;
    for (const e of en) for (let d = 0; d < F.D; d++) mn[d] += e.v[d] / en.length;
    const a = mp.map((v, d) => v - mn[d]), an = Math.sqrt(dot(a, a));
    const ak = new Float32Array(F.K);
    for (let d = 0; d < F.D; d++) { const v = a[d]; if (v) for (let k = 0, r = d * F.K; k < F.K; k++) ak[k] += F.W[r + k] * v; }
    const cosv = (e) => dot(e, a) / Math.sqrt(dot(e, e)) / an;
    return {
      pos, neg, a, an, ak, base: dot(F.mean, a),
      // how far apart the poles are (cos of the two means: near 1 = the poles say almost the same thing)
      poleSimilarity: +(dot(mp, mn) / Math.sqrt(dot(mp, mp) * dot(mn, mn))).toFixed(4),
      // each pole text's own score: positive texts should score > 0, negative < 0
      poleScores: [...pos.map((t, k) => ({ pole: "pos", text: t, score: +cosv(ep[k].v).toFixed(4), tokens: ep[k].nTokens })),
                   ...neg.map((t, k) => ({ pole: "neg", text: t, score: +cosv(en[k].v).toFixed(4), tokens: en[k].nTokens }))],
      // the share of the axis the papers' basis can see (the rest does not move any paper)
      inBasis: +(Math.sqrt(dot(ak, ak)) / an).toFixed(3),
    };
  }

  // every paper's cos(e, a); NaN where a paper has no embedding. Yields to the page every 50k papers.
  async function scores(ax) {
    const F = await load(), out = new Float32Array(F.N), K = F.K, ak = ax.ak, c = F.codes;
    for (let s = 0; s < F.N; s += 50000) {
      const e = Math.min(F.N, s + 50000);
      for (let i = s; i < e; i++) {
        if (!F.norm[i]) { out[i] = NaN; continue; }
        let z = 0;
        for (let k = 0, r = i * K; k < K; k++) z += c[r + k] * ak[k];
        out[i] = (ax.base + F.scale[i] * z) / (F.norm[i] * ax.an);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  }

  function stats(v, ids) {
    const a = []; for (const i of ids) if (Number.isFinite(v[i])) a.push(v[i]);
    a.sort((x, y) => x - y);
    const n = a.length, m = a.reduce((x, y) => x + y, 0) / Math.max(n, 1);
    const q = (p) => (n ? a[Math.min(n - 1, Math.floor(p * n))] : NaN), r = (x) => +x.toFixed(4);
    return { n, mean: r(m), sd: r(Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(n, 1))),
      p01: r(q(0.01)), p25: r(q(0.25)), median: r(q(0.5)), p75: r(q(0.75)), p99: r(q(0.99)), min: r(a[0]), max: r(a[n - 1]) };
  }
  function ends(v, ids, k) {
    const ok = ids.filter((i) => Number.isFinite(v[i]));
    if (ok.length > 4 * k + 1000) {             // partial selection: two passes over a threshold instead of a full sort
      const st = ok.map((i) => v[i]).sort((x, y) => x - y), lo = st[2 * k], hi = st[st.length - 1 - 2 * k];
      return { top: ok.filter((i) => v[i] >= hi).sort((x, y) => v[y] - v[x]).slice(0, k),
        bottom: ok.filter((i) => v[i] <= lo).sort((x, y) => v[x] - v[y]).slice(0, k) };
    }
    const s = ok.slice().sort((x, y) => v[y] - v[x]);
    return { top: s.slice(0, k), bottom: s.slice(-k).reverse() };
  }
  function corr(x, y, ids) {
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (const i of ids) { const a = x[i], b = y[i]; if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      n++; sx += a; sy += b; sxx += a * a; syy += b * b; sxy += a * b; }
    return +((n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy))).toFixed(4);
  }

  // the papers' briefs for the ends (title, year) via the package API
  async function briefs(ids, v) {
    return Promise.all(ids.map(async (i) => {
      let p = {};
      try { p = await (await fetch(`/api/paper/${i}`)).json(); } catch (e) { /* no text */ }
      return { idx: i, score: +v[i].toFixed(4), title: p.title || "", year: p.year || null, venue: p.journal || p.venue || "" };
    }));
  }

  // what an agent reads to judge candidate axes. x, y: {pos, neg} (y optional); ids: the papers to report on
  // (default: all); k: papers listed at each end. Returns {axes: [...], corr_xy, scores: {x, y}} (scores are not
  // serialised by the pairing relay: callers drop them).
  async function report({ x, y = null, ids = null, k = 8 }) {
    const F = await load();
    const sel = ids && ids.length ? ids : Array.from({ length: F.N }, (_, i) => i);
    const out = { n: sel.length, pool: F.head.pool, approx: F.head.check, axes: [], scores: {} };
    for (const [name, def] of [["x", x], ["y", y]]) {
      if (!def) continue;
      const ax = await axis(def), v = await scores(ax), e = ends(v, sel, k);
      out.scores[name] = v;
      out.axes.push({ axis: name, pos: ax.pos, neg: ax.neg, poleSimilarity: ax.poleSimilarity, poleScores: ax.poleScores,
        inBasis: ax.inBasis, stats: stats(v, sel), top: await briefs(e.top, v), bottom: await briefs(e.bottom, v) });
    }
    if (out.scores.x && out.scores.y) out.corr_xy = corr(out.scores.x, out.scores.y, sel);
    return out;
  }

  return { load, embed, axis, scores, report, stats, get loaded() { return !!file; } };
})();
