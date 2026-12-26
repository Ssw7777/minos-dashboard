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


def link_periods(official, records, make_batches):
    waves = split_waves(records)
    options = {}
    source = {}
    for r in official:
        if r.get("open") or not r.get("paid") or not r.get("updated"):
            continue
        choices = list(candidates(r, waves))
        if choices:
            source[r["day"]] = r
            options[r["day"]] = choices
    links = {}
    for day, (keys, rows, (basis, shares)) in disjoint_matches(options):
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
        report["matches"] = link_periods(report["official"], rows, make_batches)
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
