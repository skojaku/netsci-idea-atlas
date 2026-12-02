"""Build the network-science people corpus.

1. Select active authors: F >= 2, distinct milestones >= 8, periphery years >= 3,
   periphery papers >= 5 (see 04_select_authors.py for the validation sweep).
2. Merged-homonym guard: for every selected author, find the papers in co-author /
   self-citation connected components (papers linked when they share a co-author other
   than the author, or one cites the other) that contain a periphery paper. If that
   keeps < 50% of the author's papers, the OpenAlex ID is treated as a merged homonym
   and only those papers are kept; otherwise all papers are kept (real people keep
   75-99% under pruning, merged IDs keep a few %; we do not want to cut real people's
   non-network work). Authors are never dropped; only their papers are pruned.
3. Corpus = union of kept papers of all selected authors, with title, abstract,
   primary Scopus/ASJC field, and flags (is_periphery, n_milestones, n_sel_authors).
4. Light dedup: same normalised title (>= 30 chars) + same year -> keep the most-cited
   record, preferring non-preprints.

Outputs (in outdir): authors.parquet, paper_text.parquet, build_report.md
"""
import re
import sys
import time

import duckdb
import numpy as np
import pandas as pd
import scipy.sparse as sp

outdir = sys.argv[1]
F_MIN, DMS_MIN, NY_MIN, NPP_MIN = 2.0, 8, 3, 5
KEEP_RATIO = 0.5
P = "/data2/datasets/openalex/preprocessed"
t0 = time.time()
log = []


def say(*x):
    s = " ".join(map(str, x))
    print(s, flush=True)
    log.append(s)


a = pd.read_parquet(f"{outdir}/author_periphery_counts.parquet").set_index("author_id")
sel = a[(a.frac_count >= F_MIN) & (a.n_distinct_ms >= DMS_MIN) & (a.n_years >= NY_MIN) & (a.n_periph_m2 >= NPP_MIN)].copy()
say(f"selected authors: {len(sel)}")

PA = sp.load_npz(f"{P}/paper_author_net.npz").tocsr()
PA.data[:] = 1
A = sp.load_npz(f"{P}/citation_net.npz").tocsr()
AP = PA.T.tocsr()                                   # author -> papers
pt = pd.read_parquet(f"{outdir}/paper_table.parquet",
                     columns=["paper_id", "openalex_id", "title", "year", "frac_year", "type", "cited_by_count", "source_id"])
pt = pt.set_index("paper_id").sort_index()
year = np.zeros(PA.shape[0], np.int16)
year[pt.index.values] = pt.year.fillna(0).values
cp = pd.read_parquet(f"{outdir}/citing_papers.parquet")
nmil = np.zeros(PA.shape[0], np.int16)
nmil[cp.paper_id.values] = cp.n_milestones.values
nauth = np.diff(PA.indptr)
periph = (nmil >= 2) & (nauth <= 100)


def prune(aid):
    """Keep papers of author aid in co-author components that contain a periphery paper."""
    papers = AP.indices[AP.indptr[aid]:AP.indptr[aid + 1]]
    sub = PA[papers].tocoo()
    m = sub.col != aid
    rows, cols = sub.row[m], sub.col[m]
    if len(rows) == 0:
        return papers[periph[papers]]
    # bipartite paper-coauthor graph -> connected components
    uc, cidx = np.unique(cols, return_inverse=True)
    n_p = len(papers)
    G = sp.coo_matrix((np.ones(len(rows)), (rows, n_p + cidx)), shape=(n_p + len(uc),) * 2).tocsr()
    # self-citation edges among the author's own papers (rescues single-author papers)
    S = A[papers].tocoo()
    pos = {p: i for i, p in enumerate(papers)}
    m2 = np.isin(S.col, papers)
    sr, sc = S.row[m2], np.array([pos[c] for c in S.col[m2]], dtype=np.int64)
    G = G + sp.coo_matrix((np.ones(len(sr)), (sr, sc)), shape=G.shape).tocsr()
    _, lab = sp.csgraph.connected_components(G, directed=False)
    good = np.unique(lab[:n_p][periph[papers]])
    return papers[np.isin(lab[:n_p], good)]


