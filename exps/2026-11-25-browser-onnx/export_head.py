"""The hypernet head as a small ONNX graph for the browser: package codes -> LoRA inputs of the decoder.

A paper's slot is z = (mean + B c) / n  with  n = |mean + B c|  (per-layer slot PCA of the package,
B with orthonormal columns). A blend of papers with weights w_p is linear in (mean, B c):

    sum_p w_p z_p = s * mean + B chat,   s = sum_p w_p / n_p,   chat = sum_p (w_p / n_p) c_p

so the page accumulates s [16, 16] and chat [16, 16, 128] from the codes (cheap: n_p needs only
|mean|^2, B^T mean and |c|^2), and this graph does the rest on the GPU:

  inputs   s [16, 16], chat [16, 16, 128], mean [16, 512], basis [16, 512, 128]  (float32; mean and
           basis from the package's basis.bin)
  z      = s * mean + basis @ chat                                   [16, 16, 512]
  out    = z @ W (head weight [16, 512, 9728], fp16 stored)          [16, 16, 9728]
  A      = out[..., :7680] * scaler_A * mask,  B = out[..., 7680:] * scaler_B * mask
  outputs lora_At.L [7680, 32], lora_B.L [32, 2048] for L = 8..23 (float16), the decoder's LoRA inputs:
          the 16 document slots, then the 16 head-bias slots, as installed by internalize()

Checks: the graph (PyTorch and ONNX Runtime) against lora_inputs() after internalize() of the same
reconstructed latent, and the blend identity against mixing reconstructed latents.

Run: GPU=1 source scripts/env.sh && python exps/2026-11-25-browser-onnx/export_head.py ref
     /data2/projects/idea-atlas/venv-onnx/bin/python exps/2026-11-25-browser-onnx/export_head.py export
ref (model env, GPU) writes data/bench_web/models/head_ref.pt (head buffers, test inputs and outputs);
export (venv with onnx) writes data/bench_web/models/head.onnx (+ head.onnx.data)
"""
import sys
import zipfile
from pathlib import Path

import numpy as np
import torch
from torch import nn

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(Path(__file__).parent), str(ROOT / "exps/2026-11-25-browser-compress")]

PKG = ROOT / "data/pkg_netsci/atlas-netsci.zip"
OUT = ROOT / "data/bench_web/models/head.onnx"
D_IN = 7680


REF = OUT.with_name("head_ref.pt")
SLOT_ROW = np.array([r for r, n in enumerate([16] * 8 + [8] * 8) for _ in range(n)])
SLOT_J = np.array([j for n in [16] * 8 + [8] * 8 for j in range(n)])


class HeadLoRA(nn.Module):
    def __init__(self, hn=None, buffers=None):
        super().__init__()
        if buffers is not None:
            for k, v in buffers.items():
                self.register_buffer(k, v)
            return
        m = hn.target_modules[0]
        W = hn.head.weight.detach()                                  # [16, 512, 9728]
        assert W.shape == (16, 512, D_IN + 2048), W.shape
        mask = hn.rank_mask.float()                                  # [16, 16]
        self.register_buffer("W", W.half())
        self.register_buffer("sA", (hn.scaler_A[m].detach().float()[0, :, :, 0] * mask)[..., None])
        self.register_buffer("sB", (hn.scaler_B[m].detach().float()[0, :, :, 0] * mask)[..., None])
        bias = hn.get_head_bias()[m]
        self.register_buffer("bA", bias["A"].detach().float())       # [16, 16, 7680] (masked)
        self.register_buffer("bB", bias["B"].detach().float())       # [16, 16, 2048]

    def forward(self, s, chat, mean, basis):
        z = s[..., None] * mean[:, None, :] + torch.matmul(chat, basis.transpose(1, 2))   # [16, 16, 512]
        out = torch.matmul(z, self.W.float())                                             # [16, 16, 9728]
        A = out[..., :D_IN] * self.sA
        B = out[..., D_IN:] * self.sB
        At = torch.cat([A, self.bA], 1).transpose(1, 2)              # [16, 7680, 32]
        Bf = torch.cat([B, self.bB], 1)                              # [16, 32, 2048]
        return At.half(), Bf.half()


class HeadLoRASplit(HeadLoRA):
    """the graph exported: one output per decoder input (lora_At.L, lora_B.L), so the page hands the
    GPU buffers to the decoder as they are"""
    def forward(self, s, chat, mean, basis):
        At, B = super().forward(s, chat, mean, basis)
        return tuple(t for j in range(16) for t in (At[j], B[j]))


OUT_NAMES = [n for L in range(8, 24) for n in (f"lora_At.{L}", f"lora_B.{L}")]


def read_package():
    z = zipfile.ZipFile(PKG)
    b = np.frombuffer(z.read("basis.bin"), "<f4")
    mean = b[:16 * 512].reshape(16, 512)
    basis = b[16 * 512:].reshape(16, 512, 128)
    code_row = np.frombuffer(z.read("code_row.bin"), "<i4")
    return z, mean, basis, code_row


def code(z, row):
    info = z.getinfo("codes.bin")
    with z.open(info) as f:
        f.seek(int(row) * 13824)
        r = np.frombuffer(f.read(13824), np.uint8)
    sc = r[:1536].view("<f2").astype(np.float32)                    # [768]
    q = np.empty(24576, np.float32)
    q[0::2] = (r[1536:] & 15).astype(np.float32) - 8
    q[1::2] = (r[1536:] >> 4).astype(np.float32) - 8
    return (q.reshape(768, 32) * sc[:, None]).reshape(192, 128)


