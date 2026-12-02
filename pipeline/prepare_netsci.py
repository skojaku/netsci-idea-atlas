"""Build the paper table for the network-science *people* atlas.

Source: the corpus built in doc2lora-embedding (exps/2026-11-25-netsci-people-corpus):
every publication of 8,346 authors active around 128 network-science milestone papers
(1.05M papers, 66% with abstracts). Only papers with an abstract are kept here, since
title-only papers form their own cloud in the Doc2LoRA space (see README).

The `subfield` colour is the paper's primary Scopus/ASJC field (26 fields), because the
corpus spans many disciplines by design. `is_periphery` marks papers that cite >= 2
milestones.

    python pipeline/prepare_netsci.py --out data/netsci_all/papers.parquet
"""
import argparse
import html
import re
from pathlib import Path

import numpy as np
import pandas as pd

CORPUS = Path("/data2/projects/doc2lora-embedding/data/netsci_people/paper_text.parquet")
PAPER_TABLE = Path("/data2/projects/doc2lora-embedding/data/netsci_people/paper_table.parquet")
SOURCES = Path("/data2/datasets/openalex/preprocessed/source_table.csv")

TAG = re.compile(r"<[^>]+>")
WS = re.compile(r"\s+")


def clean(s):
    if not isinstance(s, str):
        return ""
    s = html.unescape(TAG.sub(" ", s))
    return WS.sub(" ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/netsci_all/papers.parquet")
    a = ap.parse_args()
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    df = pd.read_parquet(CORPUS, columns=["paper_id", "openalex_paper_id", "title", "abstract", "year",
                                          "cited_by_count", "source_id", "main_class_title",
                                          "is_periphery", "n_sel_authors"])
    df["title"] = df["title"].map(clean)
    df["abstract"] = df["abstract"].map(clean)
    df = df[(df.title.str.len() > 0) & (df.abstract.str.len() > 0)].reset_index(drop=True)
    df["text"] = df["title"] + "\n\n" + df["abstract"]
    import pyarrow.dataset as ds
    doi = ds.dataset(PAPER_TABLE).to_table(columns=["paper_id", "doi"],
                                           filter=ds.field("paper_id").isin(df.paper_id.to_numpy())).to_pandas()
    df = df.merge(doi, on="paper_id", how="left")
    src = pd.read_csv(SOURCES, usecols=["source_id", "display_name"]).rename(columns={"display_name": "journal"})
    df = df.merge(src, on="source_id", how="left")
    df["journal"] = df["journal"].fillna("")
    df["subfield"] = df["main_class_title"].fillna("Other")
    df["year"] = df["year"].fillna(0).astype(np.int64)
    df["cited_by_count"] = df["cited_by_count"].fillna(0).astype(np.int32)
    df["idx"] = np.arange(len(df), dtype=np.int64)   # row index = embedding row
    cols = ["idx", "paper_id", "openalex_paper_id", "title", "abstract", "text", "year",
            "journal", "subfield", "cited_by_count", "doi", "is_periphery", "n_sel_authors"]
    df[cols].to_parquet(out, index=False)
    print(f"{len(df)} papers -> {out}; subfields {df.subfield.nunique()}")


if __name__ == "__main__":
    main()
