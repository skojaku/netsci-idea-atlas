"""How small can the decode path get for a browser (WebGPU) atlas without losing quality?

Three measurements (NOTE.md):
  1. fold     per-layer slot PCA folded into the hypernet head: is it exact?
  2. latents  slot PCA (d dims per 512-d slot), per-layer trimming from PLAN.md decision 25
              (layers 14 and 23 need no document slots; per-layer d), int8 / int4 codes
  3. base     LFM3 base weights fake-quantised to int8 (per output channel) or int4
              (symmetric, groups of 32 along the input), LoRA and hypernet head untouched

Quality, all teacher-forced (no sampling):
  qa      answer NLL on 100 held-out QA documents (ds_0999, same as decision 24's nll_check)
  abs     atlas papers: NLL of the paper's own abstract under the "abstract" decode prompt
  ref     atlas papers AND mixtures (box means, blank-point LLE blends): NLL of the exact
          model's greedy decode (bf16 base, exact latents) under the variant = how close the
          variant stays to what the server shows today
For each metric we also report "kept" = (NLL_nodoc - NLL_variant) / (NLL_nodoc - NLL_exact).

Latents are always extracted with the bf16 model (the server would ship codes made that way);
quantised base runs only change the decode side.

Subcommands
  prep                     choose fit papers, eval papers and mixture cases -> cases.json   CPU
  extract --part i/n       exact latents of every paper / QA doc needed      -> lat_*.pt     GPU
  fitpca                   per-layer slot PCA on the atlas fit papers        -> slotpca_atlas.pt
  fold                     measurement 1                                     -> fold.json    GPU
  refgen --part i/n        exact greedy decodes of the atlas cases           -> ref_*.json   GPU
  score --base B --part i/n  all variants, teacher-forced                     -> score_*.jsonl GPU
  fitrvq                   per-layer RVQ codebooks on the slot PCA 128 codes -> rvq_atlas.pt
  report                   tables                                            -> results.md

Env: source ../../scripts/env.sh (GPU=k). Outputs in $OUT (default data/browser_compress).
"""
import argparse
import glob
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
OUT = Path(os.environ.get("OUT", ROOT / "data/browser_compress"))
ATLAS = Path(os.environ.get("ATLAS_DATA", ROOT / "data/all_clean"))
D24 = Path(os.environ.get("D24", ROOT / "data/compress_d24"))   # decision-24 PCA + ds_0999

N_FIT, N_EVAL, N_BOX, N_BLANK, N_QA = 8000, 150, 50, 50, 100
BOX_SIZE, REF_TOKENS, ABS_TOKENS = 16, 160, 256
ABSTRACT_PROMPT = ("Write a detailed abstract (four to six sentences) describing this research "
                   "topic: its problem, methods, and findings.")

# model layer = 8 + hypernet row; rows 0-7 have 16 slots, rows 8-15 have 8 (192 active slots)
ROW_SLOTS = [16] * 8 + [8] * 8
SLOT_ROW = torch.tensor([r for r, n in enumerate(ROW_SLOTS) for _ in range(n)])
SLOT_J = torch.tensor([j for n in ROW_SLOTS for j in range(n)])
S = len(SLOT_ROW)


# ------------------------------------------------------------------ helpers

def gather(full):
    """[16, 1, 16, 512] head input -> active slots [192, 512]."""
    return full[SLOT_ROW, 0, SLOT_J]


def scatter(slots):
    """active slots [192, 512] -> [16, 1, 16, 512] (inactive slots zero; they are masked anyway)."""
    full = slots.new_zeros(16, 1, 16, slots.shape[-1])
    full[SLOT_ROW, 0, SLOT_J] = slots
    return full


def part_of(items, part):
    i, n = map(int, part.split("/"))
    return items[i::n]


def load_model(base="bf16"):
    from server import lfm3_common as C
    model, tok = C.load_model()
    if base != "bf16":
        fake_quant(model.base_model, base)
    return C, model, tok


