"""Local addition: Hyperliquid perpetuals (server/hyperliquid.py) through App.handle, against a fake Hyperliquid.

    python tests/hyperliquid_test.py
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server import api as sapi            # noqa: E402
from server import hlhistory, intervals   # noqa: E402
from server import hyperliquid as shl     # noqa: E402
from server import upstream as sup        # noqa: E402

NOW = 1797300000                      # 2026-12-14 21:20 UTC
DAY0 = NOW // 86400 * 86400
SPLIT = DAY0 - 10 * 86400 + 3600      # the rebase: 01:00 UTC ten days ago


def resp(status, body):
    return sup.Response(status, json.dumps(body).encode("utf-8"), {})


class FakeHL:
    """Main dex: BTC. Dex "xyz": SNDK (an 8:1 split at SPLIT) and BTC (a smaller second listing)."""

    def __init__(self):
        self.posts = []
        self.down = False

    def candle(self, t, c, v=10.0):
        return {"t": t * 1000, "T": t * 1000 + 1, "s": "x", "i": "1h", "o": str(c), "h": str(c + 1), "l": str(c - 1),
                "c": str(c), "v": str(v), "n": 1}

    def price(self, coin, t):
        if coin == "xyz:SNDK":
            return 800.0 if t < SPLIT else 100.0
        return 45000.0

    def __call__(self, body):
        if self.down:
            raise sup.UpstreamError("ConnectionError: refused")
        q = json.loads(body)
        self.posts.append(q)
        kind = q["type"]
        if kind == "perpDexs":
            return resp(200, [None, {"name": "xyz"}])
        if kind == "metaAndAssetCtxs":
            if q.get("dex") == "xyz":
                return resp(200, [{"universe": [{"name": "xyz:SNDK"}, {"name": "xyz:BTC"}]},
                                  [{"dayNtlVlm": "8e7", "markPx": "100.12", "prevDayPx": "99"},
                                   {"dayNtlVlm": "1e3", "markPx": "45000", "prevDayPx": "44000"}]])
            return resp(200, [{"universe": [{"name": "BTC"}, {"name": "OLD", "isDelisted": True}]},
                              [{"dayNtlVlm": "1e9", "markPx": "45000.5", "prevDayPx": "44000"}, {}]])
        if kind == "candleSnapshot":
            r = q["req"]
            step = shl.IV_S[r["interval"]]
            t0 = (r["startTime"] // 1000 + step - 1) // step * step
            out, t = [], t0
            while t * 1000 <= r["endTime"]:
                out.append(self.candle(t, self.price(r["coin"], t)))
                t += step
            return resp(200, out)
        return resp(400, {"error": "unknown"})


class FakeYahoo:
    def __init__(self):
        self.calls = []

    def __call__(self, url):
        self.calls.append(url)
        u = urllib.parse.urlsplit(url)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path == "/v1/test/getcrumb":
            return sup.Response(200, b"AbCd3fGh1/k", {})
        if u.path.startswith("/v8/finance/chart/"):
            sym = urllib.parse.unquote(u.path.rsplit("/", 1)[1])
            events = {"splits": {str(SPLIT + 48000): {"date": SPLIT + 48000, "numerator": 8.0, "denominator": 1.0}}} \
                if sym == "SNDK" else {}
            return resp(200, {"chart": {"result": [{"meta": {"symbol": sym}, "events": events}], "error": None}})
        if u.path.startswith("/v7/finance/quote"):
            return resp(200, {"quoteResponse": {"result": [{"symbol": s, "regularMarketPrice": 1.0}
                                                           for s in q["symbols"].split(",")], "error": None}})
        if u.path == "/v8/finance/spark":
            return resp(200, {s: {"symbol": s, "close": [1, 2]} for s in q["symbols"].split(",")})
        if u.path == "/v1/finance/search":
            return resp(200, {"quotes": [{"symbol": q["q"].upper()}], "news": []})
        return resp(404, {})


class Client:
    name = "fake"

    def __init__(self, yahoo, hl):
        self.yahoo, self.hl = yahoo, hl

    def get(self, url, accept="application/json", timeout=None, ua=None):
        return self.yahoo(url)

    def post(self, url, body, accept="application/json", timeout=None, ua=None):
        assert url == "https://hl.test/info", url
        return self.hl(body)


def make():
    y, h = FakeYahoo(), FakeHL()
    app = sapi.App(Client(y, h), root=None, yahoo_base="https://yahoo.test/", cookie_url="https://fc.test/",
                   fred_base="https://fred.test/", clock=lambda: NOW, warm_crumb=False, hl_base="https://hl.test/info")
    return app, y, h


def call(app, route, qs):
    st, body, _ = app.handle(route, qs)
    return st, json.loads(body)


class Symbols(unittest.TestCase):
    def test_perp_form(self):
        for s in ("SNDKUSDC.P", "btcusdt.p", "HYPEUSDH.P", "ETHUSD.P"):
            self.assertTrue(shl.is_perp(s), s)
        for s in ("SNDK", "BTC-USD", "SNDKUSDC", "^GSPC", "ES=F", ".P", "USDC.P"):
            self.assertFalse(shl.is_perp(s), s)

    def test_resolve_main_dex_first_then_most_volume(self):
        app, _, _ = make()
        self.assertEqual(app.hl.resolve("BTCUSDC.P")["coin"], "BTC")          # main dex beats xyz:BTC
        self.assertEqual(app.hl.resolve("SNDKUSDC.P")["coin"], "xyz:SNDK")
        self.assertIsNone(app.hl.resolve("OLDUSDC.P"))                         # delisted
        self.assertIsNone(app.hl.resolve("ZZZZUSDC.P"))


class Routes(unittest.TestCase):
    def test_chart_in_yahoos_shape(self):
        app, y, _ = make()
        st, d = call(app, "chart", "symbol=BTCUSDC.P&interval=60m&range=1d")
        self.assertEqual(st, 200)
        r = d["chart"]["result"][0]
        m = r["meta"]
        self.assertEqual((m["symbol"], m["instrumentType"], m["exchangeTimezoneName"], m["gmtoffset"]),
                         ("BTCUSDC.P", "CRYPTOCURRENCY", "UTC", 0))
        self.assertEqual(m["regularMarketPrice"], 45000.0)
        self.assertEqual(r["timestamp"][0], DAY0)                           # range 1d intraday: today's UTC session
        self.assertEqual(len(r["timestamp"]), len(r["indicators"]["quote"][0]["close"]))
        self.assertTrue(all(t % 3600 == 0 for t in r["timestamp"]))
        self.assertEqual([c for c in y.calls if "/chart/" in c], [])            # no Yahoo call for a main-dex perp

    def test_period_window(self):
        app, _, h = make()
        st, d = call(app, "chart", f"symbol=BTCUSDC.P&interval=1d&period1={DAY0 - 5 * 86400}&period2={DAY0}")
        self.assertEqual(st, 200)
        ts = d["chart"]["result"][0]["timestamp"]
        self.assertEqual((ts[0], ts[-1]), (DAY0 - 5 * 86400, DAY0 - 86400))

    def test_bad_interval_and_unknown_symbol(self):
        app, _, _ = make()
        self.assertEqual(call(app, "chart", "symbol=BTCUSDC.P&interval=2m&range=1d")[0], 400)
        self.assertEqual(call(app, "chart", "symbol=ZZZZUSDC.P&interval=1d&range=1mo")[0], 404)

    def test_split_adjusted(self):
        app, _, _ = make()
        st, d = call(app, "chart", "symbol=SNDKUSDC.P&interval=60m&range=1mo")
        self.assertEqual(st, 200)
        r = d["chart"]["result"][0]
        q = r["indicators"]["quote"][0]
        before = [c for t, c in zip(r["timestamp"], q["close"]) if t < SPLIT]
        after = [c for t, c in zip(r["timestamp"], q["close"]) if t >= SPLIT]
        self.assertTrue(before and after)
        self.assertTrue(all(abs(c - 100) < 1e-9 for c in before + after))   # 800 before the rebase / 8
        vb = [v for t, v in zip(r["timestamp"], q["volume"]) if t < SPLIT]
        self.assertTrue(all(abs(v - 80) < 1e-9 for v in vb))               # volume x 8
        self.assertEqual(r["meta"]["priceHint"], 2)
        st, d = call(app, "chart", "symbol=SNDKUSDC.P&interval=1d&range=1mo")
        r = d["chart"]["result"][0]
        i = r["timestamp"].index(SPLIT - 3600)                              # the day that holds the rebase
        q = r["indicators"]["quote"][0]
        self.assertAlmostEqual(q["open"][i], 100.0)
        self.assertAlmostEqual(q["high"][i], 101.0)

    def test_mixed_quote_and_spark(self):
        app, y, _ = make()
        st, d = call(app, "quote", "symbols=SPY,SNDKUSDC.P")
        self.assertEqual(st, 200)
        rows = {r["symbol"]: r for r in d["quoteResponse"]["result"]}
        self.assertEqual(set(rows), {"SPY", "SNDKUSDC.P"})
        self.assertEqual(rows["SNDKUSDC.P"]["quoteType"], "CRYPTOCURRENCY")
        self.assertIn("symbols=SPY", [c for c in y.calls if "/quote" in c][0])
        st, d = call(app, "spark", "symbols=SNDKUSDC.P,SPY&range=1d&interval=5m")
        self.assertEqual(st, 200)
        self.assertEqual(set(d), {"SPY", "SNDKUSDC.P"})
        self.assertEqual(len(d["SNDKUSDC.P"]["close"]), len(d["SNDKUSDC.P"]["timestamp"]))

    def test_search_puts_the_perp_under_its_stock(self):
        app, _, _ = make()
        st, d = call(app, "search", "q=SNDK")
        self.assertEqual(st, 200)
        self.assertEqual([x["symbol"] for x in d["quotes"]][:2], ["SNDK", "SNDKUSDC.P"])
        place = lambda text, perps, quotes: [x["symbol"] for x in shl.place_perps(
            text, [{"symbol": p + "USDC.P"} for p in perps], [{"symbol": s} for s in quotes])]
        self.assertEqual(place("Mu", ["MU", "MUU"], ["MU", "MUU", "MSAI"]), ["MU", "MUUSDC.P", "MUU", "MUUUSDC.P", "MSAI"])
        self.assertEqual(place("btc", ["BTC"], ["BTC-USD", "BTC"]), ["BTC-USD", "BTCUSDC.P", "BTC"])
        self.assertEqual(place("HYPE", ["HYPE", "HYPER"], ["HYPD"]), ["HYPEUSDC.P", "HYPD", "HYPERUSDC.P"])
        self.assertEqual(place("muusdc.p", ["MU"], ["MU"]), ["MUUSDC.P", "MU"])

    def test_plain_yahoo_untouched(self):
        app, _, h = make()
        st, d = call(app, "chart", "symbol=SPY&interval=1d&range=1mo")
        self.assertEqual((st, d["chart"]["result"][0]["meta"]["symbol"]), (200, "SPY"))
        self.assertEqual(h.posts, [])

    def test_search_without_hyperliquid(self):
        app, _, h = make()
        h.down = True
        st, d = call(app, "search", "q=SNDK")
        self.assertEqual((st, [x["symbol"] for x in d["quotes"]]), (200, ["SNDK"]))

    def test_hyperliquid_down(self):
        app, _, h = make()
        h.down = True
        st, d = call(app, "chart", "symbol=BTCUSDC.P&interval=1d&range=1mo")
        self.assertGreaterEqual(st, 500)
        self.assertIn("error", d)

    def test_weeks_run_monday_to_sunday(self):
        app, _, _ = make()
        st, d = call(app, "chart", "symbol=BTCUSDC.P&interval=1wk&range=3mo")
        r = d["chart"]["result"][0]
        self.assertEqual(st, 200)
        self.assertTrue(all((t // 86400 + 3) % 7 == 0 for t in r["timestamp"]))
        self.assertEqual(r["indicators"]["quote"][0]["volume"][1], 70.0)       # seven days of 10

    def test_new_intervals(self):
        app, _, _ = make()
        for iv, s in (("3m", 180), ("2h", 7200), ("4h", 14400), ("12h", 43200)):
            st, d = call(app, "chart", f"symbol=BTCUSDC.P&interval={iv}&range=5d")
            ts = d["chart"]["result"][0]["timestamp"]
            self.assertEqual((st, ts[1] - ts[0]), (200, s), iv)


class SavedHistory(unittest.TestCase):
    """server/hlhistory.py: the watchlists' perps' minutes, and the bars built from them."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.app, _, self.hl = make()
        self.h = self.app.hl.history = hlhistory.History(self.dir)

    def tearDown(self):
        self.h.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def minutes(self, t0, n, p=100.0):
        return [self.hl.candle(t0 + i * 60, p + i % 5, 1.0) for i in range(n)]

    def test_recorder_saves_watched_perps_and_goes_on_from_the_last_minute(self):
        with open(os.path.join(self.dir, "userdata.json"), "w", encoding="utf-8") as f:
            json.dump({"watchlists": [{"sections": [{"symbols": ["SPY", "BTCUSDC.P"]}]}]}, f)
        rec = hlhistory.Recorder(self.app.hl, self.dir)
        self.assertEqual(rec.once(), 5000)                     # whole minutes only: the forming one is not kept
        self.assertEqual(self.h.last("BTC"), NOW - 60)
        rec.once()
        ask = [q["req"] for q in self.hl.posts if q["type"] == "candleSnapshot"][-1]
        self.assertEqual((ask["coin"], ask["interval"], ask["startTime"]), ("BTC", "1m", (NOW - 60) * 1000))

    def test_bars_are_built_and_a_bar_cut_by_a_hole_is_left_out(self):
        t0 = DAY0 - 30 * 86400
        self.h.save("BTC", self.minutes(t0 + 120, 28), NOW)                    # starts inside the first 5m bar
        self.h.save("BTC", self.minutes(t0 + 10 * 3600, 10), NOW)
        got = self.h.bars("BTC", 300, t0, t0 + 86400)
        self.assertEqual([b["t"] // 1000 - t0 for b in got], [300, 600, 900, 1200, 1500, 36000, 36300])
        self.assertEqual((got[0]["o"], got[0]["h"], got[0]["l"], got[0]["c"], got[0]["v"]), (103.0, 105.0, 99.0, 102.0, 5.0))

    def test_chart_reaches_before_hyperliquids_own_bars(self):
        t0 = DAY0 - 30 * 86400                        # 30 days back: Hyperliquid's 1m starts 3.5 days ago
        self.h.save("BTC", self.minutes(t0, 600), NOW)
        st, d = call(self.app, "chart", f"symbol=BTCUSDC.P&interval=1m&period1={t0}&period2={t0 + 7 * 86400}")
        self.assertEqual((st, len(d["chart"]["result"][0]["timestamp"])), (200, 600))
        self.assertEqual([q for q in self.hl.posts if q["type"] == "candleSnapshot" and q["req"]["interval"] == "1m"], [])
        a = t0 + 10 * 86400                           # a chunk that falls into a hole brings the saved bars before it
        st, d = call(self.app, "chart", f"symbol=BTCUSDC.P&interval=1m&period1={a}&period2={a + 7 * 86400}")
        self.assertEqual(d["chart"]["result"][0]["timestamp"][-1], t0 + 599 * 60)

    def test_saved_bars_take_the_split(self):
        t0 = SPLIT - 5 * 86400
        self.h.save("xyz:SNDK", self.minutes(t0, 5, 800.0), NOW)
        st, d = call(self.app, "chart", f"symbol=SNDKUSDC.P&interval=1m&period1={t0}&period2={t0 + 3600}")
        self.assertEqual(d["chart"]["result"][0]["indicators"]["quote"][0]["open"][0], 100.0)
        self.assertIsNotNone(self.h.split_at("xyz:SNDK", SPLIT + 48000))        # remembered


class Derived(unittest.TestCase):
    """server/intervals.py: 3m, 2h, 4h, 12h joined from Yahoo's rows."""

    @staticmethod
    def result(ts, periods, vol=10):
        n = len(ts)
        return {"meta": {"tradingPeriods": periods}, "timestamp": ts, "indicators": {"quote": [{
            "open": [100 + i for i in range(n)], "high": [101 + i for i in range(n)], "low": [99 + i for i in range(n)],
            "close": [100.5 + i for i in range(n)], "volume": [vol] * n}]}}

    def test_stock_hours_count_from_the_open(self):
        o = DAY0 + 52200                                                     # 14:30 UTC = 09:30 New York
        ts = [o + i * 3600 for i in range(7)]
        p = [[{"start": o, "end": o + 23400}]]
        r = intervals.aggregate(self.result(ts, p), "4h")
        self.assertEqual(r["timestamp"], [o, o + 14400])
        q = r["indicators"]["quote"][0]
        self.assertEqual((q["open"], q["high"], q["low"], q["close"], q["volume"]),
                         ([100, 104], [104, 107], [99, 103], [103.5, 106.5], [40, 30]))
        self.assertEqual(len(intervals.aggregate(self.result(ts, p), "2h")["timestamp"]), 4)
        # the closing print stays in the last bar
        self.assertEqual(intervals.aggregate(self.result(ts + [o + 23400], p), "2h")["timestamp"][-1], o + 21600)

    def test_route_asks_yahoo_a_bar_more(self):
        app, y, _ = make()
        call(app, "chart", "symbol=SPY&interval=4h&range=1y")
        self.assertIn("interval=60m", y.calls[-1])
        call(app, "chart", f"symbol=SPY&interval=4h&period1={DAY0 - 864000}&period2={DAY0 - 86400}")
        self.assertIn(f"period1={DAY0 - 864000 - 14400}&period2={DAY0 - 86400 + 14400}", y.calls[-1])


if __name__ == "__main__":
    unittest.main(verbosity=1)
