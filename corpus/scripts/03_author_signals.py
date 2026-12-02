"""Richer per-author signals over periphery papers (cite >= 2 milestones, <=100 authors):
fractional count (sum 1/n_authors), milestone-weighted count, #distinct periphery years,
first periphery year. Also checks whether paper_author_net data encodes author position."""
import numpy as np, pandas as pd, scipy.sparse as sp, sys
outdir = sys.argv[1]
P = "/data2/datasets/openalex/preprocessed"
PA = sp.load_npz(f"{P}/paper_author_net.npz").tocsr()
print("PA data sample", PA.data[:20], PA.data.dtype, "max", PA.data.max(), flush=True)
cp = pd.read_parquet(f"{outdir}/citing_papers.parquet")
pt = pd.read_parquet(f"{outdir}/paper_table.parquet", columns=["paper_id", "year"])
year = np.zeros(PA.shape[0], np.int16); year[pt.paper_id.values] = pt.year.fillna(0).values
per = cp[cp.n_milestones >= 2]
nauth = np.diff(PA.indptr)
per = per[nauth[per.paper_id.values] <= 100]
sub = PA[per.paper_id.values].tocoo()
pid = per.paper_id.values[sub.row]
d = pd.DataFrame({"author_id": sub.col, "w_frac": 1.0 / nauth[pid],
                  "w_ms": per.n_milestones.values[sub.row], "year": year[pid], "pos": sub.data})
g = d.groupby("author_id")
s = pd.DataFrame({"frac_count": g.w_frac.sum(), "ms_weighted": g.w_ms.sum(),
                  "n_years": g.year.nunique(), "first_year": g.year.min(), "last_year": g.year.max()})
a = pd.read_parquet(f"{outdir}/author_periphery_counts.parquet").set_index("author_id")
a = a.join(s, how="left")
a.reset_index().to_parquet(f"{outdir}/author_periphery_counts.parquet")
for thr in [1, 2, 3, 5]:
    print("frac>=", thr, int((a.frac_count >= thr).sum()), "sum pubs", int(a.n_papers_total[a.frac_count >= thr].sum()))
