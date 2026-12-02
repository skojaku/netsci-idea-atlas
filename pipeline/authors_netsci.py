"""Author tables for the network-science people atlas (enables author search + trajectories).

Writes, into the atlas data dir:
  authors.parquet        author_id, name, orcid, n_map (papers of theirs on this map)
  paper_authors.parquet  paper_id, author_id  (selected authors only; keyed by paper_id so
                         it survives subset.py re-indexing)

Only the 8,346 selected authors are included: they are the people the corpus is built
from. Other co-authors are not searchable.

    python pipeline/authors_netsci.py --data data/netsci_clean
"""
import argparse
from pathlib import Path

import pandas as pd

SRC = Path("/data2/projects/doc2lora-embedding/data/netsci_people")
AUTHOR_TABLE = Path("/data2/datasets/openalex/preprocessed/author_table.csv")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/netsci_clean")
    a = ap.parse_args()
    d = Path(a.data)
    pids = pd.read_parquet(d / "papers.parquet", columns=["paper_id"]).paper_id
    pa = pd.read_parquet(SRC / "paper_author_selected.parquet")
    pa = pa[pa.paper_id.isin(pids)].drop_duplicates()
    sel = pd.read_parquet(SRC / "authors.parquet", columns=["author_id", "name"])
    orc = pd.read_csv(AUTHOR_TABLE, usecols=["author_id", "orcid"])
    au = sel.merge(orc, on="author_id", how="left")
    au["n_map"] = au.author_id.map(pa.author_id.value_counts()).fillna(0).astype(int)
    au = au[au.n_map > 0]
    au.to_parquet(d / "authors.parquet", index=False)
    pa.to_parquet(d / "paper_authors.parquet", index=False)
    print(f"{len(au)} authors, {len(pa)} paper-author links -> {d}")


if __name__ == "__main__":
    main()
