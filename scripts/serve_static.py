"""Static host for the browser app (no model, no Python API): / -> web/index.html, /helios.html -> web/helios.html, /static/* -> web/,
everything else from --root (packages, catalog.json). Answers HTTP Range requests and sends CORS
headers, like a CDN would, so packages can be read by byte range.

Run: python scripts/serve_static.py --root data/site --port 8767
"""
import argparse
import os
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / "web"


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        p = path.split("?", 1)[0].split("#", 1)[0]
        if p in ("/", "/index.html"):
            return str(WEB / "index.html")
        if p == "/helios.html":
            return str(WEB / "helios.html")
        if p.startswith("/static/"):
            return str(WEB / p[len("/static/"):])
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        path = self.translate_path(self.path)
        if not m or not os.path.isfile(path):
            return super().do_GET()
        size = os.path.getsize(path)
        a = int(m[1])
        b = min(int(m[2]) if m[2] else size - 1, size - 1)
        if a > b:
            self.send_error(416)
            return
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
        self.send_header("Content-Length", str(b - a + 1))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(a)
            left = b - a + 1
            while left > 0:
                chunk = f.read(min(left, 1 << 20))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return
                left -= len(chunk)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="data/site")
    ap.add_argument("--port", type=int, default=8767)
    a = ap.parse_args()
    ThreadingHTTPServer(("127.0.0.1", a.port), partial(Handler, directory=a.root)).serve_forever()
