"""semaxis.bin: what the browser needs to score every map point on a semantic axis (SemAxis).

SemAxis (An, Kwak & Ahn 2018): an axis is a = mean(embeddings of the positive pole texts)
- mean(embeddings of the negative pole texts); a point's score is cos(e, a), e its embedding. The page
embeds the pole texts itself (model.js: the decoder's hidden states + encoder.onnx). For the points it
needs their embeddings, which are too large to ship (668k x 8192), so this file holds a PCA of them:

    e ~ mu + W z,   z = W^T (e - mu)   (W: 8192 x K, orthonormal columns)
    e . a ~ mu . a + z . (W^T a)        cos(e, a) = (e . a) / (|e| |a|), with the exact |e| stored

K = 256 with int8 z: on the network-science atlas (668k papers, 4 test axes from short pole texts) the
scores correlate 0.983 with the exact ones (K = 128: 0.949; K = 512: 0.992).

Layout (little-endian):
    "SAX1", u32 header length H, H bytes of JSON header, zero padding to a multiple of 4
    mean        f32 [8192]
    components  f16 [8192, K]   (row d = W[d, :])
    norm        f32 [N]         |e| of every point (0: no embedding; such a point gets no score)
    scale       f32 [N]         z = int8 code * scale
    codes       i8  [N, K]
Header: {format: "semaxis", version: 1, n, k, dim, pool, quant, created, source, check}
pool says which embedding the points carry, so the page pools the pole texts the same way:
    "active": per layer, the mean of the active slots (16 for layers 8-15, 8 for 16-23)   (QQQ)
    "all":    per layer, the mean of all 16 slots                                        (network science)

Point i of the file is point i of the atlas package (row i of the package's papers.parquet).

    python semaxis_pack.py --papers PAPERS.parquet --npz ITEMS.npz --npz-keys item_keys --npz-vectors embeddings \
        --key-col id --pool active --out OUT/atlas-qqq.semaxis.bin
    python semaxis_pack.py --papers PAPERS.parquet --shards DATA/emb --pool all --out OUT/atlas-netsci.semaxis.bin
"""
import argparse
import json
import struct
import time
from pathlib import Path

import numpy as np
import pandas as pd
import torch

DIM = 8192


def load_npz(a, n):
    papers = pd.read_parquet(a.papers, columns=[a.key_col])
    z = np.load(a.npz, allow_pickle=False)
    pos = {str(k): i for i, k in enumerate(z[a.npz_keys])}
    rows = np.array([pos.get(str(k), -1) for k in papers[a.key_col]])
    assert (rows >= 0).all(), f"{(rows < 0).sum()} points have no embedding row"
    X = z[a.npz_vectors][rows].astype(np.float32)
    return torch.from_numpy(X)


def load_shards(a, n):
    X = torch.full((n, DIM), float("nan"), dtype=torch.float16)
    for f in sorted(Path(a.shards).glob("shard*of*.f16")):
        idx = np.load(str(f).replace(".f16", ".idx.npy"))
        mm = np.memmap(f, np.float16, "r", shape=(len(idx), DIM))
        for s in range(0, len(idx), 50000):
            X[torch.from_numpy(idx[s:s + 50000].astype(np.int64))] = torch.from_numpy(np.asarray(mm[s:s + 50000]))
    return X


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--papers", required=True, help="the package's papers.parquet (row i = point i)")
    ap.add_argument("--npz", help="embeddings in one npz (keys + vectors)")
    ap.add_argument("--npz-keys", default="item_keys")
    ap.add_argument("--npz-vectors", default="embeddings")
    ap.add_argument("--key-col", default="id")
    ap.add_argument("--shards", help="folder with shard*of*.f16 + shard*of*.idx.npy (row = papers idx)")
    ap.add_argument("--pool", required=True, choices=["active", "all"])
    ap.add_argument("--k", type=int, default=256)
    ap.add_argument("--fit", type=int, default=300000, help="points the PCA is fitted on (random sample)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    n = len(pd.read_parquet(a.papers, columns=[a.key_col if a.npz else "idx"]))
    X = load_npz(a, n) if a.npz else load_shards(a, n)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    ok = torch.isfinite(X.float()).all(1)
    print(f"{n} points, {int(ok.sum())} with an embedding, pool={a.pool}, K={a.k}, on {dev}")
    good = torch.nonzero(ok).flatten()
    g = torch.Generator().manual_seed(0)
    fit = good[torch.randperm(len(good), generator=g)[:a.fit]]
    Xf = X[fit].to(dev).float()
    mu = Xf.mean(0)
    C = (Xf - mu).T @ (Xf - mu)
    evals, evecs = torch.linalg.eigh(C.double())
    K = min(a.k, len(fit) - 1)
    W = evecs[:, -K:].flip(1).float()                                 # top K, largest first
    var = (evals[-K:].sum() / evals.clamp_min(0).sum()).item()
    del Xf, C
    norm = torch.zeros(n)
    scale = torch.zeros(n)
    codes = torch.zeros((n, K), dtype=torch.int8)
    for s in range(0, n, 100000):
        x = X[s:s + 100000].to(dev).float()
        m = torch.isfinite(x).all(1)
        x = torch.nan_to_num(x)
        z = (x - mu) @ W
        sc = z.abs().amax(1).clamp_min(1e-12) / 127
        norm[s:s + 100000] = torch.where(m, x.norm(dim=1), 0).cpu()
        scale[s:s + 100000] = torch.where(m, sc, 0).cpu()
        codes[s:s + 100000] = torch.where(m[:, None], (z / sc[:, None]).round().clamp(-127, 127), 0).to(torch.int8).cpu()
    # check: random axes between pairs of point groups (differences of means of 4 random points each)
    Wq = W.half().float()
    rs = []
    for t in range(8):
        pi = good[torch.randperm(len(good), generator=g)[:8]]
        ax = (X[pi[:4]].float().mean(0) - X[pi[4:]].float().mean(0)).to(dev)
        sub = good[torch.randperm(len(good), generator=g)[:100000]]
        xs = X[sub].to(dev).float()
        ex = (xs @ ax) / xs.norm(dim=1)
        apx = (mu @ ax + (codes[sub].to(dev).float() * scale[sub].to(dev)[:, None]) @ (Wq.T @ ax)) / norm[sub].to(dev)
        rs.append(torch.corrcoef(torch.stack([ex, apx]))[0, 1].item())
    check = dict(explained_variance=round(var, 4), pearson_random_axes_mean=round(float(np.mean(rs)), 4),
                 pearson_random_axes_min=round(float(np.min(rs)), 4))
    print("check:", check)
    head = json.dumps(dict(format="semaxis", version=1, n=n, k=K, dim=DIM, pool=a.pool, quant="int8 per point",
                           created=time.strftime("%Y-%m-%d"), source=str(a.npz or a.shards), check=check)).encode()
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp")
    with open(tmp, "wb") as f:
        f.write(b"SAX1" + struct.pack("<I", len(head)) + head + b"\0" * (-(8 + len(head)) % 4))
        f.write(mu.cpu().numpy().astype("<f4").tobytes())
        f.write(W.cpu().numpy().astype("<f2").tobytes())
        f.write(norm.numpy().astype("<f4").tobytes())
        f.write(scale.numpy().astype("<f4").tobytes())
        f.write(codes.numpy().tobytes())
    tmp.rename(out)
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
