# Idea Atlas

An interactive map of a research field built from **Doc2LoRA embeddings**: every paper is
read by the LFM3-1.7B Doc2LoRA hypernetwork, which turns it into a latent that can be
loaded back into the language model as a LoRA adapter. Because the latent is *decodable*,
any point of the map — a paper, a blank spot between papers, or a mix of selected papers —
can be turned back into text.

What you can do in the app (one full-width map; a **How it works** tab explains the method):

- **Pan and zoom** a 2-D map of the field. Points are revealed by zoom level: each region
  first shows its most-cited papers, and more appear as you zoom in. Model-named region
  labels give way to paper titles at deep zoom. Colour = field (legend toggles groups) or
  year (header toggle `Field | Year`).
- **One floating Inspector window** next to the current target (a paper, a blank point or a
  box); it follows pan and zoom, can be dragged loose by its header, or docked as a side
  panel. Preset chips `Topic | Title | Abstract | Questions | Custom…` (default Topic)
  re-decode the same target; results are cached per target and preset. While the server
  works, a thin progress bar and stage line show *Waiting for GPU → Embedding n papers →
  Generating* with elapsed seconds, and the target's ring or box edge pulses.
- **Click a paper**: its title, year, authors (click a name for the author view), abstract
  and links, plus the decode of its own latent.
- **Click empty space** to decode that spot. The map is 2-D but the embedding is not, so a
  blank point is given an embedding by *local linear approximation*: the 8 papers nearest
  the click are found, weights (Σw = 1; negative = extrapolating, or w ≥ 0 with *snap*)
  that rebuild the click from their 2-D positions are solved for, and the same weights mix
  their exact Doc2LoRA latents. "Mixed papers" lists them with their weights (hover a row
  to find it on the map); mixing lines on the map are an option in the settings.
- **Shift-drag a box** to decode the mean latent of the papers inside it (equal weights; a
  random sample of 128 when the box holds more). Everything outside the box is dimmed.
- **Ask** at the bottom of the window talks to the model with the target's LoRA loaded
  (the decode is the first exchange). For a paper, *Answer from* in the settings chooses
  embedding + abstract, abstract only, embedding + title, or embedding only.
- **Search** (one field, scope `Text | Title | Author`): Text is embedded by the same
  hypernetwork, placed on the map and decoded like a blank point (nearest papers in the
  drop-down); Title highlights matching papers (every word, most cited first); Author
  opens the author view.
- **Year pill** (bottom centre, with play) shows the map as it was in a given year.
- **Settings** (gear): layout (UMAP or Laplacian Eigenmaps), density, blank-point mode,
  Answer from, mixing lines. **Esc** closes the window and clears highlights and the
  author view.

## Data

OpenAlex mathematics corpus prepared by `gravity-of-ideas`
(`/data2/projects/gravity-of-ideas/tmp-data/preprocessed/openalex-mathematics`, 2,221,776
papers, 51% with abstracts). `data/` is a symlink to `/data2/projects/idea-atlas/data`
and is not tracked.

| subset | papers | embedding time (4 × RTX 6000 Ada) |
|---|---|---|
| `250k` | the 250k sample of `math_umap_250k.npz` | ~35 min |
| `250k_abs` | its 128,438 papers with an abstract | (copied from `250k`) |
| `all_abs` | all 1,136,421 papers with an abstract | ~2.5 h |

**Only papers with an abstract are mapped.** In the Doc2LoRA space, title-only papers
and papers with abstracts form two separate clouds: on the 250k sample the first
principal component is has-abstract (r = 0.92) and 98% of each paper's 15 nearest
neighbours are in its own group. Removing the direction linearly (or iteratively, INLP)
only brings that to 0.77, and neighbours across the groups barely share a journal
(0.013, against 0.225 within abstract papers and 0.004 by chance). A joint map would
put unrelated papers side by side.

**Layouts.** UMAP is the default. A 2-D Laplacian Eigenmap of this graph is degenerate
(its two eigenvectors trace one arm), so it serves as UMAP's initialisation and stays
available as an alternative view.

## Network-science people atlas

A second atlas, built from every publication of 8,346 authors who are active around 128
network-science milestone papers (corpus from `doc2lora-embedding`,
`exps/2026-11-25-netsci-people-corpus`). It maps the *people* of network science, so it
also contains their non-network work. Colour = primary Scopus/ASJC field.

```bash
python pipeline/prepare_netsci.py --out data/netsci_all/papers.parquet   # 693,435 papers with an abstract
python pipeline/subset.py --src data/netsci_all --dst data/netsci_clean  # 668,426 after placeholder removal
scripts/embed_all_gpus.sh data/netsci_clean 4                            # ~90 min on 4 GPUs
python pipeline/authors_netsci.py --data data/netsci_clean               # author tables (search + trajectories)
scripts/netsci_after_embed.sh                                            # layout + serve on :8765
```

When the data dir has `authors.parquet`, the search field gets an **Author** scope.
Searching a name (accent- and case-insensitive; only the 8,341 selected authors) lists
matching OpenAlex IDs; choosing one veils the map and draws that person's papers coloured
by year (cividis, from the 2nd-percentile year to the last), with a card naming them. The
year pill then becomes the author's slider (with play): papers up to a year, that year's
drawn larger. Author names in a paper's window open the same view.
Set `ATLAS_FIELD` to name the field in the
chat preamble (default "mathematics").

## Pipeline

```bash
source scripts/env.sh                        # conda env idea-atlas, LFM3 DPO-250 checkpoint
python pipeline/prepare.py --subset 250k     # -> data/250k/papers.parquet
scripts/embed_all_gpus.sh data/250k 4        # -> data/250k/emb/shard*.f16  (resumable)
python pipeline/subset.py --src data/250k --dst data/250k_abs   # abstract papers only
python pipeline/layout.py --data data/250k_abs   # -> pca128.npy, knn.npz, layout.npz
python pipeline/subset.py --src data/all_abs --dst data/all_clean   # drop placeholder abstracts
scripts/serve.sh data/all_clean 8765 0   # full map (1.10M papers)           # server on GPU 0, http://localhost:8765
```

From a laptop: `ssh -L 8765:localhost:8765 aster`, then open http://localhost:8765.

### What is stored

- `emb/`: per paper, the hypernetwork's head input `[16 layers, 1, 16 rank slots, 512]`
  averaged over the rank slots → `[16, 512]` fp16 (16 KB/paper; 36 GB for the full corpus).
  Used only for the map and search.
- Decoding always uses the **exact** latents, recomputed from the paper's text on demand
  (~30 ms per paper on GPU, LRU-cached), so the full `[16, 1, 16, 512]` latents never need
  to be stored.

## Layout

```
pipeline/   prepare.py  embed.py  layout.py
server/     app.py (FastAPI)  lfm3_common.py (load / extract / internalize / generate)
web/        index.html  app.js  style.css   (plain canvas, no build step)
scripts/    env.sh  embed_all_gpus.sh  serve.sh  screenshot.py  sse_print.py
```

Model: LFM3-1.7B Doc2LoRA, stage-3 DPO checkpoint-250 (adopted 2026-11-24), from the
`doc2lora-embedding` project.
