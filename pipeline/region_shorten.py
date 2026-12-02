"""Turn the model's long region names into short map labels (rule-based, no model).

The adapted model ignores "two to four words" and returns phrases such as "Gene expression
profiling and signaling pathways in cancer – ...". Keep the head phrase: the first segment
before / – ; : ? ( , then cut at the first connective (and, for, via, in, ...), at most
four words, sentence case. Rewrites `label` in <data>/regions_<layout>.json (keeps `long`).

    python pipeline/region_shorten.py --data data/netsci_clean
"""
import argparse
import json
import re
from pathlib import Path

CONNECTIVES = r"\s+(and|for|via|in|on|of the|using|with|through|from|to|by|across|under|based)\s+"
STOP = {"and", "for", "via", "in", "on", "of", "the", "a", "an", "using", "with", "to", "by", "&"}


def shorten(s):
    s = re.split(r"\s*[/–—;:?(,]\s*|\s+-\s+", s.strip())[0]
    head = re.split(CONNECTIVES, s, maxsplit=1, flags=re.I)[0]
    w = (head if len(head.split()) >= 1 else s).split()
    if len(w) > 4 and "of" in w[1:4]:          # "Optimal control of distributed ..." -> "Optimal control"
        w = w[:w.index("of", 1)]
    w = w[:4]
    while w and w[-1].lower() in STOP:
        w.pop()
    out = " ".join(w)
    return out[:1].upper() + out[1:] if out else s[:30]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/netsci_clean")
    ap.add_argument("--layout", default="umap")
    a = ap.parse_args()
    p = Path(a.data) / f"regions_{a.layout}.json"
    R = json.loads(p.read_text())
    for r in R:
        r["label"] = shorten(r.get("long") or r["label"])
        print(f"L{r['level']} {r['label']:<36} <- {r.get('long', '')[:80]}")
    p.write_text(json.dumps(R, indent=0))


if __name__ == "__main__":
    main()
