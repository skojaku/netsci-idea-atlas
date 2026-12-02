"""Idea Atlas server: the 2-D map of a field's Doc2LoRA embeddings, decoded on demand.

Endpoints
  GET  /api/meta                 corpus size, layouts, subfield names
  GET  /api/points?layout=umap   binary point table (x, y float32; level, subfield uint8; year uint16)
  GET  /api/paper/{idx}          one paper's metadata and abstract
  POST /api/locate               2-D click -> neighbours and local-linear weights (no GPU)
  POST /api/decode               2-D click (or paper ids + weights) -> streamed decoded text
  POST /api/chat                 selected papers + chat history -> streamed answer
  POST /api/search               free text -> nearest papers and its position on the map
  GET  /api/regions?layout=umap  model-named regions of the map at three zoom levels
  GET  /api/titles?q=words       title search (every word, most cited first)
  GET  /api/authors?q=name       author search (only when the data dir has authors.parquet)
  GET  /api/author/{author_id}   one author's papers on the map (idx, year) for the trajectory view

Decoding a point of the map. The map is a 2-D picture of a high-dimensional space; a
blank spot has no embedding of its own. We borrow one by local linear approximation
(the inverse of locally linear embedding): take the k papers nearest the click in 2-D,
find convex weights w (w >= 0, sum to 1) that reproduce the click from their 2-D
positions,  min_w || sum_i w_i y_i - q ||^2 + reg ||w||^2,  and apply the same weights to the papers' exact Doc2LoRA latents. The mixed latent is
then loaded into the language model as a LoRA and decoded.

Run:  GPU=0 source scripts/env.sh && uvicorn server.app:app --port 8765
"""
import json
import re
import os
import threading
import unicodedata
from collections import OrderedDict
from pathlib import Path

import faiss
import numpy as np
import pandas as pd
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from scipy.spatial import cKDTree
from transformers import TextIteratorStreamer

from . import lfm3_common as C

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get("ATLAS_DATA", ROOT / "data/250k"))
WEB = ROOT / "web"
NO_MODEL = os.environ.get("ATLAS_NO_MODEL") == "1"   # UI work without a GPU

FIELD = os.environ.get("ATLAS_FIELD", "mathematics")   # named in the chat preamble

PRESETS = {
    "topic": ("In a few words, name the research topic of this document. "
              "Reply with only the topic.", 48),
    "abstract": ("Write a detailed abstract (four to six sentences) describing this research "
                 "topic: its problem, methods, and findings.", 260),
    "title": ("Write a plausible title for a research paper on this topic. Reply with only the title.", 40),
    "questions": ("List three open research questions suggested by this work, one per line.", 200),
}

# ---------------------------------------------------------------- data
papers = pd.read_parquet(DATA / "papers.parquet")
N = len(papers)
SUBFIELDS = sorted(papers.subfield.unique().tolist())
sub_code = papers.subfield.map({s: i for i, s in enumerate(SUBFIELDS)}).to_numpy(np.uint8)
lay = np.load(DATA / "layout.npz")
LAYOUTS = sorted(k[3:] for k in lay.files if k.startswith("xy_"))
XY = {name: lay[f"xy_{name}"] for name in LAYOUTS}
LEVEL = {name: lay[f"level_{name}"] for name in LAYOUTS}
TREES = {name: cKDTree(XY[name]) for name in LAYOUTS}
pca_model = np.load(DATA / "pca_model.npz")
Zp = np.load(DATA / "pca128.npy").astype(np.float32)
Zp /= np.linalg.norm(Zp, axis=1, keepdims=True)
KNN = np.load(DATA / "knn.npz")["nb"]          # high-D cosine neighbours (map graph)
search_index = faiss.IndexFlatIP(Zp.shape[1])
search_index.add(Zp)


def fold(s):
    """Case- and accent-insensitive key for name search."""
    s = unicodedata.normalize("NFKD", str(s))
    return "".join(c for c in s if not unicodedata.combining(c)).lower().replace("‐", "-")


