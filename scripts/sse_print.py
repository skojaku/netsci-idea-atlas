"""Pretty-print an /api/decode or /api/chat SSE stream:  curl -sN ... | python scripts/sse_print.py"""
import json
import sys

ev, out = None, ""
for line in sys.stdin:
    line = line.strip()
    if line.startswith("event:"):
        ev = line[7:]
        continue
    if line.startswith("data:"):
        d = json.loads(line[6:])
        if ev == "info":
            print("far %.1f" % d.get("far", 0),
                  [(round(n["w"], 2), n["title"][:40]) for n in d.get("neighbors", []) if n["w"] > 0.05])
        elif ev != "done":
            out += d
        ev = None
print(">>", out)
