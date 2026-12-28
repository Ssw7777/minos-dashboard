"""Offline regression tests. Never send notifications or call a live provider."""

import json
import os
import threading
from decimal import Decimal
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
import receipt_prices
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

    def test_early_receipts_follow_oldest_closed_day_through_reconciliation(self):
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
        self.assertEqual(report["history"][0]["rewardDay"], "2030-08-15")
        report["official"] = [r]
        r.update(paid=2, updated=start + 40)
        self.assertFalse(update()["provisional"])
        r.update(paid=0, estimate=149)
        report["official"] = [r]
        self.assertEqual(update()["basis"], "sequence")
        self.assertEqual(report["history"][0]["roundNo"], 1)

    def test_calendar_numbers_stable_across_gaps_and_dst(self):
        self.assertEqual(periods.reward_no("2026-11-29"), 1)
        keys = ["2027-03-13", "2027-03-14", "2027-03-15"]
        days = periods.calendar_days([{"day": keys[2]}, {"day": keys[0]}])
        self.assertEqual([x["day"] for x in days], keys)
        self.assertNotIn("paid", days[1])
        self.assertEqual(days[2]["rewardNo"], days[0]["rewardNo"] + 2)
        self.assertEqual(periods.calendar_days(days[2:])[0], days[2])

    def test_fifo_multi_day_wave_and_partial_sync(self):
        keys = ["2030-05-01", "2030-05-02", "2030-05-03"]
        now = periods.cutoff(keys[1]) + 500
        def event(i, value, user):
            return dict(known=True, amount=value, recipient=str(user),
                        ts=now+i, block=400+i, ex=1, wallet=user)
        def run(records, paid=0):
            report = dict(
                official=[dict(day=k, paid=paid, updated=now+80,
                               open=i==2, estimate=[82, 53, 100][i])
                          for i, k in enumerate(keys)],
                history=[dict(x) for x in records], rounds=[{}],
            )
            periods.attach(report, records, lambda rows: watch.batches(rows, 2))
            self.assertEqual(len(report["official"]), 3)
            self.assertNotIn(keys[2], report["matches"])
            self.assertEqual([x["rewardDay"] for x in report["history"][:4]],
                             [keys[0], keys[0], keys[1], keys[1]][:len(records)])
            return report
        # Deliberately descending amounts. Sorting by amount would be incorrect.
        records = [event(0, 82, 1), event(1, 82, 2), event(2, 53, 1), event(3, 53, 2)]
        for i in range(1, 5):
            result = run(records[:i])
            self.assertEqual(len(result["matches"]), 1 if i < 3 else 2)
            self.assertEqual(sum(m["paid"] for m in result["matches"].values()), i)
        for paid in (0, 1, 2):
            result = run(records, paid)
            for key in keys[:2]:
                self.assertEqual(result["matches"][key]["provisional"], paid != 2)
                self.assertEqual(result["matches"][key]["rewardNo"], periods.reward_no(key))
        result = run(records + [event(4, 100, 1)])
        self.assertNotIn("rewardDay", result["history"][-1])
        # Same amount, repeating recipient in a new batch starts another day.
        run([dict(x, amount=82) for x in records])

    def test_do_not_skip_earlier_unpaid_even_if_later_amount_matches(self):
        keys = ["2030-02-09", "2030-02-10"]
        ts = periods.cutoff(keys[1]) + 10
        rows = [dict(known=True, amount=45, recipient="demo", ts=ts,
                     block=100, ex=1, wallet=1)]
        days = [dict(day=keys[0], paid=0, updated=ts, estimate=90),
                dict(day=keys[1], paid=1, updated=ts, estimate=45)]
        report = dict(official=days, history=[dict(rows[0])])
        periods.attach(report, rows, lambda x: watch.batches(x, 1))
        self.assertEqual(list(report["matches"]), keys[:1])
        self.assertTrue(report["matches"][keys[0]]["provisional"])
        self.assertEqual(report["history"][0]["rewardDay"], keys[0])

    def test_late_payment_before_visible_window(self):
        day = "2030-04-01"
        start = periods.cutoff(day) + 50
        days = [dict(day=day, paid=1, updated=start+10, estimate=95)]
        rows = [dict(known=True, amount=value, recipient="demo", ts=start+i,
                     block=20+i, ex=1, wallet=1) for i, value in enumerate([50, 95])]
        report = dict(official=days, history=[dict(x) for x in rows])
        periods.attach(report, rows, lambda x: watch.batches(x, 1))
        self.assertEqual(report["matches"][day]["unit"], 95)
        self.assertNotIn("rewardNo", report["history"][0])
        self.assertEqual(report["history"][1]["rewardDay"], day)

    def test_bark_period_hint(self):
        self.assertEqual(alerts.reward_hint({"known": True}, {}), "")
        tx = dict(known=True, rewardNo=2, rewardDay="2030-12-31")
        self.assertEqual(alerts.reward_hint(tx, {}), "第 2 轮 · 12/31–01/01 · 按序推定\n")
        self.assertEqual(alerts.reward_hint(dict(tx, known=False), {}), "")

    def test_numbers_survive_rolling_window(self):
        rows = [
            dict(known=True, ts=9000 * i, amount=10, recipient="a", block=i, ex=1, wallet=0)
            for i in range(97)
        ]
        report = dict(official=[], rounds=watch.rounds(rows, 0)[-90:])
        periods.attach(report, rows, lambda batch: watch.batches(batch, 0))
        self.assertEqual(report["rounds"][0]["number"], 8)
        self.assertEqual(report["rounds"][-1]["number"], 97)

    def test_second_before_receipt(self):
        with patch.object(receipt_prices.http.client, "HTTPSConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'[[99000,0,0,0,"120.25",0,99999]]'
            self.assertEqual(receipt_prices.quote_before(100), Decimal("120.25"))
            connection.return_value.request.assert_called_once_with(
                "GET", "/api/v3/klines?symbol=TAOUSDT&interval=1s"
                "&startTime=99000&endTime=99999&limit=1",
            )
            response.read.return_value = b'[[100000,0,0,0,"999.99",0,100999]]'
            self.assertIsNone(receipt_prices.quote_before(100))
            response.status = 503
            self.assertIsNone(receipt_prices.quote_before(100))

    def test_received_value_uses_event_not_live_ticker(self):
        rows = [dict(ts=102, tao=32000000, amount=2000000000),
                dict(ts=203, tao=25000000, amount=1250000000)]
        prices = {"102": "125.25"}
        receipt_prices.apply_prices(rows, prices)
        self.assertEqual(rows[0]["receiptValue"], 4.008)
        self.assertEqual(rows[0]["receiptPrice"], 2.004)
        self.assertNotIn("receiptValue", rows[1])
        with (
            patch.object(receipt_prices, "quote_before", return_value=Decimal("160.64")) as get,
            patch.object(receipt_prices, "write") as write,
        ):
            self.assertTrue(receipt_prices.backfill(rows, prices))
            self.assertFalse(receipt_prices.backfill(rows, prices))
            get.assert_called_once_with(203)
            write.assert_called_once()
        self.assertEqual(rows[1]["receiptValue"], 4.016)
        self.assertEqual(rows[0]["amount"], 2000000000)
        self.assertEqual(alerts.fmt(1234567890), "1.23")

    def test_receipt_survives_price_outage(self):
        d = dict(history=[dict(ts=123, tao=10000000, amount=999999999)])
        with (
            patch.object(receipt_prices, "load_prices", return_value={}),
            patch.object(receipt_prices, "quote_before", return_value=None),
            patch.object(receipt_prices, "write") as write,
        ):
            receipt_prices.publish_report(d, True)
            write.assert_called_once_with("feed/live.json", d)
            self.assertNotIn("receiptValue", d["history"][0])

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
        key = next(k for k in state["pending"] if k.startswith("tx-"))
        n = d["history"][-1]["rewardNo"]
        self.assertIn(f"第 {n} 轮", state["pending"][key]["body"])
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
