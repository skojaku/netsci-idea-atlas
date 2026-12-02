# Idea Atlas: the people of network science

An interactive map of **668,426 papers** written by the people who build and use network science. Each dot is a paper; papers on similar topics sit close together. You can search, compare two sets of papers, trace an author's career over time, or click *any* spot on the map—even an empty gap between clusters—and have a small language model describe what belongs there.

Everything runs in your browser (using WebGPU for the language model). There is no backend server.

**Open the map: <https://skojaku-idea-atlas.static.hf.space/helios.html>**

[![Demo: how to use the map](media/demo-preview.gif)](media/demo.mp4)

*74-second demo ([demo.mp4](media/demo.mp4)): click an empty spot and the model, running on your own GPU, writes what belongs there; then colour, zoom, search and the year slider. All scenes are real recordings (the first seconds of each decode are slowed 2x). `media/recorder/` has the recording scripts.*

| | |
|---|---|
| Map (web app) | <https://skojaku-idea-atlas.static.hf.space/helios.html> |
| Data & model files | <https://huggingface.co/datasets/skojaku/idea-atlas-data> |
| Method paper | <https://arxiv.org/abs/2609.38374> |
| Project page | <https://skojaku.github.io/doc2lora-embedding/> |

> **Heads up:** This is a proof of concept powered by a tiny 1.7B model (LFM3-1.7B). When it describes a point on the map, it captures the *kind* of research in that neighborhood—it can still invent specific titles, names, or numbers. Check facts against the actual papers.

## From an idea to a map

Most literature maps give every paper a silent vector coordinate: if you click an empty space between two clusters, the map has nothing to say.

Idea Atlas grew out of [Doc2LoRA](https://skojaku.github.io/doc2lora-embedding/): a hypernetwork reads a paper and outputs a small LoRA adapter for a language model. We realized that the hypernetwork's pre-head weights behave like a semantic embedding you can do arithmetic on—similar papers produce similar weights, averaging them blends their ideas, and loading them back into the language model lets you *read* any point on the map (even an empty spot, by mixing its neighbors) without feeding the original text into the prompt.

Read more: **[How the idea came together →](docs/idea.md)**

## How it works

1. **Training the models ([`docs/training.md`](docs/training.md))**
   We pair **LFM3-1.7B** (int8 in the browser) with two lightweight LoRA components: the **Doc2LoRA hypernetwork** (compressed with a folded 128-dim PCA head so it runs client-side) and **`tool_lora`**, a rank-16 adapter trained on browser-collected steps so the same small model can reliably turn chat messages into map commands.

2. **Constructing the database ([`docs/database.md`](docs/database.md))**
   Because network science spans physics, CS, sociology, and biology, we defined the field by **8,346 active authors** rather than keywords—keeping all 668,426 of their abstract-bearing papers from OpenAlex. Each paper is embedded, laid out with UMAP, auto-labeled by the model, quantized to 4-bit codes (13.8 KB/paper), and packed into a single 5.1 GB zip (`atlas-netsci.zip`, [format spec](docs/package-format.md)) streamed by byte range.

3. **Hooking up the LLM as a guide ([`docs/llm-guide.md`](docs/llm-guide.md))**
   ONNX Runtime Web (WebGPU) runs LFM3-1.7B directly on your GPU. Clicking a paper, dragging a box, or clicking empty space mixes the local weights and decodes them into text; typing in the chat bar routes your request through deterministic "rails" + `tool_lora` (92.2% on a 283-message blind test) to control the map and answer questions.

## Repository layout

```text
web/        Static web app: helios.html, helios-app.js (map + chat rails), model.js (WebGPU ONNX), package.js (range-read zip)
corpus/     Author & paper selection from OpenAlex (milestones, scripts 00-05, NOTE.md)
pipeline/   Abstract filtering, embedding, UMAP layout, region naming, packaging, HF Space deploy
server/     PyTorch reference loader (lfm3_common.py) used during embedding (plus legacy server app)
exps/       Design notes & benchmarks: compression, ONNX export, and tool_lora training
docs/       Short guides: idea, training, database, llm-guide, package-format, local-server
scripts/    Helper scripts for multi-GPU runs and screenshots
media/      Demo video, preview GIF, and poster
```

## Run it yourself

Using the map requires only a browser (WebGPU for decoding/chat; search and browsing work anywhere).

- **Serve the web app locally:** Put `web/` behind any static file server and point `web/config.js` at your copy of the data repository (or see [`docs/local-server.md`](docs/local-server.md) for the earlier Python GPU server).
- **Rebuild the atlas:** Requires an OpenAlex snapshot, a multi-GPU machine, and the Doc2LoRA checkpoint (update machine paths in `scripts/env.sh` first):

```bash
# 1. corpus      (corpus/scripts/00..05, see corpus/NOTE.md)
# 2. abstracts   python pipeline/prepare_netsci.py ... && python pipeline/subset.py ...
# 3. embeddings  scripts/embed_all_gpus.sh data/netsci_clean 4
# 4. layout      python pipeline/layout.py --data data/netsci_clean
# 5. package     python pipeline/package.py ...
#    deploy      python pipeline/deploy_space.py --data skojaku/idea-atlas-data --space skojaku/idea-atlas
```

## Data, licenses & limits

- **Licenses:** Paper metadata is from OpenAlex (CC0; abstract copyright remains with authors/publishers). Model files and repository code are under the LFM Open License v1.0 ([`LICENSE-LFM`](LICENSE-LFM)). Vendored Helios Web code under `web/vendor/` is MIT.
- **Limits:** Only papers with abstracts are mapped, and only the top half (334,213 papers by zoom level/citations) carry a compressed code for decoding. Sociological social-network analysis is under-covered (61% of *Social Networks* authors), and some OpenAlex homonym noise remains.
