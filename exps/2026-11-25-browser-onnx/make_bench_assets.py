"""Assets for the WebGPU benchmark page (web/bench.html), written to data/bench_web/assets/.

  lora_At_f32.bin / _f16.bin   [16, 7680, R] the LoRA of one atlas paper (exact latent), A transposed
  lora_B_f32.bin  / _f16.bin   [16, R, 2048]
  assets.json                  prompt ids (atlas "abstract" preset), the paper's context ids (encoder
                               test), reference greedy decodes from the PyTorch bf16 d2l model (with
                               and without the LoRA, repetition penalty 1.05), eos ids, paper title
  vocab.json                   token id -> hex of its bytes (byte-level BPE), to show text in JS
Run: GPU=1 source scripts/env.sh && python exps/2026-11-25-browser-onnx/make_bench_assets.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(Path(__file__).parent), str(ROOT / "exps/2026-11-25-browser-compress")]
from server import lfm3_common as C  # noqa: E402
import measure as Ms  # noqa: E402
from test_step import lora_inputs  # noqa: E402

OUT = ROOT / "data/bench_web/assets"
N_REF = 128


def byte_vocab(tok):
    """hex bytes of every token: invert GPT-2's bytes_to_unicode on the token strings."""
    bs = list(range(ord("!"), ord("~") + 1)) + list(range(ord("¡"), ord("¬") + 1)) + list(range(ord("®"), ord("ÿ") + 1))
    cs, n = bs[:], 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    u2b = {chr(c): b for b, c in zip(bs, cs)}
    special = set(tok.all_special_ids)
    out = []
    for i, t in enumerate(tok.convert_ids_to_tokens(list(range(len(tok))))):
        if t is None:
            out.append("")
        elif i in special or any(ch not in u2b for ch in t):
            out.append(t.encode("utf-8").hex() if i not in special else "")
        else:
            out.append(bytes(u2b[ch] for ch in t).hex())
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    model, tok = C.load_model()
    cs = json.load(open(ROOT / "data/browser_compress/cases.json"))
    lat = Ms.atlas_latents()
    idx = cs["cases"][0]["ids"][0]
    papers = pd.read_parquet(ROOT / "data/all_clean/papers.parquet", columns=["title", "text"])
    C.internalize(model, Ms.scatter(lat[idx].float().cuda()))
    A, B = lora_inputs(model.base_model)
    At = A.detach().transpose(1, 2).contiguous().float().cpu().numpy()        # [16, 7680, R]
    Bn = B.detach().float().cpu().numpy()                                     # [16, R, 2048]
    for name, arr in (("lora_At", At), ("lora_B", Bn)):
        arr.astype("<f4").tofile(OUT / f"{name}_f32.bin")
        arr.astype("<f2").tofile(OUT / f"{name}_f16.bin")
    p = Ms.prompt_ids(tok, Ms.ABSTRACT_PROMPT)
    x = torch.tensor([p], device="cuda")
    kw = dict(attention_mask=torch.ones_like(x), do_sample=False, repetition_penalty=1.05,
              pad_token_id=tok.pad_token_id or tok.eos_token_id)
    with torch.inference_mode():
        ref = model.generate(input_ids=x, max_new_tokens=N_REF, **kw)[0, len(p):].tolist()
        model.reset()
        ref0 = model.base_model.generate(input_ids=x, max_new_tokens=48, **kw)[0, len(p):].tolist()
    ctx = C.ctx_tensor(model, tok, papers.text.iat[idx], max_length=1024)[0].tolist()
    for c in cs["cases"]:                  # encoder speed test: a typical-length paper (250-400 tokens)
        enc = C.ctx_tensor(model, tok, papers.text.iat[c["ids"][0]], max_length=1024)[0].tolist()
        if 250 <= len(enc) <= 400:
            break
    eos = tok.eos_token_id
    info = dict(paper_idx=int(idx), title=papers.title.iat[idx], rank=int(At.shape[2]),
                prompt=Ms.ABSTRACT_PROMPT, prompt_ids=p, ctx_ids=ctx, enc_ctx_ids=enc, ref_ids=ref, ref_text=tok.decode(ref),
                ref_nolora_ids=ref0, ref_nolora_text=tok.decode(ref0), rep_penalty=1.05,
                eos_ids=sorted({int(eos)} | {int(i) for i in ([model.base_model.generation_config.eos_token_id]
                                                           if isinstance(model.base_model.generation_config.eos_token_id, int)
                                                           else model.base_model.generation_config.eos_token_id or [])}))
    json.dump(info, open(OUT / "assets.json", "w"))
    voc = byte_vocab(tok)
    json.dump(voc, open(OUT / "vocab.json", "w"))
    ok = bytes.fromhex("".join(voc[i] for i in ref)).decode("utf-8", "replace") == tok.decode(ref, skip_special_tokens=True)
    print(f"paper {idx}: {info['title'][:80]!r}; prompt {len(p)} tok, ctx {len(ctx)} tok, encoder test {len(enc)} tok; vocab decode ok {ok}")
    print("ref:", info["ref_text"][:200])
    print("no LoRA:", info["ref_nolora_text"][:200])


if __name__ == "__main__":
    main()
