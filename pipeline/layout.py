"""2-D map of the embedded papers.

1. Assemble the compact [16, 512] vectors, centre them, and reduce to 128 dims with PCA
   (covariance accumulated in chunks, so it scales to the full 2.2M corpus).
2. Cosine k-nearest-neighbour graph on the PCA vectors (faiss).
3. Laplacian Eigenmaps: the 2 smallest non-trivial eigenvectors of the normalised graph
   Laplacian. A tiny uniform "teleport" weight keeps the graph connected so isolated
   components do not take over the bottom of the spectrum.
4. UMAP started from the Laplacian Eigenmaps coordinates, as an alternative layout
   (same neighbourhoods, less crowding). The server's inverse map works on either.
5. Level of detail: for zoom level z the map is cut into 2^z x 2^z cells and each cell
   reveals its most-cited papers first; a point's `level` is the first zoom at which it
   is shown.

    python pipeline/layout.py --data data/250k
"""
import argparse
import glob
from pathlib import Path

import faiss
import numpy as np
import pandas as pd
import scipy.sparse as sp
import torch
from scipy.sparse.linalg import eigsh

L, D, PCA_DIM = 16, 512, 128


def load_compact(d):
    n = len(pd.read_parquet(d / "papers.parquet", columns=["idx"]))
    X = np.zeros((n, L * D), np.float16)
    have = np.zeros(n, bool)
    for fe in sorted(glob.glob(str(d / "emb/shard*of*.f16"))):
        stem = fe[:-4]
        idx = np.load(stem + ".idx.npy")
        done = np.load(stem + ".done.npy")
        mm = np.memmap(fe, dtype=np.float16, mode="r", shape=(len(idx), L * D))
        X[idx[done]] = mm[done]
        have[idx[done]] = True
    return X, have


def pca(X, dim, dev="cuda", chunk=50_000):
    mu = torch.zeros(X.shape[1], dtype=torch.float64, device=dev)
    for i in range(0, len(X), chunk):
        mu += torch.from_numpy(X[i:i + chunk]).to(dev).double().sum(0)
    mu /= len(X)
    C = torch.zeros(X.shape[1], X.shape[1], dtype=torch.float64, device=dev)
    for i in range(0, len(X), chunk):
        x = torch.from_numpy(X[i:i + chunk]).to(dev).double() - mu
        C += x.T @ x
    evals, evecs = torch.linalg.eigh(C / len(X))
    W = evecs[:, -dim:].flip(1).float()
    Z = np.concatenate([((torch.from_numpy(X[i:i + chunk]).to(dev).float() - mu.float()) @ W).cpu().numpy()
                        for i in range(0, len(X), chunk)])
    ev = evals.flip(0).cpu().numpy()
    print(f"PCA {dim}: explained {ev[:dim].sum() / ev.sum():.3f}", flush=True)
    return Z, mu.float().cpu().numpy(), W.cpu().numpy()


def knn(Z, k):
    Zn = Z / np.linalg.norm(Z, axis=1, keepdims=True)
    Zn = np.ascontiguousarray(Zn, dtype=np.float32)
    if len(Zn) <= 400_000:
        index = faiss.IndexFlatIP(Zn.shape[1])
    else:
        index = faiss.IndexHNSWFlat(Zn.shape[1], 32, faiss.METRIC_INNER_PRODUCT)
        index.hnsw.efSearch = 128
    index.add(Zn)
    sim, nb = index.search(Zn, k + 1)
    return sim[:, 1:], nb[:, 1:]


