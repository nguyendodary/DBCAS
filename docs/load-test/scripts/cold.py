"""Cold start: time from the first request until /readiness answers ready.
usage: python -I cold.py <base> <label>   (appends one JSON line to cold.jsonl)"""
import json, sys, time, urllib.request, urllib.error
sys.stdout.reconfigure(encoding="utf-8")
base, label = sys.argv[1].rstrip("/"), sys.argv[2]
t0 = time.time(); polls = []; first = None; ready_at = None
while time.time() - t0 < 300:
    s = time.time()
    try:
        with urllib.request.urlopen(base + "/readiness", timeout=120) as r:
            code, body = r.status, r.read()
    except urllib.error.HTTPError as e:
        code, body = e.code, e.read()
    except Exception as e:
        code, body = type(e).__name__, b""
    el = time.time() - s
    try: st = json.loads(body).get("status")
    except Exception: st = None
    polls.append({"t": round(s - t0, 2), "code": code, "status": st, "secs": round(el, 2)})
    if first is None: first = round(time.time() - t0, 2)
    if code == 200 and st == "ready": ready_at = round(time.time() - t0, 2); break
    time.sleep(1)
rec = {"label": label, "utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0)), "first_response_s": first, "ready_s": ready_at, "polls": len(polls), "trace": polls[:6]}
open(__file__.replace("cold.py", "cold.jsonl"), "a", encoding="utf-8").write(json.dumps(rec) + "\n")
print(json.dumps(rec))
