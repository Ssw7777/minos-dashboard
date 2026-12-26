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
import periods
import watch


class DashboardTests(unittest.TestCase):
    def tearDown(self):
        chain.configure([])

    def test_rewards_and_receipts(self):
        d = demo.sample()
        self.assertEqual(len(d["matches"]), len(d["rounds"]))
        self.assertNotIn("recipient", json.dumps(d["matches"]))
        self.assertEqual(
            sum(sum(m["mine"]) for m in d["matches"].values()),
            sum(x["amount"] for x in d["history"]),
        )
        for day, m in d["matches"].items():
            self.assertGreaterEqual(m["start"], periods.cutoff(day))
            self.assertEqual(sum(b["count"] for b in m["batches"]), m["paid"])

    def test_period_boundaries(self):
        for a, b, hours in [
            ("2026-03-07", "2026-03-08", 23),
            ("2026-10-31", "2026-11-01", 25),
            ("2026-12-31", "2027-01-01", 24),
        ]:
            self.assertEqual(periods.cutoff(b) - periods.cutoff(a), hours * 3600)

    def test_distinct_periods_in_one_round_and_late_top_up(self):
        t = periods.cutoff("2031-01-03")
        a = dict(day="2031-01-02", paid=2, estimate=100, updated=t + 30000)
        b = dict(a, day="2031-01-03", paid=1, pool=600, estimate=150)

        def event(gap, unit, recipient):
            return dict(
                ts=t + gap, known=True, amount=unit, recipient=recipient,
                block=1000 + gap, ex=1, wallet=0,
            )

        def link(official, rows):
            return periods.link_periods(official, rows, lambda x: watch.batches(x, 0))

        rows = [event(1, 100, "a"), event(2, 200, "a"), event(9000, 100, "b")]
        found = link([a, b], rows)
        self.assertEqual(found[a["day"]]["end"], t + 9000)
        self.assertEqual(found[a["day"]]["waves"], 2)
        self.assertEqual(found[a["day"]]["numbers"], [1, 2])
        self.assertEqual(found[b["day"]]["numbers"], [1])
        self.assertEqual(found[b["day"]]["implied"], 3)
        self.assertEqual(found[b["day"]]["basis"], "pool")
        self.assertEqual(link([dict(a, paid=0), dict(b, open=True)], rows), {})
        self.assertEqual(link([a], rows[:-1] + [event(9000, 100, "a")]), {})
        self.assertEqual(link([b], [event(-1, 200, "a")]), {})
        self.assertEqual(link([b], [event(50000, 200, "a")]), {})
        self.assertEqual(link([b], [event(1, 200, "a"), event(9900, 200, "b")]), {})
        self.assertEqual(link([b, dict(b, day=a["day"])], rows), {})

    def test_early_receipts_stay_visible_without_guessing_a_tie(self):
        day = "2030-08-16"
        start = periods.cutoff(day) + 100
        r = dict(day=day, paid=0, qualified=3, estimate=150, updated=start - 30)
        records = [
            dict(known=True, amount=150, recipient=str(i), ts=start + 15 * i,
                 block=i, ex=1, wallet=i)
            for i in (1, 2)
        ]
        report = dict(official=[r], rounds=[{}], history=[dict(records[-1])])

        def update():
            periods.attach(report, records, lambda rows: watch.batches(rows, 2))
            return report["matches"].get(day)

        m = update()
        self.assertTrue(m["provisional"])
        self.assertEqual((m["paid"], m["reportedPaid"]), (2, 0))
        self.assertEqual(m["mine"], [150, 150])
        self.assertEqual(m["numbers"], [1])
        self.assertEqual(report["history"][0]["roundNo"], 1)
        self.assertEqual(report["rounds"][0]["number"], 1)
        report["official"].append(dict(r, day="2030-08-15"))
        self.assertIsNone(update())
        report["official"].pop()
        r.update(paid=2, updated=start + 40)
        self.assertFalse(update()["provisional"])
        r.update(paid=0, estimate=149)
        self.assertIsNone(update())
        self.assertEqual(report["history"][0]["roundNo"], 1)

    def test_numbers_survive_rolling_window(self):
        rows = [
            dict(known=True, ts=9000 * i, amount=10, recipient="a", block=i, ex=1, wallet=0)
            for i in range(97)
        ]
        report = dict(official=[], rounds=watch.rounds(rows, 0)[-90:])
        periods.attach(report, rows, lambda batch: watch.batches(batch, 0))
        self.assertEqual(report["rounds"][0]["number"], 8)
        self.assertEqual(report["rounds"][-1]["number"], 97)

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
