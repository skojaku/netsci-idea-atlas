"""Merge the codes of the first half (pkg_netsci) and of the rest (pkg_netsci_rest) into one file in
Morton order -> pkg_netsci_full (every paper coded, same PCA basis)."""
import os
import sys
from pathlib import Path

import numpy as np

ROW = 13824
root = Path(sys.argv[1])
old, rest, full = root / "pkg_netsci", root / "pkg_netsci_rest", root / "pkg_netsci_full"
full.mkdir(exist_ok=True)
so, sr = np.load(old / "select.npz"), np.load(rest / "select.npz")
rank = so["rank"]
n = len(rank)
assert len(so["coded"]) + len(sr["coded"]) == n and len(np.intersect1d(so["coded"], sr["coded"])) == 0


def rows(d, m):
    parts = sorted(d.glob("codes_*of*.bin"))
    assert sum(p.stat().st_size for p in parts) == m * ROW, d
    for p in parts:
        with open(p, "rb") as f:
            while b := f.read(ROW):
                assert len(b) == ROW
                yield b


coded = np.argsort(rank, kind="stable")                 # all papers, Morton order
src = np.zeros(n, bool)
src[sr["coded"]] = True                                  # True: the row comes from the rest
a, b = rows(old, len(so["coded"])), rows(rest, len(sr["coded"]))
ia = ib = 0
with open(full / "codes_00of01.bin", "wb", buffering=64 << 20) as f:
    for i in coded:
        if src[i]:
            assert sr["coded"][ib] == i
            ib += 1
            f.write(next(b))
        else:
            assert so["coded"][ia] == i
            ia += 1
            f.write(next(a))
assert ia == len(so["coded"]) and ib == len(sr["coded"])
np.savez(full / "select.npz", coded=coded, rank=rank, fit=so["fit"], frac=1.0)
for name in ["basis.pt", "source.json", "search"]:
    if not (full / name).exists():
        os.symlink((old / name).resolve(), full / name)
print(n, "rows", (full / "codes_00of01.bin").stat().st_size / 1e9, "GB")
