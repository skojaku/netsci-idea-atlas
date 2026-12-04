// The language model on the viewer's GPU (WebGPU), for the browser version of the atlas.
//
//   decoder  LiquidAI's official LFM3-1.7B ONNX (q8f16: int8 weights, fp16 activations) with Doc2LoRA
//            inputs added (exps/2026-11-25-browser-onnx/add_lora.py). Only the small graph is ours;
//            the weights (2.0 GB) come from LiquidAI's Hugging Face repository at a pinned commit.
//   head     the hypernetwork head (export_head.py): package codes -> the decoder's LoRA inputs
//   tokenizer  transformers.js, from the same repository
//
// Everything is downloaded once and kept in the browser's Cache Storage.
// API: AtlasModel.start() (begins loading; resolves when ready), AtlasModel.state, AtlasModel.on(fn),
//      AtlasModel.setBasis(mean, basis), AtlasModel.generate({mix, turns, maxTokens, signal, onToken}),
//      AtlasModel.embed(text) (a text's Doc2LoRA latent and embeddings, for semaxis.js)
//
//   encoder  the hypernetwork's context encoder (QQQ repo lfm3/atlas/decode/export_encoder.py): the
//            decoder's hidden.8..23 -> latent [16 layers, 16 slots, 512]. Loaded on first use (258 MB).
//            The hidden states come from the decoder already loaded. With q8f16 (fp16 activations) some GPUs
//            have given non-finite hidden states (a Mac: 421 of 743k values), so the first use checks: a fixed
//            text is embedded and compared with its reference embedding (q8, fp32); if they agree (cos >= 0.999,
//            non-finite values set to 0), q8f16 is used, else the q8 graph is downloaded for encoding (2.27 GB).
//            The outcome is kept in localStorage (AtlasModel.encoderInfo; ?encoder=q8 forces the q8 graph).
"use strict";

