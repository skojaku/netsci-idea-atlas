"""Short names for regions of the map, at three zoom levels (shown instead of paper titles).

For each level, k-means on the 2-D layout cuts the map into spatially coherent regions.
Each region is named by the model itself: the mean Doc2LoRA latent of a random sample of
its papers is loaded as one adapter and asked for a 2-4 word name (the cluster-summary
recipe: raw mean latent + a constrained single-shot label).

Writes <data>/regions_<layout>.json: [{level, x, y, n, label}], x/y = the region's median
position (a real place on the map even for curved regions).

    GPU=1 source scripts/env.sh && python pipeline/region_labels.py --data data/netsci_clean
"""
import argparse
import json
import re
from pathlib import Path

import numpy as np
import pandas as pd
import torch
from sklearn.cluster import KMeans

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import lfm3_common as C  # noqa: E402

PROMPT = ("Name the research area of this document in two to four words, as a short map "
          "label (for example: 'Epidemic spreading', 'Protein interaction networks'). "
          "Reply with only the name.")


SHORTEN = ("Shorten this research-area name to a map label of at most three words, keeping its "
           "main subject. Reply with only the label.\n\n{}")


def clean(s):
    s = s.strip().splitlines()[0] if s.strip() else ""
    s = re.sub(r"^\W*(label|name|research area)\s*:\s*", "", s, flags=re.I)
    return s.strip(" \"'*.`")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/netsci_clean")
    ap.add_argument("--layout", default="umap")
    ap.add_argument("--ks", default="10,36,120")
    ap.add_argument("--sample", type=int, default=32)
    a = ap.parse_args()
    d = Path(a.data)
    papers = pd.read_parquet(d / "papers.parquet", columns=["text"])
    xy = np.load(d / "layout.npz")[f"xy_{a.layout}"]
    model, tok = C.load_model()
    rng = np.random.default_rng(0)
    out = []
    for level, k in enumerate(int(x) for x in a.ks.split(",")):
        lab = KMeans(k, n_init=4, random_state=0).fit_predict(xy)
        for c in range(k):
            members = np.flatnonzero(lab == c)
            pick = rng.choice(members, min(a.sample, len(members)), replace=False)
            z = None
            for i in pick:
                e = C.extract(model, tok, papers.text.iat[int(i)], max_length=1024)
                z = e if z is None else z + e
            C.internalize(model, z / len(pick))
            long = clean(C.generate(model, tok, [{"role": "user", "content": PROMPT}], 32))
            model.reset()
            name = long
            if len(long.split()) > 3:      # the adapted model rambles; the base model shortens
                name = clean(C.generate(model, tok, [{"role": "user", "content": SHORTEN.format(long)}], 16,
                                        adapter=False))
                if len(name.split()) > 4 or not name:
                    name = " ".join(long.split()[:3])
            mx, my = np.median(xy[members], 0)
            out.append(dict(level=level, x=float(mx), y=float(my), n=int(len(members)), label=name, long=long))
            print(f"L{level} {c:3d} n={len(members):6d}  {name}   <- {long}", flush=True)
            torch.cuda.empty_cache()
    p = d / f"regions_{a.layout}.json"
    p.write_text(json.dumps(out, indent=0))
    print("wrote", p)


if __name__ == "__main__":
    main()
