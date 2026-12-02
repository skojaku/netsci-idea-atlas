# Idea Atlas package format (v1)

One zip file per field ("atlas package"). The app is a single static page; a package is opened from
a local file (read with `File.slice`, nothing is unpacked) or from a URL (read with HTTP Range
requests). Only the parts needed are read. The model (LFM3 ONNX + hypernet head) is shared by all
packages and is not inside them.

Built by `pipeline/package.py` (see its docstring). Design and measurements:
`exps/2026-11-25-browser-compress/NOTE.md`, `exps/2026-11-25-browser-onnx/NOTE.md`.

## Entries

All arrays are little-endian. `N` = number of papers; paper `i` is row `i` of the source data.
Compressed entries use zip's deflate (decompress with `DecompressionStream("deflate-raw")`);
`codes.bin` and `basis.bin` are stored uncompressed so they can be read by byte range.

| entry | compression | content |
|---|---|---|
| `manifest.json` | deflate | format, version, field, counts, layouts, subfield names, model, code layout, sources |
| `points.bin` | deflate | `N` records of 12 bytes: x f32, y f32 (UMAP layout), level u8 (first zoom at which the point is drawn), subfield u8, year u16 |
| `cites.bin` | deflate | `N` × u32 citation counts (sorting search hits) |
| `titles.json` | deflate | `N` titles (keyword search runs on these in memory) |
| `order.bin` | deflate | `N` × i32: the paper's rank in Morton (Z-curve) order of its map position |
| `text/NNNNN.json` | deflate | papers of Morton ranks `NNNNN*S ... NNNNN*S+S-1` (`S` = `manifest.text_shard_size`), in rank order: `{t, a, y, j, d, o, s}` = title, abstract, year, journal, doi, OpenAlex id, subfield |
| `titles/NNNNN.json` | deflate | `[title, journal]` of Morton ranks `NNNNN*T ...` (`T` = `manifest.title_shard_size`, 2048, ~70 KB): map labels and tooltips (optional; without it they come from `text/`) |
| `code_row.bin` | deflate | `N` × i32: the paper's row in `codes.bin`, or -1 (no code) |
| `codes.bin` | stored | one row per coded paper, in Morton order (neighbours on the map are close in the file) |
| `basis.bin` | stored | per-layer slot PCA: mean f32 `[16, 512]`, then basis f32 `[16, 512, D]` (columns by decreasing variance) |
| `regions.json` | deflate | model-named regions of the map at three zoom levels (optional) |
| `authors.json`, `paper_authors.bin` | deflate | author table and (paper, author) i32 pairs (optional) |
| `NOTICE.txt` | deflate | data sources and licences |

## Codes

A paper's Doc2LoRA embedding is the hypernet head input: 192 active slots (layers 8-15: 16 slots,
16-23: 8), each a unit vector of 512 numbers. A code keeps `D = 128` per-layer PCA coordinates per
slot (`c = (z - mean[l]) @ basis[l]`), quantised to int4 in groups of 32 with an fp16 scale:

    row = 768 fp16 scales (1,536 bytes) + 24,576 int4 values packed two per byte, low nibble first
          (12,288 bytes) = 13,824 bytes;  value = (nibble - 8) * scale

Decoding a paper: `z = normalize(mean[l] + basis[l] @ c)` per slot. A blend (blank point, box) is
the weighted sum of the papers' `z` (no re-normalisation), then the hypernet head -> LoRA A/B for
layers 8-23 -> the ONNX decoder.

A package may code only part of the papers: those drawn at the coarsest zooms (by `level`, then most
cited), `manifest.code_fraction` of them (0.5 by default). A paper without a code is never decoded
from its neighbours (measured: worse than no document); the app shows its text and chats with the
text in context.

## First package (2026-11-26)

`data/pkg_netsci/atlas-netsci.zip`, network science (people): 668,426 papers, 334,213 coded (all
papers drawn up to zoom level 9, by citations), 5.12 GB: codes 4.62 GB, text 295 MB (327 shards),
search index 165 MB (256 shards of ~0.64 MB; 2.67M terms: words + 0.9M word pairs), titles 22 MB,
the rest < 20 MB. `package.py verify`: text lookups through `order.bin` right; codes read by byte
range from the zip decode to slot cosine 0.96 with the exact latents (int4, 128 dims). Build time
on aster: codes 50 min on 4 GPUs, index 2 min, zip 1.5 min.

Rebuilt the same day with text shards of 512 papers (~230 KB, was 2,048 / 1 MB) and title shards: a
zoomed view's labels read 0.2 MB instead of 4.9 MB (5.14 GB in total).

## Every paper coded (2026-11-28)

`data/pkg_netsci_full/atlas-netsci.zip`: the same 668,426 papers, all with a code
(`code_fraction` 1.0), 9.76 GB (codes 9.24 GB). The other 334,213 papers were coded with the same
PCA basis (`data/pkg_netsci_rest`, 46 min on 4 GPUs) and the two code files merged in Morton order
(`scripts/merge_codes.py data`); text, search index and layout are unchanged. `package.py verify`:
slot cosine 0.961 (min 0.946) over 20 papers. A new package is built in one go with
`select --frac 1.0`. The 5.14 GB package stays in `data/pkg_netsci`.
