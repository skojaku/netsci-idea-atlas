# LFM3 + Doc2LoRA in ONNX for the browser (2026-11-25)

Goal: run the atlas decode (and the hypernet encoder) in the viewer's browser (ONNX Runtime Web,
WebGPU) with the base in int8 (user decision, `../2026-11-25-browser-compress/NOTE.md`).

Approach: start from LiquidAI's official ONNX export (`LiquidAI/LFM3-1.7B-ONNX`, made with
Liquid4All/onnx-export; GroupQueryAttention, MatMulNBits) and add only what Doc2LoRA needs, by graph
surgery (`add_lora.py`) on `model_q8.onnx` (MatMulNBits bits=8, block 32, fp32 activations):
- inputs `lora_At.L` [7680, R], `lora_B.L` [R, 2048] for L = 8..23; the w2 (down_proj) output y
  becomes y + 128 (x At) B (R = 32: 16 document slots + 16 head-bias slots, as combine_lora builds);
- outputs `hidden.L` (L = 8..23): the residual stream entering layer L = HF hidden_states[L], the
  input of the hypernet's per-layer encoder, so one graph serves decoding and encoding.

`lfm3_step.py`: an export-friendly PyTorch re-implementation of LFM3 with explicit conv/KV state and
LoRA inputs, used as a reference. `test_step.py`: it matches the d2l model (bf16) on prefill and
token-by-token decode, including past the 256-token sliding window (max |logit diff| 0.25-0.44 at
logit scale 23; LoRA effect 15.9).

## Results

`test_onnx.py` (onnxruntime 1.32 CPU, q8 + LoRA vs PyTorch bf16 d2l, one ds_0999 LoRA, 26-token prompt):
- prefill last-token max |logit diff| 0.57 (no LoRA) / 0.52 (LoRA), logit scale 17.6;
  LoRA effect cos(onnx, pytorch) 0.9993, same argmax.
- 4 greedy decode steps with the present state fed back: same tokens except one punctuation token
  (`:**` vs `**`), as expected from int8.
- hidden.8 / 16 / 23 vs HF: relative error 0.015 / 0.018 / 0.031 (q8 vs bf16). Effect on the
  encoded latent not measured yet.

Files: official model in `data/onnx_official/`, rewritten graph `data/onnx_lora/model_q8_lora.onnx`
(+ 2.27 GB data), venv with onnx/onnxruntime at `/data2/projects/idea-atlas/venv-onnx`.

## Encoder quality (q8 ONNX)

`encoder_quality.py`: latent = hypernet (bf16 PyTorch) fed with the q8 graph's `hidden.8..23`
(onnxruntime CPU, LoRA inputs rank-1 zeros) in place of its context encoder; decode in bf16 PyTorch.
Sanity: the same patch fed with HF's own hidden states reproduces C.extract (slot cos 1.00000).

60 atlas papers (context 199 tokens median). Slot cosine q8-ONNX latent vs exact: mean 0.9997 (per-paper min of slots: median 0.9984, worst 0.9841).

| latent | abs NLL (kept) | ref NLL (kept) |
|---|---|---|
| exact | 2.069 (100%) | 0.803 (100%) |
| onnx_q8 | 2.069 (100%) | 0.804 (100%) |
| onnx_q8_slot128_int8 | 2.122 (95%) | 0.831 (98%) |
| nodoc | 3.086 (0%) | 2.219 (0%) |

kept = median share of the exact latent's gain over no document
- The q8 encoder is lossless for decoding: abstract NLL 2.069 vs 2.069 exact, reference-decode NLL
  0.804 vs 0.803 (100% kept). The 1.5-3% hidden-state error (above) mostly washes out in the
  perceiver: slot cosine 0.9997 on average.
- Encoding from text in the browser is therefore better than shipping slot-PCA-128 int8 codes
  (95% / 98% kept, same as in the compression probe).
- Caveat: only the encoder is q8 here; the hypernet (perceiver + head) is still bf16 PyTorch and has
  not been exported or quantised yet.

## WebGPU benchmark page (`web/bench.html`)

Static page served from `data/bench_web/` (models = add_lora.py output for q8 / q8f16 / q4f16 with
external data split in <= 1 GiB files; assets from `make_bench_assets.py`: one atlas paper's LoRA,
the "abstract" prompt, server reference decodes, a byte vocab for showing text). It downloads a
model once (Cache Storage), creates an onnxruntime-web session (WebGPU EP, KV/conv state kept on
the GPU), uploads the LoRA to GPU buffers once, then measures: encoding one 363-token paper
(hidden.8-23), greedy decode with the LoRA (128 tokens, repetition penalty 1.05) and without
(48 tokens), and agreement with the server's PyTorch bf16 decodes. "Copy results" gives JSON.

