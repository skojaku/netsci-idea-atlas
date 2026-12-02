# Idea Atlas: the people of network science

An interactive map of **668,426 papers** written by the people who work on network science. Each dot is one paper.
Papers on similar topics sit close together. You can search, compare two sets of papers, follow an author's career,
and, on a computer with a WebGPU-capable GPU, click any point on the map (even an empty one) and have a small
language model write about it. The language model runs in your browser. There is no server.

**Open the map: <https://skojaku-idea-atlas.static.hf.space/helios.html>**

[![Demo: how to use the map](media/demo-preview.gif)](media/demo.mp4)

*75-second demo ([demo.mp4](media/demo.mp4)): zoom, colour, search a topic and an author, play the years, pick a paper, draw a box.
The decode scenes are still images from a WebGPU laptop; the recording machine has no WebGPU decode.*


| | |
|---|---|
| Map (web app) | <https://skojaku-idea-atlas.static.hf.space/helios.html> |
| Data and model files | <https://huggingface.co/datasets/skojaku/idea-atlas-data> |
| Code | this repository |
| Method paper | <https://arxiv.org/abs/2609.38374> |
| Project page | <https://skojaku.github.io/doc2lora-embedding/> |

> This is a proof of concept built on a tiny model (LFM3-1.7B). It can make up titles, names and numbers when it
> writes about a point on the map. Check anything it says against the papers.

## The idea in four sentences

1. A *hypernetwork* (a neural network that writes the weights of another network) reads one paper and outputs a small
   set of weights for a language model: a LoRA adapter. This is **Doc2LoRA**.
2. We use those weights as the paper's embedding. One paper gives one set of weights, and one dot on the map.
3. Two papers on the same topic give nearly the same weights, so they land close together on the map.
4. Because the weights can be loaded back into the language model, any point on the map can be turned into text. For
   an empty spot we mix the weights of the papers around it and decode the mixture.

The language model does not see the paper's text when it answers. It answers from the weights only.

## How the map was built

The pipeline has five steps. Each step names the code that does it.

### 1. Choose whose papers to map (`corpus/`)

Network science is spread over physics, sociology, computer science and biology, so deciding paper by paper whether
something "is network science" does not work. We define the field by *people* instead, and keep everything those people
publish, including their non-network work. The map then also shows where the field takes ideas from and sends methods to.

- 128 milestone papers, picked by hand across eras (`corpus/milestones.tsv`; manual record fixes in `corpus/overrides.tsv`).
- The *periphery* is every paper that cites at least two milestones (132k papers).
- An author is *active* if, counting each periphery paper as `1 / number of authors`, they reach 2, and they cite at least 8
  different milestones, in at least 3 different years, over at least 5 periphery papers. Fractional counting matters: a plain
  count lets in co-authors of very large genomics and neuroimaging papers. This selects **8,346 authors**.
- The corpus is all publications of those authors (1,054,942 papers after removing duplicates). OpenAlex sometimes merges
  different people with the same name, so for authors whose papers look mixed we keep only the papers that connect to the
  periphery.
- Validation without human labels: 89% of authors with at least 3 papers in the journal *Network Science* (and two sister
  journals) are selected. Coverage of sociological social-network analysis is weaker: 61% for authors of *Social Networks*.

Source data: OpenAlex (March 2026 snapshot). Scripts `corpus/scripts/00` to `05`; the full write-up is `corpus/NOTE.md`.

### 2. Keep papers that have an abstract (`pipeline/prepare_netsci.py`, `pipeline/subset.py`)

Papers with an abstract and papers with a title only form two separate clouds in the embedding space (the first principal
component is "has abstract", r = 0.92). Mixing them would put unrelated papers side by side, so the map holds only papers with an
abstract. Placeholder abstracts such as "International audience" are removed. This leaves 668,426 papers.

### 3. Embed every paper (`pipeline/embed.py`, `server/lfm3_common.py`)

Each paper goes through the Doc2LoRA hypernetwork. The embedding is the hypernetwork's input to its output head: one
512-number vector for each of 192 active slots in layers 8 to 23 of the language model. Embedding all papers took about 90 minutes
on four GPUs.

### 4. Lay out the map and name the regions (`pipeline/layout.py`, `pipeline/region_labels.py`, `pipeline/region_shorten.py`)

- A nearest-neighbour graph is built on PCA-reduced embeddings, and UMAP draws it in 2-D. (A 2-D Laplacian Eigenmap of this graph
  is degenerate, so it is used only to initialise UMAP.)
- Regions are named by the model itself: it reads papers of a region and writes a short label. Labels appear at three zoom levels
  and give way to paper titles when you zoom in deeper.
- Colour is the primary Scopus field of the paper (or its year).

### 5. Pack it for the browser (`pipeline/package.py`, `pipeline/deploy_space.py`)

The whole atlas is one 5.1 GB zip file (`atlas-netsci.zip`) that the page reads piece by piece with HTTP range requests, so
you only download what you look at. Format: [`docs/package-format.md`](docs/package-format.md). Inside:

