"""Local-only SN107 dashboard. Run python3 app.py --help."""

import argparse
import hashlib
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfoNotFoundError

try:
    import alerts
    import chain
    import official
    import watch
except ZoneInfoNotFoundError:
    raise SystemExit(
        "请先安装时区库 / Install tzdata: python -m pip install tzdata"
    ) from None

ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/dashboard.js": ("dashboard.js", "text/javascript"),
}
status = {"chain": "正在连接 Finney 归档节点…", "official": "", "alerts": ""}


def configure(setup):
    path = ROOT / "wallets.json"
    try:
        if setup:
            print(
                "仅输入自己的公开 TAO 收款地址。不要输入助记词或私钥。直接回车表示跳过。"
            )
            a = input("地址 1 > ").strip()
            b = input("地址 2 > ").strip() if a else ""
            chain.configure([k for k in [a, b] if k])
            chain.write(path, chain.WALLETS)
        else:
            chain.configure(watch.load(path, []))
    except (TypeError, ValueError, OverflowError):
        raise SystemExit(
            "请检查 wallets.json，格式为 0 至 2 个不重复的 SS58 地址组成的 JSON 数组。可用 --setup 重新设置。"
        ) from None
    # Changing wallet order also changes the local cache & notification namespace.
    tag = hashlib.sha256(json.dumps(chain.WALLETS).encode()).hexdigest()[:24]
    folder = ROOT / "data" / tag
    folder.mkdir(parents=True, exist_ok=True)
    os.chdir(folder)
    lock = open(".lock", "a+b")
    try:
        if os.name == "nt":
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        raise SystemExit("相同配置已在运行，请先关闭旧进程。") from None
    return lock


def poll(job, interval, fn):
    names = {"chain": "链上数据", "official": "官方汇总", "alerts": "提醒"}
    while True:
        before = time.monotonic()
        try:
            fn()
            status[job] = ""
        except Exception as exc:
            # Do not echo wallet inputs, HTTP response bodies or notification keys.
            status[job] = names[job] + "同步失败，将自动重试。"
            print(job, type(exc).__name__, flush=True)
        time.sleep(max(5, interval - (time.monotonic() - before)))


def snapshot():
    from periods import calendar_days

    data = watch.load("feed/live.json", {})
    enabled = bool(os.environ.get("BARK_DEVICE_KEY", "").strip())
    a = watch.load("alerts.json", {}) if enabled else {}
    data.update(
        official=calendar_days(watch.official_report())[::-1],
        addresses=chain.WALLETS,
        now=int(time.time() * 1000),
        status=" ".join(x for x in status.values() if x),
        bark=dict(
            enabled=enabled,
            at=a.get("ok"),
            pending=len(a.get("pending", {})),
            log=a.get("log", [])[:12],
            heartbeat=a.get("checked"),
        ),
    )
    return data


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        port = self.server.server_port
        if (
            self.headers.get("Host") not in {f"127.0.0.1:{port}", f"localhost:{port}"}
            or self.headers.get("Sec-Fetch-Site") == "cross-site"
        ):
            return self.send_error(403)
        path = urlsplit(self.path).path
        if path == "/api/live":
            mime = "application/json"
            buf = json.dumps(
                self.server.snapshot(), ensure_ascii=False, allow_nan=False
            ).encode()
        elif path in ASSETS:
            name, mime = ASSETS[path]
            buf = (ROOT / name).read_bytes()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(buf)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'",
        )
        self.end_headers()
        self.wfile.write(buf)

    def log_message(self, *args):
        pass


def main():
    os.umask(0o077)
    args = argparse.ArgumentParser(description="Minos SN107 本地只读看板")
    modes = args.add_mutually_exclusive_group()
    modes.add_argument(
        "--demo", action="store_true", help="离线演示，忽略个人配置，不发送通知"
    )
    modes.add_argument(
        "--setup", action="store_true", help="在终端设置 0 至 2 个公开收款地址并启动"
    )
    args.add_argument("--port", type=int, default=8787)
    opt = args.parse_args()
    if not 1 <= opt.port <= 65535:
        args.error("端口应为 1 到 65535")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", opt.port), Handler)
    except OSError:
        raise SystemExit("端口不可用。可指定 --port 8790") from None
    with server:
        if opt.demo:
            from demo import sample

            example = sample()
            server.snapshot = lambda: example
        else:
            lock = configure(opt.setup)
            server.snapshot = snapshot
            for job, interval, fn in [
                ("official", 180, official.run),
                ("chain", 40, lambda: watch.run(lambda msg: status.update(chain=msg))),
                ("alerts", 20, alerts.run),
            ]:
                threading.Thread(
                    daemon=True, target=poll, args=(job, interval, fn)
                ).start()
        print(
            f"Minos {'DEMO' if opt.demo else 'SN107'} → http://127.0.0.1:{opt.port}/  (Ctrl+C 停止)",
            flush=True,
        )
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if not opt.demo:
                lock.close()


if __name__ == "__main__":
    main()
