"""Local addition: Hyperliquid perpetuals (server/hyperliquid.py) through App.handle, against a fake Hyperliquid.

    python tests/hyperliquid_test.py
"""
import json
import os
import sys
import unittest
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server import api as sapi            # noqa: E402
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

    def test_search_puts_the_perp_first(self):
        app, _, _ = make()
        st, d = call(app, "search", "q=SNDK")
        self.assertEqual(st, 200)
        self.assertEqual([x["symbol"] for x in d["quotes"]][:2], ["SNDKUSDC.P", "SNDK"])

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


if __name__ == "__main__":
    unittest.main(verbosity=1)
