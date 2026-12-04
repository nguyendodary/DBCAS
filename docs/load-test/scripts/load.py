"""Step load test for the DBCAS API (asyncio + aiohttp).

usage:
  python -I load.py accounts <count>                      # register throwaway learners
  python -I load.py run <scenario a|b|c|d> <steps e.g. 5,10,25> [hold_s] [think_s]
  python -I load.py ai <n concurrent submissions>          # scenario e

Never prints passwords or tokens. Throwaway accounts live in accounts.json next
to this script (scratchpad only). Every request is recorded to <scenario>.jsonl.
Stop rules, checked every 2 s: an error burst (>= 15 requests in the last 6 s,
more than half failing); after 30 s in a step, the last 30 s with 5xx + timeouts
+ connection errors > 5 % or p95 > 30 s; the same check at each step end; three
failed /health probes in a row (one probe every 10 s). Scenarios b2, c and d log
in (and d opens its test) before each step, outside the measurement.
Global caps: total estimated transfer BYTES_CAP, per-run wall time.
"""
import asyncio
import json
import os
import secrets
import statistics
import sys
import time
import uuid
from collections import Counter

import aiohttp

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get("LOAD_BASE", "https://dbcas-demo-api.onrender.com").rstrip("/")
API = BASE + "/api/v1"
BYTES_CAP = 400 * 1024 * 1024          # whole campaign, all runs
RUN_WALL_CAP = 20 * 60                  # one scenario run
TIMEOUT = 60
HEADER_EST = 450                        # rough request+response header bytes
STATE = os.path.join(HERE, "state.json")
ACCOUNTS = os.path.join(HERE, "accounts.json")


def load_state():
    if os.path.exists(STATE):
        return json.load(open(STATE, encoding="utf-8"))
    return {"bytes": 0}


state = load_state()
records = []          # (t, name, code, latency, nbytes, step)
current_step = [0]
ERRORS = Counter()
stop_reason = [None]
running = [True]


def save_state():
    json.dump(state, open(STATE, "w", encoding="utf-8"))


def is_error(code):
    return code in ("timeout", "conn") or (isinstance(code, int) and code >= 500)