window.AtlasModel = (() => {
  const REV = "57c125dfa29f2d39157e280b1d1f7480b8736d8d";
  const HF_REPO = "LiquidAI/LFM3-1.7B-ONNX";
  const CFG = {
    ort: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/",
    transformers: "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6",
    hf: `https://huggingface.co/${HF_REPO}/resolve/${REV}/onnx/`,
    // q8f16 where WebGPU has fp16 (shader-f16), else q8 (fp32 activations: larger, slower to read a prompt)
    variants: {
      q8f16: { decoder: "decoder_q8f16.onnx", head: "head.onnx", weights: [["model_q8f16.onnx_data", 2025440256]], f16: true },
      q8: { decoder: "decoder_q8.onnx", head: "head_f32.onnx",
            weights: [["model_q8.onnx_data", 1965349888], ["model_q8.onnx_data_1", 303104000]], f16: false },
    },
    headData: ["head.onnx.data", 169347072],
    encoder: "encoder.onnx", encoderData: ["encoder.onnx.data", 258118656],
    // the planner's own adapter (exps/2026-11-27-tool-lora): used by choose/extract while the rails plan
    tool: "tool_lora.bin?v=2",   // bump v with every new adapter (Cache Storage keys on the URL)
    eos: [124900],
    repPenalty: 1.05,
  };
  const CACHE = "atlas-model-v2";
  const BASE = new URL((window.ATLAS_CONFIG || {}).modelBase || "model/", location.href).href;   // see config.js
  const LAYERS = [...Array(16).keys()].map((k) => k + 8);

  const st = { phase: "idle", got: 0, total: 0, error: null, variant: null };
  const listeners = new Set();
  const emit = () => listeners.forEach((f) => { try { f(st); } catch (e) { /* listener */ } });
  let ready = null, ort, tok, dec, head, zeroLora, toolLora = null, basisT = null, lock = Promise.resolve(), V, DT;
  const zeros = (n) => (V.f16 ? new Uint16Array(n) : new Float32Array(n));

  // ------------------------------------------------------------ downloads (ranged, parallel, cached)
  async function cached(url) {
    try { const c = await caches.open(CACHE); const r = await c.match(url); return r ? new Uint8Array(await r.arrayBuffer()) : null; }
    catch (e) { return null; }
  }
  async function keep(url, bytes) {
    try { await (await caches.open(CACHE)).put(url, new Response(bytes, { headers: { "content-length": String(bytes.length) } })); }
    catch (e) { console.warn(`cache: ${url}: ${e.message}`); }
  }
  const toKeep = [];
  // each 64 MB piece goes into the cache as soon as it arrives: a reload resumes instead of restarting
  async function download(url, size, piece = 64 << 20, conc = 4) {
    let cache = null;
    try { cache = await caches.open(CACHE); } catch (e) { /* no Cache Storage */ }
    const buf = new Uint8Array(size), n = Math.ceil(size / piece);
    let next = 0;
    async function worker() {
      while (next < n) {
        const k = next++, a = k * piece, b = Math.min(size, a + piece) - 1, key = `${url}${url.includes("?") ? "&" : "?"}piece=${a}-${b}`;   // (Cache Storage ignores #fragments)
        const hit = cache && (await cache.match(key));
        if (hit) { const c = new Uint8Array(await hit.arrayBuffer()); buf.set(c, a); st.got += c.length; emit(); continue; }
        for (let attempt = 0; ; attempt++) {
          try {
            const r = await fetch(url, { headers: { Range: `bytes=${a}-${b}` } });
            if (r.status !== 206 && !(r.status === 200 && a === 0 && b === size - 1)) throw new Error(`HTTP ${r.status}`);
            const chunk = new Uint8Array(await r.arrayBuffer());
            if (chunk.length !== b + 1 - a) throw new Error(`short read ${chunk.length}`);
            buf.set(chunk, a); st.got += chunk.length; emit();
            if (cache) await cache.put(key, new Response(chunk)).catch(() => {});
            break;
          } catch (e) { if (attempt >= 3) throw new Error(`${url.split("/").pop()}: ${e.message}`); }
        }
      }
    }
    await Promise.all([...Array(Math.min(conc, n))].map(worker));
    return buf;
  }
  async function small(url) {
    const hit = await cached(url);
    if (hit) return hit;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const b = new Uint8Array(await r.arrayBuffer());
    toKeep.push([url, b]);
    return b;
  }

  // ------------------------------------------------------------ loading
  async function load() {
    if (!navigator.gpu) throw new Error("this browser has no WebGPU (try a recent Chrome or Edge)");
    const ad = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!ad) throw new Error("no WebGPU adapter");
    st.variant = new URLSearchParams(location.search).get("model") || (ad.features.has("shader-f16") ? "q8f16" : "q8");
    V = CFG.variants[st.variant]; DT = V.f16 ? "float16" : "float32";
    st.phase = "download"; st.total = V.weights.reduce((a, [, n]) => a + n, 0) + CFG.headData[1]; emit();
    // job 1: the files (once; later visits read them from the browser's cache)
    const job = Jobs.add(`Downloading the model (LFM3-1.7B ${st.variant}; only the first time)`);
    const onDl = () => job.set(`${(st.got / 1e9).toFixed(2)} / ${(st.total / 1e9).toFixed(2)} GB`, st.got / st.total);
    listeners.add(onDl); onDl(); st.jobShown = true;
    let decGraph, headGraph, headData, ext, tokP;
    try {
      ort = await import(CFG.ort + "ort.webgpu.min.mjs");
      ort.env.wasm.wasmPaths = CFG.ort;
      ort.env.logLevel = "error";
      const tf = await import(CFG.transformers);
      tf.env.allowLocalModels = false;
      tokP = tf.AutoTokenizer.from_pretrained(HF_REPO, { revision: REV });
      decGraph = await small(new URL(V.decoder, BASE).href);
      headGraph = await small(new URL(V.head, BASE).href);
      headData = await download(new URL(CFG.headData[0], BASE).href, CFG.headData[1]);
      ext = [];
      for (const [f, n] of V.weights) ext.push({ path: f, data: await download(CFG.hf + f, n) });
      tok = await tokP;
    } catch (e) { job.fail(e.message); throw e; } finally { listeners.delete(onDl); }
    job.done(`${(st.total / 1e9).toFixed(2)} GB`);
    // job 2: the model onto the GPU
    st.phase = "init"; emit();
    const job2 = Jobs.add("Starting the model on your GPU");
    try {
      const opts = { executionProviders: ["webgpu"], graphOptimizationLevel: "all", preferredOutputLocation: "gpu-buffer" };
      dec = await ort.InferenceSession.create(decGraph, { ...opts, externalData: ext });
      head = await ort.InferenceSession.create(headGraph, { ...opts, externalData: [{ path: CFG.headData[0], data: headData }] });
    } catch (e) { job2.fail(e.message); throw e; }
    zeroLora = {};
    for (const L of LAYERS) {
      zeroLora[`lora_At.${L}`] = new ort.Tensor(DT, zeros(7680), [7680, 1]);
      zeroLora[`lora_B.${L}`] = new ort.Tensor(DT, zeros(2048), [1, 2048]);
    }
    job2.done();
    await loadTool();
    Jobs.note("model", `model ready on your GPU (${st.variant})`);
    st.phase = "ready"; emit();
    (async () => { for (const [u, b] of toKeep.splice(0)) await keep(u, b); })();   // for the next visit
  }
  // tool_lora.bin: "TLRA", u32 version 1, u32 rank r, u32 layers n, u32 layer ids [n], then per layer
  // At [7680, r] and B [r, 2048] as fp16 (scaling folded in: the graph adds 128 (x At) B). If it cannot be
  // read the rails run on the plain model (?tool=0 turns it off on purpose).
  async function loadTool() {
    if (new URLSearchParams(location.search).get("tool") === "0") return;
    try {
      const tp = new URLSearchParams(location.search).get("tool");   // pilot: ?tool=FILE loads model/FILE instead
      const b = await small(new URL(tp || CFG.tool, BASE).href), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (String.fromCharCode(...b.subarray(0, 4)) !== "TLRA" || dv.getUint32(4, true) !== 1) throw new Error("not a tool adapter");
      const r = dv.getUint32(8, true), n = dv.getUint32(12, true), ids = [...Array(n)].map((_, k) => dv.getUint32(16 + 4 * k, true));
      if (ids.join() !== LAYERS.join()) throw new Error(`layers ${ids} != ${LAYERS}`);
      let off = 16 + 4 * n;
      const take = (len) => {
        const h = new Uint16Array(b.buffer.slice(b.byteOffset + off, b.byteOffset + off + 2 * len)); off += 2 * len;
        return V.f16 ? h : Float32Array.from(h, (x) => h2f[x]);
      };
      const f = {};
      for (const L of LAYERS) { f[`lora_At.${L}`] = new ort.Tensor(DT, take(7680 * r), [7680, r]); f[`lora_B.${L}`] = new ort.Tensor(DT, take(r * 2048), [r, 2048]); }
      if (off !== b.byteLength) throw new Error(`size ${b.byteLength}, expected ${off}`);
      clearHeads(); toolLora = f; st.tool = `rank ${r}`;
    } catch (e) { console.warn(`tool adapter: ${e.message} (the rails use the plain model)`); st.tool = null; toolLora = null; }
  }
  function start() {
    if (!ready) ready = load().catch((e) => {
      st.phase = "error"; st.error = e.message; emit();
      if (!st.jobShown) Jobs.add("The model").fail(`decoding is off: ${e.message}`);   // failed before any job
      Jobs.note("model", "decoding off");
      throw e;
    });
    return ready;
  }

  function setBasis(mean, basis) {                 // the package's slot PCA (float32 [16,512], [16,512,128])
    basisT = { mean, basis };
  }

  // ------------------------------------------------------------ text
  // the LFM3 chat format as rendered by its template with enable_thinking=False
  // prefix: the start of the answer, written for the model (e.g. '{"actions":' forces JSON)
  // think: the answer starts open, so the model writes its reasoning in <think>…</think> first
  function promptIds(turns, prefix = "", think = false) {
    let s = "<|startoftext|>";
    for (const m of turns) s += `<|im_start|>${m.role}\n${m.role === "assistant" ? "<think></think>" : ""}${m.content}<|im_end|>\n`;
    s += "<|im_start|>assistant\n" + (think ? "" : "<think></think>" + prefix);
    return Array.from(tok.encode(s, { add_special_tokens: false }));
  }

  // ------------------------------------------------------------ generation
  const i64 = (a) => BigInt64Array.from(a, (x) => BigInt(x));
  const STEP_MS = +new URLSearchParams(location.search).get("stepms") || 20000;
  const inject = { fail: 0, hang: 0 };
  function fault(msg) { const e = new Error(msg); e.modelFault = true; return e; }
  // one decoder run, never waited on for more than STEP_MS; an onnxruntime error or a timeout is a model fault
  async function step(tokens, pos0, state, lora, keep = 1) {
    let t;
    const late = new Promise((_, rej) => { t = setTimeout(() => rej(fault(`the model did not answer within ${STEP_MS / 1000} s (reload the page if this repeats)`)), STEP_MS); });
    try {
      if (inject.fail > 0) { inject.fail--; throw new Error("injected fault (test)"); }
      if (inject.hang > 0) { inject.hang--; return await late; }
      return await Promise.race([step0(tokens, pos0, state, lora, keep), late]);
    } catch (e) { throw e.modelFault ? e : fault(`model step failed: ${e.message}`); }
    finally { clearTimeout(t); }
  }
  async function step0(tokens, pos0, state, lora, keep) {
    const T = tokens.length;
    const feeds = {
      input_ids: new ort.Tensor("int64", i64(tokens), [1, T]),
      position_ids: new ort.Tensor("int64", i64(tokens.map((_, k) => k + pos0)), [1, T]),
      attention_mask: new ort.Tensor("int64", i64(new Array(pos0 + T).fill(1)), [1, pos0 + T]),
      ...state, ...lora,
    };
    if (dec.inputNames.includes("logits_to_keep")) feeds.logits_to_keep = new ort.Tensor("int64", i64([keep]), [1]);
    return dec.run(feeds, ["logits", ...dec.outputNames.filter((n) => n.startsWith("present"))]);
  }
  function emptyState() {
    const s = {};
    for (const n of dec.inputNames) {
      if (n.startsWith("past_conv")) s[n] = new ort.Tensor(DT, zeros(2048 * 7), [1, 2048, 7]);
      else if (n.startsWith("past_key_values")) s[n] = new ort.Tensor(DT, zeros(0), [1, 4, 0, 128]);
    }
    return s;
  }
  function toPast(out) {
    const s = {};
    for (const [k, v] of Object.entries(out)) {
      if (k.startsWith("present_conv")) s[k.replace("present_conv", "past_conv")] = v;
      else if (k.startsWith("present.")) s["past_key_values." + k.slice(8)] = v;
    }
    return s;
  }
  const disposeAll = (o) => { for (const v of Object.values(o || {})) if (v && v.location === "gpu-buffer") v.dispose(); };
  const h2f = (() => {
    const t = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) {
      const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
      t[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
    }
    return t;
  })();
  // allowed: null (any token) or the token ids the answer may continue with (constrained decoding)
  function pick(logits, history, allowed = null) {  // greedy with transformers' repetition penalty
    const f16 = logits instanceof Uint16Array, V = logits.length, pen = CFG.repPenalty;
    const val = (i) => (f16 ? h2f[logits[i]] : logits[i]);
    const seen = new Set(history);
    let best = -1, bv = -Infinity;
    for (const i of allowed || { length: V, *[Symbol.iterator]() { for (let k = 0; k < V; k++) yield k; } }) {
      let v = val(i);
      if (seen.has(i)) v = v > 0 ? v / pen : v * pen;
      if (v > bv) { bv = v; best = i; }
    }
    return best;
  }

  // mix: {s: Float32Array(256), chat: Float32Array(32768)} (see package.js) or null for the plain model
  async function lora(mix) {
    if (!mix) return { feeds: zeroLora, free: () => {} };
    const T = (a, d) => new ort.Tensor("float32", a, d);
    const out = await head.run({ s: T(mix.s, [16, 16]), chat: T(mix.chat, [16, 16, 128]),
      mean: T(basisT.mean, [16, 512]), basis: T(basisT.basis, [16, 512, 128]) });
    return { feeds: out, free: () => disposeAll(out) };
  }

  // one generation at a time on the GPU; onToken(textSoFar) while streaming; returns the text
  let busy = 0;
  function generate(args) {
    if (busy && args.onStage) args.onStage("waiting");     // behind another answer
    busy++;
    const run = lock.then(() => gen(args)).finally(() => busy--);
    lock = run.catch(() => {});
    return run;
  }
  // stop(text): end early when it returns true (e.g. once a JSON object is complete)
  // allow(ids): the token ids allowed next given the answer's ids so far (null = any); stop(text, ids)
  // think: reason first (thinking on). The reasoning is not part of the answer: onThink(reasoningSoFar) while it
  // is written, then onToken/stop/maxTokens see the answer only. thinkMax caps the reasoning: past it the page
  // closes </think> for the model. prefix is then written as the start of the answer.
  async function gen({ mix, turns, maxTokens = 256, signal, onToken, onStage, onThink, prefix = "", stop, allow, tool = false, think = false, thinkMax = 1024, headText = null }) {
    await start();
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    onStage && onStage("generate");
    const L = tool && toolLora && !mix ? { feeds: toolLora, free: () => {} } : await lora(mix);
    const p = promptIds(turns, prefix, think);
    let state = emptyState(), out = null, text = "", thinking = think, a0 = 0;
    const ids = [];
    const clean = (t) => t.replace(/<\/?think>/g, "");
    try {
      const h = headText && !mix ? await prefixState(enc(headText), p, L.feeds) : null;
      out = h ? await step(p.slice(h.n), h.n, h.past, L.feeds) : await step(p, 0, state, L.feeds);
      for (;;) {
        const lg = await out.logits.getData(); out.logits.dispose();
        const al = allow && !thinking ? allow(ids.slice(a0)) : null;
        if (al && !al.length) break;
        let next = pick(lg, allow ? [] : [...p, ...ids], al);
        let inj = [];
        if (thinking) {
          const t = tok.decode(ids.concat(next), { skip_special_tokens: false });
          const shut = t.includes("</think>"), over = ids.length + 1 >= thinkMax || CFG.eos.includes(next);
          if (shut || over) {
            if (!shut) { if (CFG.eos.includes(next)) next = enc("\n")[0]; inj = enc("\n</think>\n\n"); }
            else inj = enc("\n\n");
            inj = inj.concat(prefix ? enc(prefix) : []);
            thinking = false;
          } else onThink && onThink(clean(t.replace(/^<think>/, "")));
          ids.push(next, ...inj);
          if (!thinking) a0 = ids.length;          // the answer: after </think> and the prefix (callers add the prefix)
        } else {
          if (CFG.eos.includes(next)) break;
          ids.push(next);
          const t = tok.decode(ids.slice(a0), { skip_special_tokens: true });
          if (!t.endsWith("�") && t !== text) { text = t; onToken && onToken(clean(text).replace(/^\s+/, "")); }
          if (ids.length - a0 >= maxTokens || (stop && stop(clean(text).replace(/^\s+/, ""), ids.slice(a0)))) break;
        }
        if (signal && signal.aborted) break;
        disposeAll(state); state = toPast(out);
        const fed = [next, ...inj];
        out = await step(fed, p.length + ids.length - fed.length, state, L.feeds);
      }
    } finally {
      disposeAll(state); if (out) { delete out.logits; disposeAll(toPast(out)); }
      L.free();
    }
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    return clean(text).replace(/^\s+/, "");
  }

  // ------------------------------------------------------------ rails for small decisions
  // choose: the answer can only be one of the options (each option's tokens, then the closing quote)
  const enc = (s) => Array.from(tok.encode(s, { add_special_tokens: false }));
  // log-softmax of one row of logits at token t
  function logp(lg, off, V, t) {
    const f16 = lg instanceof Uint16Array, val = (i) => (f16 ? h2f[lg[off + i]] : lg[off + i]);
    let mx = -Infinity;
    for (let i = 0; i < V; i++) { const v = val(i); if (v > mx) mx = v; }
    let z = 0;
    for (let i = 0; i < V; i++) z += Math.exp(val(i) - mx);
    return val(t) - mx - Math.log(z);
  }
  // choose: the answer is the option (its tokens, then the closing quote) the model finds most likely as a
  // whole: the prompt runs once, then each option is scored from that state in one step. (Greedy decoding
  // token by token would commit to the first token: "from 2000 on" beats "the 2000s" on "from" vs "the".)
  // bias: {option: added to its log-probability} (a prior the page sets from tests)
  // prefix cache: the model state after a token prefix shared by many step prompts, per adapter (LRU)
  const HEADS = new Map(), HEADS_MAX = +new URLSearchParams(location.search).get("pheads") || 4, headsOn = new URLSearchParams(location.search).get("pcache") !== "0";
  const headStats = { hits: 0, misses: 0, faults: 0 };
  const headIds = (turns) => enc("<|startoftext|>" + turns.map((m) => `<|im_start|>${m.role}\n${m.role === "assistant" ? "<think></think>" : ""}${m.content}<|im_end|>\n`).join(""));
  function clearHeads() { for (const h of HEADS.values()) disposeAll(h.past); HEADS.clear(); }
  // hid: the prefix's token ids; p: the full prompt's ids (hid must be a strict token prefix of p)
  async function prefixState(hid, p, lf) {
    if (!headsOn || !hid || hid.length < 16 || hid.length >= p.length || hid.some((t, k) => t !== p[k])) return null;
    const key = (lf === toolLora ? "t" : "z") + hid.join(",");
    let h = HEADS.get(key);
    if (h) { HEADS.delete(key); HEADS.set(key, h); headStats.hits++; return h; }
    headStats.misses++;
    const o = await step(hid, 0, emptyState(), lf);
    o.logits.dispose();
    h = { n: hid.length, past: toPast(o) };
    HEADS.set(key, h);
    while (HEADS.size > HEADS_MAX) { const [k0, h0] = HEADS.entries().next().value; HEADS.delete(k0); disposeAll(h0.past); }
    return h;
  }
  function cacheStats() {
    let bytes = 0, tokens = 0;
    for (const h of HEADS.values()) { tokens += h.n; for (const t of Object.values(h.past)) bytes += t.dims.reduce((x, y) => x * y, 1) * (DT === "float16" ? 2 : 4); }
    return { heads: HEADS.size, max: HEADS_MAX, tokens, mb: +(bytes / 1048576).toFixed(1), ...headStats };
  }
  const headState = (turns, lf, p) => (turns.length < 3 ? null : prefixState(headIds(turns.slice(0, -1)), p, lf));
  async function choose({ turns, prefix = 'Answer: "', options, bias = {}, tool = false }) {
    await start();
    if (options.length === 1) return options[0];
    const seqs = options.map((o) => enc(o + '"'));
    const task = async (useHead) => {
      const p = promptIds(turns, prefix);
      const lf = tool && toolLora ? toolLora : zeroLora;
      const h = useHead ? await headState(turns, lf, p) : null;
      const out = h ? await step(p.slice(h.n), h.n, h.past, lf) : await step(p, 0, emptyState(), lf);
      const Vn = out.logits.dims[out.logits.dims.length - 1];
      const lg0 = await out.logits.getData(); out.logits.dispose();
      const off0 = lg0.length - Vn, past = toPast(out), scores = [];
      try {
        for (const s of seqs) {
          let lp = logp(lg0, off0, Vn, s[0]);
          if (s.length > 1) {
            const o2 = await step(s.slice(0, -1), p.length, past, lf, s.length - 1);
            const lg = await o2.logits.getData(); o2.logits.dispose(); disposeAll(toPast(o2));
            const rows = lg.length / Vn;
            for (let k = 1; k < s.length; k++) lp += logp(lg, (rows - (s.length - 1) + (k - 1)) * Vn, Vn, s[k]);
          }
          scores.push(lp);
        }
      } finally { disposeAll(past); }
      return scores;
    };
    const run = lock.then(async () => {
      try { return await task(true); }
      catch (e) {
        if (!e.modelFault) throw e;
        console.warn(`choose: ${e.message}; cache cleared, once more without it`); headStats.faults++; clearHeads();
        return await task(false);
      }
    });
    lock = run.catch(() => {});
    const scores = (await run).map((v, k) => v + ((bias || {})[options[k]] || 0));
    lastScores = Object.fromEntries(options.map((o, k) => [o, +scores[k].toFixed(2)]));
    return options[scores.indexOf(Math.max(...scores))];
  }
  let lastScores = null;
  // extract: the answer can only be words copied from source (case-insensitive), ended by a quote.
  // sources: pieces of the message the copy must stay inside (one of them); endOk(text): may it end here?
  async function extract({ turns, prefix = 'Answer: "', source, sources, endOk, maxTokens = 24, tool = false }) {
    await start();
    const srcs = (sources && sources.length ? sources : [source]).map((x) => x.toLowerCase());
    const cand = new Map();
    const add = (s) => { for (const t of enc(s)) if (!cand.has(t)) cand.set(t, tok.decode([t])); };
    add(source); add(source.toLowerCase());
    for (const w of source.split(/\s+/).filter(Boolean)) { add(w); add(" " + w); add(w.toLowerCase()); add(" " + w.toLowerCase()); }
    const quote = enc('"')[0];
    // the copy ends where a word of the message ends (not "synchroniz")
    // the copy starts where a word of the message starts, and ends where one ends (not "ap" of "papers")
    const isW = (ch) => /[\p{L}\p{N}]/u.test(ch || " ");
    const at = (w, end) => srcs.some((x) => { for (let i = x.indexOf(w); i >= 0; i = x.indexOf(w, i + 1)) if (!isW(x[i - 1]) && (!end || !isW(x[i + w.length]))) return true; return false; });
    const wordEnd = (w) => at(w, true);
    let text = "";
    // the copy steps of one message share their prompt up to the line with the message
    const c0 = turns.length === 1 ? turns[0].content : "", cut = c0.indexOf("\n", c0.indexOf("\n") + 1);
    const headText = cut > 0 ? `<|startoftext|><|im_start|>user\n${c0.slice(0, cut + 1)}` : null;
    const args = { mix: null, turns, prefix, maxTokens, tool,
      allow: (ids) => {
        const cur = ids.length ? tok.decode(ids) : "";
        const ok = [];
        for (const [t, s] of cand) {
          const nx = (cur + s).toLowerCase(), want = cur ? nx : nx.trimStart();
          if ((cur || s.trim()) && at(want.trimStart(), false)) ok.push(t);
        }
        if (cur.trim() && wordEnd(cur.trim().toLowerCase()) && (!endOk || endOk(cur.trim()))) ok.push(quote);
        return ok;
      },
      stop: (_, ids) => ids[ids.length - 1] === quote,
      onToken: (t) => { text = t; } };
    try { await generate({ ...args, headText }); }
    catch (e) {
      if (!e.modelFault) throw e;
      console.warn(`extract: ${e.message}; cache cleared, once more without it`); headStats.faults++; clearHeads(); text = "";
      await generate(args);
    }
    const out = text.replace(/"$/, "").trim();
    return out && wordEnd(out.toLowerCase()) && (!endOk || endOk(out)) ? out : "";   // ran into a dead end: nothing
  }

  // ------------------------------------------------------------ embedding a text (the hypernet's encoder)
  // The context is the training one (tokenize_ctx_text): the user turn alone, cut at 1,024 tokens. The latent's
  // slots are unit vectors; the embeddings are per-layer means of its slots: "active" (16 slots for layers 8-15,
  // 8 for 16-23: the QQQ vectors) and "all" (all 16: the network-science map's vectors).
  const ACTIVE = [16, 16, 16, 16, 16, 16, 16, 16, 8, 8, 8, 8, 8, 8, 8, 8];
  let encReady = null, encDec = null, encSess = null, encRead = false;
  const encInfo = { path: null, check: null };
  // the self-check: CALIB's "all"-pooled embedding from q8 (fp32) + encoder.onnx, every 16th coordinate
  const CALIB = "Networks of interacting parts: how their structure shapes spreading, synchronization and the resilience of complex systems.";
  const CALIB_REF = [-0.02966, 0.00365, 0.0012, 0.02237, -0.06527, -0.02478, -0.02708, -0.01622, -0.05976, -0.01906, 0.0075, -0.0083, -0.03693, -0.0407, -0.04216, 0.03157, -0.01617, -0.06975, -0.07374, 0.05047, 0.05543, 0.00748, 0.02433, 0.01447, 0.05473, -0.01223, -0.00921, 0.01101, -0.06692, -0.00018, -0.00107, -0.03189, -0.00727, 0.0088, 0.00373, 0.02069, -0.01728, -0.01257, -0.02235, 0.03254, -0.01878, -0.01549, -0.04267, 0.05346, 0.01013, -0.0321, 0.00853, 0.03628, 0.00772, -0.04926, -0.0664, 0.0436, 0.05686, 0.00209, 0.01454, 0.02203, 0.04018, 0.01118, 0.03344, 0.0265, -0.06013, 0.05354, -0.01766, -0.00911, -0.03226, -0.02769, 0.02973, 0.03248, -0.00141, -0.03299, -0.00021, 0.00207, -0.06138, -0.01685, -0.04666, 0.02229, -0.00068, -0.01878, 0.01862, 0.01766, 0.00077, -0.00721, -0.02792, 0.05914, 0.04544, -0.00665, 0.05736, 0.00051, -0.01792, 0.01488, -0.0469, 0.03792, -0.07373, -0.00562, -0.02458, -0.0424, -0.00103, -0.05528, 0.00525, -0.00774, 0.01221, -0.01727, -0.03028, 0.02365, -0.02574, -0.02237, 0.00211, 0.03879, 0.0333, -0.00157, 0.03565, 0.02554, -0.01076, 0.07548, -0.03182, 0.06486, 0.01463, 0.02273, 0.05669, 0.04724, 0.00266, -0.04213, 0.01657, 0.08098, -0.05487, 0.03159, -0.04322, 0.01706, -0.04618, -0.02377, 0.00799, -0.04215, 0.02321, 0.0035, -0.03127, 0.00786, -0.02158, 0.04325, -0.03196, 0.05429, 0.03014, 0.0029, 0.02255, 0.01172, 0.01191, -0.01094, -0.00079, 0.08085, 0.03703, 0.01835, 0.00708, 0.03988, -0.03333, -0.00638, -0.00921, 0.01524, -0.05533, -0.02174, 0.01319, -0.00559, 0.00166, 0.00929, 0.01594, -0.01428, -0.0372, -0.02056, -0.02679, 0.04447, -0.06851, 0.00063, -0.03363, 0.06099, -0.02424, -0.03802, -0.01063, 0.02238, -0.02887, -0.00043, -0.00532, 0.06866, 0.04801, -0.00419, -0.01023, 0.03011, -0.01559, 0.0108, -0.01972, 0.0685, -0.04732, -0.02284, -0.0154, -0.06374, -0.00666, 0.00474, -0.02134, -0.01193, -0.0055, -0.0192, 0.01026, 0.02064, -0.03888, 0.01047, 0.0165, 0.01361, 0.02953, -0.05014, -0.01719, -0.01252, -0.02162, -0.03902, 0.01098, 0.10629, 0.00306, 0.02123, -0.02377, 0.02328, -0.03384, 0.06825, 0.00972, 0.01257, -0.02449, -0.00886, -0.00955, 0.00278, -0.07129, 0.01439, -0.01509, -0.03582, 0.00311, -0.02638, 0.00029, -0.00899, -0.06745, -0.04798, -0.01897, -0.01689, 0.0035, 0.01104, -0.00759, -0.01658, 0.00747, 0.02501, -0.01287, 0.09727, 0.07529, 0.01274, -0.03539, 0.01009, -0.04534, 0.06654, -0.02215, 0.05372, 0.0025, 0.02741, -0.05578, 0.00513, -0.04691, 0.00567, -0.0476, 0.00538, 0.04431, -0.01642, -0.002, 0.00426, -0.01592, -0.01537, 0.00188, -0.00178, 0.00025, 0.0554, -0.01406, 0.00877, -0.01032, 0.02493, -0.01001, 0.06039, 0.07042, 0.01171, -0.00608, 0.05313, -0.04992, 0.06998, 0.00347, 0.0415, 0.01497, 0.01494, -0.02615, -0.00475, -0.04462, -0.0361, 0.01773, -0.04713, 0.03284, 0.00359, 0.00053, 0.03143, -0.01701, -0.02527, -0.01596, -0.06534, -0.00161, 0.01954, 0.02662, -0.03496, -0.00695, 0.04057, 0.02973, 0.02189, 0.02939, 0.00257, 0.028, 0.04661, -0.05821, 0.06779, 0.04763, 0.00438, -0.00329, 0.02532, -0.03913, -0.00848, -0.07117, -0.01783, -0.0073, 0.00215, 0.02498, -0.00523, -0.00571, 0.04529, -0.03369, 0.02014, -0.02666, -0.05189, -0.03949, -0.01835, -0.00174, 0.03072, -0.01106, -0.00482, -0.00263, 0.08306, 0.06491, -0.00587, -0.04482, 0.03423, -0.02793, 0.09005, -0.02246, 0.00535, 0.00683, -0.00489, -0.02242, -0.01404, -0.05881, 0.001, -0.01755, 0.02664, 0.03141, 0.01052, -0.01379, 0.03149, -0.00786, -0.02546, -0.04981, -0.05962, 0.00792, 0.03054, -0.00198, 0.03839, -0.02261, 0.00759, 0.00024, 0.04762, 0.04286, 0.04301, -0.05856, 0.03352, -0.04863, 0.07855, 0.01131, 0.0138, 0.02965, 0.01771, -0.03227, 0.04497, -0.00373, -0.01028, -0.00609, 0.00793, 0.0053, 0.0422, 0.01241, -0.04346, -0.00974, 0.00323, -0.02801, 0.00983, -0.01685, 0.00681, 0.00661, -0.08363, -0.01658, -0.01728, -0.03785, 0.04045, 0.02493, -0.00415, -0.07599, -0.02084, -0.05113, 0.04697, -0.02075, 0.02744, -0.03027, -0.01931, -0.05425, 0.00119, -0.00888, 0.00218, -0.04158, 0.00074, 0.01433, 0.04662, -0.00907, -0.02105, -0.02859, 0.01354, -0.02809, 0.01022, -0.03571, -0.00856, 0.01372, 0.02174, -0.00799, -0.01633, -0.0439, 0.06203, 0.02314, 0.01721, -0.02642, -0.00763, -0.03835, 0.04138, 0.0034, -0.01602, -0.03407, -0.03663, -0.0375, 0.03095, 0.0142, -0.04862, 0.01516, -0.00563, 0.01193, 0.00417, -0.06052, -0.02832, -0.05928, 0.00915, -0.02054, -0.04714, 0.02247, 0.03232, 0.01883, -0.0031, 0.0179, -0.01215, -0.04824, 0.02173, 0.06515, -0.01179, -0.04221, 0.01016, -0.05732, 0.07286, -0.01495, -0.0345, -0.03643, -0.00857, -0.03056, -0.05086, -0.00136, -0.06784, -0.01937, -0.0013, 0.01475, 0.06749, 0.09053, 0.02157, 0.00048, 0.01738, -0.00869, -0.05002, -0.0776, 0.02389, 0.00784, 0.01364, -0.03504, 0.04771, -0.0401, -0.01973, 0.02739, 0.02147, -0.02469, 0.00766, -0.0344, -0.01599, -0.02743, -0.00832, 0.00179, -0.04622, 0.0194, 0.01945];
  const ENC_KEY = `atlas-encoder-path:${REV}:${CFG.encoderData[1]}`;
  function halfToFloat(u) {
    const o = new Float32Array(u.length);
    for (let i = 0; i < u.length; i++) {
      const h = u[i], sg = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
      o[i] = e === 0 ? sg * f * 5.960464477539063e-8 : e === 31 ? (f ? NaN : sg * Infinity) : sg * (1 + f / 1024) * 2 ** (e - 15);
    }
    return o;
  }
  async function encodeQ8Graph(job) {          // a q8 (fp32) decoder only for encoding
    const q8 = CFG.variants.q8, total = q8.weights.reduce((a, [, n]) => a + n, 0), g0 = st.got;
    job.set(`this GPU's fp16 hidden states are off: the q8 model for encoding (${(total / 1e9).toFixed(2)} GB, once)`);
    const t = setInterval(() => job.set(`q8 model for encoding: ${((st.got - g0) / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB`, (st.got - g0) / total), 500);
    try {
      const g = await small(new URL(q8.decoder, BASE).href), ext = [];
      for (const [f, n] of q8.weights) ext.push({ path: f, data: await download(CFG.hf + f, n) });
      return await ort.InferenceSession.create(g, { executionProviders: ["webgpu"], graphOptimizationLevel: "all", preferredOutputLocation: "gpu-buffer", externalData: ext });
    } finally { clearInterval(t); }
  }
  function loadEncoder() {
    if (!encReady) encReady = (async () => {
      await start();
      const f16 = !!V.f16, force = new URLSearchParams(location.search).get("encoder");
      const job = Jobs.add(`Downloading the text encoder (${(CFG.encoderData[1] / 1e9).toFixed(2)} GB; only the first time)`);
      try {
        const g0 = st.got, total = CFG.encoderData[1];
        const t = setInterval(() => job.set(`${((st.got - g0) / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB`, (st.got - g0) / total), 500);
        let enc0, encData;
        try { enc0 = await small(new URL(CFG.encoder, BASE).href); encData = await download(new URL(CFG.encoderData[0], BASE).href, CFG.encoderData[1]); }
        finally { clearInterval(t); }
        job.set("starting it on your GPU");
        encSess = await ort.InferenceSession.create(enc0, { executionProviders: ["webgpu"], graphOptimizationLevel: "all", preferredOutputLocation: "cpu",
          externalData: [{ path: CFG.encoderData[0], data: encData }] });
        (async () => { for (const [u, b] of toKeep.splice(0)) await keep(u, b); })();
        let path = !f16 && force !== "readback" ? "q8" : force === "q8" ? "q8-separate" : localStorage.getItem(ENC_KEY) || "check";
        if (path === "check" || force === "readback") {      // does this GPU's fp16 give the right embedding?
          job.set("checking the embedding on this GPU");
          encDec = dec; encRead = true;
          const run = lock.then(() => embed0(CALIB, 1024)); lock = run.catch(() => {});
          const r = await run, got = Array.from({ length: CALIB_REF.length }, (_, k) => r.all[16 * k]);
          let ab = 0, aa = 0, bb = 0;
          for (let k = 0; k < got.length; k++) { ab += got[k] * CALIB_REF[k]; aa += got[k] * got[k]; bb += CALIB_REF[k] * CALIB_REF[k]; }
          const c = ab / Math.sqrt(aa * bb);
          encInfo.check = { cos: +c.toFixed(5), nonFinite: r.nonFinite, variant: st.variant };
          path = c >= 0.999 ? "own-readback" : "q8-separate";
          try { if (force !== "readback") localStorage.setItem(ENC_KEY, path); } catch (e) { /* private mode */ }
          console.info("encoder self-check", encInfo.check, "->", path);
        }
        if (path === "q8") { encDec = dec; encRead = false; }
        else if (path === "own-readback") { encDec = dec; encRead = true; }
        else { encDec = await encodeQ8Graph(job); encRead = false; }
        encInfo.path = path;
        job.done(path === "q8-separate" ? "ready (q8 model for encoding)" : `ready (${st.variant}${encInfo.check ? `, checked: cos ${encInfo.check.cos}` : ""})`);
      } catch (e) { job.fail(e.message); encReady = null; throw e; }
    })();
    return encReady;
  }
  async function embed0(text, maxTokens) {
    const all = promptIds([{ role: "user", content: String(text).trim() }]);
    const ids = all.slice(0, maxTokens), T = ids.length;
    const half = encDec === dec && !!V.f16, dt = half ? "float16" : "float32";
    const z = (n, d) => new ort.Tensor(dt, half ? new Uint16Array(n) : new Float32Array(n), d);
    const feeds = {
      input_ids: new ort.Tensor("int64", i64(ids), [1, T]),
      position_ids: new ort.Tensor("int64", i64(ids.map((_, k) => k)), [1, T]),
      attention_mask: new ort.Tensor("int64", i64(new Array(T).fill(1)), [1, T]),
    };
    for (const n of encDec.inputNames) {
      if (n === "logits_to_keep") feeds[n] = new ort.Tensor("int64", i64([1]), [1]);
      else if (n.startsWith("past_conv")) feeds[n] = z(2048 * 7, [1, 2048, 7]);
      else if (n.startsWith("past_key_values")) feeds[n] = z(0, [1, 4, 0, 128]);
      else if (n.startsWith("lora_At")) feeds[n] = z(7680, [7680, 1]);
      else if (n.startsWith("lora_B")) feeds[n] = z(2048, [1, 2048]);
    }
    const names = LAYERS.map((L) => `hidden.${L}`);
    const hid = await encDec.run(feeds, names);
    let out, nonFinite = 0;
    try {
      let inp = Object.fromEntries(names.map((n) => [n, hid[n]]));
      if (encRead) {                   // to the CPU as float32; non-finite values (fp16 overflow) set to 0
        inp = {};
        for (const n of names) {
          const d0 = await hid[n].getData();
          const d = d0 instanceof Float32Array ? Float32Array.from(d0) : d0 instanceof Uint16Array ? halfToFloat(d0) : Float32Array.from(d0);
          for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) { d[i] = 0; nonFinite++; }
          inp[n] = new ort.Tensor("float32", d, hid[n].dims);
        }
      }
      out = await encSess.run(inp);
    } finally { disposeAll(hid); }
    const lat = out.latent.data;                // Float32Array [16 * 16 * 512]
    const active = new Float32Array(8192), allv = new Float32Array(8192);
    for (let l = 0; l < 16; l++) {
      for (let j = 0; j < 16; j++) {
        const o = (l * 16 + j) * 512;
        for (let d = 0; d < 512; d++) {
          allv[l * 512 + d] += lat[o + d] / 16;
          if (j < ACTIVE[l]) active[l * 512 + d] += lat[o + d] / ACTIVE[l];
        }
      }
    }
    return { latent: lat, active, all: allv, nTokens: T, truncated: all.length > maxTokens, nonFinite };
  }
  // one text -> {latent, active, all, nTokens, truncated}; waits behind any generation (one GPU job at a time)
  async function embed(text, { maxTokens = 1024 } = {}) {
    await loadEncoder();
    const run = lock.then(() => embed0(text, maxTokens));
    lock = run.catch(() => {});
    return run;
  }

  return { start, setBasis, generate, choose, extract, embed, loadEncoder, encoderInfo: encInfo, get lastScores() { return lastScores; }, get hasTool() { return !!toolLora; }, cacheStats: () => cacheStats(), injectFault: (o) => Object.assign(inject, o), promptIds: (t) => promptIds(t), state: st, on: (f) => listeners.add(f), countTokens: (s) => (tok ? tok.encode(s).length : 0) };
})();
