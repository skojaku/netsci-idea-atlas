# How we train the models

Idea Atlas runs on a single 1.7B-parameter base model (**LiquidAI LFM3-1.7B**, int8 in the browser) paired with two small LoRA-based components:

1. **The Doc2LoRA hypernetwork** — turns a paper (or a blend of papers) into LoRA weights so the model can describe it.
2. **The map-chat planner (`tool_lora`)** — turns natural-language requests into structured map commands.

## 1. The Doc2LoRA hypernetwork (embedding & decoding)

The hypernetwork is trained using the Doc2LoRA recipe (stage 3, DPO checkpoint 250; see the [method paper](https://arxiv.org/abs/2609.38374) and [doc2lora-embedding](https://skojaku.github.io/doc2lora-embedding/)). Given a document, it reads the base model's hidden states at layers 8–23 and outputs a compact latent representation: **192 active slots** (16 slots in layers 8–15, 8 in layers 16–23), each a 512-dimensional unit vector. A linear output head projects those slots into rank-32 LoRA weights (`lora_At`, `lora_B`) applied to the MLP down-projection (`w2`) of layers 8–23.

To make this run in a browser (`exps/2026-11-25-browser-onnx/NOTE.md`, `exps/2026-11-25-browser-compress/NOTE.md`):

- **Folded PCA head:** We fit a per-layer 128-dimensional PCA basis on the atlas embeddings and fold the basis directly into the hypernetwork head weights. That shrinks the head from 79.7M to 20.1M parameters (~40 MB in fp16) with negligible loss (95% of exact abstract-likelihood gain, 98–99% of exact decodes).
- **ONNX graph surgery (`add_lora.py`):** Starting from LiquidAI's official `LFM3-1.7B-ONNX` export, we inject the LoRA inputs (`lora_At.L`, `lora_B.L`) and hidden-state outputs (`hidden.L`) for layers 8–23 directly into the graph. The ONNX decoder's LoRA effect matches PyTorch bf16 with 0.9993 cosine similarity.

*(The PyTorch training checkpoint is not public; only the exported ONNX graph, folded head, and `tool_lora.bin` are released.)*

## 2. The map-chat planner (`tool_lora`)

A 1.7B base model is small for zero-shot tool calling—on its own, it handled only ~47% of independent user messages (`exps/2026-11-27-tool-lora/NOTE.md`). Rather than fine-tuning an end-to-end JSON generator, we kept a deterministic "rails" state machine in the browser and trained a tiny **rank-16 LoRA** (`alpha=32`, 2.49M parameters, ~5 MB exported as `model/tool_lora.bin`) on layers 8–23 to answer each step inside those rails.

- **Data collection in the browser:** Independent writers generated diverse, noisy user messages (typos, multi-step requests, polite rambling, unsupported asks). We ran the browser's own planner in an oracle/teacher-forcing mode (`atlas.plan(q, {oracle})`) to record ~5,700 step-level prompts and gold choices across 1,526 reachable training messages.
- **Training:** 3 epochs of supervised fine-tuning on the exact tokenized step prompts produced by the browser's JS tokenizer (verified 429/429 token-exact against Python), taking ~15 minutes on a single GPU.
- **Result:** On the frozen v1 test set (96 messages), strict accuracy jumped from 59.4% (rails alone) to **80.2%**; on a later 283-message blind test set written by independent writers, the planner reached **92.2%** (`exps/2026-11-27-tool-lora/PLAN_v2.md`).