async def call(http, method, path, name, token=None, body=None, record=True, base=API):
    headers = {"Accept-Language": "vi"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    payload = None if body is None else json.dumps(body).encode()
    if payload is not None:
        headers["Content-Type"] = "application/json"
    t = time.time()
    data, code = b"", None
    try:
        async with http.request(method, base + path, data=payload, headers=headers,
                                timeout=aiohttp.ClientTimeout(total=TIMEOUT)) as resp:
            code = resp.status
            if code >= 500 and "json" not in resp.headers.get("Content-Type", ""):
                # Render's proxy error page is ~220 KB of HTML: read a little,
                # drop the connection, and count a TCP window as transferred.
                data = await resp.content.read(4096)
                resp.close()
                state["bytes"] += 65536
            else:
                data = await resp.read()
    except asyncio.TimeoutError:
        code = "timeout"
    except (aiohttp.ClientError, OSError):
        code = "conn"
    latency = time.time() - t
    nbytes = len(data) + len(payload or b"") + HEADER_EST
    state["bytes"] += nbytes
    if record:
        records.append((t, name, code, latency, nbytes, current_step[0]))
    if state["bytes"] > BYTES_CAP and not stop_reason[0]:
        stop_reason[0] = f"data cap {BYTES_CAP // 1048576} MB reached"
        running[0] = False
    parsed = None
    if data:
        try:
            parsed = json.loads(data)
        except ValueError:
            parsed = None
    if isinstance(code, int) and code >= 400 and record:
        detail = (parsed or {}).get("error") or (parsed or {}).get("code") or (parsed or {}).get("detail") if isinstance(parsed, dict) else None
        if isinstance(detail, dict):
            detail = detail.get("code") or detail.get("type")
        ERRORS[f"{name} {code} {str(detail)[:60]}"] += 1
    return code, parsed


def pct(values, p):
    if not values:
        return None
    values = sorted(values)
    k = max(0, min(len(values) - 1, int(round(p / 100 * len(values) + 0.5)) - 1))
    return values[k]


def summarize(rows, seconds):
    lat = [r[3] for r in rows]
    codes = Counter(str(r[2]) for r in rows)
    errors = sum(1 for r in rows if is_error(r[2]))
    return {
        "requests": len(rows),
        "rps": round(len(rows) / seconds, 2) if seconds else None,
        "p50": round(pct(lat, 50), 3) if lat else None,
        "p95": round(pct(lat, 95), 3) if lat else None,
        "p99": round(pct(lat, 99), 3) if lat else None,
        "error_rate": round(errors / len(rows), 4) if rows else None,
        "codes": dict(codes),
    }


def breach(rows):
    if len(rows) < 20:
        return None
    s = summarize(rows, 1)
    if s["error_rate"] > 0.05:
        return f"error rate {s['error_rate']:.1%} > 5% (codes {s['codes']})"
    if s["p95"] > 30:
        return f"p95 {s['p95']:.1f}s > 30s"
    return None


# ---------------------------------------------------------------- accounts
async def make_accounts(count):
    accounts = json.load(open(ACCOUNTS, encoding="utf-8")) if os.path.exists(ACCOUNTS) else []
    need = count - len(accounts)
    stamp = int(time.time())
    sem = asyncio.Semaphore(4)
    lat = []
    async with aiohttp.ClientSession() as http:
        async def one(i):
            email = f"qa.load.{stamp}.{i}@dbcas.local"
            password = "Qa-" + secrets.token_urlsafe(12) + "9!"
            async with sem:
                t = time.time()
                code, _ = await call(http, "POST", "/auth/register", "register", body={
                    "name": f"QA Load {i}", "email": email, "password": password,
                    "password_confirm": password})
                lat.append(time.time() - t)
            if code in (200, 201):
                accounts.append({"email": email, "password": password})
            return code
        codes = await asyncio.gather(*(one(i) for i in range(max(0, need))))
    json.dump(accounts, open(ACCOUNTS, "w", encoding="utf-8"))
    save_state()
    print(json.dumps({"accounts": len(accounts), "register_codes": dict(Counter(map(str, codes))),
                      "register_p50": round(pct(lat, 50), 2) if lat else None,
                      "register_p95": round(pct(lat, 95), 2) if lat else None}))


async def login(http, account, record=True):
    code, body = await call(http, "POST", "/auth/login", "login", body=account, record=record)
    return body.get("access_token") if code == 200 and body else None


# ---------------------------------------------------------------- scenarios
async def think(seconds):
    await asyncio.sleep(seconds * (0.8 + 0.4 * secrets.randbelow(1000) / 1000))


async def vu_a(i, http, think_s):
    while running[0]:
        await call(http, "GET", "/health", "health", base=BASE)
        await think(think_s)
        await call(http, "GET", "/readiness", "readiness", base=BASE)
        await think(think_s)


async def vu_b(i, http, think_s):
    accounts = json.load(open(ACCOUNTS, encoding="utf-8"))
    token = await login(http, accounts[i % len(accounts)])
    if not token:
        return
    while running[0]:
        for path, name in (("/auth/me", "me"), ("/sessions", "history"),
                           ("/sessions/statistics", "statistics"), ("/sessions/ranking", "ranking")):
            if not running[0]:
                break
            await call(http, "GET", path, name, token)
            await think(think_s)


TOKENS = []


async def prelogin(n):
    """b2: log in outside the measurement, two at a time, before a step."""
    accounts = json.load(open(ACCOUNTS, encoding="utf-8"))
    sem = asyncio.Semaphore(2)
    async with aiohttp.ClientSession() as http:
        async def one(i):
            async with sem:
                return await login(http, accounts[i], record=False)
        TOKENS.extend(await asyncio.gather(*(one(i) for i in range(len(TOKENS), n))))


async def vu_b2(i, http, think_s):
    token = TOKENS[i]
    if not token:
        return
    while running[0]:
        for path, name in (("/auth/me", "me"), ("/sessions", "history"),
                           ("/sessions/statistics", "statistics"), ("/sessions/ranking", "ranking")):
            if not running[0]:
                break
            await call(http, "GET", path, name, token)
            await think(think_s)


START_MIX = {"mcq": 1, "sql": 1, "essay": 1}


async def start_fixed(http, token, concepts, mix, record=True, name="start"):
    request = {"concept_ids": concepts, "difficulties": ["MEDIUM"], "source": "bank",
               "question_count": sum(mix.values()), "question_mix": mix,
               "request_id": uuid.uuid4().hex, "assessment_style": "FIXED"}
    code, body = await call(http, "POST", "/practice/start", name, token, request, record=record)
    if code == 409 and body and (body.get("details") or {}).get("session_id"):
        sid = body["details"]["session_id"]
        await call(http, "POST", f"/sessions/{sid}/paper/submit", "submit-stale", token, {}, record=record)
        code, body = await call(http, "POST", "/practice/start", name, token,
                                dict(request, request_id=uuid.uuid4().hex), record=record)
    return (body or {}).get("session_id") if code == 200 else None


def answer_for(q):
    draft = {"revision": ((q.get("draft") or {}).get("revision") or 0) + 1}
    if q["question_type"] == "sql":
        draft["sql_answer"] = "SELECT 1 AS ok"
    elif q["question_type"] == "mcq":
        draft["selected_option_id"] = q["options"][0]["option_id"]
    else:
        draft["essay_answer"] = ("Chuẩn hóa giúp giảm dư thừa dữ liệu và tránh dị thường khi cập nhật. "
                                 "Ví dụ, tách bảng đơn hàng và khách hàng, dùng khóa ngoại để liên kết.")
    return draft


async def concepts_for(http, token):
    code, options = await call(http, "GET", "/practice/options", "options", token, record=False)
    return [c["concept_id"] for c in (options or {}).get("concepts", [])]


async def vu_c(i, http, think_s):
    token = TOKENS[i]
    if not token:
        return
    concepts = await concepts_for(http, token)
    while running[0]:
        sid = await start_fixed(http, token, concepts, START_MIX)
        if not sid:
            await think(think_s * 3)
            continue
        await think(think_s)
        code, paper = await call(http, "GET", f"/sessions/{sid}/paper", "paper", token)
        if code != 200 or not paper:
            continue
        for seq in range(1, paper["question_count"] + 1):
            if not running[0]:
                break
            await think(think_s)
            code, q = await call(http, "GET", f"/sessions/{sid}/paper/{seq}", "question", token)
            if code != 200 or not q:
                continue
            if q["question_type"] == "sql":
                await think(think_s)
                await call(http, "POST", f"/sessions/{sid}/sql-run", "sql-run", token,
                           {"question_id": q["question_id"], "sql": "SELECT 1 AS ok"})
            await think(think_s)
            await call(http, "PUT", f"/sessions/{sid}/paper/{seq}/draft", "draft", token, answer_for(q))
        if running[0]:
            await think(think_s)
            await call(http, "POST", f"/sessions/{sid}/paper/submit", "submit", token, {})
            state["submissions"] = state.get("submissions", 0) + 1


D_SESSIONS = {}
D_READY = []
SQL_RESULTS = []


async def prepare_d(n):
    """d: log in and open one SQL-only test per VU, two at a time, unmeasured."""
    accounts = json.load(open(ACCOUNTS, encoding="utf-8"))
    sem = asyncio.Semaphore(2)
    async with aiohttp.ClientSession() as http:
        async def one(i):
            async with sem:
                token = await login(http, accounts[i], record=False)
                if not token:
                    return None
                concepts = await concepts_for(http, token)
                sid = await start_fixed(http, token, concepts, {"mcq": 0, "sql": 1, "essay": 0}, record=False)
                if not sid:
                    return None
                code, q = await call(http, "GET", f"/sessions/{sid}/paper/1", "question", token, record=False)
                if code != 200 or not q or q.get("question_type") != "sql":
                    return None
                D_SESSIONS[i] = (sid, token)
                return (token, sid, q["question_id"])
        D_READY.extend(await asyncio.gather(*(one(i) for i in range(len(D_READY), n))))


async def vu_d(i, http, think_s):
    ready = D_READY[i] if i < len(D_READY) else None
    if not ready:
        return
    token, sid, qid = ready
    while running[0]:
        code, body = await call(http, "POST", f"/sessions/{sid}/sql-run", "sql-run", token,
                                {"question_id": qid, "sql": "SELECT 1 AS ok"})
        if code == 200 and isinstance(body, dict):
            SQL_RESULTS.append((current_step[0], bool(body.get("success")), body.get("error_type")))
        await think(think_s)


VUS = {"a": vu_a, "b": vu_b, "b2": vu_b2, "c": vu_c, "d": vu_d}


async def health_probe(http, log):
    fails = 0
    while running[0]:
        t = time.time()
        code, body = await call(http, "GET", "/health", "probe", base=BASE, record=False)
        log.append({"t": round(t, 1), "code": code, "secs": round(time.time() - t, 2), "step": current_step[0]})
        fails = fails + 1 if code != 200 else 0
        if fails >= 3 and not stop_reason[0]:
            stop_reason[0] = "/health failed 3 times in a row"
            running[0] = False
        await asyncio.sleep(10)


async def recovery(http):
    t0 = time.time()
    while time.time() - t0 < 900:
        code, body = await call(http, "GET", "/readiness", "recovery", base=BASE, record=False)
        if code == 200 and (body or {}).get("status") == "ready":
            return round(time.time() - t0, 1)
        await asyncio.sleep(5)
    return None


async def run(scenario, steps, hold, think_s):
    vu = VUS[scenario]
    out = os.path.join(HERE, f"{scenario}.jsonl")
    probe_log, summaries, tasks, sessions = [], [], [], []
    t_start = time.time()
    async with aiohttp.ClientSession() as probe_http:
        probe = asyncio.create_task(health_probe(probe_http, probe_log))
        for n in steps:
            if not running[0]:
                break
            if scenario == "d":
                t_prep = time.time()
                await prepare_d(n)
                print(json.dumps({"prepared_to": n, "secs": round(time.time() - t_prep, 1),
                                  "ok": sum(1 for r in D_READY if r)}), flush=True)
            if scenario in ("b2", "c"):
                t_login = time.time()
                await prelogin(n)
                print(json.dumps({"prelogin_to": n, "secs": round(time.time() - t_login, 1),
                                  "ok": sum(1 for t in TOKENS if t)}), flush=True)
            current_step[0] = n
            while len(tasks) < n:
                http = aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=4))
                sessions.append(http)
                tasks.append(asyncio.create_task(vu(len(tasks), http, think_s)))
            step_t0 = time.time()
            while time.time() - step_t0 < hold and running[0]:
                await asyncio.sleep(2)
                burst = [r for r in records if r[0] >= time.time() - 6 and r[5] == n]
                if len(burst) >= 15 and sum(1 for r in burst if is_error(r[2])) / len(burst) > 0.5 and not stop_reason[0]:
                    stop_reason[0] = f"at {n} VUs: error burst {summarize(burst, 6)['codes']}"
                    running[0] = False
                    break
                recent = [r for r in records if r[0] >= time.time() - 30 and r[5] == n]
                reason = breach(recent)
                if reason and time.time() - step_t0 >= 30 and not stop_reason[0]:
                    stop_reason[0] = f"at {n} VUs: {reason}"
                    running[0] = False
                if time.time() - t_start > RUN_WALL_CAP and not stop_reason[0]:
                    stop_reason[0] = "run wall-time cap"
                    running[0] = False
            step_rows = [r for r in records if r[5] == n and r[0] >= step_t0]
            secs = max(1.0, time.time() - step_t0)
            s = {"vus": n, "seconds": round(secs, 1), **summarize(step_rows, secs)}
            names = sorted({r[1] for r in step_rows})
            if len(names) > 1:
                s["by_name"] = {name: summarize([r for r in step_rows if r[1] == name], secs) for name in names}
            pr = [p for p in probe_log if p["step"] == n]
            s["health_probe_max_s"] = max((p["secs"] for p in pr), default=None)
            s["health_probe_fail"] = sum(1 for p in pr if p["code"] != 200)
            s["mb_total"] = round(state["bytes"] / 1048576, 1)
            sr = [r for r in SQL_RESULTS if r[0] == n]
            if sr:
                s["sql_success"] = sum(1 for r in sr if r[1])
                s["sql_fail"] = dict(Counter(str(r[2]) for r in sr if not r[1]))
            summaries.append(s)
            print(json.dumps({k: v for k, v in s.items() if k != "by_name"}), flush=True)
            reason = breach(step_rows)
            if reason and not stop_reason[0]:
                stop_reason[0] = f"at {n} VUs: {reason}"
                running[0] = False
        running[0] = False
        await asyncio.sleep(0)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        probe.cancel()
        recovered = None
        if stop_reason[0]:
            recovered = await recovery(probe_http)
        # Finish sessions left open by scenario d so they do not linger.
        if scenario == "d" and D_SESSIONS:
            async with aiohttp.ClientSession() as http:
                for sid, token in D_SESSIONS.values():
                    await call(http, "POST", f"/sessions/{sid}/paper/submit", "cleanup", token, {}, record=False)
        for http in sessions:
            await http.close()
    with open(out, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps({"t": round(r[0], 3), "name": r[1], "code": r[2], "lat": round(r[3], 3),
                                "bytes": r[4], "vus": r[5]}) + "\n")
    result = {"scenario": scenario, "steps": summaries, "stop_reason": stop_reason[0],
              "recovery_s": recovered, "probe": probe_log, "think_s": think_s, "hold_s": hold,
              "submissions": state.get("submissions"), "errors": dict(ERRORS), "mb_total": round(state["bytes"] / 1048576, 1),
              "started_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t_start)),
              "wall_s": round(time.time() - t_start, 1)}
    json.dump(result, open(os.path.join(HERE, f"{scenario}-summary.json"), "w", encoding="utf-8"), indent=1)
    save_state()
    print(json.dumps({"stop_reason": stop_reason[0], "errors": dict(ERRORS), "recovery_s": recovered, "mb_total": result["mb_total"],
                      "wall_s": result["wall_s"]}))


