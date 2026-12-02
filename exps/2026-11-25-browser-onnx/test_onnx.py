"""The LoRA-augmented official q8 ONNX (onnxruntime, CPU) vs the d2l model (PyTorch bf16).

Checks, for one ds_0999 document's LoRA and a ~60-token prompt:
  logits of the prefill (no LoRA and with LoRA), and of 4 decode steps fed with the present state
  the LoRA effect (with - without) in ONNX vs in PyTorch
  hidden.L outputs vs HF hidden_states[L] (the hypernet encoder's input)
Run: GPU=1 source scripts/env.sh && /data2/projects/idea-atlas/venv-onnx/bin/python test_onnx.py ONNX
"""
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(Path(__file__).parent), str(ROOT / "exps/2026-11-25-browser-compress")]
from server import lfm3_common as C  # noqa: E402
import measure as Ms  # noqa: E402
from test_step import lora_inputs  # noqa: E402


def main(path):
    model, tok = C.load_model()
    base = model.base_model
    lat = torch.load(ROOT / "data/browser_compress/lat_qa.pt")[3]
    C.internalize(model, Ms.scatter(lat.float().cuda()))
    A, B = lora_inputs(base)                       # [16, 32, 7680], [16, 32, 2048]
    ids = Ms.prompt_ids(tok, "Write a detailed abstract (four to six sentences) describing this research topic.")
    x = torch.tensor([ids], device="cuda")
    T = len(ids)
    with torch.no_grad():
        pt_l = base(input_ids=x).logits[0].float().cpu().numpy()
        model.reset()
        out0 = base(input_ids=x, output_hidden_states=True)
        pt_0 = out0.logits[0].float().cpu().numpy()
        hs = [h[0].float().cpu().numpy() for h in out0.hidden_states]
    gen = pt_l[-1].argmax()

    so = ort.SessionOptions()
    so.log_severity_level = 3
    sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
    meta = {i.name: i for i in sess.get_inputs()}
    f32 = np.float32

    def feeds(tokens, pos, state, lora):
        d = dict(input_ids=np.array([tokens], np.int64), position_ids=np.array([pos], np.int64),
                 attention_mask=np.ones((1, pos[-1] + 1), np.int64))
        if "logits_to_keep" in meta:
            d["logits_to_keep"] = np.array([len(tokens)], np.int64)
        d.update(state)
        for j, L in enumerate(range(8, 24)):
            if lora:
                d[f"lora_At.{L}"] = A[j].detach().T.contiguous().cpu().numpy().astype(f32)
                d[f"lora_B.{L}"] = B[j].detach().cpu().numpy().astype(f32)
            else:
                d[f"lora_At.{L}"] = np.zeros((7680, 1), f32)
                d[f"lora_B.{L}"] = np.zeros((1, 2048), f32)
        return d

    def empty():
        s = {}
        for n, i in meta.items():
            if n.startswith("past_conv"):
                s[n] = np.zeros((1, i.shape[1], i.shape[2]), f32)
            elif n.startswith("past_key_values"):
                s[n] = np.zeros((1, 4, 0, 128), f32)
        return s

    def present_to_past(outs, names):
        s = {}
        for n, v in zip(names, outs):
            if n.startswith("present_conv"):
                s[n.replace("present_conv", "past_conv")] = v
            elif n.startswith("present."):
                s["past_key_values." + n[len("present."):]] = v
        return s

    names = [o.name for o in sess.get_outputs()]
    o0 = dict(zip(names, sess.run(None, feeds(ids, list(range(T)), empty(), False))))
    ol = sess.run(None, feeds(ids, list(range(T)), empty(), True))
    ol_d = dict(zip(names, ol))
    on_0, on_l = o0["logits"][0], ol_d["logits"][0]
    print("onnx logits shape", on_0.shape)
    d0 = np.abs(on_0[-1] - pt_0[-1]).max()
    dl = np.abs(on_l[-1] - pt_l[-1]).max()
    eff_pt, eff_on = pt_l[-1] - pt_0[-1], on_l[-1] - on_0[-1]
    cos = float(eff_pt @ eff_on / np.linalg.norm(eff_pt) / np.linalg.norm(eff_on))
    print(f"prefill last-token max|diff|: no LoRA {d0:.3f}, LoRA {dl:.3f}; logit scale {np.abs(pt_l[-1]).max():.1f}")
    print(f"LoRA effect: |pt| {np.abs(eff_pt).max():.2f}, cos(onnx, pt) {cos:.4f}; "
          f"argmax pt {pt_l[-1].argmax()} onnx {on_l[-1].argmax()}")
    for L in (8, 16, 23):
        h = o0[f"hidden.{L}"][0]
        rel = np.linalg.norm(h - hs[L]) / np.linalg.norm(hs[L])
        print(f"hidden.{L} rel err vs HF hidden_states[{L}]: {rel:.4f}")
    # greedy decode 4 steps in both, compare
    state, toks_on, toks_pt = present_to_past(ol, names), [int(on_l[-1].argmax())], [int(gen)]
    C.internalize(model, Ms.scatter(lat.float().cuda()))
    with torch.no_grad():
        g = base.generate(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=5, do_sample=False,
                          pad_token_id=tok.pad_token_id or tok.eos_token_id)[0, T:].tolist()
    for t in range(4):
        out = sess.run(None, feeds([toks_on[-1]], [T + t], state, True))
        state = present_to_past(out, names)
        toks_on.append(int(dict(zip(names, out))["logits"][0, -1].argmax()))
    print("greedy pt  ", g, repr(tok.decode(g)))
    print("greedy onnx", toks_on, repr(tok.decode(toks_on)))


if __name__ == "__main__":
    main(sys.argv[1])
