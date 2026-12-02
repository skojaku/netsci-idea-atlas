"""Build the paper table the atlas embeds.

Reads the OpenAlex mathematics corpus prepared by gravity-of-ideas, strips HTML/MathML
markup from titles and abstracts, attaches the journal subfield label, and writes one
parquet with the text each paper is embedded from.

    python pipeline/prepare.py --subset 250k   # the 250k sample of math_umap_250k.npz
    python pipeline/prepare.py --subset all    # every paper (2.2M)
"""
import argparse
import html
import re
from pathlib import Path

import numpy as np
import pandas as pd

SRC = Path("/data2/projects/gravity-of-ideas/tmp-data")
PAPERS = SRC / "preprocessed/openalex-mathematics/paper_table.csv"
SUBFIELDS = SRC / "derived/figures/math_map/journal_subfields.csv"
SAMPLE_250K = SRC / "derived/figures/math_map/math_umap_250k.npz"

TAG = re.compile(r"<[^>]+>")
WS = re.compile(r"\s+")


def clean(s):
    if not isinstance(s, str):
        return ""
    s = html.unescape(TAG.sub(" ", s))
    s = s.replace("††", " ")
    return WS.sub(" ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--subset", choices=["250k", "all"], default="250k")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    out = Path(a.out or f"data/{a.subset}/papers.parquet")
    out.parent.mkdir(parents=True, exist_ok=True)

    df = pd.read_csv(PAPERS)
    if a.subset == "250k":
        ids = np.load(SAMPLE_250K)["paper_id"]
        df = df.set_index("paper_id").loc[ids].reset_index()
    df["title"] = df["title"].map(clean)
    df["abstract"] = df["abstract"].map(clean)
    df = df[df["title"].str.len() > 0].reset_index(drop=True)
    df["text"] = np.where(df["abstract"].str.len() > 0,
                          df["title"] + "\n\n" + df["abstract"], df["title"])

    sub = pd.read_csv(SUBFIELDS)[["source_id", "display_name", "subfield"]]
    sub = sub.rename(columns={"display_name": "journal"})
    df = df.merge(sub, on="source_id", how="left")
    df["subfield"] = df["subfield"].fillna("Other")
    df["journal"] = df["journal"].fillna("")
    df["cited_by_count"] = df["cited_by_count"].fillna(0).astype(np.int32)
    df["idx"] = np.arange(len(df), dtype=np.int64)   # row index = embedding row
    cols = ["idx", "paper_id", "openalex_paper_id", "title", "abstract", "text", "year",
            "journal", "subfield", "cited_by_count", "doi"]
    df[cols].to_parquet(out, index=False)
    print(f"{len(df)} papers -> {out}; with abstract {(df.abstract.str.len() > 0).mean():.2f}")


if __name__ == "__main__":
    main()
