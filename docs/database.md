# How we construct the database

Building the atlas database takes an OpenAlex snapshot and turns it into a single 5.1 GB zip file (`atlas-netsci.zip`) that the browser can stream piece by piece.

## 1. Define the field by people, not keywords (`corpus/`)

Network science spans physics, computer science, sociology, and biology, so deciding paper-by-paper whether something "is network science" misses the bigger picture. Instead, we define the field by the **people** who work in it and keep *everything* they publish—including their non-network work, so you can see where the field imports ideas from and exports methods to (`corpus/NOTE.md`).

Starting from the March 2026 OpenAlex snapshot (`corpus/scripts/00`–`05`):

1. **Milestones:** 128 hand-picked milestone papers across eras (`corpus/milestones.tsv`, with manual fixes in `corpus/overrides.tsv`).
2. **Periphery:** All papers citing at least 2 milestones (~132k papers).
3. **Active authors:** Authors who cite at least 8 distinct milestones across at least 3 years and 5 periphery papers, with a fractional periphery count (`sum(1 / n_authors) >= 2`). Fractional counting is essential: plain counts get swamped by co-authors of massive genomics and neuroimaging papers. This selects **8,346 authors**.
4. **Cleanup:** All publications of those authors are pulled (1,054,942 deduplicated papers). Because OpenAlex sometimes merges homonyms, for authors with suspiciously mixed output we keep only papers connected to the periphery via co-authorship or self-citation.
5. **Sanity check:** Without human labels, this rule captures 89% of authors with ≥ 3 papers in *Network Science* and two sister journals (coverage of sociological SNA is lower, at 61% of *Social Networks* authors).

## 2. Keep papers with abstracts (`pipeline/prepare_netsci.py`, `pipeline/subset.py`)

In Doc2LoRA's embedding space, papers with abstracts and title-only papers split into two separate clouds (the first principal component correlates with "has abstract" at *r* = 0.92). To avoid putting unrelated papers side-by-side, we drop title-only records and placeholder abstracts (e.g. `"International audience"`), leaving **668,426 papers**.

## 3. Embed every paper (`pipeline/embed.py`, `server/lfm3_common.py`)

Each paper is passed through the Doc2LoRA hypernetwork on 4 GPUs (~90 minutes total), producing 192 × 512-dimensional slot vectors per paper.

## 4. Lay out the map and name regions (`pipeline/layout.py`, `pipeline/region_*.py`)

- **2D coordinates:** We build a nearest-neighbor graph on PCA-reduced embeddings and run UMAP initialized with a 2D Laplacian Eigenmap.
- **Region labels:** The model itself names the regions at three zoom levels by reading sample papers from each cluster and writing short labels.
- **Colors:** Each paper is colored by its primary Scopus/ASJC field group (or publication year).

## 5. Compress and pack for the browser (`pipeline/package.py`)

To serve 668,426 papers without a backend, everything is packed into `atlas-netsci.zip` ([format spec](package-format.md)):

- **Metadata & search:** 2D positions, years, citation counts, titles, sharded abstracts, an inverted word-search index, and the author table.
- **Compressed codes:** For the top 334,213 papers (drawn up to zoom level 9, ranked by citations), embeddings are projected to 128 PCA coordinates per slot and quantized to 4-bit integers (**13.8 KB per paper**, 4.62 GB total).
- **Morton-order streaming:** Papers and codes are sorted along a Z-order (Morton) space-filling curve so spatial neighbors sit next to each other in the zip. The browser uses HTTP `Range` requests to fetch only the shards and codes for the region you are looking at.
