"""Make a dataset of only the papers that have an abstract, re-indexed, with their
already-computed compact embeddings copied over.

Why: in the Doc2LoRA space, title-only papers and papers with abstracts form two
separate clouds (the first principal component is has-abstract, r = 0.92; 98% of
15-NN stay inside their own group). Cross-group neighbours barely share a journal
(0.013 vs 0.225 within abstract papers; chance 0.004), so mixing the two on one map
puts unrelated papers side by side. The map is therefore built from abstract papers.

Placeholder abstracts are dropped too (--clean, default on). About 3.6% of the
"abstracts" are publisher boilerplate ("International audience", "An abstract is not
available for this content...", "Peer reviewed", "First page") or duplicate records.
They form tight near-duplicate cliques in the kNN graph, which is what the Laplacian
Eigenmap's leading eigenvectors lock onto, and they clutter UMAP and search. Rule, on
the first 300 characters (case-folded): shared by >= 3 papers -> placeholder, drop all;
shared by exactly 2 -> duplicate record, keep the first; shorter than 100 chars -> drop.

    python pipeline/subset.py --src data/250k --dst data/250k_abs
    python pipeline/subset.py --src data/all_abs --dst data/all_clean
"""
import argparse
import glob
from pathlib import Path

import numpy as np
import pandas as pd

L, D = 16, 512


def placeholder_mask(abstracts, min_len=100):
    a = abstracts.str.strip().str.lower().str[:300]
    n = a.map(a.value_counts())
    return ((n >= 3) | ((n == 2) & a.duplicated(keep="first")) | (abstracts.str.len() < min_len)).to_numpy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default="data/250k")
    ap.add_argument("--dst", default="data/250k_abs")
    ap.add_argument("--no-clean", action="store_true", help="keep placeholder abstracts")
    a = ap.parse_args()
    src, dst = Path(a.src), Path(a.dst)
    P = pd.read_parquet(src / "papers.parquet")
    keep = P.abstract.str.len().to_numpy() > 0
    if not a.no_clean:
        keep &= ~placeholder_mask(P.abstract)
    Q = P[keep].reset_index(drop=True)
    old_idx = Q.idx.to_numpy()
    Q["idx"] = np.arange(len(Q))
    (dst / "emb").mkdir(parents=True, exist_ok=True)
    Q.to_parquet(dst / "papers.parquet", index=False)
    shards = sorted(glob.glob(str(src / "emb/shard*of*.f16")))
    if not shards:
        print(f"{len(Q)} papers -> {dst} (no embeddings to copy)")
        return
    pos = np.full(len(P), -1)
    pos[old_idx] = np.arange(len(Q))
    out = np.memmap(dst / "emb/shard0of1.f16", dtype=np.float16, mode="w+", shape=(len(Q), L, D))
    have = np.zeros(len(Q), bool)
    for fe in shards:
        stem = fe[:-4]
        idx, done = np.load(stem + ".idx.npy"), np.load(stem + ".done.npy")
        mm = np.memmap(fe, dtype=np.float16, mode="r", shape=(len(idx), L, D))
        rows = np.flatnonzero(done & (pos[idx] >= 0))
        out[pos[idx[rows]]] = mm[rows]
        have[pos[idx[rows]]] = True
    out.flush()
    np.save(dst / "emb/shard0of1.idx.npy", np.arange(len(Q)))
    np.save(dst / "emb/shard0of1.done.npy", have)
    print(f"{len(Q)} papers -> {dst}; embeddings copied for {have.sum()}")


if __name__ == "__main__":
    main()
