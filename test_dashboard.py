"""Offline regression tests. Never send notifications or call a live provider."""

import json
import os
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import app
import demo

import alerts
import chain
import official
import watch


class DashboardTests(unittest.TestCase):
    def tearDown(self):
        chain.configure([])

    def test_wallets(self):
        chain.configure([chain.SOURCE, chain.HOTKEY])
        self.assertEqual(chain.USERS, [chain.COLD, chain.HOT])
        for bad in [
            None,
            ["invalid"],
            [chain.SOURCE] * 2,
            [chain.SOURCE[:-1] + "1"],
            [chain.HOTKEY] * 3,
        ]:
            with self.assertRaises(ValueError):
                chain.configure(bad)
        self.assertEqual(len(chain.WALLETS), 2)

    def test_official_summary(self):
        d = dict(
            date="2030-01-15",
            timezone="America/New_York",
            daily_minimum=12,
            eligible_payout_addresses=31,
            paid_payout_addresses=2,
            unpaid_eligible_payout_addresses=29,
            eligible_without_payout_address=4,
            eligible_recipients=35,
            reward_estimate=dict(
                netuid=107,
                unit="alpha",
                estimated_reward_per_eligible_miner_alpha="1.101010101",
                projected_reward_pool_alpha=None,
            ),
        )
        r = official.normalize(d, d["date"], 10)
        self.assertEqual(
            (r["qualified"], r["shares"], r["estimate"], r["pool"]),
            (31, 35, 1101010101, None),
        )
        with self.assertRaises(ValueError):
            official.normalize(d, "2030-01-14", 10)
        with self.assertRaises(ValueError):
            official.amount("-1")

    def test_window_and_mine(self):
        d = demo.sample()
        self.assertEqual(
            sum(sum(g["mine"]) for g in d["rounds"]),
            sum(x["amount"] for x in d["history"]),
        )
        self.assertEqual(
            sum(sum(g["mine"]) for g in d["daily"]),
            sum(x["amount"] for x in d["history"]),
        )
        self.assertEqual(len(d["rounds"]), 12)
        self.assertEqual(d["rounds"][-1]["unit"], 1365000000)
        self.assertEqual(watch.days([], d["ts"])[0]["count"], 0)
        r = d["history"][0]
        groups = watch.rounds(
            [r, {**r, "ts": r["ts"] + 7200}, {**r, "known": False}], 1
        )
        self.assertEqual(len(groups), 2)
        self.assertEqual(len(groups[0]["mine"]), 1)

    def test_active_only(self):
        with (
            patch.dict(os.environ, {"BARK_DEVICE_KEY": ""}),
            patch.object(alerts, "dispatch") as send,
        ):
            alerts.run()
            send.assert_not_called()

    def test_notice_dedup(self):
        d = demo.sample()
        state = {"activated": 1}
        d.update(checked=d["ts"], init=d["ts"], cut=d["history"][-1]["block"] - 1)
        alerts.route(state, d, d["ts"])
        self.assertEqual(sum(k.startswith("tx-") for k in state["pending"]), 1)
        alerts.dispatch(state, d["ts"], lambda s: None, send=lambda title, body: None)
        alerts.route(state, d, d["ts"])
        self.assertEqual(state["pending"], {})
        d["ts"] += 48 * 3600
        alerts.route(state, d, d["ts"])
        self.assertTrue(any(k.startswith("quiet-") for k in state["pending"]))

    def test_local_server(self):
        with app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler) as server:
            server.snapshot = demo.sample
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}"
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            try:
                with client.open(base + "/api/live") as r:
                    data = json.load(r)
                    self.assertTrue(data["demo"])
                    self.assertFalse(data["bark"]["enabled"])
                    self.assertNotIn("BARK_DEVICE_KEY", json.dumps(data))
                for path in [
                    "/wallets.json",
                    "/data/alerts.json",
                    "/.git/config",
                    "/app.py",
                ]:
                    with self.assertRaises(urllib.error.HTTPError) as caught:
                        client.open(base + path)
                    self.assertEqual(caught.exception.code, 404)
                bad = urllib.request.Request(
                    base + "/api/live", headers={"Host": "example.invalid"}
                )
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    client.open(bad)
                self.assertEqual(caught.exception.code, 403)
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
