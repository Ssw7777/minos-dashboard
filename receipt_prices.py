"""Value each receipt using its on-chain TAO amount and a historical spot close."""

import http.client
import json
import time
from decimal import Decimal, InvalidOperation
from pathlib import Path

from chain import write

CACHE = Path("receipt-prices.json")
HOSTS = ("api.binance.com", "data-api.binance.vision")


def _valid(price):
    return price.is_finite() and 0 < price < 1_000_000


def quote_before(ts):
    """Close of [ts - 1, ts) in UTC. Never use a later trade or a live price."""
    start, end = (ts - 1) * 1000, ts * 1000 - 1
    path = (
        "/api/v3/klines?symbol=TAOUSDT&interval=1s"
        f"&startTime={start}&endTime={end}&limit=1"
    )
    for host in HOSTS:
        conn = http.client.HTTPSConnection(host, timeout=3)
        try:
            conn.request("GET", path)
            response = conn.getresponse()
            if response.status != 200:
                continue
            rows = json.loads(response.read(4096))
            if not isinstance(rows, list) or len(rows) != 1:
                continue
            bar = rows[0]
            if bar[0] != start or bar[6] != end:
                continue
            price = Decimal(str(bar[4]))
            if _valid(price):
                return price
        except (OSError, http.client.HTTPException, InvalidOperation,
                ValueError, TypeError, KeyError, IndexError):
            continue
        finally:
            conn.close()
    return None


def load_prices():
    try:
        data = json.loads(CACHE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    result = {}
    for key, value in data.items():
        try:
            price = Decimal(str(value))
            if _valid(price):
                result[key] = str(price)
        except InvalidOperation:
            continue
    return result


def apply_prices(history, prices):
    for tx in history:
        # StakeTransferred reports the TAO equivalent in rao at this block.
        # Use that integer directly instead of multiplying rounded display values.
        price = prices.get(str(tx["ts"]))
        if price is None or not tx.get("tao") or not tx.get("amount"):
            continue
        value = Decimal(tx["tao"]) * Decimal(price)
        tx["receiptValue"] = float(value / 1_000_000_000)
        tx["receiptPrice"] = float(value / tx["amount"])


def backfill(history, prices):
    """Bound retries and prioritize new deposits. No addresses leave this process."""
    missing = sorted(
        {x["ts"] for x in history if x.get("tao") and str(x["ts"]) not in prices},
        reverse=True,
    )
    changed = False
    deadline = time.monotonic() + 5
    for ts in missing[:3]:
        if time.monotonic() >= deadline:
            break
        price = quote_before(ts)
        if price is not None:
            prices[str(ts)] = str(price)
            changed = True
    if changed:
        write(CACHE, prices)
        apply_prices(history, prices)
    return changed


def publish_report(report, refresh):
    """Publish receipts immediately. A quote outage cannot stop the chain cursor."""
    history = report["history"]
    prices = load_prices()
    apply_prices(history, prices)
    write("feed/live.json", report)
    if refresh and backfill(history, prices):
        write("feed/live.json", report)
