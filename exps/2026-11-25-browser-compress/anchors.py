"""Anchors: decode blank points and boxes from a subset of papers only (NOTE.md, "Anchors").

Every paper keeps its 2-D position (display); only anchor papers ship a decoding code (slot PCA
128, int8). A single clicked paper is encoded from its text in the browser (exact), so only blends
are tested here:
  blank  a click 1.5 local spacings from a paper; reference = the server's affine LLE weights over
         the 8 nearest papers (all papers), anchors = the same over the 8 nearest anchors
  box    a disc holding the 300 papers nearest a random paper; reference = mean of all 300
         exact latents, anchors = mean of the anchors inside (the 8 nearest anchors if none)
Anchor sets: lod7 / lod8 = papers with map level <= 7 / 8 (most cited per cell, spatially even;
3.5% / 12.8% of the map), rand7 / rand8 = random sets of the same sizes.
Metric: NLL of the reference's exact greedy decode under the variant (as `ref` in measure.py).

Subcommands: prep | extract --part i/n | refgen --part i/n | score --part i/n | report
"""
import argparse
import glob
import json
import time

import numpy as np
import torch

import measure as Ms
from measure import ATLAS, OUT

import os
N_CASES, BOX_N, K = 50, 300, 8
TAG = os.environ.get("ANCHOR_TAG", "")              # "" = first run (lod7/8, rand7/8); "2" = half-size sets
SETS = ("lod7", "lod8", "rand7", "rand8") if not TAG else ("rand50", "rand25", "lod9")
CODEC = "int8" if not TAG else "int4"


