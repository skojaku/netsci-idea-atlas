"""Periphery = papers citing >= m distinct milestones; count periphery papers per author.
Writes per-paper milestone counts and per-author periphery counts (sweep over m done downstream)."""
import numpy as np, pandas as pd, scipy.sparse as sp, sys, time
ms_path, outdir = sys.argv[1:3]
P = "/data2/datasets/openalex/preprocessed"
t = time.time()
ms = pd.read_csv(ms_path, sep="\t")
A = sp.load_npz(f"{P}/citation_net.npz").tocsr()
print("citation", A.shape, A.nnz, f"{time.time()-t:.0f}s", flush=True)
n = A.shape[0]
rows, cols = [], []
for j, ids in enumerate(ms.all_paper_ids.astype(str)):
    for i in ids.split(";"):
        rows.append(int(i)); cols.append(j)
M = sp.csr_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, len(ms)))
# direction check: in-degree vs cited_by_count
indeg_rowcite = np.asarray((A @ M).sum(0)).ravel()          # if rows cite columns
indeg_colcite = np.asarray((A.T @ M).sum(0)).ravel()
print("corr(rows-cite, cited_by)", np.corrcoef(indeg_rowcite, ms.cited_by_count)[0, 1],
      "corr(cols-cite)", np.corrcoef(indeg_colcite, ms.cited_by_count)[0, 1], flush=True)
B = A if np.corrcoef(indeg_rowcite, ms.cited_by_count)[0, 1] > np.corrcoef(indeg_colcite, ms.cited_by_count)[0, 1] else A.T.tocsr()
C = (B @ M)                       # paper x milestone, citation counts
C.data[:] = 1
nm = np.asarray(C.sum(1)).ravel().astype(np.int16)
ms["n_citing_in_snapshot"] = np.asarray(C.sum(0)).ravel()
ms.to_csv(f"{outdir}/milestones_matched.tsv", sep="\t", index=False)
cit = np.flatnonzero(nm >= 1)
pd.DataFrame({"paper_id": cit, "n_milestones": nm[cit]}).to_parquet(f"{outdir}/citing_papers.parquet")
print("papers citing >=m milestones:", {m: int((nm >= m).sum()) for m in [1, 2, 3, 5, 10]}, flush=True)
del A, B
PA = sp.load_npz(f"{P}/paper_author_net.npz").tocsr()
print("paper_author", PA.shape, PA.nnz, flush=True)
nauth = np.diff(PA.indptr)
npap = np.asarray(PA.sum(0)).ravel() if PA.data.max() == 1 else np.diff(PA.tocsc().indptr)
res = {"author_id": np.arange(PA.shape[1]), "n_papers_total": npap}
for m in [1, 2, 3]:
    sel = np.zeros(n, bool); sel[cit[nm[cit] >= m]] = True
    sel &= nauth <= 100
    sub = PA[sel]; sub.data[:] = 1
    res[f"n_periph_m{m}"] = np.asarray(sub.sum(0)).ravel().astype(np.int32)
df = pd.DataFrame(res)
df = df[df.n_periph_m1 > 0]
df.to_parquet(f"{outdir}/author_periphery_counts.parquet")
for m in [1, 2, 3]:
    print(f"m={m}", {k: int((df[f'n_periph_m{m}'] >= k).sum()) for k in [1, 2, 3, 5, 10, 20]}, flush=True)
print(f"done {time.time()-t:.0f}s")