# ---------------------------------------------------------------- scenario e
async def ai(n):
    accounts = json.load(open(ACCOUNTS, encoding="utf-8"))
    async with aiohttp.ClientSession() as http:
        async def prepare(i):
            token = await login(http, accounts[i], record=False)
            concepts = await concepts_for(http, token)
            sid = await start_fixed(http, token, concepts, START_MIX, record=False)
            code, paper = await call(http, "GET", f"/sessions/{sid}/paper", "paper", token, record=False)
            for seq in range(1, paper["question_count"] + 1):
                _, q = await call(http, "GET", f"/sessions/{sid}/paper/{seq}", "question", token, record=False)
                await call(http, "PUT", f"/sessions/{sid}/paper/{seq}/draft", "draft", token, answer_for(q), record=False)
            return token, sid
        prepared = await asyncio.gather(*(prepare(i) for i in range(n)))

        async def submit_and_wait(token, sid):
            t0 = time.time()
            code, _ = await call(http, "POST", f"/sessions/{sid}/paper/submit", "submit", token, {})
            submit_s = time.time() - t0
            while time.time() - t0 < 900:
                code, view = await call(http, "GET", f"/evaluations/attempts/{sid}", "poll", token, record=False)
                if isinstance(view, dict) and view.get("status") in ("ready", "provisional", "awaiting_approval"):
                    result = view.get("result") or {}
                    return {"sid": sid, "submit_code": code, "submit_s": round(submit_s, 2),
                            "result_s": round(time.time() - t0, 1), "status": view.get("status"),
                            "fallback": result.get("evaluator_fallback"),
                            "fallback_reason": result.get("evaluator_fallback_reason") or result.get("fallback_reason")}
                await asyncio.sleep(3)
            return {"sid": sid, "submit_s": round(submit_s, 2), "result_s": None, "status": "timeout"}
        out = await asyncio.gather(*(submit_and_wait(t, s) for t, s in prepared))
    save_state()
    times = [o["result_s"] for o in out if o["result_s"] is not None]
    rec = {"n": n, "results": out, "max_result_s": max(times) if times else None,
           "p50_result_s": round(statistics.median(times), 1) if times else None,
           "fallbacks": sum(1 for o in out if o.get("fallback")), "mb_total": round(state["bytes"] / 1048576, 1)}
    with open(os.path.join(HERE, "e.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")
    print(json.dumps(rec))


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "accounts":
        asyncio.run(make_accounts(int(sys.argv[2])))
    elif cmd == "run":
        steps = [int(x) for x in sys.argv[3].split(",")]
        hold = int(sys.argv[4]) if len(sys.argv) > 4 else 90
        think_s = float(sys.argv[5]) if len(sys.argv) > 5 else 1.0
        asyncio.run(run(sys.argv[2], steps, hold, think_s))
    elif cmd == "ai":
        asyncio.run(ai(int(sys.argv[2])))
