"""Publish the browser app as a static Hugging Face Space.

The Space holds only the page (web/); packages and model files live in a dataset repository and are
read from there by byte range. config.js points at that dataset, pinned to its current commit, so a
new upload of a package or of the model gives new URLs (no stale browser caches); run this again
after every upload to the dataset.

  python pipeline/deploy_space.py --data skojaku/idea-atlas-data --space skojaku/idea-atlas
Needs a write token in HF_TOKEN. Packages offered = data/hf_data/catalog.json ([{field, file, papers}]).
"""
import argparse
import json
import re
import time
import shutil
import tempfile
from pathlib import Path

from huggingface_hub import HfApi

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"

SPACE_README = """---
title: Idea Atlas
emoji: 🗺️
colorFrom: blue
colorTo: red
sdk: static
pinned: false
license: other
---

Idea Atlas in the browser: a map of a field's papers, with a language model running on the viewer's
GPU (WebGPU). Data and model files: https://huggingface.co/datasets/{data}
"""


def main(a):
    api = HfApi()
    sha = api.dataset_info(a.data).sha
    base = f"https://huggingface.co/datasets/{a.data}/resolve/{sha}/"
    files = {f.rfilename: f.size for f in api.dataset_info(a.data, files_metadata=True).siblings}
    cat = json.loads((ROOT / "data/hf_data/catalog.json").read_text())
    packages = [dict(field=c["field"], url=base + c["file"], papers=c["papers"], bytes=files[c["file"]],
                     **{k: c[k] for k in ("yearMin",) if k in c}) for c in cat]   # optional per-atlas settings
    conf = dict(packages=packages, modelBase=base + "model/", data=a.data, dataCommit=sha)
    stamp = time.strftime("%Y%m%d%H%M%S")
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        shutil.copytree(WEB, d / "static", ignore=shutil.ignore_patterns("index.html", "helios.html"))
        (d / "static/config.js").write_text(f"window.ATLAS_CONFIG = {json.dumps(conf, indent=1)};\n")
        # pages at the root; they read static/*. The front page (the Space's App tab) is the helios app;
        # the first app stays at classic.html
        for src, page in (("helios.html", "index.html"), ("helios.html", "helios.html"), ("index.html", "classic.html")):
            # a version on every static file the page loads, so browsers do not mix old CSS with new JS
            html = re.sub(r'(src|href)="(static/[^"?]+\.(?:js|css))"', rf'\1="\2?v={stamp}"', (WEB / src).read_text())
            (d / page).write_text(html)
        (d / "README.md").write_text(SPACE_README.format(data=a.data))
        api.upload_folder(repo_id=a.space, repo_type="space", folder_path=str(d),
                          commit_message=f"App from web/ (data {a.data}@{sha[:8]})")
    print(f"https://huggingface.co/spaces/{a.space}  (data {a.data}@{sha[:8]})")
    sub = a.space.replace("/", "-").lower()
    print(f"page: https://{sub}.static.hf.space/")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="skojaku/idea-atlas-data")
    ap.add_argument("--space", default="skojaku/idea-atlas")
    main(ap.parse_args())
