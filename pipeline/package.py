"""Build an Idea Atlas package: one zip per field (format: docs/package-format.md).

    source scripts/env.sh
    python pipeline/package.py select  --data data/netsci_clean --out data/pkg_netsci [--frac 0.5]
    GPU=1 python pipeline/package.py fitpca --out data/pkg_netsci          # 8,000 papers, ~5 min
    GPU=k python pipeline/package.py codes  --out data/pkg_netsci --part k/n   # resumable; ~30 papers/s/GPU
    python pipeline/package.py search  --data data/netsci_clean --out data/pkg_netsci
    python pipeline/package.py pack    --data data/netsci_clean --out data/pkg_netsci --field "Network science"

select   which papers get a code (the coarsest-zoom ones: by map level, then most cited, a fraction
         of all), the Morton order of the map, the 8,000 papers the PCA basis is fitted on
fitpca   exact latents of the fit papers -> per-layer slot PCA (128 dims) -> basis.pt
codes    exact latent of every coded paper (as the server computes it) -> int4 code rows, written
         in Morton order to codes_{part}.bin (part k covers a contiguous range of rows)
search   inverted index of title + abstract: words, and adjacent word pairs (no stop word, seen in
         >= 3 papers) for phrase search, hashed into 256 shards
pack     the zip
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

ROW_SLOTS = [16] * 8 + [8] * 8                         # hypernet rows (model layers 8-23)
SLOT_ROW = np.array([r for r, n in enumerate(ROW_SLOTS) for _ in range(n)])
SLOT_J = np.array([j for n in ROW_SLOTS for j in range(n)])
S, D, GROUP = len(SLOT_ROW), 128, 32
ROW_BYTES = S * D // GROUP * 2 + S * D // 2            # fp16 scales + packed int4 = 13,824
N_FIT, TEXT_SHARD, TITLE_SHARD, N_SEARCH_SHARDS = 8000, 512, 2048, 256
# text shards: what a paper card needs (~250 KB); title shards: what map labels and tooltips need (~80 KB)
FORMAT_VERSION = 1


# ------------------------------------------------------------------ helpers

def morton_rank(xy):
    """rank of each point along a Z-order curve over a 16-bit grid of the layout."""
    q = ((xy - xy.min(0)) / (np.ptp(xy, 0) + 1e-12) * 65535).astype(np.uint64)

    def spread(v):
        v = v & 0xFFFF
        v = (v | (v << 8)) & 0x00FF00FF
        v = (v | (v << 4)) & 0x0F0F0F0F
        v = (v | (v << 2)) & 0x33333333
        return (v | (v << 1)) & 0x55555555
    key = spread(q[:, 0]) | (spread(q[:, 1]) << np.uint64(1))
    order = np.argsort(key, kind="stable")
    rank = np.empty(len(xy), np.int64)
    rank[order] = np.arange(len(xy))
    return rank


def fold(s):
    s = unicodedata.normalize("NFKD", str(s))
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


TOKEN = re.compile(r"[a-z0-9]+")
# word pairs with one of these are not indexed (a phrase query checks only its other pairs)
STOP = set("""a an the of in on at to for from by with and or as is are was were be been this that
these those it its we our their which what when where how than then into over under about between
through via using based new two one also not no can may""".split())
MIN_PAIR_DF = 3


def tokens(text):
    return TOKEN.findall(fold(text))


def fnv1a(s):
    """32-bit FNV-1a of the UTF-8 bytes (the app hashes terms the same way)."""
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def varint_deltas(ids):
    out, prev = bytearray(), -1
    for i in ids:
        d = i - prev
        prev = i
        while d >= 0x80:
            out.append((d & 0x7F) | 0x80)
            d >>= 7
        out.append(d)
    return bytes(out)


# ------------------------------------------------------------------ select

def cmd_select(a):
    data, out = Path(a.data), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    papers = pd.read_parquet(data / "papers.parquet", columns=["cited_by_count"])
    lay = np.load(data / "layout.npz")
    level, xy = lay["level_umap"], lay["xy_umap"]
    n = len(level)
    prio = np.lexsort((-papers.cited_by_count.to_numpy(), level))   # coarsest level first, then cites
    coded = np.sort(prio[: int(round(a.frac * n))])
    rank = morton_rank(xy.astype(np.float64))
    coded = coded[np.argsort(rank[coded], kind="stable")]           # code rows in Morton order
    rng = np.random.default_rng(1125)
    fit = np.sort(rng.choice(coded, min(N_FIT, len(coded)), replace=False))
    np.savez(out / "select.npz", coded=coded, rank=rank, fit=fit, frac=a.frac)
    print(f"{n} papers, {len(coded)} coded ({a.frac:.0%}; levels <= {level[coded].max()}), "
          f"codes {len(coded) * ROW_BYTES / 1e9:.2f} GB")
    json.dump(dict(data=str(data.resolve())), open(out / "source.json", "w"))


def source(out):
    return Path(json.load(open(Path(out) / "source.json"))["data"])


# ------------------------------------------------------------------ latents -> codes

def load_model():
    from server import lfm3_common as C
    model, tok = C.load_model()
    return C, model, tok


def exact_slots(C, model, tok, text):
    """[192, 512] float32: the head input of a paper, as the server computes it (max 1,024 tokens)."""
    e = C.extract(model, tok, text, max_length=1024)                 # [16, 1, 16, 512]
    return e[SLOT_ROW, 0, SLOT_J].float()


def cmd_fitpca(a):
    import torch
    out = Path(a.out)
    sel = np.load(out / "select.npz")
    text = pd.read_parquet(source(out) / "papers.parquet", columns=["text"]).text
    C, model, tok = load_model()
    X, t0 = [], time.time()
    for k, i in enumerate(sel["fit"]):
        X.append(exact_slots(C, model, tok, text.iat[i]).half())
        if k % 1000 == 0:
            print(f"fit {k}/{len(sel['fit'])} {time.time() - t0:.0f}s", flush=True)
    X = torch.stack(X).float().cuda()
    mu, U, ev = torch.zeros(16, 512), torch.zeros(16, 512, D), torch.zeros(16, 512)
    for r in range(16):
        Y = X[:, torch.from_numpy(SLOT_ROW == r).cuda()].reshape(-1, 512)
        m = Y.mean(0)
        e, V = torch.linalg.eigh((Y - m).T @ (Y - m) / len(Y))
        mu[r], U[r], ev[r] = m.cpu(), V.flip(1)[:, :D].cpu(), e.flip(0).cpu()
    torch.save(dict(mean=mu, basis=U, ev=ev, n_fit=len(X)), out / "basis.pt")
    kept = (ev[:, :D].sum(1) / ev.sum(1)).numpy()
    print("variance kept per layer:", np.round(kept, 3).tolist())


def encode_rows(c):
    """codes c [n, 192, 128] float32 (torch) -> uint8 rows [n, ROW_BYTES]: fp16 scales, then int4."""
    import torch
    n = c.shape[0]
    g = c.reshape(n, -1, GROUP)                                       # [n, 768, 32]
    s = (g.abs().amax(-1, keepdim=True) / 7).clamp_min(1e-12).half()
    q = (g / s.float()).round().clamp(-8, 7).to(torch.int16) + 8      # 0..15
    q = q.reshape(n, -1).to(torch.uint8)
    packed = q[:, 0::2] | (q[:, 1::2] << 4)                           # low nibble = even index
    sb = s.reshape(n, -1).cpu().numpy().view(np.uint8).reshape(n, -1)
    return np.concatenate([sb, packed.cpu().numpy()], 1)


def cmd_codes(a):
    import torch
    out = Path(a.out)
    sel = np.load(out / "select.npz")
    coded = sel["coded"]
    k, n = map(int, a.part.split("/"))
    lo, hi = len(coded) * k // n, len(coded) * (k + 1) // n
    path = out / f"codes_{k:02d}of{n:02d}.bin"
    done = path.stat().st_size // ROW_BYTES if path.exists() else 0
    with open(path, "r+b" if path.exists() else "wb") as f:      # resume: drop a partial last row
        f.truncate(done * ROW_BYTES)
    if lo + done >= hi:
        return print(f"part {k}/{n}: complete ({hi - lo} rows)")
    text = pd.read_parquet(source(out) / "papers.parquet", columns=["text"]).text
    b = torch.load(out / "basis.pt")
    mu = b["mean"].cuda()[torch.from_numpy(SLOT_ROW).cuda()]         # [192, 512]
    U = b["basis"].cuda()[torch.from_numpy(SLOT_ROW).cuda()]         # [192, 512, 128]
    C, model, tok = load_model()
    t0, buf = time.time(), []
    with open(path, "ab") as f:
        for j in range(lo + done, hi):
            z = exact_slots(C, model, tok, text.iat[coded[j]])
            buf.append(torch.einsum("sd,sdk->sk", z - mu, U))
            if len(buf) == 256 or j == hi - 1:
                f.write(encode_rows(torch.stack(buf)).tobytes())
                f.flush()
                buf = []
            m = j - lo - done
            if m % 2000 == 0:
                print(f"part {k}/{n}: {j - lo}/{hi - lo} {time.time() - t0:.0f}s", flush=True)
    print(f"part {k}/{n}: done {hi - lo} rows")


# ------------------------------------------------------------------ search index

def cmd_search(a):
    from collections import defaultdict
    data, out = Path(a.data), Path(a.out)
    p = pd.read_parquet(data / "papers.parquet", columns=["title", "abstract"])
    post = defaultdict(list)
    t0 = time.time()
    for i, (t, ab) in enumerate(zip(p.title, p.abstract)):
        ws = tokens(f"{t} . {ab}")           # the "." keeps title and abstract words apart (no pair)
        for w in set(ws):
            post[w].append(i)
        for b in set(zip(ws, ws[1:])):
            if b[0] not in STOP and b[1] not in STOP:
                post[f"{b[0]} {b[1]}"].append(i)
        if i % 100000 == 0:
            print(f"index {i}/{len(p)} {time.time() - t0:.0f}s, {len(post)} terms", flush=True)
    shards = [bytearray() for _ in range(N_SEARCH_SHARDS)]
    counts = [0] * N_SEARCH_SHARDS
    n_terms = n_pairs_dropped = 0
    for term, ids in post.items():
        if " " in term and (len(ids) < MIN_PAIR_DF or any(w in STOP for w in term.split())):
            n_pairs_dropped += 1                # rare pairs and pairs with a stop word
            continue
        h = fnv1a(term) % N_SEARCH_SHARDS
        tb, pb = term.encode("utf-8"), varint_deltas(ids)
        shards[h] += len(tb).to_bytes(2, "little") + tb + len(ids).to_bytes(4, "little") \
            + len(pb).to_bytes(4, "little") + pb
        counts[h] += 1
        n_terms += 1
    d = out / "search"
    d.mkdir(exist_ok=True)
    for h in range(N_SEARCH_SHARDS):
        (d / f"{h:03d}.bin").write_bytes(counts[h].to_bytes(4, "little") + bytes(shards[h]))
    import zlib
    tot = sum(len(s) for s in shards)
    comp = sum(len(zlib.compress(bytes(s), 6)) for s in shards)
    print(f"search: {n_terms} terms ({n_pairs_dropped} rare / stop-word pairs dropped), {tot / 1e6:.0f} MB raw, "
          f"{comp / 1e6:.0f} MB deflated, {comp / N_SEARCH_SHARDS / 1e6:.2f} MB per shard")


# ------------------------------------------------------------------ pack

NOTICE = """Idea Atlas package: {field}