def laplacian_eigenmaps(sim, nb, dim=2, teleport_frac=1e-3):
    n, k = nb.shape
    dist = np.clip(1 - sim, 0, None)
    sigma = np.median(dist[:, -1]) + 1e-12
    w = np.exp(-(dist / sigma) ** 2)
    W = sp.csr_matrix((w.ravel(), (np.repeat(np.arange(n), k), nb.ravel())), shape=(n, n))
    W = W.maximum(W.T)
    # teleport weight per pair, sized so it adds teleport_frac of the mean degree
    teleport = teleport_frac * W.sum() / n / n
    deg = np.asarray(W.sum(1)).ravel() + teleport * n
    dinv = 1 / np.sqrt(deg)

    # M = D^-1/2 (W + teleport * 11^T) D^-1/2; its top eigenvectors are the Laplacian's bottom ones
    def mv(v):
        v = np.asarray(v)
        u = dinv * v if v.ndim == 1 else dinv[:, None] * v
        out = W @ u + teleport * u.sum(0)
        return dinv * out if v.ndim == 1 else dinv[:, None] * out
    M = sp.linalg.LinearOperator((n, n), matvec=mv, matmat=mv, dtype=np.float64)
    vals, vecs = eigsh(M, k=dim + 1, which="LA", tol=1e-6, maxiter=5000)
    order = np.argsort(-vals)
    vecs = vecs[:, order] * dinv[:, None]   # back to random-walk eigenvectors
    print(f"LE eigenvalues of normalised adjacency: {vals[order]}", flush=True)
    Y = vecs[:, 1:dim + 1]
    return Y / Y.std(0)


def umap_from(Z, init, nb, sim, seed=0):
    import umap
    n = len(Z)
    kd = (np.c_[np.arange(n), nb], np.c_[np.zeros(n), np.clip(1 - sim, 0, None)].astype(np.float32), None)
    init = 10 * (init - init.mean(0)) / np.abs(init - init.mean(0)).max()
    r = umap.UMAP(n_neighbors=nb.shape[1] + 1, metric="cosine", precomputed_knn=kd, init=init,
                  min_dist=0.1, n_epochs=200 if n > 500_000 else 400, random_state=seed,
                  low_memory=True, verbose=False)
    return r.fit_transform(Z)


def normalise(Y):
    lo, hi = np.percentile(Y, 0.5, 0), np.percentile(Y, 99.5, 0)
    s = (hi - lo).max()
    return ((Y - (lo + hi) / 2) / s).astype(np.float32)  # most points in [-0.5, 0.5]


def lod_levels(Y, cites, max_level=14, per_cell=6):
    """level[i] = first zoom z at which paper i is drawn. At zoom z the unit square is
    cut into 2^z x 2^z cells, and each cell shows up to `per_cell` papers, most cited
    first (points revealed at coarser zooms count towards the budget)."""
    n = len(Y)
    lo, hi = Y.min(0), Y.max(0)
    U = (Y - lo) / (hi - lo + 1e-9)
    tiebreak = np.random.RandomState(0).rand(n)
    order = np.lexsort((tiebreak, -cites))            # most cited first
    level = np.full(n, max_level, np.uint8)
    assigned = np.zeros(n, bool)
    for z in range(max_level):
        g = 2 ** z
        cell = (np.minimum((U[:, 0] * g).astype(np.int64), g - 1) * g
                + np.minimum((U[:, 1] * g).astype(np.int64), g - 1))
        used = np.bincount(cell[assigned], minlength=g * g)
        cand = order[~assigned[order]]
        rank = pd.Series(cell[cand]).groupby(cell[cand]).cumcount().to_numpy()
        pick = cand[rank < per_cell - used[cell[cand]]]
        level[pick] = z
        assigned[pick] = True
    return level


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/250k")
    ap.add_argument("--k", type=int, default=15)
    a = ap.parse_args()
    d = Path(a.data)
    X, have = load_compact(d)
    assert have.all(), f"{(~have).sum()} papers not embedded yet"
    Z, mu, W = pca(X, PCA_DIM)
    del X
    np.save(d / "pca128.npy", Z.astype(np.float16))
    np.savez(d / "pca_model.npz", mean=mu, components=W)
    sim, nb = knn(Z, a.k)
    np.savez(d / "knn.npz", sim=sim.astype(np.float16), nb=nb.astype(np.int32))
    le = laplacian_eigenmaps(sim.astype(np.float64), nb)
    um = umap_from(Z, le, nb, sim)
    cites = pd.read_parquet(d / "papers.parquet", columns=["cited_by_count"]).cited_by_count.to_numpy()
    out = {}
    for name, Y in (("le", le), ("umap", um)):
        Y = normalise(Y)
        out[f"xy_{name}"] = Y
        out[f"level_{name}"] = lod_levels(Y, cites)
    np.savez(d / "layout.npz", **out)
    print("wrote", d / "layout.npz", {k: v.shape for k, v in out.items()})


if __name__ == "__main__":
    main()
