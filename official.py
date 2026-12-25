"""Read Minos's public, aggregate payout data. No wallet parameters or entry persistence."""

import datetime as dt
import http.client
import json
import os
import sys
import time
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
FIRST = dt.date(2026, 11, 29)
CACHE = Path("official.json")


def stamp():
    return int(time.time())


def persist(cache):
    tmp = CACHE.with_suffix(".tmp")
    tmp.write_text(json.dumps(cache, separators=(",", ":")))
    os.replace(tmp, CACHE)


def amount(v):
    if v is None:
        return None
    x = Decimal(str(v)) * 1000000000
    if not x.is_finite() or not 0 <= x < 9007199254740991 or x != x.to_integral_value():
        raise ValueError("bad amount")
    return int(x)


def normalize(data, day, at):
    if data.get("date") != day or data.get("timezone") != NY.key:
        raise ValueError("wrong date or zone")

    def count(k):
        n = data[k]
        if type(n) is not int or n < 0:
            raise ValueError("invalid count")
        return n

    result = dict(
        day=day,
        updated=at,
        minimum=count("daily_minimum"),
        qualified=count("eligible_payout_addresses"),
        paid=count("paid_payout_addresses"),
        unpaid=count("unpaid_eligible_payout_addresses"),
        missing=count("eligible_without_payout_address"),
        shares=count("eligible_recipients"),
        estimate=None,
        pool=None,
    )
    if (
        result["minimum"] < 1
        or result["qualified"] + result["missing"] != result["shares"]
    ):
        raise ValueError("invalid denominator")
    e = data["reward_estimate"]
    if e is not None:
        if e["netuid"] != 107 or e["unit"] != "alpha":
            raise ValueError("wrong unit")
        result.update(
            estimate=amount(e["estimated_reward_per_eligible_miner_alpha"]),
            pool=amount(e["projected_reward_pool_alpha"]),
        )
    return result


class Client:
    def __init__(self):
        self.c = None

    def get(self, day):
        if not self.c:
            self.c = http.client.HTTPSConnection("app.theminos.ai", timeout=9)
        try:
            self.c.request(
                "GET",
                "/v1/payouts/summary?date=" + day + "&limit=1",
                headers={
                    "Accept": "application/json",
                    "User-Agent": "Minos-payout-check/1.0",
                },
            )
            res = self.c.getresponse()
            body = res.read(100000)
            if res.status != 200:
                raise RuntimeError("HTTP " + str(res.status))
            return normalize(json.loads(body), day, stamp())
        except Exception:
            self.c.close()
            self.c = None
            raise


def choose(cache, today, at):
    candidates = []
    for i in range(min(90, (today - FIRST).days + 1)):
        day = (today - dt.timedelta(days=i)).isoformat()
        r = cache.get(day)
        if (
            not r
            or r.get("failed")
            or not r.get("updated")
            or i <= 2
            or (i <= 10 and r["unpaid"])
            or at - r["updated"] >= (3600 if i < 7 or r["unpaid"] else 86400)
        ):
            candidates.append(day)
    return candidates


def run():
    today = dt.datetime.now(NY).date()
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    start = stamp()
    todo = choose(cache, today, start)
    client = Client()
    good = 0
    bad = 0
    for day in todo:
        if stamp() - start > 125:
            break
        try:
            try:
                item = client.get(day)
            except (OSError, http.client.HTTPException, RuntimeError) as error:
                if str(error) == "HTTP 429":
                    raise
                time.sleep(2.2)
                item = client.get(day)
            cache[day] = item
            good += 1
            if "--initial" in sys.argv:
                print(
                    day,
                    item["qualified"],
                    item["paid"],
                    item["unpaid"],
                    item["estimate"],
                    flush=True,
                )
        except Exception as e:
            bad += 1
            print(
                day,
                type(e).__name__,
                str(e)[:60] if type(e) in (ValueError, RuntimeError) else "",
                flush=True,
            )
            cache[day] = dict(cache.get(day, dict(day=day)), failed=stamp())
            if str(e) == "HTTP 429" or (bad >= 3 and not good):
                persist(cache)
                break
        persist(cache)
        time.sleep(0.35)
    print(
        "official summary",
        today,
        "requested",
        len(todo),
        "updated",
        good,
        "failed",
        bad,
        flush=True,
    )
    if not good and bad:
        raise RuntimeError("no fresh official data")