def anchor_sets():
    lay = np.load(ATLAS / "layout.npz")
    lvl = lay["level_umap"]
    rng = np.random.default_rng(7)
    out = {}
    if not TAG:
        for z in (7, 8):
            a = np.flatnonzero(lvl <= z)
            out[f"lod{z}"] = a
            out[f"rand{z}"] = np.sort(rng.choice(len(lvl), len(a), replace=False))
        return out
    n = len(lvl)
    out["rand50"] = np.sort(rng.choice(n, n // 2, replace=False))
    out["rand25"] = np.sort(rng.choice(n, n // 4, replace=False))
    out["lod9"] = np.flatnonzero(lvl <= 9)
    return out


def cmd_prep(a):
    from scipy.spatial import cKDTree
    XY = np.load(ATLAS / "layout.npz")["xy_umap"]
    tree = cKDTree(XY)
    A = anchor_sets()
    atree = {k: cKDTree(XY[v]) for k, v in A.items()}
    rng = np.random.default_rng(2511)
    seeds = rng.choice(len(XY), 2 * N_CASES, replace=False)
    cases = []
    for s in seeds[:N_CASES]:
        _, nn = tree.query(XY[s], k=9)
        spacing = np.linalg.norm(XY[nn[1:]] - XY[s], axis=1).mean()
        ang = rng.uniform(0, 2 * np.pi)
        x, y = XY[s] + 1.5 * spacing * np.array([np.cos(ang), np.sin(ang)])
        c = dict(kind="blank", xy=[float(x), float(y)])
        nb, w = Ms.local_linear(XY, tree, x, y, k=K)
        c["all"] = dict(ids=nb.tolist(), w=w.tolist())
        for k, v in A.items():
            _, j = atree[k].query([x, y], k=K)
            nb = v[j]
            sub = cKDTree(XY[nb])
            _, w = Ms.local_linear(XY[nb], sub, x, y, k=K)   # weights over these 8 anchors
            order = sub.query([x, y], k=K)[1]
            c[k] = dict(ids=nb[order].tolist(), w=w.tolist())
        cases.append(c)
    for s in seeds[N_CASES:]:
        _, nn = tree.query(XY[s], k=BOX_N)
        c = dict(kind="box", center=int(s), all=dict(ids=nn.tolist(), w=[1 / BOX_N] * BOX_N))
        inside = set(nn.tolist())
        for k, v in A.items():
            ids = v[np.isin(v, nn)].tolist()
            if not ids:
                ids = v[atree[k].query(XY[s], k=K)[1]].tolist()
            c[k] = dict(ids=ids, w=[1 / len(ids)] * len(ids))
        cases.append(c)
    if TAG:   # a clicked paper: its own code if it has one, else LLE over the 8 nearest anchors
        for s in rng.choice(len(XY), N_CASES, replace=False):
            x, y = XY[s]
            c = dict(kind="single", paper=int(s), all=dict(ids=[int(s)], w=[1.0]))
            for k, v in A.items():
                if np.isin(s, v):
                    c[k] = dict(ids=[int(s)], w=[1.0], own=True)
                    continue
                _, j = atree[k].query([x, y], k=K)
                nb = v[j]
                sub = cKDTree(XY[nb])
                _, w = Ms.local_linear(XY[nb], sub, x, y, k=K)
                c[k] = dict(ids=nb[sub.query([x, y], k=K)[1]].tolist(), w=w.tolist(), own=False)
            cases.append(c)
    for c in cases:
        for k in ("all",) + SETS:
            c[k]["ids"] = [int(i) for i in c[k]["ids"]]
    need = sorted({i for c in cases for k in ("all",) + SETS for i in c[k]["ids"]})
    json.dump(dict(cases=cases, need=need, sizes={k: int(len(v)) for k, v in A.items()}),
              open(OUT / f"anchor{TAG}_cases.json", "w"))
    nb = {k: np.mean([len(c[k]["ids"]) for c in cases if c["kind"] == "box"]) for k in SETS}
    print(f"cases {len(cases)}, papers to extract {len(need)}, anchors per box {nb}")


def load_cases():
    return json.load(open(OUT / f"anchor{TAG}_cases.json"))


def cmd_extract(a):
    import pandas as pd
    C, model, tok = Ms.load_model()
    have = set()
    for f in glob.glob(str(OUT / "lat_atlas_*.pt")):
        have |= set(torch.load(f, mmap=True).keys())
    need = [i for i in Ms.part_of(load_cases()["need"], a.part) if i not in have]
    papers = pd.read_parquet(ATLAS / "papers.parquet", columns=["text"])
    out, t0 = {}, time.time()
    for k, i in enumerate(need):
        out[i] = Ms.gather(C.extract(model, tok, papers.text.iat[i], max_length=1024)).half().cpu()
        if k % 1000 == 0:
            print(f"{k}/{len(need)} {time.time() - t0:.0f}s", flush=True)
    torch.save(out, OUT / f"lat_atlas_anchor{TAG}_{a.part.replace('/', 'of')}.pt")


def cmd_refgen(a):
    C, model, tok = Ms.load_model()
    cs = load_cases()["cases"]
    lat = Ms.atlas_latents()
    p = Ms.prompt_ids(tok, Ms.ABSTRACT_PROMPT)
    x = torch.tensor([p], device=model.device)
    out = {}
    for ci, c in Ms.part_of(list(enumerate(cs)), a.part):
        C.internalize(model, Ms.mixed("exact", lat, c["all"]["ids"], c["all"]["w"]))
        with torch.inference_mode():
            g = model.generate(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=Ms.REF_TOKENS,
                               do_sample=False, repetition_penalty=1.05,
                               pad_token_id=tok.pad_token_id or tok.eos_token_id)
        model.reset()
        out[ci] = g[0, len(p):].tolist()
    json.dump(out, open(OUT / f"anchor{TAG}_ref_{a.part.replace('/', 'of')}.json", "w"))


def cmd_score(a):
    C, model, tok = Ms.load_model()
    cs = load_cases()["cases"]
    lat = Ms.atlas_latents()
    ref = {}
    for f in glob.glob(str(OUT / f"anchor{TAG}_ref_*.json")):
        ref.update({int(k): v for k, v in json.load(open(f)).items()})
    codec = Ms.SlotCodec(torch.load(OUT / "slotpca_atlas.pt"), Ms.uniform(128), CODEC)
    p = Ms.prompt_ids(tok, Ms.ABSTRACT_PROMPT)
    fout = open(OUT / f"anchor{TAG}_score_{a.part.replace('/', 'of')}.jsonl", "w")
    for ci, c in Ms.part_of(list(enumerate(cs)), a.part):
        runs = [("all_exact", "all", "exact"), (f"all_{CODEC}", "all", codec), ("nodoc", None, None)]
        runs += [(f"{k}_{n}", k, cd) for k in SETS for n, cd in (("exact", "exact"), (CODEC, codec))]
        for name, k, cd in runs:
            latent = None if k is None else Ms.mixed(cd, lat, c[k]["ids"], c[k]["w"])
            nll = Ms.target_nll(C, model, latent, p, ref[ci])
            fout.write(json.dumps(dict(i=ci, kind=c["kind"], variant=name, ref=nll,
                                       n=0 if k is None else len(c[k]["ids"]))) + "\n")
        fout.flush()


def cmd_report(a):
    import pandas as pd
    df = pd.DataFrame([json.loads(l) for f in glob.glob(str(OUT / f"anchor{TAG}_score_*.jsonl")) for l in open(f)])
    sizes = load_cases()["sizes"]
    kinds = [k for k in ("single", "blank", "box") if k in set(df.kind)]
    lines = ["| variant | anchors | " + " | ".join(f"{k}: NLL (kept)" for k in kinds) + " | box: anchors used |",
             "|---" * (len(kinds) + 3) + "|"]
    tab = {}
    for kind, g in df.groupby("kind"):
        h = g.pivot_table(index="i", columns="variant", values="ref")
        kept = (h["nodoc"].values[:, None] - h.values) / (h["nodoc"] - h["all_exact"]).values[:, None]
        kept = pd.DataFrame(kept, columns=h.columns).median()
        n = g.pivot_table(index="i", columns="variant", values="n").mean()
        tab[kind] = {v: (f"{h[v].mean():.3f} ({kept[v]:.0%})", n[v]) for v in h.columns}
    order = ["all_exact", f"all_{CODEC}"] + [f"{k}_{n}" for k in SETS for n in ("exact", CODEC)] + ["nodoc"]
    for v in order:
        k = v.split("_")[0]
        lines.append(f"| {v} | {sizes.get(k, 'all')} | " + " | ".join(tab[kd][v][0] for kd in kinds)
                     + f" | {tab['box'][v][1]:.0f} |")
    lines.append("\ncells: mean NLL of the reference decode (median share of the all-paper exact gain over no document kept)")
    (OUT / f"anchor{TAG}_results.md").write_text("\n".join(lines))
    print("\n".join(lines))


def cmd_local(a):
    """Reference-free check (tag 2): does the decode at a point describe the papers actually there?
    blank: mean NLL of the abstracts of the 8 papers nearest the click; single (uncoded in a set):
    NLL of the clicked paper's own abstract. Variants: all papers exact, each set (CODEC), no document."""
    import pandas as pd
    C, model, tok = Ms.load_model()
    cs = load_cases()["cases"]
    lat = Ms.atlas_latents()
    codec = Ms.SlotCodec(torch.load(OUT / "slotpca_atlas.pt"), Ms.uniform(128), CODEC)
    papers = pd.read_parquet(ATLAS / "papers.parquet", columns=["abstract"])
    p = Ms.prompt_ids(tok, Ms.ABSTRACT_PROMPT)
    tgt = lambda i: tok(papers.abstract.iat[i], add_special_tokens=False)["input_ids"][:Ms.ABS_TOKENS]
    fout = open(OUT / f"anchor{TAG}_local_{a.part.replace('/', 'of')}.jsonl", "w")
    for ci, c in Ms.part_of(list(enumerate(cs)), a.part):
        if c["kind"] == "box":
            continue
        targets = c["all"]["ids"] if c["kind"] == "blank" else [c["paper"]]
        runs = [("all_exact", "all", "exact"), ("nodoc", None, None)] + [(f"{k}_{CODEC}", k, codec) for k in SETS]
        for name, k, cd in runs:
            if c["kind"] == "single" and k in SETS and c[k].get("own"):
                continue
            latent = None if k is None else Ms.mixed(cd, lat, c[k]["ids"], c[k]["w"])
            nll = float(np.mean([Ms.target_nll(C, model, latent, p, tgt(i)) for i in targets]))
            fout.write(json.dumps(dict(i=ci, kind=c["kind"], variant=name, nll=nll)) + "\n")
        fout.flush()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("--part", default="0/1")
    a = ap.parse_args()
    globals()[f"cmd_{a.cmd}"](a)

