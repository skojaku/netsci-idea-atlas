"""Pair an agent with the Idea Atlas page open in the browser. Python 3 standard library only: nothing to install.

    curl -s https://skojaku-idea-atlas.static.hf.space/static/atlas_pair.py | python3 - serve      # keep running
    curl -s localhost:8790/status
    curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "find", "q": "percolation"}}'

The page asks this relay for work: it polls http://localhost:PORT/page/next once the user clicks "pair an
agent" on the page (or opens helios.html?pair=PORT). The agent posts commands to /cmd and gets the page's
reply in the HTTP response. The relay listens on 127.0.0.1 only; /cmd refuses browsers (requests with an
Origin header), and the page endpoints accept only the Space or localhost, so no web site can drive the page.
See pair.md next to this file for the commands.
"""
import argparse
import itertools
import json
import queue
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PAGE_ORIGINS = ("https://skojaku-idea-atlas.static.hf.space", "http://localhost", "http://127.0.0.1")
work = queue.Queue()
replies = {}                  # id -> [threading.Event, reply]
ids = itertools.count(1)
seen = {"page": 0.0}


class Relay(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def origin_ok(self):
        o = self.headers.get("Origin") or ""
        return o.startswith(PAGE_ORIGINS)

    def send(self, code, obj=None, cors=False):
        body = b"" if obj is None else json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        if cors:
            self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin"))
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"null")

    def do_OPTIONS(self):       # CORS and Chrome's private-network preflight, for the page only
        if not (self.path.startswith("/page/") and self.origin_ok()):
            return self.send(403, {"error": "not allowed"})
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin"))
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/page/next"):
            if not self.origin_ok():
                return self.send(403, {"error": "origin not allowed"})
            seen["page"] = time.time()
            try:
                m = work.get(timeout=20)
            except queue.Empty:
                return self.send(204, None, cors=True)
            return self.send(200, m, cors=True)
        if self.path.startswith("/status"):
            if self.headers.get("Origin"):
                return self.send(403, {"error": "agents only"})
            return self.send(200, {"page_connected": time.time() - seen["page"] < 30})
        self.send(404, {"error": "GET /status, POST /cmd"})

    def do_POST(self):
        if self.path.startswith("/page/reply"):
            if not self.origin_ok():
                return self.send(403, {"error": "origin not allowed"})
            m = self.body()
            r = replies.get(m.get("id"))
            if r:
                r[1] = m
                r[0].set()
            return self.send(200, {"ok": True}, cors=True)
        if self.path.startswith("/cmd"):
            if self.headers.get("Origin"):
                return self.send(403, {"error": "agents only, not browsers"})
            m = self.body() or {}
            if time.time() - seen["page"] > 30:
                return self.send(503, {"ok": False, "error": "no page paired: on the page, click “Pair an agent” under the chat box (or open helios.html?pair=%d)" % self.server.server_port})
            rid = next(ids)
            replies[rid] = [threading.Event(), None]
            work.put({"id": rid, "cmd": m.get("cmd"), "args": m.get("args")})
            done = replies[rid][0].wait(float(m.get("timeout") or 600))
            reply = replies.pop(rid)[1]
            if not done:
                return self.send(504, {"ok": False, "error": "the page did not answer in time"})
            reply.pop("id", None)
            return self.send(200, reply)
        self.send(404, {"error": "GET /status, POST /cmd"})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8790)
    sub = ap.add_subparsers(dest="what", required=True)
    sub.add_parser("serve")
    s = sub.add_parser("send", help="post one command: send CMD [ARGS_JSON]")
    s.add_argument("cmd")
    s.add_argument("args", nargs="?", default="null")
    a = ap.parse_args()
    if a.what == "serve":
        srv = ThreadingHTTPServer(("127.0.0.1", a.port), Relay)
        srv.daemon_threads = True
        print(f"Idea Atlas pair relay on http://localhost:{a.port}; on the page click “pair an agent”", flush=True)
        srv.serve_forever()
    else:
        req = urllib.request.Request(f"http://127.0.0.1:{a.port}/cmd", data=json.dumps({"cmd": a.cmd, "args": json.loads(a.args)}).encode())
        try:
            out = json.loads(urllib.request.urlopen(req, timeout=700).read())
        except urllib.error.HTTPError as e:
            out = json.loads(e.read() or b"{}")
        print(json.dumps(out.get("result") if out.get("ok") else out, ensure_ascii=False, indent=1))
        sys.exit(0 if out.get("ok") else 1)


if __name__ == "__main__":
    main()
