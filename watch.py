import datetime as dt
import http.client
import json
import statistics
import time
from collections import Counter
from pathlib import Path as P
from zoneinfo import ZoneInfo

from chain import RPC, SOURCE, USERS, WALLETS, historical, num, raw, scan, stake, write

BJ = ZoneInfo("Asia/Shanghai")
ET = ZoneInfo("America/New_York")


def now():
    return int(time.time())


def load(p, default=None):
    return json.loads(P(p).read_text(encoding="utf-8")) if P(p).exists() else default


def bj(t):
    return dt.datetime.fromtimestamp(t, BJ)


def amounts(rows, wallet_count):
    return dict(
        count=len(rows),
        people=len({x["recipient"] for x in rows}),
        total=sum(x["amount"] for x in rows),
        mine=[
            sum(x["amount"] for x in rows if x["wallet"] == i)
            for i in range(1, wallet_count + 1)
        ],
    )


def batches(group, wallet_count):
    """One finalized extrinsic per batch. Never send recipient fingerprints to the UI."""
    grouped = {}
    for row in group:
        grouped.setdefault((row["block"], row["ex"]), []).append(row)
    out = []
    for (height, ix), items in sorted(grouped.items()):
        at = items[0]["ts"]
        kinds = Counter(x["amount"] for x in items)
        out.append(
            dict(
                block=height,
                ex=ix,
                ts=at,
                count=len(items),
                gap=at - out[-1]["ts"] if out else None,
                bands=kinds.most_common(),
                mine=[
                    sum(x["amount"] for x in items if x["wallet"] == n)
                    for n in range(1, wallet_count + 1)
                ],
            )
        )
    return out


def rounds(records, wallet_count=None):
    if wallet_count is None:
        wallet_count = len(WALLETS)
    allgroups = []
    for r in records:
        if not r["known"]:
            continue
        if not allgroups or r["ts"] - allgroups[-1][-1]["ts"] >= 7200:
            allgroups.append([])
        allgroups[-1].append(r)
    summary = []
    for group in allgroups:
        first = group[0]
        last = group[-1]
        kinds = Counter(x["amount"] for x in group)
        txs = batches(group, wallet_count)
        summary.append(
            dict(
                start=first["ts"],
                end=last["ts"],
                first=first["block"],
                last=last["block"],
                duration=last["ts"] - first["ts"],
                batches=txs,
                pause=first["ts"] - summary[-1]["end"] if summary else None,
                gap=(first["ts"] - summary[-1]["start"] if summary else None),
                bands=kinds.most_common(8),
                bandCount=len(kinds),
                unit=int(statistics.median(x["amount"] for x in group)),
                **amounts(group, wallet_count),
            )
        )
    return summary


def days(records, ts, wallet_count=None):
    if wallet_count is None:
        wallet_count = len(WALLETS)
    daily = {}
    for r in records:
        if r["known"]:
            daily.setdefault(bj(r["ts"]).date(), []).append(r)
    result = []
    d = bj(ts).date()
    for i in range(min(35, (d - min(daily, default=d)).days + 1)):
        day = d - dt.timedelta(days=i)
        rows = daily.get(day, [])
        result.append(
            dict(
                day=day.isoformat(),
                start=rows[0]["ts"] if rows else None,
                end=rows[-1]["ts"] if rows else None,
                **amounts(rows, wallet_count),
            )
        )
    return result


def price():
    try:
        return _quote("data-api.binance.vision")
    except (OSError, http.client.HTTPException, ValueError, KeyError):
        return _quote("api.binance.com")


def _quote(host):
    c = http.client.HTTPSConnection(host, timeout=4)
    try:
        c.request("GET", "/api/v3/ticker/price?symbol=TAOUSDT")
        r = c.getresponse()
        if r.status != 200:
            raise ValueError("no price")
        obj = json.loads(r.read())
        if obj["symbol"] != "TAOUSDT" or not 0 < float(obj["price"]) < 1e6:
            raise ValueError("invalid quote")
        return float(obj["price"])
    finally:
        c.close()


def balances(rpc, h):
    vals = rpc(
        [
            (
                "state_call",
                ["StakeInfoRuntimeApi_get_stake_info_for_coldkey", "0x" + w.hex(), h],
            )
            for w in USERS
        ]
    )
    return [stake(v, w) for v, w in zip(vals, USERS)]


def seed():
    p = load("plan.json")
    if not all(P("cache/" + b + ".json").exists() for b in p["plan"]):
        raise ValueError("missing history")
    for b, k in p["plan"].items():
        d = load("cache/" + b + ".json")
        if d["signed"] != k or d["block"] != int(b):
            raise ValueError("invalid history")
    # Last finalized historical height is the inclusive cursor.
    s = dict(block=p["end"], ts=p["ts"], since=p["ts"], cut=p["end"], init=now())
    write("cursor.json", s)
    return s


