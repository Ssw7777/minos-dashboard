"""Infer reward-to-payment links from public summaries and finalized events.

A match is evidence, not a transaction ID provided by Minos. No private
recipient identifiers leave the grouping step.
"""

from collections import defaultdict
from itertools import groupby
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
    for day, (keys, rows, (basis, shares)) in regular.items():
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
            provisional=False,
            reportedPaid=r["paid"],
            qualified=r.get("qualified"),
            paid=len(rows),
            pool=r.get("pool"),
            estimate=r.get("estimate"),
            mine=[sum(values) for values in zip(*(b["mine"] for b in batches))],
            batches=batches,
        )
    return links


# The API key is the start date of a reward day. Calendar subtraction in
# New York keeps the ordinal fixed across DST changes and sliding API windows.
FIRST_DAY = date(2026, 11, 29)


def reward_no(day):
    return (date.fromisoformat(day) - FIRST_DAY).days + 1


def calendar_days(official):
    """Placeholders keep a failed API request from swallowing a reward day."""
    if not official:
        return []
    records = {date.fromisoformat(r["day"]): r for r in official}
    first, last = min(records), max(records)
    out = []
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        r = dict(records.get(day, {}), day=day.isoformat())
        r["rewardNo"] = reward_no(r["day"])
        out.append(r)
    return out


def ordered_groups(waves, evidence):
    """Keep all batches of a unit together. Reassemble attested late top-ups
    before assigning any days. A group is consumed once, in first-event order.
    """
    groups = []
    used = set()
    for m in evidence.values():
        if m["waves"] <= 1 or m["provisional"]:
            continue
        keys = {(wave, m["unit"]) for wave in m["numbers"]}
        combined = [
            x for wave, part in waves[m["unit"]] if (wave, m["unit"]) in keys
            for x in part
        ]
        groups.append((m["numbers"], combined))
        used.update(keys)
    for unit, parts in waves.items():
        for wave, items in parts:
            if (wave, unit) in used:
                continue
            # Identical units may be paid on consecutive days. If the next
            # batch repeats a recipient, start the new group at its first tx.
            recipients = set()
            group = []
            for _, batch in groupby(items, key=lambda x: (x["block"], x["ex"])):
                batch = list(batch)
                if any(x["recipient"] in recipients for x in batch):
                    groups.append(([wave], group))
                    group, recipients = [], set()
                group.extend(batch)
                recipients.update(x["recipient"] for x in batch)
            if group:
                groups.append(([wave], group))

    def first(group):
        x = group[1][0]
        return x["ts"], x["block"], x["ex"], x.get("id", "")

    return sorted(groups, key=first)


def assign_days(report, waves, make_batches):
    """The display follows FIFO. Public counters remain unchanged."""
    days = calendar_days(report["official"])
    report["official"] = list(reversed(days))
    evidence = link_periods(days, (), make_batches, waves=waves)
    groups = ordered_groups(waves, evidence)
    eligible = [r for r in days if not r.get("open")]
    matches = {}
    owners = {}
    pos = 0
    # A new installation may have less chain history than official history.
    # Ignore only the already-paid prefix before its first verified group.
    # The official feed rolls forward while the local chain cache can
    # extend further back. Align to a verified oldest visible reward even
    # when older payments landed after that day's cutoff.
    if eligible and reward_no(eligible[0]["day"]) > 1:
        anchor = evidence.get(eligible[0]["day"])
        if anchor:
            for index, (numbers, items) in enumerate(groups):
                if (numbers == anchor["numbers"]
                        and items[0]["ts"] == anchor["start"]
                        and items[0]["amount"] == anchor["unit"]):
                    groups = groups[index:]
                    break
    if groups:
        first = groups[0][1][0]
        for i, r in enumerate(eligible):
            if not r.get("paid"):
                break
            item = evidence.get(r["day"])
            if item and item["start"] == first["ts"] and item["unit"] == first["amount"]:
                pos = i
                break
    for numbers, items in groups:
        if pos >= len(eligible):
            break
        r = eligible[pos]
        day = r["day"]
        if items[0]["ts"] < cutoff(day):
            continue
        pos += 1
        unit = items[0]["amount"]
        batches = make_batches(items)
        paid = len({x["recipient"] for x in items})
        evidence_for_day = evidence.get(day)
        verified = (
            evidence_for_day is not None and not evidence_for_day["provisional"]
            and evidence_for_day["numbers"] == numbers
            and evidence_for_day["unit"] == unit
            and evidence_for_day["start"] == items[0]["ts"]
            and evidence_for_day["end"] == items[-1]["ts"]
            and evidence_for_day["paid"] == paid == len(items)
        )
        matches[day] = dict(
            rewardNo=r["rewardNo"], numbers=numbers, waves=len(numbers),
            start=items[0]["ts"], end=items[-1]["ts"], unit=unit,
            basis=evidence_for_day["basis"] if verified else "sequence",
            implied=evidence_for_day["implied"] if verified else None,
            provisional=not verified, paid=paid, count=len(items),
            reportedPaid=r.get("paid"), qualified=r.get("qualified"),
            pool=r.get("pool"), estimate=r.get("estimate"),
            mine=[sum(v) for v in zip(*(b["mine"] for b in batches))],
            batches=batches,
        )
        for x in items:
            if x.get("wallet"):
                owners[(x["block"], x["ex"], x["wallet"], unit)] = day
    for tx in report.get("history", []):
        tx.pop("rewardDay", None)
        tx.pop("rewardNo", None)
        if not tx.get("known"):
            continue
        day = owners.get((tx["block"], tx["ex"], tx.get("wallet"), tx.get("amount")))
        if day:
            tx.update(rewardDay=day, rewardNo=matches[day]["rewardNo"])
    report["matches"] = matches
    report["rewardOrder"] = "oldest-closed-first"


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
        assign_days(report, waves, make_batches)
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