kept, prune_rows = [], []
for aid in sel.index.values:
    papers = AP.indices[AP.indptr[aid]:AP.indptr[aid + 1]]
    connected = prune(aid)
    flag = len(connected) < KEEP_RATIO * len(papers)
    keep = connected if flag else papers
    kept.append(pd.DataFrame({"paper_id": keep, "author_id": aid}))
    prune_rows.append((aid, len(papers), len(connected), flag, len(keep)))
pr = pd.DataFrame(prune_rows, columns=["author_id", "n_papers_all", "n_connected", "homonym_flag", "n_papers_kept"])
sel = sel.join(pr.set_index("author_id"))
f = pr[pr.homonym_flag]
say(f"homonym-flagged authors (connected share < {KEEP_RATIO}): {len(f)}; their papers {f.n_papers_all.sum()} -> {f.n_papers_kept.sum()}")
say(f"author-paper pairs kept: {pr.n_papers_kept.sum()} of {pr.n_papers_all.sum()}")

pa = pd.concat(kept, ignore_index=True)
nsel = pa.groupby("paper_id").size().rename("n_sel_authors")
corpus = pt.loc[nsel.index].copy()
corpus["n_sel_authors"] = nsel.values
corpus["n_milestones"] = nmil[corpus.index.values]
corpus["is_periphery"] = periph[corpus.index.values]
corpus["n_authors"] = nauth[corpus.index.values]
say(f"corpus before dedup: {len(corpus)}")

# dedup
corpus["nt"] = corpus.title.fillna("").str.lower().map(lambda s: re.sub(r"[^a-z0-9]", "", s))
corpus["is_pre"] = corpus.type.eq("preprint")
corpus = corpus.reset_index()
long = corpus.nt.str.len() >= 30
d = corpus[long].sort_values(["is_pre", "cited_by_count"], ascending=[True, False])
drop = d[d.duplicated(["nt", "year"])].paper_id
corpus = corpus[~corpus.paper_id.isin(drop)]
say(f"dedup removed {len(drop)}; corpus: {len(corpus)}")

con = duckdb.connect(config={"threads": 64, "memory_limit": "300GB"})
con.register("ids", corpus[["paper_id"]])
abst = con.execute(f"SELECT a.paper_id, a.abstract FROM '{P}/abstracts.parquet' a SEMI JOIN ids USING (paper_id)").df()
cat = con.execute(f"""SELECT c.paper_id, c.main_class_id AS main_class, c.sub_class_id AS sub_class
    FROM read_csv('{P}/paper_category_table.csv') c SEMI JOIN ids USING (paper_id) WHERE c.sequence = 0""").df()
ct = pd.read_csv(f"{P}/category_table.csv")
names = dict(zip(ct.class_id, ct.title))
corpus = corpus.merge(abst, on="paper_id", how="left").merge(cat, on="paper_id", how="left")
corpus["main_class_title"] = corpus.main_class.map(names)
corpus["sub_class_title"] = corpus.sub_class.map(names)
has = corpus.abstract.notna() & (corpus.abstract.str.len() > 0)
corpus["text"] = np.where(has, "Title: " + corpus.title.fillna("") + "\nAbstract: " + corpus.abstract.fillna(""),
                          "Title: " + corpus.title.fillna(""))
corpus = corpus.rename(columns={"openalex_id": "openalex_paper_id"}).drop(columns=["nt", "is_pre"])
corpus = corpus.sort_values("paper_id").reset_index(drop=True)
corpus.to_parquet(f"{outdir}/paper_text.parquet")
pa[pa.paper_id.isin(corpus.paper_id)].to_parquet(f"{outdir}/paper_author_selected.parquet")
sel.reset_index().to_parquet(f"{outdir}/authors.parquet")

say(f"final corpus: {len(corpus)} papers, abstract share {has.mean():.3f}, periphery share {corpus.is_periphery.mean():.3f}")
say("year deciles: " + str(corpus.year.quantile([.1, .25, .5, .75, .9]).to_dict()))
say("top primary fields:\n" + corpus.main_class_title.value_counts(normalize=True).head(12).round(3).to_string())
open(f"{outdir}/build_report.md", "w").write("\n".join(log) + f"\n\nruntime {time.time()-t0:.0f}s\n")