@torch.no_grad()
def fake_quant(base_model, mode):
    """Weight-only round-to-nearest quantisation of every nn.Linear of the base LM, in place
    (dequantised back to the original dtype). int8: symmetric per output channel.
    int4: symmetric, groups of 32 along the input dimension (like ONNX MatMulNBits q4, block 32)."""
    n = 0
    for name, m in base_model.named_modules():
        if not isinstance(m, torch.nn.Linear) or "lora_" in name:   # base weights only
            continue
        W = m.weight.data
        Wf = W.float()
        if mode == "int4" and Wf.shape[1] % 32:   # tiny layers: per-channel int8 instead
            print(f"  {name} {tuple(Wf.shape)}: not a multiple of 32, int8", flush=True)
            s = Wf.abs().amax(1, keepdim=True).clamp_min(1e-12) / 127
            W.copy_(((Wf / s).round().clamp(-127, 127) * s).to(W.dtype))
            n += 1
            continue
        if mode == "int8":
            s = Wf.abs().amax(1, keepdim=True).clamp_min(1e-12) / 127
            Q = (Wf / s).round().clamp(-127, 127) * s
        elif mode == "int4":
            o, i = Wf.shape
            g = Wf.view(o, i // 32, 32)
            s = g.abs().amax(-1, keepdim=True).clamp_min(1e-12) / 7
            Q = ((g / s).round().clamp(-8, 7) * s).view(o, i)
        else:
            raise ValueError(mode)
        W.copy_(Q.to(W.dtype))
        n += 1
    print(f"fake_quant {mode}: {n} linear layers", flush=True)


def prompt_ids(tok, text):
    return tok.apply_chat_template([{"role": "user", "content": text}], tokenize=True,
                                   add_generation_prompt=True, return_dict=True,
                                   enable_thinking=False)["input_ids"]


@torch.no_grad()
def target_nll(C, model, latent, prompt, target):
    """mean NLL of target token ids after prompt ids; latent [16,1,16,512] or None (no doc)."""
    ids = prompt + target
    x = torch.tensor([ids[:-1]], device=model.device)
    if latent is not None:
        C.internalize(model, latent)
    else:
        model.reset()
    try:
        logits = model.base_model(input_ids=x, logits_to_keep=len(target)).logits[0].float()
    finally:
        model.reset()
    lp = F.log_softmax(logits, -1)
    tgt = torch.tensor(target, device=model.device)
    return -lp.gather(1, tgt[:, None]).mean().item()


# ------------------------------------------------------------------ prep

def local_linear(XY, tree, x, y, k=8, reg=1e-3):
    """server/app.py local_linear, affine mode (the server default)."""
    q = np.array([x, y], np.float64)
    dist, nb = tree.query(q, k=k)
    P = XY[nb].astype(np.float64)
    s2 = max(np.sum((P - P.mean(0)) ** 2), 1e-12)
    A = P - q
    G = A @ A.T + reg * s2 * np.eye(k)
    w = np.linalg.solve(G, np.ones(k))
    return nb, w / w.sum()


def cmd_prep(a):
    import pandas as pd
    from scipy.spatial import cKDTree
    rng = np.random.default_rng(1125)
    papers = pd.read_parquet(ATLAS / "papers.parquet", columns=["idx", "title"])
    N = len(papers)
    perm = rng.permutation(N)
    fit = perm[:N_FIT].tolist()
    pool = perm[N_FIT:]
    ev = pool[:N_EVAL].tolist()
    knn = np.load(ATLAS / "knn.npz")["nb"]
    XY = np.load(ATLAS / "layout.npz")["xy_umap"]
    tree = cKDTree(XY)
    cases = [dict(kind="single", ids=[i], w=[1.0]) for i in ev]
    for s in pool[N_EVAL:N_EVAL + N_BOX]:   # box: a paper and its 15 high-D neighbours, equal weights
        ids = [int(s)] + knn[s][:BOX_SIZE - 1].tolist()
        cases.append(dict(kind="box", ids=ids, w=[1 / len(ids)] * len(ids)))
    for s in pool[N_EVAL + N_BOX:N_EVAL + N_BOX + N_BLANK]:   # blank spot 1.5 local spacings away
        _, nn = tree.query(XY[s], k=9)
        spacing = np.linalg.norm(XY[nn[1:]] - XY[s], axis=1).mean()
        ang = rng.uniform(0, 2 * np.pi)
        x, y = XY[s] + 1.5 * spacing * np.array([np.cos(ang), np.sin(ang)])
        nb, w = local_linear(XY, tree, x, y)
        cases.append(dict(kind="blank", ids=nb.tolist(), w=w.tolist(), neg=float(-w[w < 0].sum())))
    for c in cases:
        c["ids"] = [int(i) for i in c["ids"]]
    need = sorted(set(fit) | {i for c in cases for i in c["ids"]})
    OUT.mkdir(parents=True, exist_ok=True)
    json.dump(dict(fit=[int(i) for i in fit], cases=cases, need=need), open(OUT / "cases.json", "w"))
    print(f"fit {len(fit)}, cases {len(cases)}, papers to extract {len(need)}")


# ------------------------------------------------------------------ extract

def qa_docs():
    sys.path.insert(0, str(Path(__file__).parent))
    import pyarrow.parquet as pq
    rows = pq.read_table(D24 / "ds_0999.parquet").slice(0, N_QA).to_pylist()
    return rows


def qa_split(tok, r):
    text = tok.decode(r["ctx_ids"])
    doc = text.split("<|im_start|>user\n", 1)[1].split("<|im_end|>", 1)[0]
    ids = r["input_ids"][0]
    s, e = r["response_start_end"][0]
    return doc, ids, s, e


def cmd_extract(a):
    import pandas as pd
    C, model, tok = load_model()
    cs = json.load(open(OUT / "cases.json"))
    papers = pd.read_parquet(ATLAS / "papers.parquet", columns=["text"])
    need = part_of(cs["need"], a.part)
    i_part = a.part.replace("/", "of")
    out = {}
    t0 = time.time()
    for k, i in enumerate(need):   # server.app LatentCache uses max_length=1024
        out[i] = gather(C.extract(model, tok, papers.text.iat[i], max_length=1024)).half().cpu()
        if k % 500 == 0:
            print(f"{k}/{len(need)} {time.time() - t0:.0f}s", flush=True)
    torch.save(out, OUT / f"lat_atlas_{i_part}.pt")
    if a.part.startswith("0/"):    # the QA docs once (nll_check tokenisation, no truncation)
        from ctx_to_lora.data.processing import tokenize_ctx_text
        q = []
        for r in qa_docs():
            doc, *_ = qa_split(tok, r)
            q.append(gather(C.extract(model, tok, doc, max_length=100000)).half().cpu())
        torch.save(torch.stack(q), OUT / "lat_qa.pt")
    print(f"done {len(need)} in {time.time() - t0:.0f}s")


def atlas_latents():
    d = {}
    for f in sorted(glob.glob(str(OUT / "lat_atlas_*.pt"))):
        d.update(torch.load(f))
    return d


# ------------------------------------------------------------------ PCA

def cmd_fitpca(a):
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    X = torch.stack([lat[i] for i in cs["fit"]]).float().cuda()   # (n, 192, 512)
    mu = torch.zeros(16, 512, device="cuda")
    U = torch.zeros(16, 512, 512, device="cuda")
    ev = torch.zeros(16, 512, device="cuda")
    for r in range(16):
        Y = X[:, SLOT_ROW == r].reshape(-1, 512)
        mu[r] = Y.mean(0)
        Yc = Y - mu[r]
        cov = Yc.T @ Yc / len(Yc)
        e, V = torch.linalg.eigh(cov)
        U[r], ev[r] = V.flip(1), e.flip(0)
    torch.save(dict(slot_mu=mu.cpu(), slot_U=U.cpu(), slot_ev=ev.cpu(), n_fit=len(X)),
               OUT / "slotpca_atlas.pt")
    frac = (ev.cumsum(1) / ev.sum(1, keepdim=True)).cpu()
    for d in (32, 64, 128):
        print(f"variance kept at d={d}: " + " ".join(f"{frac[r, d - 1]:.2f}" for r in range(16)))
    p = torch.load(D24 / "pca.pt", map_location="cpu", mmap=True, weights_only=False)
    torch.save(dict(slot_mu=p["slot_mu"].float(), slot_U=p["slot_U"].float(), slot_ev=p["slot_ev"]),
               OUT / "slotpca_d24.pt")


# ------------------------------------------------------------------ compressors

class SlotCodec:
    """Per-layer slot PCA with per-row dims dims[r] (0 = slot replaced by zero or by the mean),
    optional code quantisation (int8: absmax per slot; int4: absmax per group of 32), and
    unit re-normalisation of the reconstructed slot (the head was trained on unit vectors)."""

    def __init__(self, pca, dims, quant=None, renorm=True, empty="zero"):
        self.mu, self.U = pca["slot_mu"].float().cuda(), pca["slot_U"].float().cuda()
        self.dims, self.quant, self.renorm, self.empty = dims, quant, renorm, empty
        self.code_size = sum(ROW_SLOTS[r] * dims[r] for r in range(16))

    def quantise(self, c):
        if self.quant is None or c.shape[-1] == 0:
            return c
        g = 32 if self.quant == "int4" else c.shape[-1]
        if c.shape[-1] % g:
            g = c.shape[-1]
        qmax = 7 if self.quant == "int4" else 127
        v = c.view(*c.shape[:-1], -1, g)
        s = (v.abs().amax(-1, keepdim=True) / qmax).clamp_min(1e-12).half().float()  # fp16 scales
        return ((v / s).round().clamp(-qmax - 1, qmax) * s).view(c.shape)

    def __call__(self, slots):
        """slots [192, 512] (any dtype) -> reconstructed [192, 512] float32."""
        x = slots.float().cuda()
        out = torch.empty_like(x)
        for r in range(16):
            m = SLOT_ROW == r
            d = self.dims[r]
            if d == 0:
                out[m] = 0 if self.empty == "zero" else self.mu[r]
                continue
            U = self.U[r, :, :d]
            c = self.quantise((x[m] - self.mu[r]) @ U)
            out[m] = self.mu[r] + c @ U.T
            if self.renorm:
                out[m] = F.normalize(out[m], dim=-1)
        return out


class RVQCodec(SlotCodec):
    """Slot PCA 128 code -> residual vector quantisation: M stages, each a per-layer codebook of
    K vectors; a slot is stored as M indices (M bytes for K = 256). Codebooks from fitrvq."""

    def __init__(self, pca, rvq, M):
        super().__init__(pca, uniform(rvq["d"]))
        self.cb = rvq["codebooks"][:, :M].float().cuda()      # (16 rows, Mmax, K, d)
        self.M = M
        self.code_size = S * M                                # bytes per paper (K = 256)

    def quantise_row(self, c, r):
        out = torch.zeros_like(c)
        res = c
        for m in range(self.M):
            cb = self.cb[r, m]
            j = torch.cdist(res, cb).argmin(1)
            out = out + cb[j]
            res = c - out
        return out

    def __call__(self, slots):
        x = slots.float().cuda()
        out = torch.empty_like(x)
        d = self.dims[0]
        for r in range(16):
            m = SLOT_ROW == r
            U = self.U[r, :, :d]
            c = self.quantise_row((x[m] - self.mu[r]) @ U, r)
            out[m] = F.normalize(self.mu[r] + c @ U.T, dim=-1)
        return out


def kmeans(X, K, iters=25, seed=0):
    g = torch.Generator(device=X.device).manual_seed(seed)
    C = X[torch.randperm(len(X), generator=g, device=X.device)[:K]].clone()
    for _ in range(iters):
        j = torch.cdist(X, C).argmin(1)
        cnt = torch.bincount(j, minlength=K).float()
        C_new = torch.zeros_like(C).index_add_(0, j, X) / cnt.clamp_min(1)[:, None]
        empty = cnt == 0
        C = torch.where(empty[:, None], X[torch.randint(len(X), (K,), generator=g, device=X.device)], C_new)
    return C


def cmd_fitrvq(a):
    """per-layer RVQ codebooks (K = 256, up to 16 stages) on the slot PCA 128 codes of the fit papers."""
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    pca = torch.load(OUT / "slotpca_atlas.pt")
    X = torch.stack([lat[i] for i in cs["fit"]]).float().cuda()
    d, K, Mmax = 128, 256, 16
    cbs = torch.zeros(16, Mmax, K, d)
    for r in range(16):
        Y = (X[:, SLOT_ROW == r].reshape(-1, 512) - pca["slot_mu"][r].cuda()) @ pca["slot_U"][r, :, :d].cuda()
        res, tot = Y.clone(), Y.pow(2).sum().item()
        for m in range(Mmax):
            C = kmeans(res, K, seed=m)
            res = res - C[torch.cdist(res, C).argmin(1)]
            cbs[r, m] = C.cpu()
            if m in (3, 7, 15):
                print(f"row {r} stage {m + 1}: residual energy {res.pow(2).sum().item() / tot:.3f}", flush=True)
    torch.save(dict(codebooks=cbs, d=d, K=K), OUT / "rvq_atlas.pt")


def uniform(d):
    return [d] * 16


# decision 25: rows (model layer - 8) by importance; 14 (row 6) and 23 (row 15) need no slots
ALLOC_A = [128, 128, 128, 128, 64, 128, 0, 64, 64, 64, 128, 32, 64, 64, 64, 0]   # 16,128 numbers
ALLOC_B = [64, 64, 64, 64, 32, 64, 0, 32, 32, 32, 64, 16, 32, 32, 32, 0]         # 8,064
ALLOC_C = [128, 128, 128, 128, 128, 128, 0, 128, 128, 128, 128, 128, 128, 128, 128, 0]  # 21,504


def variants(pca_atlas, pca_d24, base):
    """name -> callable(slots[192,512]) -> slots or the strings 'exact' / 'nodoc'."""
    v = {"exact": "exact", "nodoc": "nodoc"}
    if base != "bf16":   # base-quant runs: only what the browser would ship
        for q in (None, "int8"):
            v[f"atlas_alloc_a_{q or 'fp16'}"] = SlotCodec(pca_atlas, ALLOC_A, q)
            v[f"atlas_slot128_{q or 'fp16'}"] = SlotCodec(pca_atlas, uniform(128), q)
        return v
    v["mean"] = SlotCodec(pca_atlas, uniform(0), empty="mean", renorm=False)
    for name, p in (("d24", pca_d24), ("atlas", pca_atlas)):
        for d in (32, 64, 128):
            v[f"{name}_slot{d}"] = SlotCodec(p, uniform(d))
    v["atlas_slot128_norenorm"] = SlotCodec(pca_atlas, uniform(128), renorm=False)   # = folded head
    v["atlas_slot512_norenorm"] = SlotCodec(pca_atlas, uniform(512), renorm=False)   # sanity: exact
    v["atlas_alloc_c_zero"] = SlotCodec(pca_atlas, ALLOC_C, empty="zero")
    v["atlas_alloc_c_mean"] = SlotCodec(pca_atlas, ALLOC_C, empty="mean")
    v["atlas_alloc_a"] = SlotCodec(pca_atlas, ALLOC_A)
    v["atlas_alloc_b"] = SlotCodec(pca_atlas, ALLOC_B)
    for q in ("int8", "int4"):
        v[f"atlas_slot128_{q}"] = SlotCodec(pca_atlas, uniform(128), q)
        v[f"atlas_alloc_a_{q}"] = SlotCodec(pca_atlas, ALLOC_A, q)
    if (OUT / "rvq_atlas.pt").exists():
        rvq = torch.load(OUT / "rvq_atlas.pt")
        for M in (4, 8, 16):
            v[f"atlas_rvq{M}"] = RVQCodec(pca_atlas, rvq, M)
    return v


def mixed(codec, lat, ids, w):
    """the server's mix: weighted sum of per-paper latents (no re-normalisation of the mix);
    each paper is compressed / reconstructed on its own first."""
    z = None
    for i, wi in zip(ids, w):
        s = lat[i].float().cuda() if codec == "exact" else codec(lat[i])
        z = s * float(wi) if z is None else z + s * float(wi)
    return scatter(z)


# ------------------------------------------------------------------ 1 fold

def cmd_fold(a):
    """head(mu + U c) == head(mu) + (head U) c, per layer, with the real head weights."""
    C, model, tok = load_model()
    hn = model.hypernet
    W = hn.head.weight.float()                       # (16, 512, 9728)
    pca = torch.load(OUT / "slotpca_atlas.pt")
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    ids = [c["ids"][0] for c in cs["cases"] if c["kind"] == "single"][:50]
    res = {}
    for d in (128, 64):
        mu, U = pca["slot_mu"].cuda(), pca["slot_U"][:, :, :d].cuda()
        Wmu = torch.einsum("rd,rdo->ro", mu, W)      # folded head: bias term (16, 9728)
        WU = torch.einsum("rdk,rdo->rko", U, W)      # folded head: (16, d, 9728)
        err, err16, errm, rn = [], [], [], []
        rows = SLOT_ROW.cuda()
        for i in ids:
            x = lat[i].float().cuda()
            c = torch.einsum("sd,sdk->sk", x - mu[rows], U[rows])
            rec = mu[rows] + torch.einsum("sk,sdk->sd", c, U[rows])
            ref = torch.einsum("sd,sdo->so", rec, W[rows])                      # fp32 head, unfolded
            mod = hn.head(scatter(rec)[None].to(hn.head.weight.dtype)).float()[0][SLOT_ROW, 0, SLOT_J]
            fold = Wmu[rows] + torch.einsum("sk,sko->so", c, WU[rows])           # folded head
            err.append(((fold - ref).norm() / ref.norm()).item())
            f16 = Wmu.half()[rows].float() + torch.einsum("sk,sko->so", c.half().float(), WU.half()[rows].float())
            err16.append(((f16 - ref).norm() / ref.norm()).item())
            errm.append(((mod - ref).norm() / ref.norm()).item())
            rn.append((rec.norm(dim=-1) - 1).abs().mean().item())
        res[f"d{d}"] = dict(rel_err_fold_fp32=float(np.mean(err)), rel_err_fold_fp16=float(np.mean(err16)),
                            rel_err_model_head_dtype=float(np.mean(errm)),
                            mean_abs_norm_deviation=float(np.mean(rn)),
                            folded_head_params=int(WU.numel() + Wmu.numel()),
                            head_params=int(W.numel()))
    res["head_dtype"] = str(hn.head.weight.dtype)
    json.dump(res, open(OUT / "fold.json", "w"), indent=1)
    print(json.dumps(res, indent=1))


# ------------------------------------------------------------------ refgen

def cmd_refgen(a):
    import pandas as pd
    C, model, tok = load_model()
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    todo = part_of(list(enumerate(cs["cases"])), a.part)
    p = prompt_ids(tok, ABSTRACT_PROMPT)
    x = torch.tensor([p], device=model.device)
    out = {}
    t0 = time.time()
    for k, (ci, c) in enumerate(todo):
        C.internalize(model, mixed("exact", lat, c["ids"], c["w"]))
        with torch.inference_mode():
            g = model.generate(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=REF_TOKENS,
                               do_sample=False, repetition_penalty=1.05,
                               pad_token_id=tok.pad_token_id or tok.eos_token_id)
        model.reset()
        out[ci] = g[0, len(p):].tolist()
        if k % 20 == 0:
            print(f"{k}/{len(todo)} {time.time() - t0:.0f}s: {tok.decode(out[ci][:40])!r}", flush=True)
    json.dump(out, open(OUT / f"ref_{a.part.replace('/', 'of')}.json", "w"))


# ------------------------------------------------------------------ score

def cmd_score(a):
    import pandas as pd
    C, model, tok = load_model(a.base)
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    ref = {}
    for f in glob.glob(str(OUT / "ref_*.json")):
        ref.update({int(k): v for k, v in json.load(open(f)).items()})
    papers = pd.read_parquet(ATLAS / "papers.parquet", columns=["abstract"])
    V = variants(torch.load(OUT / "slotpca_atlas.pt"), torch.load(OUT / "slotpca_d24.pt"), a.base)
    if a.only:
        import re
        V = {k: v for k, v in V.items() if re.search(a.only, k)}
    p_abs = prompt_ids(tok, ABSTRACT_PROMPT)
    jobs = [("atlas", ci) for ci in range(len(cs["cases"]))]
    jobs += [("qa", qi) for qi in range(N_QA)]
    jobs = part_of(jobs, a.part)
    qa = qa_docs() if any(j[0] == "qa" for j in jobs) else None
    lat_qa = torch.load(OUT / "lat_qa.pt") if qa else None
    tag = f"_{a.tag}" if a.tag else ""
    fout = open(OUT / f"score_{a.base}{tag}_{a.part.replace('/', 'of')}.jsonl", "w")
    t0 = time.time()
    for k, (src, i) in enumerate(jobs):
        for name, codec in V.items():
            rec = dict(src=src, i=i, variant=name, base=a.base,
                       code=getattr(codec, "code_size", 98304 if codec == "exact" else 0))
            if src == "qa":
                _, ids, s, e = qa_split(tok, qa[i])
                latent = None if codec == "nodoc" else (
                    scatter(lat_qa[i].float().cuda()) if codec == "exact" else scatter(codec(lat_qa[i])))
                rec["qa"] = target_nll(C, model, latent, ids[:s], ids[s:e])
            else:
                c = cs["cases"][i]
                rec["kind"] = c["kind"]
                latent = None if codec == "nodoc" else mixed(codec, lat, c["ids"], c["w"])
                rec["ref"] = target_nll(C, model, latent, p_abs, ref[i])
                if c["kind"] == "single":
                    t = tok(papers.abstract.iat[c["ids"][0]], add_special_tokens=False)["input_ids"][:ABS_TOKENS]
                    rec["abs"] = target_nll(C, model, latent, p_abs, t)
            fout.write(json.dumps(rec) + "\n")
        fout.flush()
        if k % 25 == 0:
            print(f"{k}/{len(jobs)} {time.time() - t0:.0f}s", flush=True)


# ------------------------------------------------------------------ examples

def cmd_examples(a):
    """greedy decodes of a few cases with the browser setting (slot128 int8 codes) on this base,
    next to the exact bf16 reference -> examples_{base}.json"""
    C, model, tok = load_model(a.base)
    cs = json.load(open(OUT / "cases.json"))
    lat = atlas_latents()
    ref = {}
    for f in glob.glob(str(OUT / "ref_*.json")):
        ref.update({int(k): v for k, v in json.load(open(f)).items()})
    codec = SlotCodec(torch.load(OUT / "slotpca_atlas.pt"), uniform(128), "int8")
    pick = [i for k in ("single", "box", "blank") for i in [j for j, c in enumerate(cs["cases"]) if c["kind"] == k][:3]]
    p = prompt_ids(tok, ABSTRACT_PROMPT)
    x = torch.tensor([p], device=model.device)
    out = []
    for i in pick:
        c = cs["cases"][i]
        C.internalize(model, mixed(codec, lat, c["ids"], c["w"]))
        with torch.inference_mode():
            g = model.generate(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=REF_TOKENS,
                               do_sample=False, repetition_penalty=1.05,
                               pad_token_id=tok.pad_token_id or tok.eos_token_id)
        model.reset()
        out.append(dict(case=i, kind=c["kind"], exact_bf16=tok.decode(ref[i], skip_special_tokens=True),
                        browser=tok.decode(g[0, len(p):], skip_special_tokens=True)))
    json.dump(out, open(OUT / f"examples_{a.base}.json", "w"), indent=1)


# ------------------------------------------------------------------ report

def cmd_report(a):
    import pandas as pd
    rows = [json.loads(l) for f in glob.glob(str(OUT / "score_*.jsonl")) for l in open(f)]
    df = pd.DataFrame(rows)
    df["metric_kind"] = np.where(df.src == "qa", "qa", df.kind)
    lines = []
    for base, g in df.groupby("base"):
        lines.append(f"\n## base {base}\n")
        cols = []
        tab = {}
        for mk, metric in (("qa", "qa"), ("single", "abs"), ("single", "ref"), ("box", "ref"), ("blank", "ref")):
            h = g[g.metric_kind == mk].pivot_table(index="i", columns="variant", values=metric)
            if h.empty:
                continue
            col = f"{mk}:{metric}"
            cols.append(col)
            m = h.mean()
            kept = (h["nodoc"].values[:, None] - h.values) / (h["nodoc"] - h["exact"]).values[:, None]
            kept = pd.DataFrame(kept, columns=h.columns).median()
            tab[col] = {v: f"{m[v]:.3f} ({kept[v]:.0%})" for v in h.columns}
        t = pd.DataFrame(tab)
        t.insert(0, "code", g.groupby("variant").code.first())
        t = t.sort_values("code", ascending=False)
        lines.append("| variant | " + " | ".join(t.columns) + " |")
        lines.append("|---" * (len(t.columns) + 1) + "|")
        for v, r in t.iterrows():
            lines.append(f"| {v} | " + " | ".join(str(x) for x in r.values) + " |")
    lines.append("\ncells: mean NLL (median share of the exact model's gain over no-document kept)")
    (OUT / "results.md").write_text("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("--part", default="0/1")
    ap.add_argument("--base", default="bf16")
    ap.add_argument("--only", default="")      # score: regex of variant names
    ap.add_argument("--tag", default="")       # score: output file tag
    a = ap.parse_args()
    globals()[f"cmd_{a.cmd}"](a)
