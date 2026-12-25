"""Read only. Finalized Finney blocks, Subtensor stake transfers, integer rao."""

import gzip
import hashlib
import http.client
import json
import os
import pathlib
import time

P = pathlib.Path
SOURCE = "5EZZSBWqy1PFrLHke32S9evfZ362mKf5ABiUpEWrGAmFn5vb"
HOTKEY = "5HNbdVqdpaNLnN8ee7btMR1dgvUSPN8nTTMAPLUZVEQwJY7c"
# Public on-chain distributor and hotkey above. Watch lists are local only.
WALLETS = []


def configure(addresses):
    if (
        not isinstance(addresses, list)
        or len(addresses) > 2
        or not all(
            isinstance(x, str) and len(x) == 48 and x.startswith("5") for x in addresses
        )
    ):
        raise ValueError("Use up to two public SS58 addresses")
    if len(set(addresses)) != len(addresses):
        raise ValueError("Duplicate wallets")
    keys = [decode(address) for address in addresses]
    USERS[:] = keys
    WALLETS[:] = addresses


def decode(address):
    n = 0
    for c in address:
        n = n * 58 + "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".index(
            c
        )
    b = n.to_bytes(35, "big")
    if b[0] != 42 or hashlib.blake2b(b"SS58PRE" + b[:-2]).digest()[:2] != b[-2:]:
        raise ValueError("invalid SS58")
    return b[1:33]


COLD = decode(SOURCE)
HOT = decode(HOTKEY)
USERS = list(map(decode, WALLETS))
ACCOUNT = (
    "0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9"
    + hashlib.blake2b(COLD, digest_size=16).hexdigest()
    + COLD.hex()
)
EVENTS = "0x26aa394eea5630e07c48ae0c9558cef780d41e5e16056765bc8461851072c9d7"
STAMP = "0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb"
START = 9600000


