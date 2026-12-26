"""Infer reward-to-payment links from public summaries and finalized events.

A match is evidence, not a transaction ID provided by Minos. No private
recipient identifiers leave the grouping step.
"""

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")


def cutoff(day):
    next_day = date.fromisoformat(day) + timedelta(days=1)
    return int(datetime.combine(next_day, time.min, NY).timestamp())


def amount_basis(r, unit):
    # Amounts are integer billionths. Later eligibility updates may change
    # the displayed estimate. The implied number of shares is not official.
    if unit <= 0:
        return None
    expected = r.get("estimate")
    if expected == unit:
        return "estimate", r.get("shares")
    pool = r.get("pool") or 0
    implied = pool // unit
    if implied >= r["paid"] and pool // implied == unit:
        return "pool", implied
    # Early distributions sometimes used only two decimal places.
    scale = 10_000_000
    if expected and unit == (expected + scale // 2) // scale * scale:
        return "rounded", None
    return None


def split_waves(records):
    """A single round can pay several periods at different unit amounts."""
    by_amount = defaultdict(list)
    last = None
    wave = 0
    for x in records:
        if not x["known"]:
            continue
        if last is None or x["ts"] - last >= 7200:
            wave += 1
        last = x["ts"]
        groups = by_amount[x["amount"]]
        if not groups or groups[-1][0] != wave:
            groups.append((wave, []))
        groups[-1][1].append(x)
    return by_amount


def candidates(r, waves):
    end = cutoff(r["day"])
    for unit, parts in waves.items():
        basis = amount_basis(r, unit)
        if not basis:
            continue
        # Include later top-ups of the same denomination, only if the full
        # sequence exactly accounts for all paid addresses, once each.
        for i, (_, head) in enumerate(parts):
            if head[0]["ts"] < end:
                continue
            chosen = []
            keys = set()
            for wave, batch in parts[i:]:
                if (
                    batch[-1]["ts"] > r["updated"]
                    or len(chosen) + len(batch) > r["paid"]
                ):
                    break
                chosen.extend(batch)
                keys.add((wave, unit))
                if len(chosen) == r["paid"]:
                    if len({x["recipient"] for x in chosen}) == r["paid"]:
                        yield keys, chosen, basis
                    break


def disjoint_matches(options):
    """Resolve forced choices within each set of competing periods.

    Never reuse a payment wave or select a tie by date proximity. If the
    constraints conflict, discard that component rather than forcing a link.
    """
    owners = defaultdict(set)
    for day, choices in options.items():
        for keys, _, _ in choices:
            for key in keys:
                owners[key].add(day)
    remaining = set(options)
    while remaining:
        todo = [remaining.pop()]
        component = {}
        while todo:
            day = todo.pop()
            component[day] = options[day]
            for keys, _, _ in options[day]:
                for key in keys:
                    for other in owners[key] & remaining:
                        remaining.remove(other)
                        todo.append(other)
        resolved = {}
        while component:
            day = min(component, key=lambda x: len(component[x]))
            if not component[day]:
                resolved.clear()
                break
            if len(component[day]) != 1:
                break
            result = component.pop(day)[0]
            resolved[day] = result
            for other, choices in component.items():
                component[other] = [c for c in choices if c[0].isdisjoint(result[0])]
        yield from resolved.items()


def early_matches(official, waves, options):
    """A payment may precede the summary update. Only suggest an exact,
    unique denomination in a closed period. Reserve every possible regular
    match first, and never claim a transfer twice.
    """
    reserved = {key for opts in options.values() for keys, _, _ in opts for key in keys}
    eligible = [
        r for r in official if r.get("updated") and not r.get("open")
        and r.get("estimate") and r.get("paid") is not None
        and r.get("qualified", 0) > r["paid"] and r["day"] not in options
    ]
    pending = defaultdict(list)
    for unit, parts in waves.items():
        for wave, batch in parts:
            key = (wave, unit)
            if key in reserved:
                continue
            rows = [
                r for r in eligible if r["estimate"] == unit
                and cutoff(r["day"]) <= batch[0]["ts"]
                and len(batch) <= r["qualified"]
            ]
            if len(rows) != 1:
                continue
            r = rows[0]
            pending[r["day"]].append((key, batch, r))
    for day, choices in pending.items():
        if len(choices) != 1:
            continue
        key, batch, r = choices[0]
        if len(batch) < r["paid"] or len({x["recipient"] for x in batch}) != len(batch):
            continue
        if len(batch) == r["paid"] and batch[-1]["ts"] <= r["updated"]:
            continue
        yield day, ({key}, batch, ("estimate", r.get("shares")))


def link_periods(official, records, make_batches, *, waves=None):
    if waves is None:
        waves = split_waves(records)
    options = {}
    source = {r["day"]: r for r in official}
    for r in official:
        if r.get("open") or not r.get("paid") or not r.get("updated"):
            continue
        choices = list(candidates(r, waves))
        if choices:
            options[r["day"]] = choices
    links = {}
    regular = dict(disjoint_matches(options))
    early = dict(early_matches(official, waves, options))
    for day, (keys, rows, (basis, shares)) in {**regular, **early}.items():
        r = source[day]
        # Only expose the selected transactions' timestamps, amounts and
        # local wallet subtotals. Never export recipient fingerprints.
        batches = make_batches(rows)
        links[day] = dict(
            start=rows[0]["ts"],
            end=rows[-1]["ts"],
            unit=rows[0]["amount"],
            basis=basis,
            implied=shares,
            waves=len(keys),
            numbers=sorted(n for n, _ in keys),
            provisional=day in early,
            reportedPaid=r["paid"],
            qualified=r.get("qualified"),
            paid=len(rows),
            pool=r.get("pool"),
            estimate=r.get("estimate"),
            mine=[sum(values) for values in zip(*(b["mine"] for b in batches))],
            batches=batches,
        )
    return links


def attach(report, rows, make_batches):
    # An unavailable or malformed summary must never stop the chain cursor.
    try:
        # Count from the first observed wave in the full cache, even when
        # the API only exposes the last 90 rounds.
        waves = split_waves(rows)
        total = max((parts[-1][0] for parts in waves.values()), default=0)
        rounds = report.get("rounds", [])
        for n, group in enumerate(rounds, total - len(rounds) + 1):
            group["number"] = n
        by_batch = {
            (x["block"], x["ex"]): n
            for parts in waves.values() for n, batch in parts
            for x in batch if x.get("wallet")
        }
        for tx in report.get("history", []):
            if tx.get("known"):
                tx["roundNo"] = by_batch.get((tx["block"], tx["ex"]))
        report["matches"] = link_periods(
            report["official"], rows, make_batches, waves=waves
        )
    except (
        KeyError,
        TypeError,
        ValueError,
        OverflowError,
        IndexError,
        ArithmeticError,
    ):
        report["matches"] = {}
        report["matchError"] = True
        print("Reward matching unavailable", flush=True)
