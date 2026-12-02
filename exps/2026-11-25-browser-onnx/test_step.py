"""LFM3Step == the d2l model (HF LFM3 + generated LoRA), prefill and token-by-token decode.

Run: GPU=1 source scripts/env.sh && python exps/2026-11-25-browser-onnx/test_step.py
"""
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(Path(__file__).parent), str(ROOT / "exps/2026-11-25-browser-compress")]
from server import lfm3_common as C  # noqa: E402
import measure as Ms  # noqa: E402
from lfm3_step import LORA_LAYERS, LFM3Step  # noqa: E402


def lora_inputs(base):
    """A [16, R, 7680], B [16, R, 2048] from the partials internalize() installed."""
    layers = base.model.model.layers
    A = torch.stack([layers[i].feed_forward.w2.forward.keywords["A"][0] for i in LORA_LAYERS])
    B = torch.stack([layers[i].feed_forward.w2.forward.keywords["B"][0] for i in LORA_LAYERS])
    return A, B


def main():
    model, tok = C.load_model()
    base = model.base_model
    hf = base.model                       # Lfm3ForCausalLM inside the peft wrapper
    step = LFM3Step(hf).eval()
    dt = next(hf.parameters()).dtype
    print("base dtype", dt)
    lat = torch.load(ROOT / "data/browser_compress/lat_qa.pt")[3]
    C.internalize(model, Ms.scatter(lat.float().cuda()))
    A, B = lora_inputs(base)
    print("A", A.shape, A.dtype, "B", B.shape)
    text = "Write a detailed abstract describing this research topic. " * 30   # > 256 tokens
    ids = tok.apply_chat_template([{"role": "user", "content": text}], tokenize=True,
                                  add_generation_prompt=True, return_dict=True,
                                  enable_thinking=False)["input_ids"]
    x = torch.tensor([ids], device="cuda")
    T = x.shape[1]
    print("prompt tokens", T)
    with torch.no_grad():
        ref = base(input_ids=x).logits[0].float()                       # LoRA installed: d2l model
        model.reset()                    # LFM3Step adds the LoRA itself: plain w2 from here on
        st = step.empty_state("cuda", dt)
        pos = torch.arange(T - 8, device="cuda")[None]
        out = step(x[:, :T - 8], pos, *st, A, B)                        # prefill all but 8 tokens
        logits, st = out[0], list(out[1:])
        errs = [(logits[0].float() - ref[T - 9]).abs().max().item()]
        for t in range(T - 8, T):                                       # then one token at a time
            out = step(x[:, t:t + 1], torch.tensor([[t]], device="cuda"), *st, A, B)
            logits, st = out[0], list(out[1:])
            errs.append((logits[0].float() - ref[t]).abs().max().item())
            agree = logits[0].argmax().item() == ref[t].argmax().item()
        scale = ref.abs().max().item()
        print(f"max |logit diff| per step {[round(e, 4) for e in errs]} (logit scale {scale:.1f}); "
              f"last argmax agrees {agree}")
        ref0 = base(input_ids=x).logits[0].float()                      # no LoRA
        z = torch.zeros_like(A)
        out = step(x, torch.arange(T, device="cuda")[None], *step.empty_state("cuda", dt), z, B)
        print(f"no-LoRA max |diff| {(out[0][0].float() - ref0[-1]).abs().max().item():.4f}; "
              f"LoRA effect on last logits {(ref[-1] - ref0[-1]).abs().max().item():.3f}")


if __name__ == "__main__":
    main()