# optional author tables (network-science people atlas)
AUTHORS = None
if (DATA / "authors.parquet").exists():
    AUTHORS = pd.read_parquet(DATA / "authors.parquet").set_index("author_id")
    AUTHORS["key"] = AUTHORS.name.map(fold)
    _pa = pd.read_parquet(DATA / "paper_authors.parquet")
    _pos = pd.Series(papers.idx.to_numpy(), index=papers.paper_id.to_numpy())
    _pa["idx"] = _pos.reindex(_pa.paper_id.to_numpy()).to_numpy()
    _pa = _pa.dropna(subset=["idx"]).astype({"idx": np.int64})
    AUTHOR_PAPERS = _pa.groupby("author_id").idx.apply(np.sort).to_dict()
    PAPER_AUTHORS = _pa.groupby("idx").author_id.apply(list).to_dict()

def norm_words(s):
    """folded text with every run of non-alphanumerics as one space: core-periphery = core–periphery
    = core periphery"""
    return re.sub(r"[^a-z0-9]+", " ", fold(s)).strip()


TITLE_KEY = " " + papers.title.map(norm_words) + " "   # for title search (word starts: " term")

POINTS_BIN = {}
for name in LAYOUTS:
    rec = np.zeros(N, dtype=[("x", "<f4"), ("y", "<f4"), ("level", "u1"), ("sub", "u1"),
                             ("year", "<u2")])
    rec["x"], rec["y"] = XY[name][:, 0], XY[name][:, 1]
    rec["level"], rec["sub"] = LEVEL[name], sub_code
    rec["year"] = papers.year.to_numpy().clip(0, 65535)
    POINTS_BIN[name] = rec.tobytes()

# ---------------------------------------------------------------- model
gpu_lock = threading.Lock()
model = tok = None
if not NO_MODEL:
    model, tok = C.load_model()


class LatentCache:
    """Exact [16, 1, 16, 512] latents, recomputed from text and kept on the GPU (LRU)."""

    def __init__(self, cap=4000):
        self.cap, self.d = cap, OrderedDict()

    def get(self, idx):
        if idx in self.d:
            self.d.move_to_end(idx)
            return self.d[idx]
        e = C.extract(model, tok, papers.text.iat[idx], max_length=1024).half()
        self.d[idx] = e
        if len(self.d) > self.cap:
            self.d.popitem(last=False)
        return e


cache = LatentCache()
MAX_MIX = 128   # papers per mixed latent (box means); each latent is recomputed from text, ~0.03 s


def mix_latents(ids, weights):
    z = None
    for i, w in zip(ids, weights):
        e = cache.get(int(i)).float() * float(w)
        z = e if z is None else z + e
    return z


def simplex_project(v):
    """Euclidean projection onto {w >= 0, sum w = 1}."""
    u = np.sort(v)[::-1]
    css = np.cumsum(u) - 1
    rho = np.nonzero(u - css / np.arange(1, len(v) + 1) > 0)[0][-1]
    return np.maximum(v - css[rho] / (rho + 1), 0)


def local_linear(layout, x, y, k=8, reg=1e-3, iters=500, mode="affine"):
    """Neighbours of a 2-D point and weights that rebuild it from them:
        min_w || P^T w - q ||^2 + reg * s^2 * ||w||^2   s.t. sum w = 1   (+ w >= 0 if convex)
    (s^2 = spread of the neighbours: sum of squared distances to their centroid).
    affine: the LLE weights; outside the neighbours' convex hull some weights go
        negative and the mixed latent EXTRAPOLATES past the papers (it may break: that
        breakdown is shown, not hidden).
    convex: inside the hull identical; outside it the nearest hull point is used."""
    q = np.array([x, y], np.float64)
    dist, nb = TREES[layout].query(q, k=k)
    P = XY[layout][nb].astype(np.float64)
    if dist[0] < 1e-9:   # click right on a paper
        w = np.zeros(k)
        w[0] = 1.0
    else:
        # scale of the ridge = spread of the neighbours themselves (not their distance to
        # the click), so a far click is not regularised back towards the papers
        s2 = max(np.sum((P - P.mean(0)) ** 2), 1e-12)
        A = P - q                                   # residual = A^T w (since sum w = 1)
        G = A @ A.T + reg * s2 * np.eye(k)
    if dist[0] >= 1e-9 and mode == "affine":
        w = np.linalg.solve(G, np.ones(k))
        w /= w.sum()
    elif dist[0] >= 1e-9:
        step = 1.0 / np.linalg.eigvalsh(G)[-1]
        w = np.exp(-(dist / dist.mean()) ** 2)
        w /= w.sum()
        for _ in range(iters):                      # projected gradient on the simplex
            w = simplex_project(w - step * (G @ w))
    # how far the click is from the data, relative to local spacing
    _, nn2 = TREES[layout].query(P[0], k=min(k + 1, N))  # noqa
    spacing = np.linalg.norm(XY[layout][nn2[1:]] - P[0], axis=1).mean() + 1e-12
    return nb, w, float(dist[0] / spacing)


