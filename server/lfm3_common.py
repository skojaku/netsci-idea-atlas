"""Shared helpers: load the LFM3-1.7B Doc2LoRA hypernet, embed, internalize, generate.

Loading follows exps/2026-11-19-lfm3-train/scripts/gen_check.py. The embedding is
the head input ("norm_lora_emb", [n_layers=16, n_modules, r=16, 512]); the
per-layer rank mask (layers 16-23 use rank 8) is applied after the head, inside
_to_lora_dict / get_head_bias, so means and mixtures of full embeddings decode
exactly as in the Qwen runs.

Context tokenization is the training one (ctx_to_lora tokenize_ctx_text:
system "" + user doc, enable_thinking=False). Generation prompts always use
enable_thinking=False (LFM3 then ends the prompt with <think></think>).

Env: DOC2LORA_CKPT (pytorch_model.bin), DOC2LORA_BASE_MODEL (local LFM3 dir),
PYTHONPATH=<doc-to-lora-lfm3>/src, one GPU.
"""
import os

import torch

from ctx_to_lora.data.processing import tokenize_ctx_text
from ctx_to_lora.model_loading import get_tokenizer
from ctx_to_lora.modeling.hypernet import ModulatedPretrainedModel
from ctx_to_lora.modeling.lora_layer import apply_lora_to_layers
from ctx_to_lora.modeling.lora_merger import combine_lora

CKPT = os.environ.get(
    "DOC2LORA_CKPT",
    "/data2/projects/doc2lora-embedding/data/derived/output/lfm3/main4/final_full/"
    "checkpoint-33542/pytorch_model.bin")
BASE = os.environ.get("DOC2LORA_BASE_MODEL",
                      "/data2/projects/doc2lora-embedding/data/raw/models/LFM3-1.7B")


def load_model():
    sd = torch.load(CKPT, weights_only=False, map_location="cpu")
    sd["base_model_name_or_path"] = BASE
    model = ModulatedPretrainedModel.from_state_dict(
        sd, train=False, use_sequence_packing=False, use_flash_attn=False)
    model.eval()
    model.reset()
    tok = get_tokenizer(BASE)
    hc = model.hypernet.config
    print(f"loaded {CKPT} on {model.device}; layers {model.hypernet.layer_indices.tolist()} "
          f"layer_ranks {getattr(hc, 'layer_ranks', None)}", flush=True)
    assert model.device.type == "cuda", "model not on GPU"
    return model, tok


def ctx_tensor(model, tok, text, max_length=2048):
    ids = tokenize_ctx_text(dict(context=[text]), tok)["ctx_ids"][0][:max_length]
    return torch.tensor([ids], device=model.device)


def extract(model, tok, text, max_length=2048):
    """Head-input embedding of one document -> [L, M, r, latent] (float32, on GPU)."""
    x = ctx_tensor(model, tok, text, max_length)
    cap = {}
    h = model.hypernet.head.register_forward_hook(lambda m, i, o: cap.__setitem__("e", i[0].detach()))
    try:
        with torch.inference_mode():
            model.generate_weights(x, torch.ones_like(x))
    finally:
        h.remove()
        model.reset()
    return cap["e"][0].float()


def internalize(model, emb):
    """Run an embedding [L, M, r, latent] through the head and apply the LoRA."""
    emb = emb.to(model.device)
    if emb.dim() == 4:
        emb = emb.unsqueeze(0)
    model.reset()
    model.patch_lora_forward()
    hn = model.hypernet
    dtype = next(hn.head.parameters()).dtype
    with torch.inference_mode():
        lora_dict = hn._to_lora_dict(hn.head(emb.to(dtype)))
    n_ctx = torch.tensor((1,), device=model.device)
    loras = combine_lora(lora_dict, n_ctx,
                         lora_bias=hn.get_head_bias() if hn.config.use_bias else None)
    apply_lora_to_layers(model.base_model, hn.layer_indices, loras,
                         torch.ones(1, dtype=torch.int32, device=model.device), None)
    model.generated_loras = lora_dict


def generate(model, tok, turns, max_new_tokens, adapter=True):
    """Greedy decode. adapter=True: use the internalized LoRA (call internalize first);
    adapter=False: plain base model (model.reset() is called)."""
    ids = tok.apply_chat_template(turns, tokenize=True, add_generation_prompt=True,
                                  return_dict=True, enable_thinking=False)["input_ids"]
    x = torch.tensor([ids], device=model.device)
    kw = dict(input_ids=x, attention_mask=torch.ones_like(x), max_new_tokens=max_new_tokens,
              do_sample=False, pad_token_id=tok.pad_token_id or tok.eos_token_id)
    with torch.inference_mode():
        if adapter:
            assert model.generated_loras, "internalize() first"
            out = model.generate(**kw)
        else:
            model.reset()
            out = model.base_model.generate(**kw)
    text = tok.decode(out[0, len(ids):], skip_special_tokens=True)
    return text.replace("<think>", "").replace("</think>", "").strip()
