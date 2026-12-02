"""Reference decodes for the browser app test: papers' package codes -> latent -> PyTorch bf16 greedy
decode (the server's settings), and the token ids of a chat prompt (to check the page's tokenizer).
Run: GPU=1 source scripts/env.sh && python exps/2026-11-25-browser-onnx/ref_decode.py IDX [IDX ...]
"""
import json
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(Path(__file__).parent), str(ROOT / "exps/2026-11-25-browser-compress")]
from server import lfm3_common as C  # noqa: E402
import measure as Ms  # noqa: E402
from export_head import read_package, code, slots_of  # noqa: E402

PROMPTS = {"topic": ("In a few words, name the research topic of this document. Reply with only the topic.", 48),
           "abstract": ("Write a detailed abstract (four to six sentences) describing this research topic: its problem, "
                        "methods, and findings.", 260)}


def main(ids):
    model, tok = C.load_model()
    z, mean, basis, code_row = read_package()
    out = {}
    turns = [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello there"}, {"role": "user", "content": "More?"}]
    out["chat_ids"] = tok.apply_chat_template(turns, tokenize=True, add_generation_prompt=True, return_dict=True,
                                              enable_thinking=False)["input_ids"]
    for i in ids:
        assert code_row[i] >= 0, f"{i} has no code"
        _, _, zn = slots_of(code(z, code_row[i]), mean, basis)
        C.internalize(model, Ms.scatter(torch.tensor(zn, device="cuda")))
        for k, (p, mt) in PROMPTS.items():
            x = torch.tensor([tok.apply_chat_template([{"role": "user", "content": p}], tokenize=True, add_generation_prompt=True,
                                                      return_dict=True, enable_thinking=False)["input_ids"]], device="cuda")
            with torch.inference_mode():          # as the server: greedy, repetition penalty 1.05
                g = model.generate(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=mt, do_sample=False,
                                   repetition_penalty=1.05, pad_token_id=tok.pad_token_id or tok.eos_token_id)
            out[f"{i}:{k}"] = tok.decode(g[0, x.shape[1]:], skip_special_tokens=True)
            print(i, k, repr(out[f"{i}:{k}"][:300]), flush=True)
        model.reset()
    json.dump(out, open(ROOT / "data/bench_web/ref_decode.json", "w"), indent=1)


if __name__ == "__main__":
    main([int(a) for a in sys.argv[1:]])
