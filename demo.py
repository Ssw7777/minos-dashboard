"""Entirely synthetic data. No file reads, RPC calls or valid wallet addresses."""

import datetime as dt
import time

from periods import FIRST_DAY, attach
from receipt_prices import apply_prices
from watch import ET, batches, days, rounds


def sample():
    # Keep every synthetic reward within the supported calendar on any host.
    first_demo = dt.datetime.combine(FIRST_DAY + dt.timedelta(days=14), dt.time(), ET)
    now = max(int(time.time()), int(first_demo.timestamp()))
    day = dt.datetime.fromtimestamp(now, ET).date()
    at = now - 8 * 3600
    starts = [at]
    for gap in (26, 25, 26, 23, 28, 25, 30, 20, 26, 21, 23):
        starts.append(starts[-1] - gap * 3600)
    records = []
    for i, t in enumerate(reversed(starts)):
        for j in range(36 + 4 * i):
            batch = j // 12
            block = 10000 + i * 30 + batch
            wallet = 1 if j == 6 and i >= 10 else 2 if j == 17 and i == 10 else 0
            records.append(
                dict(
                    ts=t + batch * 48,
                    block=block,
                    ex=batch + 1,
                    known=True,
                    wallet=wallet,
                    recipient=str(j),
                    id=f"example-{i}-{j}",
                    tao=18000000 + i * 250000,
                    amount=1200000000 + i * 15000000,
                    hash="demo-block-" + str(block),
                )
            )
    groups = rounds(records, 2)
    official = []
    for i in range(len(groups) + 2):
        g = groups[-max(1, i - 1)]
        count = g["people"]
        paid = 0 if i < 2 else count
        official.append(
            dict(
                day=(day - dt.timedelta(days=i)).isoformat(),
                qualified=count,
                paid=paid,
                unpaid=count - paid,
                shares=count + 5,
                missing=5,
                minimum=20,
                updated=now,
                open=i == 0,
                estimate=g["unit"] if i else None,
                pool=(count + 5) * g["unit"] if i else None,
            )
        )
    result = dict(
        demo=True,
        ts=now,
        now=now * 1000,
        version=602,
        block=11000,
        addresses=["DEMO-A-0001", "DEMO-B-0002"],
        balances=[3000000000, 1500000000],
        balanceTime=now,
        tao=150,
        taoTime=now,
        alpha=15000000,
        alphaTime=now,
        bark=dict(enabled=False, pending=0, log=[]),
        rounds=groups,
        official=official,
        daily=days(records, now, 2),
        history=[x for x in records if x["wallet"]],
        source="DEMO-SOURCE",
        reset=int(
            dt.datetime.combine(day + dt.timedelta(days=1), dt.time(), ET).timestamp()
        ),
        firstTime=starts[-1],
    )
    attach(result, records, lambda items: batches(items, 2))
    history = result["history"]
    apply_prices(history, {str(x["ts"]): str(138 + j) for j, x in enumerate(history)})
    return result
