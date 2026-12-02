"""Select active network-science authors (rule from advisor consult, see NOTE.md):
  F (sum 1/n_authors over periphery papers) >= f, distinct milestones cited >= 8,
  periphery years >= 3, periphery papers >= 5.
Periphery = cites >= 2 milestones, <= 100 authors.
Validation (no human labels): recall on (a) milestone authors (papers >= 1990) and
(b) authors with >= 3 papers in specialist venues; F-band diagnostics; Jaccard stability."""
import numpy as np, pandas as pd, scipy.sparse as sp, sys, json
outdir = sys.argv[1]
P = "/data2/datasets/openalex/preprocessed"
ms = pd.read_csv(f"{outdir}/milestones_matched.tsv", sep="\t")
A = sp.load_npz(f"{P}/citation_net.npz").tocsr()
n = A.shape[0]
r, c = [], []
for j, ids in enumerate(ms.all_paper_ids.astype(str)):
    for i in ids.split(";"):
        r.append(int(i)); c.append(j)
M = sp.csr_matrix((np.ones(len(r)), (r, c)), shape=(n, len(ms)))
cp = pd.read_parquet(f"{outdir}/citing_papers.parquet")
PA = sp.load_npz(f"{P}/paper_author_net.npz").tocsr()
nauth = np.diff(PA.indptr)
per = cp[(cp.n_milestones >= 2) & (nauth[cp.paper_id.values] <= 100)].paper_id.values
Cp = (A[per] @ M).tocsr(); Cp.data[:] = 1                    # periphery paper x milestone
del A
Pp = PA[per].T.tocsr(); Pp.data[:] = 1                       # author x periphery paper
AM = (Pp @ Cp); AM.data[:] = 1
n_ms = np.asarray(AM.sum(1)).ravel()
a = pd.read_parquet(f"{outdir}/author_periphery_counts.parquet").set_index("author_id")
a["n_distinct_ms"] = n_ms[a.index.values]
a.reset_index().to_parquet(f"{outdir}/author_periphery_counts.parquet")

def select(f, dms=8, ny=3, npp=5):
    return set(a.index[(a.frac_count >= f) & (a.n_distinct_ms >= dms) & (a.n_years >= ny) & (a.n_periph_m2 >= npp)])

# validation sets
pt = pd.read_parquet(f"{outdir}/paper_table.parquet", columns=["paper_id", "year", "source_id"])
ms_ids = np.array([int(i) for s in ms[ms.oa_year >= 1990].all_paper_ids.astype(str) for i in s.split(";")])
ms_auth = set(PA[ms_ids].indices)
venues = {136456: "Network Science", 146505: "J Complex Networks", 151684: "Applied Network Science", 101441: "Social Networks"}
vp = pt.paper_id.values[pt.source_id.isin(list(venues)).values]
vc = np.bincount(PA[vp].indices, minlength=PA.shape[1])
ven_auth = set(np.flatnonzero(vc >= 3))
vp_sn = pt.paper_id.values[(pt.source_id == 101441).values]
vc_sn = np.bincount(PA[vp_sn].indices, minlength=PA.shape[1])
sn_auth = set(np.flatnonzero(vc_sn >= 3)); phys_auth = set(np.flatnonzero((vc - vc_sn) >= 3))
print("validation sets: milestone authors", len(ms_auth), "venue authors", len(ven_auth))
rows = []
for f in [1, 1.5, 2, 2.5, 3, 4, 5]:
    S = select(f)
    S08, S12 = select(f * 0.8, 8 * 0.8, 3, 4), select(f * 1.2, 8 * 1.2, 4, 6)
    rows.append(dict(F=f, n_authors=len(S), rec_milestone=len(S & ms_auth) / len(ms_auth),
                     rec_venue=len(S & ven_auth) / len(ven_auth),
                     rec_socnet=len(S & sn_auth) / len(sn_auth), rec_netsci_journals=len(S & phys_auth) / len(phys_auth),
                     jac_minus20=len(S & S08) / len(S | S08), jac_plus20=len(S & S12) / len(S | S12)))
S10 = set(a.index[a.n_periph_m2 >= 10])
rows.append(dict(F="baseline k>=10", n_authors=len(S10), rec_milestone=len(S10 & ms_auth) / len(ms_auth),
                 rec_venue=len(S10 & ven_auth) / len(ven_auth)))
v = pd.DataFrame(rows); print(v.round(3).to_string())
v.to_csv(f"{outdir}/selection_validation.tsv", sep="\t", index=False)
# F-band diagnostics
med_na = {}
na = nauth[per]
b = a[(a.n_distinct_ms >= 8) & (a.n_years >= 3) & (a.n_periph_m2 >= 5)].sort_values("frac_count", ascending=False).copy()
b["band"] = np.arange(len(b)) // 500
b["in_venue"] = b.index.isin(list(np.flatnonzero(vc >= 1)))
coo = Pp.tocoo(); mean_na = np.bincount(coo.row, weights=na[coo.col], minlength=PA.shape[1]) / np.maximum(np.bincount(coo.row, minlength=PA.shape[1]), 1)
b["mean_team"] = mean_na[b.index.values]
bd = b.groupby("band").agg(F_min=("frac_count", "min"), team=("mean_team", "median"), dms=("n_distinct_ms", "median"), venue_share=("in_venue", "mean"))
print(bd.head(30).round(2).to_string())
bd.to_csv(f"{outdir}/selection_bands.tsv", sep="\t")
