import http.client
import json
import os
import statistics
from contextlib import closing

from chain import write
from watch import bj, load, now


def fmt(v):
    return f"{v / 1e9:.2f}".rstrip("0").rstrip(".")


def stamp(t):
    return bj(t).strftime("%m/%d %H:%M")


def age(t):
    return f"{t // 3600} 小时 {t % 3600 // 60:02d} 分"


def push(title, body):
    key = os.environ["BARK_DEVICE_KEY"].strip().rstrip("/").split("/")[-1]
    if not key:
        raise ValueError("no destination")
    payload = dict(
        device_key=key,
        title="Minos · " + title,
        body=body,
        group="Minos SN107",
        level="active",
    )
    with closing(http.client.HTTPSConnection("api.day.app", timeout=7)) as c:
        c.request(
            "POST",
            "/push",
            json.dumps(payload, ensure_ascii=False).encode(),
            {"Content-Type": "application/json; charset=utf-8"},
        )
        r = c.getresponse()
        if r.status != 200 or json.loads(r.read()).get("code") != 200:
            raise RuntimeError("Bark rejected")


def reward_hint(tx, feed):
    """Optional. A delayed or absent reward summary must never block an alert."""
    from datetime import date, timedelta

    key = tx.get("rewardDay")
    number = tx.get("rewardNo")
    if not tx.get("known") or not key or not number:
        return ""
    try:
        start = date.fromisoformat(key)
        end = start + timedelta(days=1)
    except (ValueError, TypeError, OverflowError):
        return ""
    match = feed.get("matches", {}).get(key, {})
    assumed = " · 按序推定" if match.get("provisional", True) else ""
    return f"第 {number} 轮 · {start:%m/%d}–{end:%m/%d}{assumed}\n"


def route(s, d, t):
    sent = s.setdefault("sent", {})
    pending = s.setdefault("pending", {})

    def add(key, title, body):
        if key not in sent and key not in pending:
            pending[key] = dict(title=title, body=body, due=t, tries=0)

    def cancel(prefix):
        for k in list(pending):
            if k.startswith(prefix):
                del pending[k]

    s["checked"] = t
    lag = t - d.get("ts", 0)
    if lag >= 600 or not d.get("checked"):
        if not s.get("failure"):
            s["failure"] = t
        if lag >= 600:
            add(
                "offline-" + str(s["failure"]),
                "链上监测中断",
                "超过 10 分钟没有新鲜的确认区块。暂停判断发放状态，恢复后将自动补查。",
            )
        return
    if "failure" in s:
        incident = str(s.pop("failure"))
        cancel("offline-")
        if "offline-" + incident in sent:
            add(
                "online-" + incident,
                "链上监测恢复",
                "已追至确认区块 #" + str(d["block"]) + "，中断期间的到账已补查。",
            )
    if d.get("version", 602) != 602:
        add(
            "version-" + str(d["version"]),
            "链上版本更新",
            "请复核 SN107 转账事件解析，到账结论需核对。",
        )
    if d["addresses"] and t - d.get("balanceTime", d["init"]) > 900:
        if not s.get("badBalance"):
            s["badBalance"] = t
        add(
            "balance-" + str(s["badBalance"]),
            "余额同步延迟",
            "已有 15 分钟无法核对所配置地址的 SN107 余额，到账事件仍单独追踪。",
        )
    else:
        s.pop("badBalance", None)
        cancel("balance-")
    groups = d["rounds"]
    if not groups:
        return
    recent = groups[-1]
    last = recent["end"]
    history = d["history"]
    if not s.get("activated"):
        return
    for x in history:
        if x["block"] <= d["cut"]:
            continue
        i = x["wallet"]
        label = "到账" if x["known"] else "转入 · 来源待核"
        old = [
            r for r in history if r["wallet"] == i and r["known"] and r["ts"] < x["ts"]
        ]
        delta = (
            f"\n较上笔 {x['amount'] / old[-1]['amount'] - 1:+.1%}"
            if old and x["known"]
            else ""
        )
        add(
            "tx-" + x["id"],
            f"地址 {i} {label} +{fmt(x['amount'])} SN107",
            reward_hint(x, d)
            + f"{stamp(x['ts'])} 北京时间 · 区块 {x['block']}-{x['ex']}"
            + delta
            + ("" if x["known"] else "\n发放地址与历史不同，未计入奖励。"),
        )
    # Only finalized chain time advances payout thresholds.
    quiet = d["ts"] - last
    first = recent["first"]
    for k in list(pending):
        if k.startswith("quiet-") and not k.startswith("quiet-" + str(first) + "-"):
            del pending[k]
    if quiet >= 48 * 3600:
        level = 72 if quiet >= 72 * 3600 else 48
        if level == 72:
            cancel(f"quiet-{first}-48")
        add(
            f"quiet-{first}-{level}",
            f"发放间隔已超过 {level} 小时",
            f"已知发放地址上次转账在 {stamp(last)}，已过 {age(quiet)}。链上检查正常，暂未见新一次发放。",
        )
    if first <= d["cut"]:
        return
    if len(groups) > 1 and recent["start"] - groups[-2]["end"] >= 48 * 3600:
        add(
            "resume-" + str(first),
            "再次看到发放",
            f"{stamp(recent['start'])} 发现新一批 SN107 转账，距上次末笔 {age(recent['start'] - groups[-2]['end'])}。个人到账另行提醒。",
        )
    if quiet < 7200:
        return
    lines = []
    key = f"summary-{first}"
    if len(groups) > 1:
        delta = recent["unit"] / groups[-2]["unit"] - 1
        if abs(delta) >= 0.10 - 1e-9:
            lines.append(f"单笔中位数 {fmt(recent['unit'])} SN107，较上次 {delta:+.1%}")
        counts = statistics.median(x["people"] for x in groups[-8:-1])
        if counts and abs(recent["people"] / counts - 1) >= 0.30 - 1e-9:
            lines.append(
                f"收款地址 {recent['people']} 个，较前 7 次中位数 {recent['people'] / counts - 1:+.1%}"
            )
    for i, n in enumerate(recent["mine"], 1):
        if not n:
            lines.append(f"地址 {i} 本次未见到账")
    if lines:
        add(
            key,
            "发放变化与到账核对",
            stamp(recent["start"])
            + f" 起共 {recent['count']} 笔，已静默 2 小时。\n"
            + "\n".join(lines)
            + "\n批次按链上时间归组，无法确定任务归属。",
        )


def dispatch(s, t, save, send=push):
    for k, p in list(s["pending"].items()):
        if p["due"] > t:
            continue
        try:
            send(p["title"], p["body"])
        except Exception as e:
            p["tries"] += 1
            p["due"] = t + min(1800, 20 * (2 ** min(7, p["tries"])))
            print("Bark retry", type(e).__name__, flush=True)
            save(s)
            break
        s["sent"][k] = t
        s["ok"] = t
        s["log"] = ([dict(title=p["title"], ts=t)] + s.get("log", []))[:40]
        del s["pending"][k]
        save(s)
        print("accepted", k, flush=True)


def run():
    if not os.environ.get("BARK_DEVICE_KEY", "").strip():
        return
    d = load("feed/live.json", {})
    if not d:
        return
    t = now()
    s = load("alerts.json", {})
    if not s.get("activated"):
        if not d.get("checked") or t - d["ts"] >= 180:
            return
        s.update(activated=t, cut=d["block"])
    d["cut"] = s["cut"]
    route(s, d, t)
    save = lambda state: write("alerts.json", state)
    save(s)
    dispatch(s, t, save)
