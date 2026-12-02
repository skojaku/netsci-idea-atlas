"""Embed every paper with the LFM3-1.7B Doc2LoRA hypernetwork (one GPU per process).

The hypernetwork's head input for one document is [16 layers, 1 module, 16 rank slots,
512]. For the map we keep the mean over the rank slots -> [16, 512] (8,192 numbers,
fp16). Decoding never uses this compact vector: the server recomputes the exact
latents of the papers it needs from their text.

Rows are split by `idx % world == rank`. Output is a memmap plus a done mask, so a
killed run resumes where it stopped.

    GPU=0 python pipeline/embed.py --data data/250k --rank 0 --world 4
"""
import argparse
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import lfm3_common as C  # noqa: E402

L, D = 16, 512


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/250k")
    ap.add_argument("--rank", type=int, default=0)
    ap.add_argument("--world", type=int, default=1)
    ap.add_argument("--max-tokens", type=int, default=1024)
    ap.add_argument("--flush-every", type=int, default=2000)
    a = ap.parse_args()
    d = Path(a.data)
    df = pd.read_parquet(d / "papers.parquet", columns=["idx", "text"])
    rows = df[df.idx % a.world == a.rank].reset_index(drop=True)
    n = len(rows)
    (d / "emb").mkdir(exist_ok=True)
    fe = d / f"emb/shard{a.rank}of{a.world}.f16"
    fd = d / f"emb/shard{a.rank}of{a.world}.done.npy"
    fi = d / f"emb/shard{a.rank}of{a.world}.idx.npy"
    np.save(fi, rows.idx.to_numpy())
    mm = np.memmap(fe, dtype=np.float16, mode="r+" if fe.exists() else "w+", shape=(n, L, D))
    done = np.load(fd) if fd.exists() else np.zeros(n, bool)
    todo = np.flatnonzero(~done)
    print(f"rank {a.rank}/{a.world}: {n} rows, {len(todo)} to do", flush=True)

    model, tok = C.load_model()
    t0, k = time.time(), 0
    for j in todo:
        e = C.extract(model, tok, rows.text[j], max_length=a.max_tokens)  # [16,1,16,512]
        mm[j] = e[:, 0].mean(1).half().cpu().numpy()
        done[j] = True
        k += 1
        if k % a.flush_every == 0:
            mm.flush()
            np.save(fd, done)
            r = k / (time.time() - t0)
            print(f"rank {a.rank}: {done.sum()}/{n}  {r:.1f}/s  eta {(len(todo) - k) / r / 60:.0f} min",
                  flush=True)
    mm.flush()
    np.save(fd, done)
    print(f"rank {a.rank}: finished {done.sum()}/{n}", flush=True)


if __name__ == "__main__":
    main()