Serve: `cd data/bench_web && python3 -m http.server 8766 --bind 127.0.0.1`; from a laptop
`ssh -L 8766:localhost:8766 aster`, open http://localhost:8766/bench.html (localhost = secure
context, so WebGPU and Cache Storage work).

Smoke test 2026-11-25, headless Chromium on aster (Vulkan, RTX 6000 Ada "lovelace", no shader-f16
in headless, so q8 only), onnxruntime-web 1.31.1: session OK; encode 363 tokens 166 ms (first run
2.7 s, shader compile); with LoRA first token 121 ms, 30 tok/s; without 26 tok/s; no non-finite
hidden values. The LoRA decode reads "We investigate the sufficient conditions for a group of
finite solvable subgroups ..." as on the server (token-exact only for the first 3 tokens: int8);
the no-LoRA decode matches the server's for 23 of 48 tokens.

Update (same evening): the SSH tunnel moved < 0.3 MB/s, so the page now fetches the weights straight
from LiquidAI's official repo (pinned commit 57c125d, CORS OK) and only the graph (~300 KB,
`add_lora.py --graph-only` keeps the official external-data file names) and the paper's LoRA come
from this server. Headless rerun: 2.27 GB from Hugging Face in 31 s; encode 363 tokens 142 ms;
LoRA decode 38 tok/s. (Cache Storage put failed in the headless profile; a normal profile should
keep it.)

## Laptop results (user's Mac, Apple GPU "metal-3", shader-f16, Chrome 158, ort-web 1.31.1, 2026-11-25)

Download from Hugging Face ~40 MB/s once the browser was right (Dia: ~2 MB/s for page fetches,
curl 37 MB/s on the same machine; the speed-test button found it). Session creation <= 1 s.

| model | download | encode 363 tok | non-finite hidden | first token (34-tok prompt) | LoRA decode | no-LoRA decode | agrees with server |
|---|---|---|---|---|---|---|---|
| q8f16 (2.0 GB) | 44 s | 1,956 ms | **421** | 432 ms | 97 tok/s | 67 tok/s | LoRA: same content; no LoRA: 48/48 tokens |
| q8 (2.3 GB) | 50 s | 2,358 ms | 0 | 428 ms | 64 tok/s | 69 tok/s | same as q8f16 |
| q4f16 (1.4 GB) | 31 s | **396 ms** | **425** | 117 ms | 123 tok/s | 79 tok/s | LoRA: same content, reworded; no LoRA: 0/48 |

- Decoding is fast on the laptop (64-123 tok/s, faster than aster's RTX 6000 in headless Chromium).
- Prefill (encoding a paper, the first token) is slow with 8-bit weights (~150-180 tok/s) and 5x
  faster with 4-bit: ORT-web's 8-bit MatMulNBits path, not the GPU, is the bottleneck.
- fp16 activations overflow in the hidden states the encoder reads (~420 of 743k values = inf):
  q8f16 / q4f16 cannot serve as the encoder as they are (fp32 q8 is clean). Logits are unaffected.
- Implication: decode in the browser with q8f16; paper latents precomputed on the server (codes for
  every paper, fetched per click); in-browser encoding only for a search query (needs an fp32 or
  fp32-residual graph).

## The atlas app decodes in the browser (2026-11-26)

`web/package.js` serves the app's `/api` from a package zip; `web/model.js` runs the model with
onnxruntime-web (WebGPU). Pieces:

- **Head** (`export_head.py`): the hypernet head as ONNX, 169 MB fp16. A blend of papers is linear in
  `(mean, B c)`, so the page sums `s = Σ w/n` and `chat = Σ (w/n) c` per slot from the int4 codes
  (`n = |mean + B c|` needs only `|mean|²`, `Bᵀmean`, `|c|²`; B orthonormal to 3e-4) and the graph
  computes `z = s·mean + B chat → head → lora_At.L / lora_B.L` (one output per decoder input, handed
  over as GPU buffers). Matches `internalize()` to rel. err 2e-4 (one paper and a blend of 3).
  `head_f32.onnx` = same weights, float32 outputs, for the q8 decoder.
- **Decoder**: q8f16 where WebGPU has `shader-f16`, else q8 (`?model=q8|q8f16` forces one).
- **Tokenizer**: transformers.js 3.7.6 from LiquidAI's repo; prompt built as the LFM3 template with
  `enable_thinking=False` renders it (ids equal to Python's on a 3-turn chat).
- Blank points: local linear (affine / convex as the server) over the 8 nearest *coded* papers;
  boxes average the coded papers inside; an uncoded paper is answered from its abstract (base model).

Headless Chrome on aster (NVIDIA via Vulkan; no shader-f16, so q8): weights 2.4 GB from HF in 31 s;
`ref_decode.py` (PyTorch bf16, same codes) vs browser, greedy + repetition penalty 1.05: topic and
abstract of two papers **identical text** (only a final "." differs once); point, uncoded paper and
chat work, ~1-7 s per answer.
