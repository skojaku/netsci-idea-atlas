"""How much does the q8 ONNX encoder change a paper's latent and its decode?

Browser plan: latent = hypernet(hidden.8..hidden.23 of the q8 ONNX graph). Here the ONNX graph runs
on onnxruntime CPU (LoRA inputs = rank-1 zeros) and its hidden states replace the hypernet's context
encoder output (SharedPerLayerActivations, [1, 16, T, 2048]) in the PyTorch model; the hypernet and
the decode stay bf16 PyTorch. Compared with the exact server latents (C.extract, max_length 1024).

  score --part i/n   first 60 single cases of cases.json -> data/browser_compress/encq_{part}.jsonl
  report             table -> data/browser_compress/encq_results.md

Run from the repo root:
  GPU=1 source scripts/env.sh && /data2/projects/idea-atlas/venv-onnx/bin/python \
      exps/2026-11-25-browser-onnx/encoder_quality.py score --part 0/3
"""
import argparse
import glob
import json
import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "exps/2026-11-25-browser-compress")]
from server import lfm3_common as C  # noqa: E402
import measure as Ms  # noqa: E402

ONNX = "/data2/projects/idea-atlas/data/onnx_lora/model_q8_lora.onnx"
N = 60
LAYERS = list(range(8, 24))


def onnx_hidden(sess, ids):
    """hidden.8..23 of the q8 graph for one context -> [16, T, 2048] float32."""
    T = len(ids)
    d = dict(input_ids=np.array([ids], np.int64), position_ids=np.arange(T, dtype=np.int64)[None],
             attention_mask=np.ones((1, T), np.int64), logits_to_keep=np.array([1], np.int64))
    for i in sess.get_inputs():
        if i.name.startswith("past_conv"):
            d[i.name] = np.zeros((1, i.shape[1], i.shape[2]), np.float32)
        elif i.name.startswith("past_key_values"):
            d[i.name] = np.zeros((1, 4, 0, 128), np.float32)
    for L in LAYERS:
        d[f"lora_At.{L}"] = np.zeros((7680, 1), np.float32)
        d[f"lora_B.{L}"] = np.zeros((1, 2048), np.float32)
    out = sess.run([f"hidden.{L}" for L in LAYERS], d)
    return np.stack([o[0] for o in out])


def latent_from_features(model, ids, feats):
    """head input (192 active slots) with the context encoder's output replaced by feats [16,T,2048]."""
    enc = model.ctx_encoder
    dt = next(model.hypernet.parameters()).dtype
    f = torch.as_tensor(feats)[None].to(model.device)          # [1, 16, T, 2048]
    orig = enc.forward
    enc.forward = lambda *a, **k: f.to(next(model.base_model.parameters()).dtype)
    cap = {}
    h = model.hypernet.head.register_forward_hook(lambda m, i, o: cap.__setitem__("e", i[0].detach()))
    x = torch.tensor([ids], device=model.device)
    try:
        with torch.inference_mode():
            model.generate_weights(x, torch.ones_like(x))
    finally:
        h.remove()
        enc.forward = orig
        model.reset()
    return Ms.gather(cap["e"][0].float()).half().cpu()


def cmd_score(a):
    import onnxruntime as ort
    import pandas as pd
    model, tok = C.load_model()
    cs = json.load(open(Ms.OUT / "cases.json"))
    singles = [(ci, c) for ci, c in enumerate(cs["cases"]) if c["kind"] == "single"][:N]
    todo = Ms.part_of(singles, a.part)
    lat = Ms.atlas_latents()
    ref = {}
    for f in glob.glob(str(Ms.OUT / "ref_*.json")):
        ref.update({int(k): v for k, v in json.load(open(f)).items()})
    papers = pd.read_parquet(Ms.ATLAS / "papers.parquet", columns=["text", "abstract"])
    so = ort.SessionOptions()
    so.log_severity_level = 3
    so.intra_op_num_threads = 16
    sess = ort.InferenceSession(ONNX, so, providers=["CPUExecutionProvider"])
    codec = Ms.SlotCodec(torch.load(Ms.OUT / "slotpca_atlas.pt"), Ms.uniform(128), "int8")
    p = Ms.prompt_ids(tok, Ms.ABSTRACT_PROMPT)
    fout = open(Ms.OUT / f"encq_{a.part.replace('/', 'of')}.jsonl", "w")
    for k, (ci, c) in enumerate(todo):
        i = c["ids"][0]
        ids = C.ctx_tensor(model, tok, papers.text.iat[i], max_length=1024)[0].tolist()
        exact = lat[i]
        if k == 0:   # sanity: the patch fed with HF's own hidden states reproduces C.extract
            with torch.no_grad():
                hs = model.ctx_encoder(input_ids=torch.tensor([ids], device=model.device),
                                       attention_mask=torch.ones(1, len(ids), device=model.device, dtype=torch.long))
            chk = latent_from_features(model, ids, hs[0].float().cpu().numpy())
            cs_ = torch.nn.functional.cosine_similarity(chk.float(), exact.float(), dim=-1)
            print(f"sanity (HF hidden via patch vs C.extract): slot cos mean {cs_.mean():.5f} min {cs_.min():.5f}",
                  flush=True)
        on = latent_from_features(model, ids, onnx_hidden(sess, ids))
        cos = torch.nn.functional.cosine_similarity(on.float(), exact.float(), dim=-1)
        t_abs = tok(papers.abstract.iat[i], add_special_tokens=False)["input_ids"][:Ms.ABS_TOKENS]
        rec = dict(case=ci, idx=i, T=len(ids), cos_mean=cos.mean().item(), cos_min=cos.min().item())
        variants = {"exact": Ms.scatter(exact.float().cuda()), "onnx_q8": Ms.scatter(on.float().cuda()),
                    "onnx_q8_slot128_int8": Ms.scatter(codec(on)), "nodoc": None}
        for name, latent in variants.items():
            rec[f"abs_{name}"] = Ms.target_nll(C, model, latent, p, t_abs)
            rec[f"ref_{name}"] = Ms.target_nll(C, model, latent, p, ref[ci])
        fout.write(json.dumps(rec) + "\n")
        fout.flush()
        print(f"{k + 1}/{len(todo)} T={len(ids)} cos {rec['cos_mean']:.4f}", flush=True)


def cmd_report(a):
    import pandas as pd
    df = pd.DataFrame([json.loads(l) for f in glob.glob(str(Ms.OUT / "encq_*.jsonl")) for l in open(f)])
    lines = [f"{len(df)} atlas papers (context {df['T'].median():.0f} tokens median). Slot cosine q8-ONNX "
             f"latent vs exact: mean {df.cos_mean.mean():.4f} (per-paper min of slots: median "
             f"{df.cos_min.median():.4f}, worst {df.cos_min.min():.4f}).", "",
             "| latent | abs NLL (kept) | ref NLL (kept) |", "|---|---|---|"]
    for v in ("exact", "onnx_q8", "onnx_q8_slot128_int8", "nodoc"):
        cells = []
        for m in ("abs", "ref"):
            kept = (df[f"{m}_nodoc"] - df[f"{m}_{v}"]) / (df[f"{m}_nodoc"] - df[f"{m}_exact"])
            cells.append(f"{df[f'{m}_{v}'].mean():.3f} ({kept.median():.0%})")
        lines.append(f"| {v} | " + " | ".join(cells) + " |")
    lines.append("\nkept = median share of the exact latent's gain over no document")
    (Ms.OUT / "encq_results.md").write_text("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("--part", default="0/1")
    a = ap.parse_args()
    globals()[f"cmd_{a.cmd}"](a)