def official_report():
    # External API failures must not stop chain tracking or turn unknown counts into zeros.
    today = dt.datetime.now(ET).date()
    first = dt.date(2026, 11, 29)
    try:
        entries = load("official.json", {})
        if not isinstance(entries, dict):
            return []
        days = [
            (today - dt.timedelta(days=i)).isoformat()
            for i in range(min(90, (today - first).days + 1))
        ]
        return [
            dict(entries.get(k, {}), day=k, open=(k == today.isoformat())) for k in days
        ]
    except Exception:
        print("official report unavailable", flush=True)
        return []


def publish(s, refresh_prices=False):
    blocks = [
        load(p)
        for p in sorted(P("cache").glob("*.json"), key=lambda p: int(p.stem))
        if int(p.stem) <= s["block"]
    ]
    rows = [r for d in blocks for r in d["records"]]
    groups = rounds(rows)

    history = []
    for d in blocks:
        for x in d["records"]:
            if x["wallet"]:
                history.append(
                    {
                        **{k: v for k, v in x.items() if k != "recipient"},
                        "hash": d["hash"],
                    }
                )
    byday = days(rows, s["ts"])
    P("daily").mkdir(exist_ok=True)
    for d in byday[1:]:
        path = "daily/" + d["day"] + ".json"
        if not P(path).exists() or load(path) != d:
            write(path, d)
    today = dt.datetime.fromtimestamp(s["ts"], ET).date()
    reset = int(
        dt.datetime.combine(today + dt.timedelta(days=1), dt.time(), ET).timestamp()
    )
    alerts = load("alerts.json", {})
    report = dict(
        **s,
        generated=now(),
        source=SOURCE,
        addresses=WALLETS,
        rounds=groups[-90:],
        daily=byday,
        official=official_report(),
        history=history,
        firstTime=groups[0]["start"] if groups else None,
        reset=reset,
        bark=dict(
            at=alerts.get("ok"),
            pending=len(alerts.get("pending", {})),
            log=alerts.get("log", [])[:12],
            heartbeat=alerts.get("checked"),
        ),
    )
    from periods import attach

    attach(report, rows, lambda items: batches(items, len(WALLETS)))
    try:
        from receipt_prices import publish_report

        publish_report(report, refresh_prices)
    except Exception:
        print("Receipt prices unavailable", flush=True)
        write("feed/live.json", report)


def refresh(s, rpc):
    b, h, t = rpc.head()
    if b < s["block"] or now() - t > 240 or t - now() > 60:
        raise RuntimeError("head lag")
    # Process every finalized block, not just changes in the original payer's nonce.
    # Commit the cursor only after its event rows are on disk. Replay overwrites the same key.
    while s["block"] < b:
        end = min(s["block"] + 8, b)
        for d in scan(rpc, list(range(s["block"] + 1, end + 1))):
            if d["ts"] < s["ts"] or d["ts"] > t:
                raise RuntimeError("block time order")
            if d["records"]:
                write(f"cache/{d['block']}.json", d)
            s["block"] = d["block"]
            s["ts"] = d["ts"]
        write("cursor.json", s)
        if end < b and (b - end < 16 or end % 64 < 8):
            publish(s)
    if s["ts"] != t:
        raise RuntimeError("incorrect tip")
    s["checked"] = now()
    # Optional data failures never advance a stale quote or turn a missing balance into zero.
    try:
        s["balances"] = balances(rpc, h)
        s["balanceTime"] = t
    except Exception:
        print("balances unavailable", flush=True)
    try:
        v = rpc([("state_call", ["SwapRuntimeApi_current_alpha_price", "0x6b00", h])])[
            0
        ]
        quote = num(raw(v))
        if quote > 0:
            s.update(alpha=quote, alphaTime=t)
    except Exception:
        print("alpha unavailable", flush=True)
    if now() - s.get("taoTime", 0) >= 180:
        try:
            s.update(tao=price(), taoTime=now())
        except Exception:
            print("tao unavailable", flush=True)
    if now() - s.get("runtimeTime", 0) >= 600:
        try:
            spec = rpc([("state_getRuntimeVersion", [h])])[0]["specVersion"]
            s.update(version=spec, runtimeTime=t)
        except Exception:
            print("runtime unavailable", flush=True)
    write("cursor.json", s)
    publish(s, refresh_prices=True)
    print(f"ok #{s['block']} lag={now() - t}s", flush=True)


def run(progress=print):
    s = load("cursor.json")
    if not s:
        historical(progress)
        s = seed()
    if not s.get("checked") or now() - s["ts"] > 180:
        progress("正在追踪最新确认区块…")
    P("feed").mkdir(exist_ok=True)
    if not P("feed/live.json").exists():
        publish(s)
    servers = ["entrypoint-finney.opentensor.ai", "archive.chain.opentensor.ai"]
    if now() - s["ts"] > 2400:
        servers.reverse()
    for server in servers:
        try:
            refresh(s, RPC(server))
            return
        except Exception as e:
            print("chain check failed", server, type(e).__name__, flush=True)
            s = load("cursor.json")
            if server == servers[-1]:
                raise