def stream_generate(make_latent, n_mix, turns, max_new_tokens, head_event):
    """SSE: 'stage' events (queued -> embed {n} -> generate) around one 'info' event,
    then 'token' events, then 'done'. The latents are mixed inside the generator (under
    the GPU lock), so the client sees progress while it waits for the GPU and embeds.
    make_latent: () -> latent or None (None = plain base model, no adapter)."""
    def stage(name, **kw):
        return f"event: stage\ndata: {json.dumps(dict(stage=name, **kw))}\n\n"

    def gen():
        yield stage("queued")
        if NO_MODEL:
            yield f"event: info\ndata: {json.dumps(head_event)}\n\n"
            yield f"data: {json.dumps('(model disabled: ATLAS_NO_MODEL=1)')}\n\n"
            yield "event: done\ndata: {}\n\n"
            return
        with gpu_lock:
            yield stage("embed", n=int(n_mix))
            latent = make_latent()
            yield f"event: info\ndata: {json.dumps(head_event)}\n\n"
            if latent is not None:
                C.internalize(model, latent)
                gen_fn = model.generate
            else:                      # plain base model, no adapter
                model.reset()
                gen_fn = model.base_model.generate
            yield stage("generate")
            ids = tok.apply_chat_template(turns, tokenize=True, add_generation_prompt=True,
                                          return_dict=True, enable_thinking=False)["input_ids"]
            x = torch.tensor([ids], device=model.device)
            streamer = TextIteratorStreamer(tok, skip_prompt=True, skip_special_tokens=True)
            kw = dict(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=max_new_tokens,
                      do_sample=False, repetition_penalty=1.05, streamer=streamer,
                      pad_token_id=tok.pad_token_id or tok.eos_token_id)
            th = threading.Thread(target=lambda: torch.inference_mode()(gen_fn)(**kw))
            th.start()
            try:
                for piece in streamer:
                    piece = piece.replace("<think>", "").replace("</think>", "")
                    if piece:
                        yield f"data: {json.dumps(piece)}\n\n"
            finally:                   # client gone: let generation end before releasing the GPU
                th.join()
                model.reset()
        yield "event: done\ndata: {}\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream")


def paper_brief(i):
    r = papers.iloc[int(i)]
    return dict(idx=int(i), title=r.title, year=int(r.year), journal=r.journal or "",
                subfield=r.subfield, cites=int(r.cited_by_count))


# ---------------------------------------------------------------- api
app = FastAPI(title="Idea Atlas")


@app.get("/api/meta")
def meta():
    return dict(n=N, layouts=LAYOUTS, subfields=SUBFIELDS, presets=list(PRESETS),
                max_level=int(max(LEVEL[n].max() for n in LAYOUTS)), model=not NO_MODEL,
                data=DATA.name, authors=AUTHORS is not None)


@app.get("/api/points")
def points(layout: str = "umap"):
    if layout not in POINTS_BIN:
        raise HTTPException(404, f"layout {layout}")
    return Response(POINTS_BIN[layout], media_type="application/octet-stream")


@app.get("/api/paper/{idx}")
def paper(idx: int):
    if not 0 <= idx < N:
        raise HTTPException(404)
    r = papers.iloc[idx]
    doi = r.doi if isinstance(r.doi, str) else None
    authors = []
    if AUTHORS is not None:
        authors = [dict(id=int(a), name=AUTHORS.name.at[a]) for a in PAPER_AUTHORS.get(idx, [])
                   if a in AUTHORS.index]
    return dict(paper_brief(idx), abstract=r.abstract, doi=doi, authors=authors,
                openalex=f"https://openalex.org/W{r.openalex_paper_id}")