Paper metadata (titles, abstracts, years, venues, authors, citation counts) come from OpenAlex
(https://openalex.org), released under CC0. Abstracts are reconstructed from OpenAlex's inverted
indexes; their copyright stays with the authors and publishers.

Positions and codes are computed with LFM3-1.7B (Liquid AI, LFM Open License v1.0) and a Doc2LoRA
hypernetwork trained by the Idea Atlas authors.
"""


def cmd_pack(a):
    data, out = Path(a.data), Path(a.out)
    sel = np.load(out / "select.npz")
    coded, rank = sel["coded"], sel["rank"]
    papers = pd.read_parquet(data / "papers.parquet")
    n = len(papers)
    lay = np.load(data / "layout.npz")
    subfields = sorted(papers.subfield.unique().tolist())
    sub = papers.subfield.map({s: i for i, s in enumerate(subfields)}).to_numpy(np.uint8)
    rec = np.zeros(n, dtype=[("x", "<f4"), ("y", "<f4"), ("level", "u1"), ("sub", "u1"), ("year", "<u2")])
    rec["x"], rec["y"] = lay["xy_umap"][:, 0], lay["xy_umap"][:, 1]
    rec["level"], rec["sub"] = lay["level_umap"], sub
    rec["year"] = papers.year.fillna(0).to_numpy().clip(0, 65535)
    code_row = np.full(n, -1, np.int32)
    code_row[coded] = np.arange(len(coded), dtype=np.int32)
    parts = sorted(out.glob("codes_*of*.bin"))
    size = sum(p.stat().st_size for p in parts)
    assert size == len(coded) * ROW_BYTES, f"codes: {size} bytes, expected {len(coded) * ROW_BYTES}"
    import torch
    b = torch.load(out / "basis.pt")
    basis = np.concatenate([b["mean"].numpy().astype("<f4").ravel(), b["basis"].numpy().astype("<f4").ravel()])
    manifest = dict(
        format="idea-atlas-package", version=FORMAT_VERSION, field=a.field, n_papers=n,
        n_coded=int(len(coded)), code_fraction=float(sel["frac"]), layouts=["umap"],
        subfields=subfields, text_shard_size=TEXT_SHARD,
        n_text_shards=int((n + TEXT_SHARD - 1) // TEXT_SHARD), title_shard_size=TITLE_SHARD, search_shards=N_SEARCH_SHARDS,
        search_tokenizer="NFKD, drop combining marks, lowercase, [a-z0-9]+; pairs of adjacent tokens "
                         "(title and abstract kept apart); FNV-1a 32 of the UTF-8 term mod shards",
        code=dict(slots=S, dims=D, quant="int4", group=GROUP, scale="fp16", row_bytes=ROW_BYTES,
                  layout="768 fp16 scales then 12,288 bytes of int4 pairs (low nibble first), value = (nibble - 8) * scale",
                  slot_rows=ROW_SLOTS, model_layers=list(range(8, 24))),
        model=dict(base="LiquidAI/LFM3-1.7B", hypernet="lfm3-1.7b-d2l stage-3 DPO checkpoint-250",
                   latent="hypernet head input, 192 slots x 512, unit length per slot"),
        has_regions=(data / "regions_umap.json").exists(), has_authors=(data / "authors.parquet").exists(),
        created=time.strftime("%Y-%m-%d"))
    dst = out / f"{a.name}.zip"
    t0 = time.time()
    DEF, STO = zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED
    with zipfile.ZipFile(dst, "w", allowZip64=True) as z:
        def put(name, data_bytes, comp=DEF):
            z.writestr(zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0)), data_bytes, compress_type=comp,
                       compresslevel=6 if comp == DEF else None)
        put("manifest.json", json.dumps(manifest, indent=1))
        put("NOTICE.txt", NOTICE.format(field=a.field))
        put("points.bin", rec.tobytes())
        put("cites.bin", papers.cited_by_count.fillna(0).to_numpy().clip(0, 2**32 - 1).astype("<u4").tobytes())
        put("titles.json", json.dumps(papers.title.fillna("").tolist(), ensure_ascii=False))
        put("order.bin", rank.astype("<i4").tobytes())
        put("code_row.bin", code_row.astype("<i4").tobytes())
        put("basis.bin", basis.tobytes(), STO)
        by_rank = np.argsort(rank)
        cols = dict(t="title", a="abstract", y="year", j="journal", d="doi", o="openalex_paper_id", s="subfield")
        for s0 in range(0, n, TEXT_SHARD):
            rows = papers.iloc[by_rank[s0:s0 + TEXT_SHARD]]
            recs = [{k: (None if pd.isna(v) else (int(v) if isinstance(v, (np.integer,)) else v))
                     for k, v in zip(cols, r)} for r in rows[list(cols.values())].itertuples(index=False)]
            put(f"text/{s0 // TEXT_SHARD:05d}.json", json.dumps(recs, ensure_ascii=False))
        for s0 in range(0, n, TITLE_SHARD):              # [title, journal] in Morton order
            rows = papers.iloc[by_rank[s0:s0 + TITLE_SHARD]]
            put(f"titles/{s0 // TITLE_SHARD:05d}.json", json.dumps(
                [[t if isinstance(t, str) else "", j if isinstance(j, str) else ""] for t, j in zip(rows.title, rows.journal)],
                ensure_ascii=False))
        print(f"text shards done {time.time() - t0:.0f}s", flush=True)
        for f in sorted((out / "search").glob("*.bin")):
            put(f"search/{f.name}", f.read_bytes())
        if manifest["has_regions"]:
            put("regions.json", (data / "regions_umap.json").read_text())
        if manifest["has_authors"]:
            au = pd.read_parquet(data / "authors.parquet")
            put("authors.json", json.dumps([dict(id=int(r.author_id), name=r.name, orcid=None if pd.isna(r.orcid) else r.orcid)
                                            for r in au.itertuples()], ensure_ascii=False))
            pa = pd.read_parquet(data / "paper_authors.parquet")
            pos = pd.Series(np.arange(n), index=papers.paper_id.to_numpy())
            pidx = pos.reindex(pa.paper_id.to_numpy()).to_numpy()
            ok = ~np.isnan(pidx)
            pairs = np.stack([pidx[ok].astype(np.int32), pa.author_id.to_numpy()[ok].astype(np.int32)], 1)
            put("paper_authors.bin", pairs.astype("<i4").tobytes())
        zi = zipfile.ZipInfo("codes.bin", date_time=(2026, 1, 1, 0, 0, 0))
        zi.compress_type = STO
        with z.open(zi, "w", force_zip64=True) as w:      # streamed, uncompressed (read by byte range)
            for p in parts:
                with open(p, "rb") as f:
                    while chunk := f.read(64 << 20):
                        w.write(chunk)
    print(f"{dst}: {dst.stat().st_size / 1e9:.2f} GB in {time.time() - t0:.0f}s")


def cmd_verify(a):
    """read the zip as the app would: text lookup through order.bin, codes through code_row.bin
    (byte range of the stored entry), decode -> compare with the exact latent of the same papers"""
    import torch
    out = Path(a.out)
    z = zipfile.ZipFile(out / f"{a.name}.zip")
    man = json.loads(z.read("manifest.json"))
    n, S_ = man["n_papers"], man["text_shard_size"]
    order = np.frombuffer(z.read("order.bin"), "<i4")
    code_row = np.frombuffer(z.read("code_row.bin"), "<i4")
    titles = json.loads(z.read("titles.json"))
    papers = pd.read_parquet(source(out) / "papers.parquet", columns=["title", "text"])
    rng = np.random.default_rng(0)
    for i in rng.choice(n, 5, replace=False):                         # text shards
        r = order[i]
        rec = json.loads(z.read(f"text/{r // S_:05d}.json"))[r % S_]
        assert rec["t"] == papers.title.iat[i] == titles[i], (i, rec["t"][:60])
    info = z.getinfo("codes.bin")
    raw = open(out / f"{a.name}.zip", "rb")
    raw.seek(info.header_offset + 26)
    nlen, xlen = np.frombuffer(raw.read(4), "<u2")
    data_off = info.header_offset + 30 + int(nlen) + int(xlen)        # where the stored bytes start
    bb = np.frombuffer(z.read("basis.bin"), "<f4")
    mu, U = bb[:16 * 512].reshape(16, 512), bb[16 * 512:].reshape(16, 512, D)
    C, model, tok = load_model()
    coded = np.flatnonzero(code_row >= 0)
    cos = []
    for i in rng.choice(coded, 20, replace=False):
        raw.seek(data_off + int(code_row[i]) * ROW_BYTES)
        row = np.frombuffer(raw.read(ROW_BYTES), np.uint8)
        sc = row[:1536].view("<f2").astype(np.float32)
        pk = row[1536:]
        q = np.empty(S * D, np.float32)
        q[0::2], q[1::2] = (pk & 15).astype(np.float32) - 8, (pk >> 4).astype(np.float32) - 8
        c = (q.reshape(-1, GROUP) * sc[:, None]).reshape(S, D)
        zr = mu[SLOT_ROW] + np.einsum("sk,sdk->sd", c, U[SLOT_ROW])
        zr /= np.linalg.norm(zr, axis=1, keepdims=True)
        ze = exact_slots(C, model, tok, papers.text.iat[i]).cpu().numpy()
        cos.append(float((zr * ze).sum(1).mean()))
    print(f"text lookups OK; codes: mean slot cosine to the exact latent {np.mean(cos):.4f} (min {np.min(cos):.4f}) "
          f"over {len(cos)} papers; codes.bin data at byte {data_off}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("--data")
    ap.add_argument("--out", required=True)
    ap.add_argument("--frac", type=float, default=0.5)
    ap.add_argument("--part", default="0/1")
    ap.add_argument("--field", default="")
    ap.add_argument("--name", default="atlas")
    a = ap.parse_args()
    globals()[f"cmd_{a.cmd}"](a)
