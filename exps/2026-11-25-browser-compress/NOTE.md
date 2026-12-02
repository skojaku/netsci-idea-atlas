# Browser (WebGPU) atlas: how small can the decode path get? (2026-11-25)

Question (user): serve the atlas as static files and run decoding in the viewer's browser GPU.
All 1,095,065 mapped papers should be in it; the abstracts and the checkpoint may be public.
Before building anything: how far can the per-paper latents and the LFM3 weights be compressed
without losing decode quality?

Plan (agreed in chat): ship per-paper codes of a per-layer slot PCA (decision 24 of
`doc2lora-embedding/exps/2026-11-19-lfm3-train/PLAN.md`: 128 of 512 dims per slot kept NLL 2.70
vs 2.67), fold the PCA basis into the hypernet head, drop the slots of the layers that need none
(decision 25: layers 14 and 23), and quantise the codes and the base model.

Measurements
1. **fold**: is head(mu + U c) == head(mu) + (head U) c exact with the real head weights?
2. **latents**: slot PCA d = 32/64/128 (basis fitted on the atlas vs on decision 24's fw/sci docs),
   per-layer dims from decision 25, layers 14/23 zero vs mean, int8 / int4 codes.
3. **base**: LFM3 base weights fake-quantised (round to nearest) to int8 per output channel and
   int4 in groups of 32 (ONNX MatMulNBits-like); LoRA and hypernet head untouched.

Metrics (teacher-forced NLL; "kept" = share of the exact model's gain over no document):
`qa` answer NLL on 100 ds_0999 QA docs (decision 24's nll_check); `abs` NLL of the paper's own
abstract under the atlas "abstract" decode prompt (150 held-out atlas papers); `ref` NLL of the
exact model's greedy decode (160 tokens) under the variant, for single papers, 50 box means
(a paper + its 15 high-D neighbours) and 50 blank map points (server's affine LLE weights, k=8).

Code: `measure.py` (subcommands in its docstring). Data: `data/browser_compress/` (untracked),
decision-24 inputs copied from GCS to `data/compress_d24/`.

## Results

Run 2026-11-25 on aster (GPUs 1-3, ~25 min in all). Raw table: `data/browser_compress/results.md`
(copied below). Cells: mean NLL (median share of the exact model's gain over no document kept).

**1. Folding is exact.** head(mu + U c) vs head(mu) + (head U) c with the real head (fp32): relative
error 5e-7 (d = 128 and 64); 2.8e-4 with the folded weights in fp16. Folded head d = 128: 20.1M
parameters (40 MB fp16) instead of 79.7M. The reconstructed slot is not unit length (mean |norm - 1|
0.03 at d = 128) and re-normalising helps (slot128 without renorm: qa 2.891 vs 2.840, abs 2.179 vs
2.144). Since U has orthonormal columns, ||mu + U c||^2 = ||mu||^2 + 2 (U^T mu).c + ||c||^2, so the
renorm is one scalar per slot computable from the code, and head(z / ||z||) = head(z) / ||z|| keeps the
fold exact (algebra; not run separately).

**2. Latents: uniform slot PCA 128 is the floor; per-layer trimming from decision 25 hurts here.**
- slot128 with the atlas-fitted basis keeps 95% (abstract NLL 2.144 vs 2.092 exact) and 98-99% on
  the reference decodes of papers, box means and blank points. The decision-24 basis (fw/sci docs)
  is better on QA (2.702, as in decision 24) but worse on the atlas (abs 2.179, 91%): fit the basis
  on the atlas.
- int8 codes cost nothing (2.143); int4 codes (groups of 32) almost nothing (2.154, 94%).
- Zeroing layers 14 and 23 (21,504 numbers): abs 2.159 but reference decodes drop to 93-95%; mean
  instead of zero is worse (abs 2.299). Decision 25's "no document slots needed" (QA NLL on fw docs)
  does not carry over to decoding atlas papers. Per-layer dims (alloc A, 16,128): 69%; uniform 64:
  51%; 32: below no document. Dims per slot, not layers, are the binding constraint.

**3. Base model: int8 is lossless; int4 keeps the content but changes the wording.**
- int8 (per channel): exact latents qa 2.672 / abs 2.081 / ref 0.790 vs bf16 2.661 / 2.092 / 0.791.
- int4 (RTN, groups of 32): qa 2.648 and abs 2.092 unchanged, gains over no document the same, but
  the NLL of the bf16 decodes rises 0.79 -> 0.97: the int4 model writes different text. Greedy
  examples (`data/browser_compress/examples_*.json`): same topic in every case, different
  continuations after the first clause (int8 also diverges, less). Better int4 (GPTQ / AWQ) would
  shrink the drift.
- Browser setting (slot128 int8 codes on an int8 base): 95% / 98-99%, same as on bf16.

**Recommended browser package:** codes = slot PCA 128 per slot, int8 (24,576 B + 384 B of fp16 scales
per paper; 27 GB for all 1,095,065 papers, fetched per map tile on demand; int4 codes: ~15 GB);
folded head 40 MB fp16 + per-slot renorm; LFM3 base int8 (~1.8 GB) or int4 (~1.0 GB, wording drifts).


## base bf16

| variant | code | qa:qa | single:abs | single:ref | box:ref | blank:ref |
|---|---|---|---|---|---|---|
| exact | 98304 | 2.661 (100%) | 2.092 (100%) | 0.791 (100%) | 0.848 (100%) | 0.864 (100%) |
| atlas_slot512_norenorm | 98304 | 2.661 (100%) | 2.092 (100%) | 0.791 (100%) | 0.849 (100%) | 0.864 (100%) |
| atlas_slot128 | 24576 | 2.840 (95%) | 2.144 (95%) | 0.817 (98%) | 0.854 (99%) | 0.875 (99%) |
| atlas_slot128_int8 | 24576 | 2.846 (96%) | 2.143 (95%) | 0.818 (98%) | 0.854 (99%) | 0.876 (99%) |
| d24_slot128 | 24576 | 2.702 (99%) | 2.179 (91%) | 0.830 (97%) | 0.862 (98%) | 0.883 (98%) |
| atlas_slot128_int4 | 24576 | 2.844 (96%) | 2.154 (94%) | 0.828 (98%) | 0.853 (99%) | 0.877 (99%) |
| atlas_slot128_norenorm | 24576 | 2.891 (94%) | 2.179 (92%) | 0.818 (98%) | 0.852 (100%) | 0.872 (99%) |
| atlas_alloc_c_zero | 21504 | 2.758 (94%) | 2.159 (94%) | 0.893 (93%) | 0.898 (95%) | 0.916 (95%) |
| atlas_alloc_c_mean | 21504 | 2.942 (92%) | 2.299 (80%) | 0.884 (93%) | 0.879 (97%) | 0.901 (96%) |
| atlas_alloc_a | 16128 | 3.148 (76%) | 2.418 (69%) | 1.060 (81%) | 0.941 (90%) | 0.980 (88%) |
| atlas_alloc_a_int4 | 16128 | 3.171 (76%) | 2.432 (68%) | 1.072 (80%) | 0.940 (90%) | 0.981 (88%) |
| atlas_alloc_a_int8 | 16128 | 3.149 (76%) | 2.418 (69%) | 1.060 (81%) | 0.941 (90%) | 0.980 (88%) |
| atlas_slot64 | 12288 | 4.012 (48%) | 2.590 (51%) | 1.081 (80%) | 0.929 (93%) | 0.968 (90%) |
| d24_slot64 | 12288 | 3.295 (69%) | 2.733 (36%) | 1.217 (69%) | 1.048 (79%) | 1.084 (78%) |
| atlas_alloc_b | 8064 | 4.453 (19%) | 2.893 (22%) | 1.362 (60%) | 1.040 (81%) | 1.085 (79%) |
| atlas_slot32 | 6144 | 5.528 (-42%) | 3.236 (-11%) | 1.492 (51%) | 1.085 (77%) | 1.140 (74%) |
| d24_slot32 | 6144 | 4.328 (4%) | 3.568 (-45%) | 1.774 (30%) | 1.395 (42%) | 1.423 (42%) |
| mean | 0 | 7.019 (-108%) | 4.046 (-90%) | 2.197 (-2%) | 1.601 (21%) | 1.584 (32%) |
| nodoc | 0 | 3.844 (0%) | 3.141 (0%) | 2.171 (0%) | 1.769 (0%) | 1.811 (0%) |

## base int4

| variant | code | qa:qa | single:abs | single:ref | box:ref | blank:ref |
|---|---|---|---|---|---|---|
| exact | 98304 | 2.648 (100%) | 2.092 (100%) | 0.967 (100%) | 1.024 (100%) | 1.060 (100%) |
| atlas_slot128_fp16 | 24576 | 2.843 (93%) | 2.148 (95%) | 0.995 (98%) | 1.032 (99%) | 1.074 (98%) |
| atlas_slot128_int8 | 24576 | 2.844 (93%) | 2.148 (95%) | 0.994 (98%) | 1.032 (99%) | 1.074 (98%) |
| atlas_alloc_a_fp16 | 16128 | 3.168 (76%) | 2.428 (70%) | 1.224 (82%) | 1.111 (90%) | 1.166 (89%) |
| atlas_alloc_a_int8 | 16128 | 3.167 (76%) | 2.429 (70%) | 1.224 (82%) | 1.110 (90%) | 1.167 (89%) |
| nodoc | 0 | 4.124 (0%) | 3.231 (0%) | 2.310 (0%) | 1.899 (0%) | 1.946 (0%) |

## base int8

| variant | code | qa:qa | single:abs | single:ref | box:ref | blank:ref |
|---|---|---|---|---|---|---|
| exact | 98304 | 2.672 (100%) | 2.081 (100%) | 0.790 (100%) | 0.847 (100%) | 0.861 (100%) |
| atlas_slot128_fp16 | 24576 | 2.852 (96%) | 2.132 (95%) | 0.817 (98%) | 0.853 (99%) | 0.873 (99%) |
| atlas_slot128_int8 | 24576 | 2.855 (95%) | 2.133 (95%) | 0.817 (98%) | 0.853 (99%) | 0.873 (99%) |
| atlas_alloc_a_fp16 | 16128 | 3.158 (76%) | 2.410 (69%) | 1.061 (81%) | 0.942 (90%) | 0.978 (88%) |
| atlas_alloc_a_int8 | 16128 | 3.161 (76%) | 2.410 (68%) | 1.061 (81%) | 0.941 (90%) | 0.979 (88%) |
| nodoc | 0 | 3.826 (0%) | 3.130 (0%) | 2.171 (0%) | 1.769 (0%) | 1.811 (0%) |

cells: mean NLL (median share of the exact model's gain over no-document kept)

## Decision (user, 2026-11-25)

LFM3 base in **int8** for the browser package (int4 rejected: content kept but wording drifts).

## RVQ instead of per-paper codes (user question, 2026-11-25)

Residual vector quantisation of the slot PCA 128 codes: per layer M codebooks of 256 vectors
(k-means on the residuals of the 8,000 fit papers), a slot = M one-byte indices.
Training residual energy after 4 / 8 / 16 stages: ~0.37 / 0.26 / 0.16.

| variant | bytes per paper | qa | abs (single) | ref single | ref box | ref blank |
|---|---|---|---|---|---|---|
| slot128 int8 | 24,576 | 96% | 95% | 98% | 99% | 99% |
| RVQ 16 stages | 3,072 | 64% | 63% | 85% | 95% | 92% |
| RVQ 8 | 1,536 | 28% | 37% | 72% | 90% | 87% |
| RVQ 4 | 768 | -15% | 4% | 56% | 83% | 80% |

RVQ loses the details of single papers (abstract NLL keeps 63% at 3 KB) but blends of many papers
(box means, blank points) hold up (92-95% at 3 KB): averaging needs less per-paper detail.
Codebooks fitted on only 8,000 papers (64k-128k slot vectors per layer); more fit papers or
bigger codebooks (K = 4096) are untested.

## Anchors (user idea, 2026-11-25): decode blends from a subset of papers

`anchors.py`. Every paper keeps its 2-D position; only anchors carry a decoding code. 50 blank clicks
(affine LLE over the 8 nearest anchors instead of the 8 nearest papers) and 50 boxes (a disc of the
300 papers nearest a random paper; mean of the anchors inside vs mean of all 300). Reference = the
all-paper exact decode; kept = share of its gain over no document.

| variant | anchors | blank: NLL (kept) | box: NLL (kept) | box: anchors used |
|---|---|---|---|---|
| all_exact | all | 0.856 (100%) | 0.853 (100%) | 300 |
| all_int8 | all | 0.865 (99%) | 0.857 (100%) | 300 |
| lod7_exact | 38065 | 1.323 (52%) | 1.167 (66%) | 8 |
| lod7_int8 | 38065 | 1.330 (51%) | 1.170 (67%) | 8 |
| lod8_exact | 140150 | 1.303 (58%) | 0.945 (92%) | 31 |
| lod8_int8 | 140150 | 1.308 (57%) | 0.948 (91%) | 31 |
| rand7_exact | 38065 | 1.353 (51%) | 0.991 (87%) | 10 |
| rand7_int8 | 38065 | 1.361 (51%) | 0.994 (87%) | 10 |
| rand8_exact | 140150 | 1.293 (59%) | 0.888 (96%) | 39 |
| rand8_int8 | 140150 | 1.297 (58%) | 0.891 (96%) | 39 |
| nodoc | all | 1.811 (0%) | 1.723 (0%) | 0 |

cells: mean NLL of the reference decode (median share of the all-paper exact gain over no document kept)
- **Boxes work with anchors** if the anchors are a random sample: 13% random anchors (~39 per box)
  keep 96%, 3.5% (~10 per box) 87%. The map's own level-of-detail anchors (most cited per cell) are
  worse at the same size (92% / 66%): a box mean wants an unbiased sample, not the famous papers.
- **Blank points do not**: 51-59% even with 13% anchors. The server's blank-point decode is a blend
  of the 8 papers right next to the click; the nearest anchors are several times farther away and
  give a different, coarser blend.
- int8 codes cost ~nothing on top (<= 1 point).
- Implication: blank points need the latents of the actual nearest papers -> encode those 8 papers
  from their text in the browser (the text ships anyway), or ship codes for every paper.

## Codes for only part of the papers (user idea: halve the package; neighbours need not be exact), int4 codes

`ANCHOR_TAG=2 anchors.py`: sets rand50 / rand25 / lod9 (map level <= 9 = every point drawn up to zoom 9, 42%);
50 single clicks, 50 blank points, 50 boxes. Reference metric as before:

| variant | anchors | single: NLL (kept) | blank: NLL (kept) | box: NLL (kept) | box: anchors used |
|---|---|---|---|---|---|
| all_exact | all | 0.815 (100%) | 0.856 (100%) | 0.853 (100%) | 300 |
| all_int4 | all | 0.850 (98%) | 0.867 (99%) | 0.856 (100%) | 300 |
| rand50_exact | 547532 | 1.377 (100%) | 1.156 (74%) | 0.858 (99%) | 149 |
| rand50_int4 | 547532 | 1.399 (96%) | 1.161 (74%) | 0.861 (99%) | 149 |
| rand25_exact | 273766 | 1.747 (17%) | 1.245 (60%) | 0.871 (98%) | 77 |
| rand25_int4 | 273766 | 1.760 (16%) | 1.247 (61%) | 0.874 (98%) | 77 |
| lod9_exact | 462527 | 1.554 (28%) | 1.152 (71%) | 0.873 (98%) | 108 |
| lod9_int4 | 462527 | 1.570 (29%) | 1.158 (70%) | 0.874 (98%) | 108 |
| nodoc | all | 2.228 (0%) | 1.811 (0%) | 1.723 (0%) | 0 |

cells: mean NLL of the reference decode (median share of the all-paper exact gain over no document kept)
Clicked papers without a code (decoded from the 8 nearest coded papers): kept 7-12% of the reference.
Reference-free check (`anchors.py local`, NLL of real abstracts under the decode's adapter):
- uncoded single paper, its own abstract: neighbour blend 4.1-4.2 vs no document 3.26 vs its own code
  2.12 -> a neighbour blend is WORSE than nothing for a specific paper (it describes another topic).
- blank point, abstracts of the 8 papers around it: all-paper blend 3.77, rand50 3.91, lod9 3.94,
  rand25 4.01, no document 3.23 -> blends do not predict individual abstracts (they describe a mix),
  anchor blends slightly less local than all-paper blends; the metric is not decisive for blends.

Reading:
- Boxes: any half/quarter set is fine (98-99%).
- Blank points: 70-74% of the all-paper decode; neighbours are farther, the blend shifts.
- A paper without a code must not be "decoded" from neighbours. Its text is in the package: show it,
  and chat with the text in context (no code needed).
- lod9 is the natural half: every point visible up to zoom 9 has a code; uncoded papers only appear
  at the deepest zooms. Size with int4 codes: math 462k x ~13 KB = ~6 GB, netsci ~3.6 GB.