def write(path, obj):
    tmp = P(str(path) + ".tmp")
    tmp.write_text(
        json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    os.replace(tmp, path)


def raw(x):
    if not isinstance(x, str) or not x.startswith("0x"):
        raise ValueError("missing chain value")
    return bytes.fromhex(x[2:])


def num(x):
    return int.from_bytes(x, "little")


def compact(buf, i):
    c = buf[i] & 3
    size = (1, 2, 4, 5 + (buf[i] >> 2))[c]
    if len(buf) < i + size:
        raise ValueError("short SCALE field")
    return (
        num(buf[i + 1 : i + size]) if c == 3 else num(buf[i : i + size]) >> 2
    ), i + size


def stake(x, w):
    v = raw(x)
    n, i = compact(v, 0)
    total = 0
    for _ in range(n):
        if v[i + 32 : i + 64] != w:
            raise ValueError("stake owner mismatch")
        net, i = compact(v, i + 64)
        amount, i = compact(v, i)
        for _ in range(4):
            _, i = compact(v, i)
        i += 1
        if net == 107:
            total += amount
    if i != len(v):
        raise ValueError("stake layout")
    return total


class RPC:
    def __init__(self, host="archive.chain.opentensor.ai"):
        self.host = host
        self.con = None

    def __call__(self, calls, limit=40):
        out = []
        for start in range(0, len(calls), limit):
            chunk = calls[start : start + limit]
            for attempt in range(3):
                try:
                    if not self.con:
                        self.con = http.client.HTTPSConnection(self.host, timeout=12)
                    self.con.request(
                        "POST",
                        "/",
                        json.dumps(
                            [
                                dict(jsonrpc="2.0", id=i + 1, method=m, params=p)
                                for i, (m, p) in enumerate(chunk)
                            ]
                        ),
                        {"Content-Type": "application/json", "Accept-Encoding": "gzip"},
                    )
                    r = self.con.getresponse()
                    data = r.read()
                    if r.status != 200:
                        raise RuntimeError("RPC " + str(r.status))
                    if r.getheader("Content-Encoding") == "gzip":
                        data = gzip.decompress(data)
                    rows = json.loads(data)
                    if type(rows) != list or len(rows) != len(chunk):
                        raise RuntimeError("RPC count")
                    vals = {row["id"]: row["result"] for row in rows}
                    out.extend([vals[i + 1] for i in range(len(chunk))])
                    break
                except Exception:
                    if self.con:
                        self.con.close()
                    self.con = None
                    if attempt == 2:
                        raise
                    time.sleep(1 + attempt * 2)
        return out

    def head(self):
        h = self([("chain_getFinalizedHead", [])])[0]
        if len(raw(h)) != 32:
            raise ValueError("head")
        a, t = self([("chain_getHeader", [h]), ("state_getStorage", [STAMP, h])])
        return int(a["number"], 16), h, num(raw(t)) // 1000

    def hashes(self, bs):
        ids = self([("chain_getBlockHash", [b]) for b in bs])
        if any(len(raw(i)) != 32 for i in ids):
            raise RuntimeError("missing block")
        return ids

    def nonces(self, bs):
        ids = self.hashes(bs)
        return dict(
            zip(
                bs,
                [
                    num(raw(v)[:4]) if v else 0
                    for v in self([("state_getStorage", [ACCOUNT, h]) for h in ids])
                ],
            )
        )

    def locate(self, start, end):
        points = self.nonces(list(range(start, end, 6500)) + [end])
        while True:
            order = sorted(points)
            mid = [
                (lo + hi) // 2
                for lo, hi in zip(order, order[1:])
                if hi > lo + 1 and points[lo] != points[hi]
            ]
            if not mid:
                break
            points.update(self.nonces(mid))
        return {
            i: points[i] - points[i - 1]
            for i in order
            if i - 1 in points and points[i] != points[i - 1]
        }


def parse(b, h, events, stamp):
    data = raw(events)
    ts = num(raw(stamp)) // 1000
    if not data or not ts:
        raise ValueError("empty event block")
    records = []
    k = 0
    # Extrinsic phase, StakeAdded(cold,hot,tao,alpha,netuid,fee), then
    # StakeTransferred(origin,dest,hot,origin_netuid,dest_netuid,tao).
    while True:
        p = data.find(b"\x07\x5c", k)
        if p < 0:
            break
        k = p + 2
        if (
            p < 5
            or k + 108 > len(data)
            or data[p - 5] != 0
            or data[k + 96 : k + 100] != b"k\x00k\x00"
        ):
            continue
        origin, to, hot = data[k : k + 32], data[k + 32 : k + 64], data[k + 64 : k + 96]
        if origin != COLD and to not in USERS:
            continue
        a = k - 98
        if (
            a < 7
            or data[a - 7 : a] != data[k - 7 : k - 2] + b"\x07\x02"
            or data[a : a + 64] != to + hot
            or data[a + 80 : a + 82] != b"k\x00"
            or data[a + 64 : a + 72] != data[k + 100 : k + 108]
        ):
            raise ValueError(f"event layout at {b}")
        amount = num(data[a + 72 : a + 80])
        if not amount:
            continue
        records.append(
            dict(
                id=f"{b}-{num(data[p - 4 : p])}-{k}",
                block=b,
                ex=num(data[p - 4 : p]),
                ts=ts,
                amount=amount,
                tao=num(data[k + 100 : k + 108]),
                wallet=(USERS.index(to) + 1 if to in USERS else 0),
                known=origin == COLD,
                hot=hot == HOT,
                recipient=hashlib.blake2b(to, digest_size=12).hexdigest(),
            )
        )
    return dict(block=b, hash=h, ts=ts, records=records)


def scan(rpc, bs, verify=False):
    ids = rpc.hashes(bs)
    qs = [("state_getStorage", [key]) for key in (EVENTS, STAMP)]
    if verify:
        qs.append(("chain_getBlock", []))
    vals = rpc([(m, args + [h]) for h in ids for m, args in qs], limit=9)
    for i, (b, h) in enumerate(zip(bs, ids)):
        off = i * len(qs)
        d = parse(b, h, *vals[off : off + 2])
        if verify:
            txs = list(map(raw, vals[off + 2]["block"]["extrinsics"]))
            signed = [(n, z) for n, z in enumerate(txs) if COLD in z[:42]]
            d["signed"] = len(signed)
            d["calls"] = sum(z.count(HOT + b"k\0k\0") for _, z in signed)
            d["confirmed"] = sum(1 for r in d["records"] if r["known"] and r["hot"])
            for r in d["records"]:
                if r["known"] and r["ex"] not in [n for n, z in signed]:
                    raise ValueError("signer mismatch")
        yield d


def historical(progress=print):
    rpc = RPC()
    P("cache").mkdir(exist_ok=True)
    if not P("plan.json").exists():
        end, h, ts = rpc.head()
        progress("正在定位近 30 天的发放交易…")
        plan = rpc.locate(max(START, end - 216000), end)
        write("plan.json", dict(end=end, ts=ts, plan=plan))
    plan = json.loads(P("plan.json").read_text())
    bs = sorted(
        [int(b) for b in plan["plan"] if not P(f"cache/{b}.json").exists()],
        reverse=True,
    )
    progress(f"正在从归档节点回查，还剩 {len(bs)} 个候选区块")
    for i in range(0, len(bs), 3):
        progress(f"正在核对发放记录，还剩 {len(bs) - i} 个候选区块")
        for d in scan(rpc, bs[i : i + 3], True):
            b = d["block"]
            if d["signed"] != plan["plan"][str(b)]:
                raise ValueError(f"nonce difference at {b}")
            write(f"cache/{b}.json", d)
        time.sleep(0.25)
