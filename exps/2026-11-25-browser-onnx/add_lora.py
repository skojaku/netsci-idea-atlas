"""Graph surgery on LiquidAI's official LFM3-1.7B ONNX (q8): add the Doc2LoRA inputs and the
hidden-state outputs the hypernet encoder reads.

  new inputs   lora_At.L [7680, R], lora_B.L [R, 2048]  for L = 8..23   (A transposed; R dynamic)
               down_proj output y  ->  y + 128 * (x @ lora_At.L) @ lora_B.L
  new outputs  hidden.L [batch, seq, 2048]               for L = 8..23   (the residual stream entering
               decoder layer L = HF hidden_states[L], what the hypernet's per-layer encoder reads)

Usage: python add_lora.py SRC.onnx DST.onnx [--graph-only]
  default: weights re-saved next to DST in <= 1 GiB files; --graph-only: DST references SRC's files
"""
import sys

import onnx
from onnx import TensorProto, helper

LAYERS = range(8, 24)
SCALING = 128.0


def main(src, dst, graph_only=False):
    """graph_only: keep the external-data references of SRC (the official weight files), save only
    the graph: the browser then fetches the weights from the official repository."""
    m = onnx.load(src, load_external_data=not graph_only)
    g = m.graph
    nodes = list(g.node)
    # activation dtype of this variant (q8: fp32; q8f16 / q4f16: fp16): that of the conv state
    elem = next(i.type.tensor_type.elem_type for i in g.input if i.name == "past_conv.0")
    down = {}                              # the w2 matmul: MatMul_Q8 or MatMul_Q4 depending on the variant
    for n in nodes:
        if "/mlp/down_proj/MatMul" in n.name and n.op_type == "MatMulNBits":
            down[int(n.name.split("layers.")[1].split("/")[0])] = n
    new_nodes = []
    scale = helper.make_tensor("lora_scaling", elem, [], [SCALING])
    g.initializer.append(scale)
    for L in LAYERS:
        mm = down[L]
        x, y = mm.input[0], mm.output[0]
        y_new = f"{y}_lora"
        for n in nodes:                    # rewire consumers of the down_proj output
            for k, i in enumerate(n.input):
                if i == y:
                    n.input[k] = y_new
        a, b = f"lora_At.{L}", f"lora_B.{L}"
        g.input.append(helper.make_tensor_value_info(a, elem, [7680, "lora_rank"]))
        g.input.append(helper.make_tensor_value_info(b, elem, ["lora_rank", 2048]))
        p = f"/model/layers.{L}/mlp/lora"
        new_nodes[len(new_nodes):] = [
            helper.make_node("MatMul", [x, a], [f"{p}/xa"], name=f"{p}/MatMul_A"),
            helper.make_node("MatMul", [f"{p}/xa", b], [f"{p}/xab"], name=f"{p}/MatMul_B"),
            helper.make_node("Mul", [f"{p}/xab", "lora_scaling"], [f"{p}/delta"], name=f"{p}/Scale"),
            helper.make_node("Add", [y, f"{p}/delta"], [y_new], name=f"{p}/Add"),
        ]
        # residual stream entering layer L: the input of its operator (pre-attention/conv) norm
        norm = [n for n in nodes if n.name.startswith(f"/model/layers.{L}/operator_layernorm/")]
        assert len(norm) == 1, [n.name for n in norm]
        h = norm[0].input[0]
        out = f"hidden.{L}"
        new_nodes.append(helper.make_node("Identity", [h], [out], name=f"/hidden_out/{L}"))
        g.output.append(helper.make_tensor_value_info(out, elem, ["batch_size", "sequence_length", 2048]))
    # insert each layer's LoRA nodes right after its down_proj (keeps the graph topologically sorted)
    order = []
    extra = {}
    for n in new_nodes:
        L = int(n.name.split("layers.")[1].split("/")[0]) if "layers." in n.name else int(n.name.split("/")[-1])
        extra.setdefault(L, []).append(n)
    for n in nodes:
        order.append(n)
        for L in LAYERS:
            if n is down[L]:
                order += [e for e in extra[L] if "/lora/" in e.name]
    hid = [e for L in LAYERS for e in extra[L] if e.op_type == "Identity"]
    order += hid
    del g.node[:]
    g.node.extend(order)
    if graph_only:
        onnx.save(m, dst)
        from onnx.external_data_helper import _get_all_tensors
        locs = sorted({e.value for t in _get_all_tensors(m) for e in t.external_data if e.key == "location"})
        print(f"saved graph {dst}: +{2 * len(LAYERS)} inputs, +{len(LAYERS)} outputs; weights in {locs}")
        return
    files = save_split(m, dst)
    print(f"saved {dst}: +{2 * len(LAYERS)} inputs, +{len(LAYERS)} outputs; data files {files}")


def save_split(m, dst, chunk=1 << 30):
    """external data in files of <= 1 GiB (browsers and ORT-web handle big single buffers badly)"""
    from onnx.external_data_helper import set_external_data
    import os
    base = os.path.basename(dst)
    files, f, k, off = [], None, -1, chunk
    for t in m.graph.initializer:
        if not t.HasField("raw_data") or len(t.raw_data) < 1024:
            continue
        b = t.raw_data
        if off + len(b) > chunk:
            if f:
                f.close()
            k += 1
            name = f"{base}_data_{k}"
            files.append(name)
            f, off = open(os.path.join(os.path.dirname(dst), name), "wb"), 0
        pad = (-off) % 64
        f.write(b"\0" * pad)
        off += pad
        f.write(b)
        set_external_data(t, location=files[-1], offset=off, length=len(b))
        t.data_location = onnx.TensorProto.EXTERNAL
        t.ClearField("raw_data")
        off += len(b)
    f.close()
    onnx.save(m, dst)
    return files


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], "--graph-only" in sys.argv)
