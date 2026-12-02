"""LFM3-1.7B as one export-friendly step function with explicit state and LoRA inputs.

    logits, *new_state = step(input_ids, position_ids, *state, lora_A, lora_B)

input_ids, position_ids  [1, T] int64 (prefill: T = prompt length; decode: T = 1)
state, per layer in order:
  conv layer          conv  [1, 2048, 6]           last 6 inputs of the depthwise conv (kernel 7)
  attention layer     k, v  [1, 4, P, 128]         past keys (after q/k-norm and RoPE) and values
lora_A  [16, R, 7680], lora_B [16, R, 2048]        layers 8-23, w2 (MLP down projection);
                                                    delta = 128 * (h @ A^T) @ B   (R = 32: 16 document
                                                    slots + 16 head-bias slots, as combine_lora makes)
logits  [1, V] for the last position only.

Same math as modeling_lfm3.py (Lfm3ForCausalLM) for unpadded, unpacked single sequences; the
sliding-window layers keep the whole past and mask keys older than the window.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F

LORA_LAYERS = list(range(8, 24))
LORA_SCALING = 128.0


def rms(x, w, eps):
    xf = x.float()
    xf = xf * torch.rsqrt(xf.pow(2).mean(-1, keepdim=True) + eps)
    return w * xf.to(x.dtype)


def rotate_half(x):
    h = x.shape[-1] // 2
    return torch.cat((-x[..., h:], x[..., :h]), dim=-1)


class LFM3Step(nn.Module):
    def __init__(self, hf):
        """hf: Lfm3ForCausalLM (the plain base, no peft wrapper)."""
        super().__init__()
        self.cfg = hf.config
        self.m = hf.model
        self.lm_head = hf.lm_head
        self.types = list(self.cfg.layer_types)
        self.eps = self.cfg.norm_eps
        self.window = self.cfg.sliding_window
        self.hd = self.cfg.head_dim
        self.nh, self.nkv = self.cfg.num_attention_heads, self.cfg.num_key_value_heads
        rot = self.m.rotary_emb
        for t in rot.layer_types:
            self.register_buffer(f"inv_{t}", getattr(rot, f"{t}_inv_freq").float().clone(), persistent=False)
            setattr(self, f"scale_{t}", float(getattr(rot, f"{t}_attention_scaling")))

    def state_names(self):
        n = []
        for i, t in enumerate(self.types):
            n += [f"conv_{i}"] if t == "conv" else [f"key_{i}", f"value_{i}"]
        return n

    def empty_state(self, device, dtype):
        s = []
        for t in self.types:
            if t == "conv":
                s.append(torch.zeros(1, self.cfg.hidden_size, self.cfg.conv_L_cache - 1, device=device, dtype=dtype))
            else:
                s += [torch.zeros(1, self.nkv, 0, self.hd, device=device, dtype=dtype)] * 2
        return s

    def rope(self, pos, t, dtype):
        f = pos[..., None].float() * getattr(self, f"inv_{t}")
        e = torch.cat((f, f), -1)
        sc = getattr(self, f"scale_{t}")
        return (e.cos() * sc).to(dtype), (e.sin() * sc).to(dtype)

    def attn(self, layer, x, pos, k_past, v_past, t):
        a = layer.self_attn
        T = x.shape[1]
        q = rms(a.q_proj(x).view(1, T, self.nh, self.hd), a.q_norm.weight, self.eps).transpose(1, 2)
        k = rms(a.k_proj(x).view(1, T, self.nkv, self.hd), a.k_norm.weight, self.eps).transpose(1, 2)
        v = a.v_proj(x).view(1, T, self.nkv, self.hd).transpose(1, 2)
        cos, sin = self.rope(pos, t, x.dtype)
        cos, sin = cos[:, None].float(), sin[:, None].float()
        q = ((q.float() * cos) + rotate_half(q.float()) * sin).to(x.dtype)
        k = ((k.float() * cos) + rotate_half(k.float()) * sin).to(x.dtype)
        k = torch.cat([k_past, k], 2)
        v = torch.cat([v_past, v], 2)
        rep = self.nh // self.nkv
        kk = k.repeat_interleave(rep, 1)
        vv = v.repeat_interleave(rep, 1)
        S = k.shape[2]
        kpos = torch.arange(S, device=x.device) + (pos[0, -1] + 1 - S)     # absolute key positions
        qpos = pos[0][:, None]
        ok = kpos[None, :] <= qpos
        if t == "sliding_attention":
            ok = ok & (qpos - kpos[None, :] < self.window)
        bias = torch.zeros(ok.shape, device=x.device, dtype=torch.float32).masked_fill(~ok, float("-inf"))
        w = (q @ kk.transpose(2, 3)).float() * (self.hd ** -0.5) + bias
        w = F.softmax(w, -1).to(x.dtype)
        o = (w @ vv).transpose(1, 2)
        g = torch.sigmoid(a.gate_proj(x)).unsqueeze(-1)
        o = (o * g).reshape(1, T, -1)
        return a.o_proj(o), k, v

    def conv(self, layer, x, state):
        c = layer.conv
        T = x.shape[1]
        BCx = c.in_proj(x).transpose(-1, -2)
        B, Cg, xx = BCx.chunk(3, dim=-2)
        h = B * xx                                                     # [1, 2048, T]
        full = torch.cat([state, h], -1)                               # [1, 2048, 6 + T]
        out = F.conv1d(full.to(c.conv.weight.dtype), c.conv.weight, c.conv.bias, groups=h.shape[1])
        y = (Cg * out.to(h.dtype)).transpose(-1, -2)
        return c.out_proj(y), full[:, :, -state.shape[-1]:]

    def mlp(self, layer, x, li, A, B):
        f = layer.feed_forward
        h = F.silu(f.w1(x)) * f.w3(x)
        y = f.w2(h)
        if li >= LORA_LAYERS[0]:
            j = li - LORA_LAYERS[0]
            d = (h.to(A.dtype) @ A[j].transpose(0, 1)) @ B[j]
            y = (y + LORA_SCALING * d).to(y.dtype)
        return y

    def forward(self, input_ids, position_ids, *args):
        state, A, B = list(args[:-2]), args[-2], args[-1]
        x = self.m.embed_tokens(input_ids)
        new, si = [], 0
        for i, (layer, t) in enumerate(zip(self.m.layers, self.types)):
            r = x
            hx = rms(x, layer.operator_norm.weight, self.eps)
            if t == "conv":
                o, s = self.conv(layer, hx, state[si])
                new.append(s)
                si += 1
            else:
                o, k, v = self.attn(layer, hx, position_ids, state[si], state[si + 1], t)
                new += [k, v]
                si += 2
            o = rms(o, layer.post_operator_norm.weight, self.eps)
            x = o + r
            f = rms(self.mlp(layer, rms(x, layer.ffn_norm.weight, self.eps), i, A, B),
                    layer.post_ffn_norm.weight, self.eps)
            x = x + f
        x = rms(x[:, -1:], self.m.embedding_norm.weight, self.eps)
        return (self.lm_head(x)[:, 0],) + tuple(new)
