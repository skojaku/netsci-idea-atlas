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
//   axis({pos, neg} | {component: j}) -> {a, ...}; scores(axis, {centre}) -> Float32Array(N) (NaN: no embedding);
//   report({x, y, ids, k, labels}) -> what an agent reads to judge the axes (see below);
//   components({m, k}) -> the data's own principal axes, with the papers at their ends
//
// A pole is texts, or papers ({ids, label}: the mean of their embeddings). Scores are taken with the corpus'
// mean embedding subtracted (cos(e - mu, a)): every embedding shares a large common direction, which made poles
// look alike (raw cosine 0.8-0.9) and pulled scores toward 0.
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
  const dot = (u, v) => { let s = 0; for (let i = 0; i < u.length; i++) s += u[i] * v[i]; return s; };
  const r4 = (x) => +(+x).toFixed(4);
  // a pole: texts ("a; b" or a list), or papers ({ids, label}: the mean of their embeddings, from the file)
  const list = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? [x] : String(x || "").split(/[;\n]/))
    .map((s) => (s && typeof s === "object" ? s : String(s).trim())).filter((s) => s && (typeof s !== "object" || (s.ids && s.ids.length)));
  const nameOf = (e) => (typeof e === "string" ? e : e.label || `${e.ids.length} papers`);

  // |z| of every paper (its centred embedding's length in the basis), once
  let znorm = null;
  async function zNorms() {
    const F = await load();
    if (!znorm) {
      znorm = new Float32Array(F.N);
      for (let i = 0; i < F.N; i++) { let s = 0; for (let k = 0, r = i * F.K; k < F.K; k++) s += F.codes[r + k] * F.codes[r + k]; znorm[i] = F.scale[i] * Math.sqrt(s); }
    }
    return znorm;
  }
  // papers -> the mean of their embeddings (mu + W mean(z))
  async function meanOfPapers(ids) {
    const F = await load(), zb = new Float64Array(F.K);
    let n = 0;
    for (const i of ids) { if (!F.norm[i]) continue; n++; for (let k = 0, r = i * F.K; k < F.K; k++) zb[k] += F.codes[r + k] * F.scale[i]; }
    if (!n) throw new Error("none of these papers has an embedding");
    const v = Float32Array.from(F.mean);
    for (let d = 0; d < F.D; d++) { let s = 0; for (let k = 0, r = d * F.K; k < F.K; k++) s += F.W[r + k] * zb[k]; v[d] += s / n; }
    return { v, n };
  }
  const project = (F, a) => { const ak = new Float32Array(F.K); for (let d = 0; d < F.D; d++) { const v = a[d]; if (v) for (let k = 0, r = d * F.K; k < F.K; k++) ak[k] += F.W[r + k] * v; } return ak; };

  // {pos, neg} (texts or papers), or {component: j} (the data's own j-th principal direction) -> the axis
  async function axis(def) {
    const F = await load();
    if (def && def.factor != null) {
      const m = +def.m || 8, j = +def.factor, R = (await rotation(m)).R;
      if (!(j >= 1 && j <= m)) throw new Error(`factor: 1 to ${m}`);
      const ak = new Float32Array(F.K); for (let c = 0; c < m; c++) ak[c] = R[c * m + (j - 1)];
      return { factor: j, pos: [`factor ${j} +`], neg: [`factor ${j} -`], ak, an: 1, base: 0, poleScores: [], inBasis: 1 };
    }
    if (def && def.component != null) {
      const j = +def.component;
      if (!(j >= 1 && j <= F.K)) throw new Error(`component: 1 to ${F.K}`);
      const ak = new Float32Array(F.K); ak[j - 1] = 1;
      return { component: j, pos: [`component ${j} +`], neg: [`component ${j} -`], ak, an: 1, base: 0, aCentered: ak, poleScores: [], inBasis: 1 };
    }
    const pos = list(def.pos), neg = list(def.neg);
    if (!pos.length || !neg.length) throw new Error("an axis needs at least one text (or papers) at each pole (pos and neg)");
    const E = async (ts) => { const out = []; for (const t of ts) out.push(typeof t === "string" ? await embed(t) : { ...(await meanOfPapers(t.ids)), papers: true }); return out; };
    const [ep, en] = [await E(pos), await E(neg)];          // one after the other: one GPU
    const mp = new Float32Array(F.D), mn = new Float32Array(F.D);
    for (const e of ep) for (let d = 0; d < F.D; d++) mp[d] += e.v[d] / ep.length;
    for (const e of en) for (let d = 0; d < F.D; d++) mn[d] += e.v[d] / en.length;
    const a = mp.map((v, d) => v - mn[d]), an = Math.sqrt(dot(a, a));
    const ak = project(F, a);
    const cp = mp.map((v, d) => v - F.mean[d]), cn = mn.map((v, d) => v - F.mean[d]);
    const cos = (u, v) => dot(u, v) / Math.sqrt(dot(u, u) * dot(v, v));
    const cosv = (e) => cos(e.map((x, d) => x - F.mean[d]), a);      // a pole's own (centred) score
    return {
      pos: pos.map(nameOf), neg: neg.map(nameOf), entries: { pos, neg, ep, en }, a, an, ak, base: dot(F.mean, a),
      // how far apart the poles are: cos of the two means (raw; near 1 = the same thing) and once the corpus mean is
      // taken off (centred: what the scores see; below ~0.5 the poles point different ways)
      poleSimilarity: r4(cos(mp, mn)), poleSimilarityCentred: r4(cos(cp, cn)),
      apk: project(F, cp), ank: project(F, cn), apn: Math.sqrt(dot(cp, cp)), ann: Math.sqrt(dot(cn, cn)),
      // each pole entry's own score: positive ones should score > 0, negative < 0
      poleScores: [...pos.map((t, k) => ({ pole: "pos", text: nameOf(t), score: r4(cosv(ep[k].v)), ...(ep[k].nTokens ? { tokens: ep[k].nTokens } : { papers: ep[k].n }) })),
                   ...neg.map((t, k) => ({ pole: "neg", text: nameOf(t), score: r4(cosv(en[k].v)), ...(en[k].nTokens ? { tokens: en[k].nTokens } : { papers: en[k].n }) }))],
      // the share of the axis the papers' basis can see (the rest does not move any paper)
      inBasis: r4(Math.sqrt(dot(ak, ak)) / an),
    };
  }

  // every paper's score; NaN where a paper has no embedding. centre (default): cos(e - mu, a), the corpus' shared
  // direction taken off; else cos(e, a). ids: score only these (others NaN). Yields to the page every 50k papers.
  async function scores(ax, { centre = true, ids = null } = {}) {
    const F = await load(), zn = centre ? await zNorms() : null, out = new Float32Array(F.N).fill(NaN), K = F.K, ak = ax.ak, c = F.codes;
    const one = (i) => {
      if (!F.norm[i]) return NaN;
      let z = 0;
      for (let k = 0, r = i * K; k < K; k++) z += c[r + k] * ak[k];
      return centre ? (zn[i] ? (F.scale[i] * z) / (zn[i] * ax.an) : NaN) : (ax.base + F.scale[i] * z) / (F.norm[i] * ax.an);
    };
    if (ids) { for (const i of ids) out[i] = one(i); return out; }
    for (let s = 0; s < F.N; s += 50000) {
      const e = Math.min(F.N, s + 50000);
      for (let i = s; i < e; i++) out[i] = one(i);
      await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  }

  function stats(v, ids) {
    const a = []; for (const i of ids) if (Number.isFinite(v[i])) a.push(v[i]);
    a.sort((x, y) => x - y);
    const n = a.length, m = a.reduce((x, y) => x + y, 0) / Math.max(n, 1);
    const q = (p) => (n ? a[Math.min(n - 1, Math.floor(p * n))] : NaN);
    return { n, mean: r4(m), sd: r4(Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(n, 1))),
      p01: r4(q(0.01)), p25: r4(q(0.25)), median: r4(q(0.5)), p75: r4(q(0.75)), p99: r4(q(0.99)), min: r4(a[0]), max: r4(a[n - 1]) };
  }
  function corr(x, y, ids) {
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (const i of ids) { const a = x[i], b = y[i]; if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      n++; sx += a; sy += b; sxx += a * a; syy += b * b; sxy += a * b; }
    return r4((n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy)));
  }
  const sample = (ids, n, seed = 1) => {                // a fixed pseudo-random sample (the same each call)
    if (ids.length <= n) return ids;
    const out = [], step = ids.length / n;
    let h = seed;
    for (let k = 0; k < n; k++) { h = (h * 1103515245 + 12345) & 0x7fffffff; out.push(ids[Math.min(ids.length - 1, Math.floor(k * step + (h % Math.max(1, Math.floor(step)))))]); }
    return out;
  };

  // the papers' briefs (title, year), and the k at each end with the same title kept once (duplicate records)
  async function brief(i) {
    try { const p = await (await fetch(`/api/paper/${i}`)).json(); return { idx: i, title: p.title || "", year: p.year || null, venue: p.journal || p.venue || "", subfield: p.subfield || "" }; }
    catch (e) { return { idx: i, title: "", year: null }; }
  }
  const normTitle = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  async function uniqueBriefs(order, v, k, extra) {
    const out = [], seen = new Set();
    for (const i of order) {
      if (out.length >= k) break;
      const b = await brief(i), key = normTitle(b.title);
      if (key && seen.has(key)) continue;
      seen.add(key); out.push({ ...b, score: r4(v[i]), ...(extra ? extra(i) : {}) });
    }
    return out;
  }
  function ends(v, ids, m) {                             // the m highest and lowest, without a full sort
    const ok = ids.filter((i) => Number.isFinite(v[i]));
    if (ok.length > 4 * m + 1000) {
      const st = sample(ok, 20000).map((i) => v[i]).sort((x, y) => x - y), q = Math.min(0.49, (3 * m) / ok.length);
      let lo = st[Math.floor(q * st.length)], hi = st[Math.ceil((1 - q) * st.length) - 1];
      let top = ok.filter((i) => v[i] >= hi), bottom = ok.filter((i) => v[i] <= lo);
      if (top.length < m || bottom.length < m) { const s = ok.slice().sort((x, y) => v[y] - v[x]); top = s.slice(0, m); bottom = s.slice(-m); }
      return { top: top.sort((x, y) => v[y] - v[x]).slice(0, m), bottom: bottom.sort((x, y) => v[x] - v[y]).slice(0, m) };
    }
    const s = ok.slice().sort((x, y) => v[y] - v[x]);
    return { top: s.slice(0, m), bottom: s.slice(-m).reverse() };
  }
  // papers spread along the axis (not only its extremes): one near each of these quantiles
  async function along(v, ids, qs = [0.05, 0.25, 0.5, 0.75, 0.95]) {
    const ok = sample(ids.filter((i) => Number.isFinite(v[i])), 50000).sort((x, y) => v[x] - v[y]);
    const out = [];
    for (const q of qs) { const i = ok[Math.min(ok.length - 1, Math.floor(q * ok.length))]; if (i != null) out.push({ quantile: q, ...(await brief(i)), score: r4(v[i]) }); }
    return out;
  }
  // the mean score of each field (labels: {names, of: i -> label index}); eta2: the share of the scores' variance
  // the fields explain (0: the axis cuts across the fields; near 1: it is a field axis)
  function byField(v, ids, labels) {
    if (!labels) return null;
    const n = new Float64Array(labels.names.length), s = new Float64Array(n.length), ss = new Float64Array(n.length);
    let N = 0, S = 0, SS = 0;
    for (const i of sample(ids, 100000)) { const x = v[i]; if (!Number.isFinite(x)) continue; const g = labels.of(i); n[g]++; s[g] += x; ss[g] += x * x; N++; S += x; SS += x * x; }
    const mean = S / N, tot = SS - N * mean * mean;
    let between = 0;
    const rows = [];
    for (let g = 0; g < n.length; g++) if (n[g]) { const m = s[g] / n[g]; between += n[g] * (m - mean) ** 2; if (n[g] >= 100) rows.push({ field: labels.names[g], n: n[g], mean: r4(m) }); }
    rows.sort((a, b) => b.mean - a.mean);
    return { eta2: r4(between / (tot || 1)), towardPos: rows.slice(0, 3), towardNeg: rows.slice(-3).reverse() };
  }
  // the share of the papers' variance (centred, in the basis) along the axis' direction
  function explained(F, ak, ids) {
    const u = ak, un = Math.sqrt(dot(u, u)) || 1;
    let s = 0, s2 = 0, tot = 0, n = 0;
    for (const i of ids) {
      if (!F.norm[i]) continue;
      let p = 0, t = 0;
      for (let k = 0, r = i * F.K; k < F.K; k++) { const z = F.codes[r + k]; p += z * u[k]; t += z * z; }
      p *= F.scale[i] / un; t *= F.scale[i] * F.scale[i];
      s += p; s2 += p * p; tot += t; n++;
    }
    return n ? (s2 / n - (s / n) ** 2) / (tot / n) : NaN;
  }
  // random poles: pairs of random paper titles as pole texts, embedded like any pole. Done once (cached): an axis is
  // only interesting if it beats these
  let randomAxes = null;
  async function baseline(n = 10) {
    if (!randomAxes) randomAxes = (async () => {
      const F = await load(), out = [];
      let h = 7;
      const pick = async () => { for (;;) { h = (h * 1103515245 + 12345) & 0x7fffffff; const i = h % F.N; if (!F.norm[i]) continue; const b = await brief(i); if (b.title && b.title.length > 20) return b.title; } };
      for (let r = 0; r < n; r++) { const def = { pos: [await pick()], neg: [await pick()] }; out.push({ def, ax: await axis(def) }); }
      return out;
    })();
    randomAxes.catch(() => { randomAxes = null; });
    return randomAxes;
  }
  // how much the papers' order changes with the wording: one axis per (pos entry, neg entry) pair against the full one
  async function stability(ax, v, ids) {
    if (!ax.entries) return null;
    const { ep, en } = ax.entries;
    if (ep.length < 2 && en.length < 2) return null;
    const F = await load(), smp = sample(ids, 20000), rs = [];
    for (let p = 0; p < ep.length && rs.length < 6; p++) for (let q = 0; q < en.length && rs.length < 6; q++) {
      const a = ep[p].v.map((x, d) => x - en[q].v[d]), one = { ak: project(F, a), an: Math.sqrt(dot(a, a)), base: dot(F.mean, a) };
      rs.push(corr(await scores(one, { ids: smp }), v, smp));
    }
    return { pairs: rs.length, min: r4(Math.min(...rs)), mean: r4(rs.reduce((a, b) => a + b, 0) / rs.length) };
  }

  // what an agent reads to judge candidate axes. x, y: {pos, neg} (texts or {ids, label} papers) or {component: j};
  // ids: the papers to report on (default: all); k: papers listed at each end; labels: {names, of} for byField;
  // centre (default true); diagnose (default true): random-pole baseline and wording stability.
  // Returns {axes: [...], corr_xy, scores: {x, y}} (callers drop scores before serialising).
  async function report({ x, y = null, ids = null, k = 8, labels = null, centre = true, diagnose = true }) {
    const F = await load();
    const sel = ids && ids.length ? ids : Array.from({ length: F.N }, (_, i) => i);
    const smp = sample(sel, 30000);
    const out = { n: sel.length, pool: F.head.pool, centred: centre, approx: F.head.check, axes: [], scores: {} };
    // random poles for reference: on this atlas they give the same spread and field structure as axes that read well
    // (10 title pairs: sd 0.059-0.071, eta2 0.04-0.12), so those numbers cannot tell a good axis from a bad one
    let rndRef = null;
    if (diagnose) {
      const rnd = await baseline(), sds = [], etas = [];
      for (const r of rnd) { const v = await scores(r.ax, { centre, ids: smp }); sds.push(stats(v, smp).sd); const f = byField(v, smp, labels); if (f) etas.push(f.eta2); }
      const range = (a) => (a.length ? [r4(Math.min(...a)), r4(Math.max(...a))] : null);
      rndRef = { poles: rnd.length, sd: range(sds), eta2: range(etas) };
      out.randomPoles = rndRef;
    }
    for (const [name, def] of [["x", x], ["y", y]]) {
      if (!def) continue;
      const ax = await axis(def), v = await scores(ax, { centre }), e = ends(v, sel, 4 * k);
      out.scores[name] = v;
      // every paper's similarity to each pole (centred), for the relevance layout: x = simPos - simNeg, y = simPos + simNeg
      if (ax.apk) {
        out.sides = out.sides || {};
        out.sides[name] = { pos: await scores({ ak: ax.apk, an: ax.apn, base: 0 }, { centre: true }), neg: await scores({ ak: ax.ank, an: ax.ann, base: 0 }, { centre: true }) };
      }
      // each listed paper's (centred) similarity to each pole: a score near 0 can be "between the poles" or "unrelated to
      // both"; the two similarities tell which
      const zn = await zNorms();
      const side = ax.apk ? (i) => {
        let a = 0, b = 0; for (let kk = 0, r = i * F.K; kk < F.K; kk++) { a += F.codes[r + kk] * ax.apk[kk]; b += F.codes[r + kk] * ax.ank[kk]; }
        return { simPos: r4((F.scale[i] * a) / (zn[i] * ax.apn)), simNeg: r4((F.scale[i] * b) / (zn[i] * ax.ann)) };
      } : null;
      const ev = explained(F, ax.ak, smp);
      const row = { axis: name, pos: ax.pos, neg: ax.neg, ...(ax.component ? { component: ax.component } : {}),
        poleSimilarity: ax.poleSimilarity, poleSimilarityCentred: ax.poleSimilarityCentred, poleScores: ax.poleScores, inBasis: ax.inBasis,
        stats: stats(v, sel), explained: r4(ev),
        top: await uniqueBriefs(e.top, v, k, side), bottom: await uniqueBriefs(e.bottom, v, k, side), along: await along(v, sel),
        fields: byField(v, sel, labels) };
      if (diagnose) row.wording = await stability(ax, v, sel);
      out.axes.push(row);
    }
    if (out.scores.x && out.scores.y) out.corr_xy = corr(out.scores.x, out.scores.y, sel);
    return out;
  }

  // factors: the first m principal directions rotated by varimax (Kaiser 1958) so that each rotated direction loads
  // on few of the 8192 embedding dimensions: the same m-dimensional space as the components, cut into directions
  // that are often easier to name. Loadings L = W_m sqrt(lambda) (8192 x m), lambda: the papers' variance along each
  // component (a sample); R (m x m) orthogonal, cached per m.
  const rotations = new Map();
  async function rotation(m) {
    if (!rotations.has(m)) rotations.set(m, (async () => {
      const F = await load();
      if (!(m >= 2 && m <= Math.min(30, F.K))) throw new Error(`m: 2 to ${Math.min(30, F.K)}`);
      const smp = sample(Array.from({ length: F.N }, (_, i) => i).filter((i) => F.norm[i]), 30000);
      const lam = new Float64Array(m), mu = new Float64Array(m);
      for (const i of smp) for (let c = 0; c < m; c++) { const z = F.codes[i * F.K + c] * F.scale[i]; mu[c] += z; lam[c] += z * z; }
      for (let c = 0; c < m; c++) { mu[c] /= smp.length; lam[c] = lam[c] / smp.length - mu[c] ** 2; }
      const D = F.D, L = new Float64Array(D * m);
      for (let d = 0; d < D; d++) for (let c = 0; c < m; c++) L[d * m + c] = F.W[d * F.K + c] * Math.sqrt(lam[c]);
      // varimax: R <- U V^T of the SVD of L^T (LR^3 - LR diag(sum LR^2)/D); the SVD of the small m x m matrix by Jacobi
      let R = new Float64Array(m * m); for (let c = 0; c < m; c++) R[c * m + c] = 1;
      let prev = 0;
      for (let it = 0; it < 200; it++) {
        const LR = new Float64Array(D * m);
        for (let d = 0; d < D; d++) for (let a = 0; a < m; a++) { let t = 0; for (let c = 0; c < m; c++) t += L[d * m + c] * R[c * m + a]; LR[d * m + a] = t; }
        const col = new Float64Array(m); for (let d = 0; d < D; d++) for (let a = 0; a < m; a++) col[a] += LR[d * m + a] ** 2;
        const B = new Float64Array(m * m);
        for (let d = 0; d < D; d++) for (let a = 0; a < m; a++) { const x = LR[d * m + a], g = x * x * x - (x * col[a]) / D; for (let c = 0; c < m; c++) B[c * m + a] += L[d * m + c] * g; }
        const { U, V, S } = svdSmall(B, m);
        R = new Float64Array(m * m); for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) { let t = 0; for (let k = 0; k < m; k++) t += U[i * m + k] * V[j * m + k]; R[i * m + j] = t; }
        const obj = S.reduce((x, y) => x + y, 0);
        if (Math.abs(obj - prev) < 1e-7 * Math.abs(obj)) break;
        prev = obj;
      }
      return { R, lam };
    })());
    const p = rotations.get(m); p.catch(() => rotations.delete(m));
    return p;
  }
  // SVD of a small square matrix (one-sided Jacobi): A = U diag(S) V^T
  function svdSmall(A, m) {
    const U = Float64Array.from(A), V = new Float64Array(m * m); for (let i = 0; i < m; i++) V[i * m + i] = 1;
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let p = 0; p < m - 1; p++) for (let q = p + 1; q < m; q++) {
        let a = 0, b = 0, c = 0;
        for (let i = 0; i < m; i++) { const x = U[i * m + p], y = U[i * m + q]; a += x * x; b += y * y; c += x * y; }
        if (Math.abs(c) < 1e-15 * Math.sqrt(a * b)) continue;
        off = Math.max(off, Math.abs(c) / Math.sqrt(a * b));
        const z = (b - a) / (2 * c), t = Math.sign(z || 1) / (Math.abs(z) + Math.sqrt(1 + z * z)), cs = 1 / Math.sqrt(1 + t * t), sn = cs * t;
        for (let i = 0; i < m; i++) {
          const x = U[i * m + p], y = U[i * m + q]; U[i * m + p] = cs * x - sn * y; U[i * m + q] = sn * x + cs * y;
          const v = V[i * m + p], w = V[i * m + q]; V[i * m + p] = cs * v - sn * w; V[i * m + q] = sn * v + cs * w;
        }
      }
      if (off < 1e-12) break;
    }
    const S = new Float64Array(m);
    for (let j = 0; j < m; j++) { let t = 0; for (let i = 0; i < m; i++) t += U[i * m + j] ** 2; S[j] = Math.sqrt(t); for (let i = 0; i < m; i++) U[i * m + j] /= S[j] || 1; }
    return { U, V, S };
  }
  async function factors({ m = 8, k = 5, ids = null, labels = null } = {}) {
    const F = await load();
    const sel = ids && ids.length ? ids : Array.from({ length: F.N }, (_, i) => i), smp = sample(sel, 30000), out = [];
    await rotation(m);
    for (let j = 1; j <= m; j++) {
      const ax = await axis({ factor: j, m }), v = await scores(ax), e = ends(v, sel, 4 * k);
      out.push({ factor: j, explained: r4(explained(F, ax.ak, smp)), top: await uniqueBriefs(e.top, v, k), bottom: await uniqueBriefs(e.bottom, v, k), fields: byField(v, sel, labels) });
    }
    out.sort((a, b) => b.explained - a.explained);
    return out;
  }

  // the data's own axes: the first m principal directions of the papers' embeddings, each with the papers and fields
  // at both ends (to name it) and its share of the variance
  async function components({ m = 5, k = 5, ids = null, labels = null } = {}) {
    const F = await load();
    const sel = ids && ids.length ? ids : Array.from({ length: F.N }, (_, i) => i), smp = sample(sel, 30000), out = [];
    for (let j = 1; j <= Math.min(m, F.K); j++) {
      const ax = await axis({ component: j }), v = await scores(ax), e = ends(v, sel, 4 * k);
      out.push({ component: j, explained: r4(explained(F, ax.ak, smp)), top: await uniqueBriefs(e.top, v, k), bottom: await uniqueBriefs(e.bottom, v, k), fields: byField(v, sel, labels) });
    }
    return out;
  }

  return { load, embed, axis, scores, report, components, factors, baseline, stats, get loaded() { return !!file; } };
})();