- map positions, years, citation counts, titles, abstracts, a word search index and the authors table;
- a compressed code for 334,213 papers (the ones drawn up to zoom level 9, by citations): per-layer PCA to 128 numbers per slot,
  stored as 4-bit integers (about 13.8 KB per paper). Decoding from the compressed code keeps 95% of the abstract-likelihood gain
  and 98 to 99% of the decodes of the exact embedding (`exps/2026-11-25-browser-compress/NOTE.md`).

## How a click on the map becomes text

- **Click a paper:** its compressed code is expanded back to the embedding, the hypernetwork head turns it into LoRA weights, and
  the language model generates with those weights loaded.
- **Click an empty spot:** the 8 papers nearest to the click are found. We solve for weights (summing to 1) that rebuild the click's
  2-D position from theirs, and use the same weights to mix their embeddings. The default allows negative weights, so you can see
  where extrapolation breaks down; an option keeps weights non-negative.
- **Shift-drag a box:** the average embedding of the papers in the box (a random 128 if there are more).
- **Search text:** the text is embedded by the same hypernetwork, placed on the map and decoded like a blank point.

All of this runs on your GPU through ONNX Runtime Web (WebGPU).

## The model

| Part | What it is | Where |
|---|---|---|
| Base language model | LiquidAI **LFM3-1.7B**, int8 weights | downloaded by the page from LiquidAI's repository (`LiquidAI/LFM3-1.7B-ONNX`) |
| Decoder graph | LiquidAI's ONNX graph with a low-rank (LoRA) update added to the MLP down projection of layers 8 to 23 | [`model/decoder_q8*.onnx`](https://huggingface.co/datasets/skojaku/idea-atlas-data/tree/main/model) |
| Hypernetwork head | turns a paper's code into those LoRA weights; PCA basis folded in, 80M to 20M parameters | `model/head*.onnx` |
| Map-chat planner | a small LoRA (rank 16, layers 8 to 23) that turns a sentence like "compare epidemic with brain up to 2010" into map commands | `model/tool_lora.bin` |

The hypernetwork was trained with the Doc2LoRA recipe (stage 3, DPO checkpoint 250) from the project described in the paper. How the
ONNX files were made is in `exps/2026-11-25-browser-onnx/NOTE.md` (`add_lora.py` does the graph surgery; the LoRA effect of the ONNX
decoder matches the PyTorch model, cosine 0.9993). The full PyTorch training checkpoint is not released; only the ONNX files above are public.

The planner was tested on messages written by independent writers who had not seen the planner's rules: 92.2% correct on a blind test
set of 283 messages (`exps/2026-11-27-tool-lora/PLAN_v2.md`).

These model files are derivative works of LFM3-1.7B and are distributed under the LFM Open License v1.0 (see
`LICENSE-LFM`).

## Repository layout

```
web/        the static page: helios.html + helios-app.js (map, chat, how-it-works), model.js (ONNX decode), package.js
            (reads the zip by range), jobs.js, vendored Helios Web renderer (MIT)
pipeline/   prepare_netsci.py, subset.py, embed.py, layout.py, region_*.py, authors_netsci.py, package.py, deploy_space.py
corpus/     how the 8,346 authors and 1.05M papers were chosen (milestones, scripts 00-05, NOTE.md)
server/     lfm3_common.py: load the hypernetwork and embed/decode in PyTorch (used by embed.py)
exps/       measurements behind the design: compression (browser-compress), ONNX export (browser-onnx), planner (tool-lora)
docs/       package-format.md, local-server.md (the earlier server-based version)
media/      demo video and poster
```

## Run it yourself

Using the map needs nothing but a browser. Rebuilding it needs the OpenAlex snapshot, a GPU machine and the Doc2LoRA training
checkpoint, and the scripts still contain the paths of the machine we built it on (`/data2/...`, `scripts/env.sh`), which you
will need to change. Order of the steps:

```bash
# 1. corpus      (corpus/scripts/00..05, see corpus/NOTE.md)
# 2. abstracts   python pipeline/prepare_netsci.py ...; python pipeline/subset.py ...
# 3. embeddings  scripts/embed_all_gpus.sh data/netsci_clean 4
# 4. layout      python pipeline/layout.py --data data/netsci_clean
# 5. package     python pipeline/package.py ...   # see its docstring
#    deploy      python pipeline/deploy_space.py --data skojaku/idea-atlas-data --space skojaku/idea-atlas
```

To serve the page locally, put `web/` behind any static file server and point `web/config.js` at your copy of the data
repository.

## Data and licences

- Paper metadata (titles, abstracts, years, venues, authors, citation counts): OpenAlex, CC0. Abstracts are rebuilt from OpenAlex's
  inverted indexes; their copyright stays with the authors and publishers.
- Model files: LFM Open License v1.0 (see above).
- Helios Web (map renderer): MIT.
- Code in this repository: LFM Open License v1.0, the same licence as the model files (`LICENSE-LFM`). The vendored Helios Web code under `web/vendor/` keeps its own MIT licence.

## Limits

- The small model invents details. Decodes describe the *kind* of work near a point, not facts about a specific paper.
- Coverage follows the author rule. Sociological social-network analysis is under-covered (61% of *Social Networks* authors), and
  some merged-homonym noise remains.
- Only papers with abstracts are mapped; only half of them (the most cited and the coarsest zoom levels) have a code for decoding.
- Decoding needs WebGPU. The map, search and author views work without it.
