# Export the trained LoRA as model/tool_lora.bin for the browser graph, which adds 128 * (x @ At) @ B to the
# down_proj (feed_forward.w2) output of layers 8-23. peft adds (alpha / r) * x @ A^T @ B^T, so
# At[:, k] = A[k] * s_k, B[k] = B^T[k] * (alpha / r / 128) / s_k, with s_k balancing the two norms (fp16-safe).
# Then check: logits with the exported fp16 At/B through that formula vs peft's own forward (rel err).
# usage: python export.py ADAPTER_DIR OUT.bin [CHECK_STEPS.jsonl] [N_CHECK]   (v2: check prompts and count are arguments)
import json, sys, struct, numpy as np, torch
sys.path.insert(0, "."); from train import BASE, LAYERS, prompt_text
from transformers import AutoTokenizer, AutoModelForCausalLM
from peft import PeftModel
ad, out = sys.argv[1], sys.argv[2]
cfg = json.load(open(f"{ad}/adapter_config.json")); r = cfg["r"]; scaling = cfg["lora_alpha"] / r
from safetensors.torch import load_file
W = load_file(f"{ad}/adapter_model.safetensors")
mats = {}
for L in LAYERS:
    key = [k for k in W if f"layers.{L}.feed_forward.w2.lora_A" in k][0]
    A = W[key].float(); B = W[key.replace("lora_A", "lora_B")].float()     # A [r, 7680], B [2048, r]
    c = scaling / 128.0
    na, nb = A.norm(dim=1), B.norm(dim=0)
    s = torch.sqrt((nb * c) / na.clamp(min=1e-12)).clamp(min=1e-6)
    At = (A * s[:, None]).T.contiguous()            # [7680, r]
    Bg = (B.T * (c / s)[:, None]).contiguous()       # [r, 2048]
    mats[L] = (At.half(), Bg.half())
with open(out, "wb") as f:
    f.write(b"TLRA"); f.write(struct.pack("<III", 1, r, len(LAYERS))); f.write(struct.pack(f"<{len(LAYERS)}I", *LAYERS))
    for L in LAYERS:
        At, Bg = mats[L]
        f.write(At.numpy().astype("<f2").tobytes()); f.write(Bg.numpy().astype("<f2").tobytes())
print(f"wrote {out}: rank {r}, {len(LAYERS)} layers, scaling {scaling}")
# --- check
dev = "cuda"
tok = AutoTokenizer.from_pretrained(BASE)
base = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.float32).to(dev).eval()
chk = sys.argv[3] if len(sys.argv) > 3 else "msgs/steps_dev.jsonl"; NCHK = int(sys.argv[4]) if len(sys.argv) > 4 else 12
steps = [s for l in open(chk) for rr in [json.loads(l)] if rr["status"] == "ok" for s in rr["steps"]][:NCHK]
ids = [tok.encode(prompt_text(s["turns"], s["prefix"]), add_special_tokens=False) for s in steps]
with torch.no_grad():
    base_lg = [base(input_ids=torch.tensor([x], device=dev)).logits[0, -1] for x in ids]
    hooks = []
    for L in LAYERS:
        At, Bg = (m.float().to(dev) for m in mats[L])
        mod = base.model.layers[L].feed_forward.w2
        hooks.append(mod.register_forward_hook(lambda m, i, o, At=At, Bg=Bg: o + 128.0 * (i[0] @ At) @ Bg))
    exp_lg = [base(input_ids=torch.tensor([x], device=dev)).logits[0, -1] for x in ids]
    for h in hooks: h.remove()
    peft = PeftModel.from_pretrained(base, ad).eval()
    peft_lg = [peft(input_ids=torch.tensor([x], device=dev)).logits[0, -1] for x in ids]
rel = [float((e - p).norm() / (p - b).norm()) for e, p, b in zip(exp_lg, peft_lg, base_lg)]
rel_abs = [float((e - p).norm() / p.norm()) for e, p in zip(exp_lg, peft_lg)]
same = sum(int(e.argmax() == p.argmax()) for e, p in zip(exp_lg, peft_lg))
print(f"export vs peft (fp32 base): |delta_export - delta_peft| / |delta_peft| max {max(rel):.2e} mean {np.mean(rel):.2e}; "
      f"|logits diff|/|logits| max {max(rel_abs):.2e}; same argmax {same}/{len(ids)}")