def slots_of(c, mean, basis):
    """codes [192, 128] -> s [16, 16], chat [16, 16, 128] (one paper, weight 1), and its z [192, 512]"""
    R, J = SLOT_ROW, SLOT_J
    zr = mean[R] + np.einsum("sdk,sk->sd", basis[R], c)
    n = np.linalg.norm(zr, axis=1)
    s = np.zeros((16, 16), np.float32); s[R, J] = 1 / n
    chat = np.zeros((16, 16, 128), np.float32); chat[R, J] = c / n[:, None]
    return s, chat, zr / n[:, None]


def cmd_ref():
    from server import lfm3_common as C
    import measure as Ms
    from test_step import lora_inputs
    model, tok = C.load_model()
    hn = model.hypernet
    head = HeadLoRA(hn).cuda().eval()
    z, mean, basis, code_row = read_package()
    ids = np.flatnonzero(code_row >= 0)[[0, 1000, 200000]]
    cs = [code(z, code_row[i]) for i in ids]
    T = lambda a: torch.tensor(a, device="cuda")  # noqa: E731
    # 1) one paper: graph vs internalize()
    s, chat, zn = slots_of(cs[0], mean, basis)
    At, B = head(T(s), T(chat), T(mean), T(basis))
    C.internalize(model, Ms.scatter(T(zn)))
    A0, B0 = lora_inputs(model.base_model)
    At0, B0 = A0.transpose(1, 2).float(), B0.float()
    rel = lambda x, y: ((x.float() - y).norm() / y.norm()).item()  # noqa: E731
    print(f"one paper: rel err At {rel(At, At0):.2e}, B {rel(B, B0):.2e} (shapes {tuple(At.shape)}, {tuple(B.shape)})")
    # 2) a blend: accumulated (s, chat) vs internalize() of the mixed latents
    w = np.array([0.5, 0.3, 0.2])
    S = sum(wi * slots_of(c, mean, basis)[0] for wi, c in zip(w, cs))
    CH = sum(wi * slots_of(c, mean, basis)[1] for wi, c in zip(w, cs))
    Zm = sum(wi * slots_of(c, mean, basis)[2] for wi, c in zip(w, cs))
    At, B = head(T(S.astype(np.float32)), T(CH.astype(np.float32)), T(mean), T(basis))
    C.internalize(model, Ms.scatter(T(Zm.astype(np.float32))))
    A0, B0 = lora_inputs(model.base_model)
    print(f"blend of 3: rel err At {rel(At, A0.transpose(1, 2).float()):.2e}, B {rel(B, B0.float()):.2e}")
    model.reset()
    torch.save(dict(buffers={k: v.cpu() for k, v in head.named_buffers()},
                    args=(S.astype(np.float32), CH.astype(np.float32), mean, basis),
                    At=At.cpu(), B=B.cpu()), REF)
    print("wrote", REF)


def cmd_export():
    ref = torch.load(REF, weights_only=False)
    head = HeadLoRA(buffers=ref["buffers"]).eval()
    args = tuple(torch.tensor(a) for a in ref["args"])
    mean, basis = ref["args"][2], ref["args"][3]
    rel = lambda x, y: ((x.float() - y.float()).norm() / y.float().norm()).item()  # noqa: E731
    with torch.no_grad():
        At, B = head(*args)
    print(f"cpu module vs gpu ref: At {rel(At, ref['At']):.2e}, B {rel(B, ref['B']):.2e}")
    split = HeadLoRASplit(buffers=ref["buffers"]).eval()
    torch.onnx.export(split, args, str(OUT), input_names=["s", "chat", "mean", "basis"],
                      output_names=OUT_NAMES, opset_version=17, dynamo=False,
                      do_constant_folding=False)   # keep W in fp16 (folding the Cast doubles the file)
    import onnx
    m = onnx.load(str(OUT))
    OUT.with_name(OUT.name + ".data").unlink(missing_ok=True)   # onnx.save appends to an existing file
    onnx.save(m, str(OUT), save_as_external_data=True, all_tensors_to_one_file=True,
              location=OUT.name + ".data", size_threshold=1024)
    import onnxruntime as ort
    sess = ort.InferenceSession(str(OUT), providers=["CPUExecutionProvider"])
    o = sess.run(None, dict(s=ref["args"][0], chat=ref["args"][1], mean=mean, basis=basis))
    oA, oB = np.stack(o[0::2]), np.stack(o[1::2])
    print(f"onnx vs torch: rel err At {rel(torch.tensor(oA), At):.2e}, B {rel(torch.tensor(oB), B):.2e}")
    # the same graph with float32 outputs, for the q8 decoder (GPUs without fp16 in WebGPU): it reads the
    # same weight file (the initializers are untouched; only the final Casts change)
    m = onnx.load(str(OUT), load_external_data=False)
    for n in m.graph.node:
        if n.op_type == "Cast" and n.attribute[0].i == onnx.TensorProto.FLOAT16:    # the two final casts
            n.attribute[0].i = onnx.TensorProto.FLOAT
    for o in m.graph.output:
        o.type.tensor_type.elem_type = onnx.TensorProto.FLOAT
    out32 = OUT.with_name("head_f32.onnx")
    onnx.save(m, str(out32))
    sess = ort.InferenceSession(str(out32), providers=["CPUExecutionProvider"])
    o32 = sess.run(None, dict(s=ref["args"][0], chat=ref["args"][1], mean=mean, basis=basis))
    print(f"f32 graph vs fp16 graph: At {rel(torch.tensor(np.stack(o32[0::2])), torch.tensor(oA)):.2e}")
    for p in (OUT, out32, OUT.with_name(OUT.name + ".data")):
        print(p, f"{p.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    {"ref": cmd_ref, "export": cmd_export}[sys.argv[1]]()