@app.get("/api/regions")
def regions(layout: str = "umap"):
    """Model-named map regions (pipeline/region_labels.py), if built for this layout."""
    p = DATA / f"regions_{layout}.json"
    if not p.exists():
        raise HTTPException(404)
    return json.loads(p.read_text())


def title_match(q):
    """indices of papers whose title contains every term of q, most cited first (see titles)"""
    q = fold(q)
    terms = [norm_words(p) for p in re.findall(r'"([^"]+)"', q)]
    terms += [norm_words(w) for w in re.sub(r'"[^"]*"', " ", q).split()]
    terms = [t for t in terms if t]
    if not terms:
        return np.zeros(0, int)
    m = np.ones(N, bool)
    for t in terms:
        m &= TITLE_KEY.str.contains(" " + t, regex=False).to_numpy()
    ids = np.flatnonzero(m)
    return ids[np.argsort(-papers.cited_by_count.to_numpy()[ids], kind="stable")]


@app.get("/api/title_ids")
def title_ids(q: str):
    """every title hit (for highlighting and box filtering), most cited first"""
    return title_match(q).tolist()


@app.get("/api/titles")
def titles(q: str, k: int = 500):
    """Papers whose title contains every term of q, most cited first. A term is a word or a "quoted
    phrase"; it must start at a word start; case, accents, hyphens and dashes are ignored."""
    return [paper_brief(i) for i in title_match(q)[:k]]


@app.get("/api/authors")
def authors(q: str, k: int = 20):
    """Authors whose name contains every word of q (accent- and case-insensitive),
    most papers on the map first. OpenAlex may split one person over several IDs, so
    the same name can appear more than once."""
    if AUTHORS is None:
        raise HTTPException(404, "no author tables for this map")
    words = fold(q).split()
    if not words:
        return []
    m = np.ones(len(AUTHORS), bool)
    for w in words:
        m &= AUTHORS.key.str.contains(w, regex=False).to_numpy()
    hit = AUTHORS[m].sort_values("n_map", ascending=False).head(k)
    out = []
    for aid, r in hit.iterrows():
        yrs = papers.year.to_numpy()[AUTHOR_PAPERS[aid]]
        yrs = yrs[yrs > 0] if (yrs > 0).any() else yrs
        out.append(dict(id=int(aid), name=r["name"], n=int(r.n_map), y0=int(yrs.min()), y1=int(yrs.max()),
                        orcid=r.orcid if isinstance(r.orcid, str) else None))
    return out


@app.get("/api/author/{aid}")
def author(aid: int):
    if AUTHORS is None or aid not in AUTHOR_PAPERS:
        raise HTTPException(404)
    ids = AUTHOR_PAPERS[aid]
    ids = ids[papers.year.to_numpy()[ids] > 0]          # undated records cannot be placed in time
    return dict(id=aid, name=AUTHORS.name.at[aid], idx=ids.tolist(),
                year=papers.year.to_numpy()[ids].tolist())


@app.get("/api/neighbors/{idx}")
def neighbors(idx: int, k: int = 8):
    """Nearest papers in the embedding space (not on the 2-D map)."""
    if not 0 <= idx < N:
        raise HTTPException(404)
    return [paper_brief(i) for i in KNN[idx][:k]]


class Locate(BaseModel):
    layout: str = "umap"
    x: float
    y: float
    k: int = 8
    weights: str = "affine"   # affine (extrapolates) | convex (snaps to the papers)


@app.post("/api/locate")
def locate(q: Locate):
    nb, w, far = local_linear(q.layout, q.x, q.y, q.k, mode=q.weights)
    return dict(neighbors=[dict(paper_brief(i), w=float(wi)) for i, wi in zip(nb, w)], far=far)


class Decode(BaseModel):
    layout: str = "umap"
    x: float | None = None
    y: float | None = None
    k: int = 8
    ids: list[int] | None = None         # decode given papers instead of a map point
    weights: list[float] | None = None   # default: equal weights
    weight_mode: str = "affine"          # blank points: affine (extrapolates) | convex
    preset: str = "topic"
    prompt: str | None = None
    max_tokens: int | None = None


