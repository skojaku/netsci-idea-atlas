"""Why does the 2-D Laplacian Eigenmap collapse, and what fixes it?

Variants: regularisation strength (tau as a fraction of the mean degree, added to
every adjacency entry: regularised spectral clustering, Amini et al. 2013, Qin & Rohe
2013), graph construction (union / mutual kNN, k), and eigenvector choice (first two vs
the first two *non-harmonic* ones by local linear regression, Dsilva et al. 2018).

Metrics on a 20k sample: knn15 = fraction of each paper's 15 high-D neighbours found
among its 15 nearest in 2-D; sub15 = same-subfield rate of the 2-D neighbours;
IPR = n * sum v^4 (1 = spread over all papers, large = localised on a few).

    python pipeline/le_study.py --data data/250k_abs --out <dir>
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp
from scipy.sparse.linalg import eigsh
from scipy.spatial import cKDTree

import faiss


def knn(Z, k):
    Zn = np.ascontiguousarray(Z / np.linalg.norm(Z, axis=1, keepdims=True), dtype=np.float32)
    ix = faiss.IndexFlatIP(Zn.shape[1])
    ix.add(Zn)
    s, nb = ix.search(Zn, k + 1)
    return s[:, 1:], nb[:, 1:]


def graph(sim, nb, k, mutual):
    sim, nb = sim[:, :k], nb[:, :k]
    n = len(nb)
    dist = np.clip(1 - sim, 0, None)
    sigma = np.median(dist[:, -1]) + 1e-12
    w = np.exp(-(dist / sigma) ** 2)
    W = sp.csr_matrix((w.ravel(), (np.repeat(np.arange(n), k), nb.ravel())), shape=(n, n))
    return W.minimum(W.T) if mutual else W.maximum(W.T)


def spectral(W, m, tau_frac):
    n = W.shape[0]
    tau = tau_frac * W.sum() / n / n          # per-pair weight; adds tau_frac * mean degree
    deg = np.asarray(W.sum(1)).ravel() + tau * n
    dinv = 1 / np.sqrt(deg)

    def mv(v):
        v = np.asarray(v)
        u = dinv * v if v.ndim == 1 else dinv[:, None] * v
        out = W @ u + tau * u.sum(0)
        return dinv * out if v.ndim == 1 else dinv[:, None] * out
    M = sp.linalg.LinearOperator((n, n), matvec=mv, matmat=mv, dtype=np.float64)
    vals, vecs = eigsh(M, k=m + 1, which="LA", tol=1e-5, maxiter=20000)
    o = np.argsort(-vals)
    vals, vecs = vals[o], vecs[:, o]
    phi = vecs * dinv[:, None]
    phi /= np.sqrt((phi ** 2).mean(0))
    return vals[1:], phi[:, 1:], vecs[:, 1:]


def ipr(vecs):
    v = vecs / np.linalg.norm(vecs, axis=0)
    return len(v) * (v ** 4).sum(0)


def llr_residuals(phi, n_sample=3000, seed=0):
    """Dsilva et al. 2018: r_k = how badly phi_k is predicted from phi_1..phi_{k-1} by
    local linear regression. r ~ 1: new direction; r ~ 0: harmonic of earlier ones."""
    rng = np.random.RandomState(seed)
    S = phi[rng.choice(len(phi), n_sample, replace=False)]
    r = [1.0]
    for k in range(1, S.shape[1]):
        X = S[:, :k]
        D2 = ((X[:, None, :] - X[None, :, :]) ** 2).sum(-1)
        eps = np.median(D2) / 9
        K = np.exp(-D2 / eps)
        np.fill_diagonal(K, 0)
        A = np.c_[np.ones(n_sample), X]
        pred = np.empty(n_sample)
        for i in range(n_sample):
            w = K[i]
            Aw = A * w[:, None]
            coef = np.linalg.lstsq(Aw.T @ A + 1e-8 * np.eye(k + 1), Aw.T @ S[:, k], rcond=None)[0]
            pred[i] = A[i] @ coef
        r.append(float(np.sqrt(((S[:, k] - pred) ** 2).mean() / (S[:, k] ** 2).mean())))
    return np.array(r)


def evaluate(Y, nb_hi, sub, sample):
    tree = cKDTree(Y)
    _, nb2 = tree.query(Y[sample], k=16)
    nb2 = nb2[:, 1:]
    hi = nb_hi[sample]
    knn15 = np.mean([len(set(a) & set(b)) / 15 for a, b in zip(hi, nb2)])
    g = sub[sample] != "General Mathematics"
    sub15 = np.mean((sub[nb2] == sub[sample][:, None])[g])
    return knn15, sub15


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/250k_abs")
    ap.add_argument("--out", required=True)
    ap.add_argument("--m", type=int, default=12)
    a = ap.parse_args()
    d, out = Path(a.data), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    Z = np.load(d / "pca128.npy").astype(np.float32)
    sub = pd.read_parquet(d / "papers.parquet", columns=["subfield"]).subfield.to_numpy()
    sim30, nb30 = knn(Z, 30)
    nb_hi = nb30[:, :15]
    rng = np.random.RandomState(0)
    sample = rng.choice(len(Z), 20000, replace=False)
    lay = np.load(d / "layout.npz")
    res = {"umap (reference)": dict(zip(("knn15", "sub15"), evaluate(lay["xy_umap"], nb_hi, sub, sample)))}
    print("umap", res["umap (reference)"], flush=True)

    deg_in = np.bincount(nb30[:, :15].ravel(), minlength=len(Z))
    print(f"hubness k=15: max in-degree {deg_in.max()}, top1% share {np.sort(deg_in)[-len(Z)//100:].sum()/deg_in.sum():.3f}, "
          f"zero in-degree {(deg_in == 0).mean():.3f}", flush=True)

    variants = [("union", 15, 1e-3), ("union", 15, 0.1), ("union", 15, 0.3), ("union", 15, 1.0),
                ("union", 15, 3.0), ("mutual", 15, 1.0), ("union", 10, 1.0), ("union", 30, 1.0)]
    embeds = {}
    for kind, k, tf in variants:
        t = time.time()
        W = graph(sim30, nb30, k, kind == "mutual")
        ncomp = sp.csgraph.connected_components(W)[0]
        vals, phi, vecs = spectral(W, a.m, tf)
        r = llr_residuals(phi)
        ip = ipr(vecs)
        pick = [0] + [j for j in range(1, len(r)) if r[j] > 0.5][:1]
        if len(pick) < 2:
            pick = [0, int(np.argmax(r[1:]) + 1)]
        name = f"{kind} k={k} tau={tf:g}"
        row = dict(components=int(ncomp), eig=[round(float(x), 4) for x in vals[:4]],
                   ipr=[round(float(x), 1) for x in ip[:4]], llr=[round(float(x), 2) for x in r[:6]],
                   picked=[int(p + 1) for p in pick])
        row["knn15_first2"], row["sub15_first2"] = evaluate(phi[:, :2], nb_hi, sub, sample)
        row["knn15_picked"], row["sub15_picked"] = evaluate(phi[:, pick], nb_hi, sub, sample)
        res[name] = row
        embeds[name] = (phi[:, :2], phi[:, pick])
        np.save(out / f"phi_{kind}_{k}_{tf:g}.npy", phi.astype(np.float32))
        print(name, json.dumps(row), f"{time.time() - t:.0f}s", flush=True)
    json.dump(res, open(out / "results.json", "w"), indent=1, default=float)

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    codes = pd.Categorical(sub).codes
    s = rng.choice(len(Z), 40000, replace=False)
    names = list(embeds)
    fig, axes = plt.subplots(2, len(names), figsize=(3.2 * len(names), 6.6))
    for j, nm in enumerate(names):
        for i, Y in enumerate(embeds[nm]):
            ax = axes[i, j]
            Yc = np.clip(Y, *np.percentile(Y, [0.5, 99.5], axis=0))
            ax.scatter(Yc[s, 0], Yc[s, 1], s=0.15, c=codes[s], cmap="tab10", alpha=0.5)
            ax.set_title(f"{nm}\n{'first two' if i == 0 else 'non-harmonic ' + str(res[nm]['picked'])}", fontsize=7)
            ax.set_axis_off()
    fig.tight_layout()
    fig.savefig(out / "grid.png", dpi=90)


if __name__ == "__main__":
    main()


# ---------------------------------------------------------------- stage 2
def boilerplate_mask(abstracts, min_len=100):
    """True for papers whose 'abstract' is a placeholder: shared verbatim (first 300
    chars, case-folded) with another paper ("International audience", "An abstract is
    not available for this content...") or shorter than min_len characters."""
    a = abstracts.str.strip().str.lower().str[:300]
    return (a.duplicated(keep=False) | (abstracts.str.len() < min_len)).to_numpy()


def diffusion_pca(phi, vals, t):
    """2-D PCA of diffusion coordinates phi_j * lambda_j^t (many eigenvectors mixed)."""
    X = phi * (np.clip(vals, 0, None) ** t)[None]
    X = X - X.mean(0)
    _, _, Vt = np.linalg.svd(X[np.random.RandomState(0).choice(len(X), min(len(X), 50000), replace=False)],
                             full_matrices=False)
    return X @ Vt[:2].T


def stage2(data, out, m=50):
    d, out = Path(data), Path(out)
    Z = np.load(d / "pca128.npy").astype(np.float32)
    P = pd.read_parquet(d / "papers.parquet", columns=["abstract", "subfield"])
    bad = boilerplate_mask(P.abstract)
    print(f"boilerplate papers: {bad.sum()} of {len(P)}", flush=True)
    keep = np.flatnonzero(~bad)
    Zk, sub = Z[keep], P.subfield.to_numpy()[keep]
    sim, nb = knn(Zk, 15)
    rng = np.random.RandomState(0)
    sample = rng.choice(len(Zk), 20000, replace=False)
    res, embeds = {}, {}
    for tf in (1e-3, 1.0):
        W = graph(sim, nb, 15, False)
        vals, phi, vecs = spectral(W, m, tf)
        ip = ipr(vecs)
        r = llr_residuals(phi[:, :12])
        pick = [0] + [j for j in range(1, len(r)) if r[j] > 0.5][:1]
        cand = {"first two": phi[:, :2], f"non-harmonic {[p + 1 for p in pick]}": phi[:, pick]}
        for t in (0, 1, 4):
            cand[f"diffusion PCA m={m} t={t}"] = diffusion_pca(phi, vals, t)
        for nm, Y in cand.items():
            key = f"cleaned tau={tf:g} | {nm}"
            k15, s15 = evaluate(Y, nb, sub, sample)
            res[key] = dict(knn15=k15, sub15=s15, eig=[round(float(x), 4) for x in vals[:3]],
                            ipr=[round(float(x), 1) for x in ip[:3]], llr=[round(float(x), 2) for x in r[:6]])
            embeds[key] = Y
            print(key, json.dumps(res[key]), flush=True)
        np.save(out / f"clean_phi_tau{tf:g}.npy", phi.astype(np.float32))
        np.save(out / f"clean_vals_tau{tf:g}.npy", vals)
    np.save(out / "clean_keep.npy", keep)
    json.dump(res, open(out / "results_stage2.json", "w"), indent=1, default=float)
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    codes = pd.Categorical(sub).codes
    s = rng.choice(len(Zk), 40000, replace=False)
    names = list(embeds)
    cols = len(names) // 2
    fig, axes = plt.subplots(2, cols, figsize=(3.4 * cols, 7))
    for ax, nm in zip(axes.ravel(), names):
        Y = embeds[nm]
        Yc = np.clip(Y, *np.percentile(Y, [0.5, 99.5], axis=0))
        ax.scatter(Yc[s, 0], Yc[s, 1], s=0.15, c=codes[s], cmap="tab10", alpha=0.5)
        ax.set_title(f"{nm}\nknn15 {res[nm]['knn15']:.3f} sub15 {res[nm]['sub15']:.2f}", fontsize=7)
        ax.set_axis_off()
    fig.tight_layout()
    fig.savefig(out / "grid_stage2.png", dpi=90)