@app.post("/api/decode")
def decode(q: Decode):
    if q.ids:
        ids = np.array(q.ids[:MAX_MIX])
        w = np.array(q.weights if q.weights else [1.0] * len(ids), float)
        w /= w.sum()
        far = 0.0
    else:
        ids, w, far = local_linear(q.layout, q.x, q.y, q.k, mode=q.weight_mode)
    text, mt = PRESETS.get(q.preset, PRESETS["topic"])
    if q.prompt:
        text = q.prompt
    info = dict(neighbors=[dict(paper_brief(i), w=float(wi)) for i, wi in list(zip(ids, w))[:60]], n=len(ids),
                far=far, prompt=text, neg=float(-w[w < 0].sum()))
    return stream_generate(lambda: mix_latents(ids, w), len(ids), [{"role": "user", "content": text}],
                           q.max_tokens or mt, info)


class Chat(BaseModel):
    ids: list[int]
    messages: list[dict]   # [{role: user|assistant, content}]
    max_tokens: int = 400
    # adapter: mean latent only | titles: adapter + "N papers" preamble with titles
    # text: base model reading titles + abstracts | adapter+text: both
    mode: str = "adapter+text"
    weights: list[float] | None = None   # set when chatting with a map point (a blend)


def chat_preamble(ids, with_abstracts):
    lines = []
    for k, i in enumerate(ids, 1):
        r = papers.iloc[int(i)]
        lines.append(f"[{k}] {r.title} ({int(r.year)})")
        if with_abstracts:
            lines.append(r.abstract[:1500])
    head = (f"You are discussing a set of {len(ids)} research papers selected on a map of "
            f"{FIELD}. Treat them as a group of papers, not a single document. "
            f"Refer to papers by their [number]. Answer from what the papers say; when they do "
            f"not say something, reason from their content and say that you are doing so.\n\n")
    return head + "\n".join(lines)


@app.post("/api/chat")
def chat(q: Chat):
    if not q.ids:
        raise HTTPException(400, "select at least one paper")
    ids = q.ids[:MAX_MIX] if q.weights else q.ids[:64]
    if q.weights:                      # a map point: its own (possibly extrapolated) blend
        w = np.array(q.weights[:len(ids)], float)
        q.mode = "adapter"             # its papers' texts would describe them, not the point
    else:
        w = np.full(len(ids), 1 / len(ids))
    use_adapter = q.mode in ("adapter", "titles", "adapter+text")
    turns = [dict(role=m["role"], content=m["content"]) for m in q.messages
             if m.get("role") in ("user", "assistant")][-8:]
    if q.mode != "adapter" and turns:
        pre = chat_preamble(ids[:24], with_abstracts=q.mode in ("text", "adapter+text"))
        turns[0] = dict(role="user", content=pre + "\n\nQuestion: " + turns[0]["content"])
    return stream_generate(lambda: mix_latents(ids, w) if use_adapter else None,
                           len(ids) if use_adapter else 0, turns, q.max_tokens, dict(n=len(ids), mode=q.mode))


class Search(BaseModel):
    text: str
    layout: str = "umap"
    k: int = 20


@app.post("/api/search")
def search(q: Search):
    """Embed free text with the hypernetwork and place it on the map (out-of-sample:
    the position is the similarity-weighted mean of its nearest papers' positions)."""
    if NO_MODEL:
        raise HTTPException(503, "model disabled")
    with gpu_lock:
        e = C.extract(model, tok, q.text, max_length=1024)
    v = e[:, 0].mean(1).flatten().cpu().numpy()
    z = (v - pca_model["mean"]) @ pca_model["components"]
    z = (z / np.linalg.norm(z)).astype(np.float32)[None]
    sim, nb = search_index.search(z, q.k)
    sim, nb = sim[0], nb[0]
    wt = np.exp((sim - sim.max()) / 0.02)
    pos = (XY[q.layout][nb] * wt[:, None]).sum(0) / wt.sum()
    return dict(x=float(pos[0]), y=float(pos[1]),
                hits=[dict(paper_brief(i), sim=float(s)) for i, s in zip(nb, sim)])


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


app.mount("/static", StaticFiles(directory=WEB), name="static")
