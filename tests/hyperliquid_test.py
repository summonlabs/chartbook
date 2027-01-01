"""Local addition: Hyperliquid perpetuals (server/hyperliquid.py) through App.handle, against a fake Hyperliquid.

    python tests/hyperliquid_test.py
"""
import calendar
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server import api as sapi            # noqa: E402
from server import hlhistory, intervals   # noqa: E402
from server import hyperliquid as shl     # noqa: E402
from server import upstream as sup        # noqa: E402
from server.cache import TTLCache         # noqa: E402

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
        self.no_dex, self.no_coin, self.no_iv = set(), set(), set()     # those that do not answer (no_iv: no candles left)
        self.until = None                 # no candle at or after it
        self.trades = None                # recentTrades' answer

    def candle(self, t, c, v=10.0):
        return {"t": t * 1000, "T": t * 1000 + 1, "s": "x", "i": "1h", "o": str(c), "h": str(c + 1), "l": str(c - 1),
                "c": str(c), "v": str(v), "n": 1}

    def price(self, coin, t):
        if coin == "xyz:SNDK":
            return 800.0 if t < SPLIT else 100.0
        return 45000.0

    def bar(self, coin, t, end):
        """The candle of [t, end) as Hyperliquid sends it: never adjusted for a split inside."""
        a, b = self.price(coin, t), self.price(coin, end - 1)
        return dict(self.candle(t, a), h=str(max(a, b) + 1), l=str(min(a, b) - 1), c=str(b))

    def months(self, r):
        out, t = [], calendar.timegm((2025, 1, 1, 0, 0, 0))
        while t * 1000 <= r["endTime"]:
            end = shl.bar_end(t, "1M")
            if t * 1000 >= r["startTime"]:
                out.append(self.bar(r["coin"], t, end))
            t = end
        return out

    def __call__(self, body):
        if self.down:
            raise sup.UpstreamError("ConnectionError: refused")
        q = json.loads(body)
        self.posts.append(q)
        kind = q["type"]
        if kind == "perpDexs":
            return resp(200, [None, {"name": "xyz"}])
        if kind == "recentTrades" and self.trades is not None:
            return resp(200, self.trades)
        if kind == "metaAndAssetCtxs":
            if q.get("dex", "") in self.no_dex:
                raise sup.UpstreamError("timed out")
            if q.get("dex") == "xyz":
                return resp(200, [{"universe": [{"name": "xyz:SNDK"}, {"name": "xyz:BTC"}]},
                                  [{"dayNtlVlm": "8e7", "markPx": "100.12", "prevDayPx": "99"},
                                   {"dayNtlVlm": "1e3", "markPx": "45000", "prevDayPx": "44000"}]])
            return resp(200, [{"universe": [{"name": "BTC"}, {"name": "OLD", "isDelisted": True}]},
                              [{"dayNtlVlm": "1e9", "markPx": "45000.5", "prevDayPx": "44000"}, {}]])
        if kind == "candleSnapshot":
            r = q["req"]
            if r["coin"] in self.no_coin:
                raise sup.UpstreamError("timed out")
            if r["interval"] in self.no_iv:
                return resp(200, [])
            if r["interval"] == "1M":
                return resp(200, self.months(r))
            step = shl.IV_S[r["interval"]]
            t0 = (r["startTime"] // 1000 + step - 1) // step * step
            out, t = [], t0
            while t * 1000 <= r["endTime"] and (self.until is None or t < self.until):
                out.append(self.bar(r["coin"], t, t + step))
                t += step
            return resp(200, out)
        return resp(400, {"error": "unknown"})


class FakeYahoo:
    def __init__(self):
        self.calls = []
        self.chart_status = 200
        self.search = None              # the search's answer, when it is not the symbol asked for

    def __call__(self, url):
        self.calls.append(url)
        u = urllib.parse.urlsplit(url)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path == "/v1/test/getcrumb":
            return sup.Response(200, b"AbCd3fGh1/k", {})
        if u.path.startswith("/v8/finance/chart/") and self.chart_status != 200:
            return resp(self.chart_status, {"chart": {"result": None, "error": {"code": "x"}}})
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
            if self.search is not None:
                return self.search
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


def make_at(start):
    """make() on a clock of its own, the cache's too: -> (app, yahoo, hl, clock), clock[0] += seconds."""
    y, h, clock = FakeYahoo(), FakeHL(), [start]
    app = sapi.App(Client(y, h), root=None, yahoo_base="https://yahoo.test/", cookie_url="https://fc.test/",
                   fred_base="https://fred.test/", clock=lambda: clock[0], warm_crumb=False, hl_base="https://hl.test/info",
                   cache=TTLCache(clock=lambda: clock[0]))
    return app, y, h, clock


def call(app, route, qs):
    st, body, _ = app.handle(route, qs)
    return st, json.loads(body)


def closes(d):
    return d["chart"]["result"][0]["indicators"]["quote"][0]["close"]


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

    def test_search_never_guesses_when_yahoo_has_nothing(self):
        """`ko` opened KORUUSDC.P (2026-12-31): Yahoo answered with nothing, and a perp that only starts so was the list."""
        perps = lambda d: [x["symbol"] for x in d.get("quotes", [])]
        for text, empty, failed in (("SND", [], None), ("SNDK", ["SNDKUSDC.P"], None), ("SNDKUSDC", ["SNDKUSDC.P"], ["SNDKUSDC.P"]),
                                    ("SNDKUSDC.P", ["SNDKUSDC.P"], ["SNDKUSDC.P"])):
            app, _, _ = make()
            app.client.yahoo.search = resp(200, {"count": 0, "quotes": []})
            st, d = call(app, "search", "q=" + text)
            self.assertEqual((st, perps(d)), (200, empty), text + ": an empty answer")
            app, _, _ = make()
            app.client.yahoo.search = resp(500, {})
            st, d = call(app, "search", "q=" + text)
            if failed is None:
                self.assertGreaterEqual(st, 500, text + ": the failure is the page's to see")
            else:
                self.assertEqual((st, perps(d)), (200, failed), text)

    def test_search_lists_the_usual_market_before_the_perp(self):
        place = lambda text, perps, quotes: [x["symbol"] for x in shl.place_perps(
            text, [{"symbol": p + "USDC.P"} for p in perps], [{"symbol": s} for s in quotes])]
        self.assertEqual(place("eurusd", ["EUR"], ["EURUSD=X", "M6E=F", "EURUSD-USD"]), ["EURUSD=X", "EURUSDC.P", "M6E=F", "EURUSD-USD"])
        self.assertEqual(place("GBPUSD", ["GBP"], ["GBPUSD=X", "M6B=F"]), ["GBPUSD=X", "GBPUSDC.P", "M6B=F"])
        self.assertEqual(place("eur", ["EUR"], ["EURUSD=X", "EUR.AX"]), ["EURUSD=X", "EURUSDC.P", "EUR.AX"])
        self.assertEqual(place("usdjpy", ["JPY"], ["JPY=X", "USDJPY-USD"]), ["JPY=X", "JPYUSDC.P", "USDJPY-USD"])
        self.assertEqual(place("btcusd", ["BTC"], ["BTC-USD", "BTCUSDT"]), ["BTC-USD", "BTCUSDC.P", "BTCUSDT"])
        self.assertEqual(place("silver", ["SILVER"], ["SI=F", "SLV", "AG"]), ["SI=F", "SILVERUSDC.P", "SLV", "AG"])
        self.assertEqual(place("copper", ["COPPER"], ["HG=F", "SCCO"]), ["HG=F", "COPPERUSDC.P", "SCCO"])
        self.assertEqual(place("platinum", ["PLATINUM"], ["PPLT", "PL=F", "PLG"]), ["PL=F", "PLATINUMUSDC.P", "PPLT", "PLG"])
        self.assertEqual(place("hype", ["HYPE"], ["HYPD", "HYPR"]), ["HYPEUSDC.P", "HYPD", "HYPR"], "no usual market: the perp is it")
        self.assertEqual(place("eurusdc", ["EUR"], ["EURUSD=X"]), ["EURUSDC.P", "EURUSD=X"], "typed as a perp")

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


class Outages(unittest.TestCase):
    """What one of the two not answering leaves of the other, and for how long."""

    def test_a_mixed_list_keeps_its_yahoo_symbols_while_hyperliquid_is_down(self):
        app, _, h = make()
        h.down = True
        st, d = call(app, "quote", "symbols=SPY,SNDKUSDC.P")
        self.assertEqual((st, [r["symbol"] for r in d["quoteResponse"]["result"]]), (200, ["SPY"]))
        st, d = call(app, "spark", "symbols=SNDKUSDC.P,SPY&range=1d&interval=5m")
        self.assertEqual((st, set(d)), (200, {"SPY"}))
        for route in ("quote", "spark"):
            self.assertGreaterEqual(call(app, route, "symbols=SNDKUSDC.P")[0], 500, route)     # perps alone: the outage shows

    def test_one_perp_without_candles_leaves_the_others(self):
        app, _, h = make()
        h.no_coin = {"BTC"}
        st, d = call(app, "quote", "symbols=BTCUSDC.P,SNDKUSDC.P,SPY")
        self.assertEqual((st, {r["symbol"] for r in d["quoteResponse"]["result"]}), (200, {"SNDKUSDC.P", "SPY"}))
        st, d = call(app, "spark", "symbols=BTCUSDC.P,SNDKUSDC.P&range=1d&interval=5m")
        self.assertEqual((st, set(d)), (200, {"SNDKUSDC.P"}))

    def test_a_failed_split_list_is_asked_again_soon(self):
        app, y, _, clock = make_at(NOW)
        y.chart_status = 500
        st, d = call(app, "chart", "symbol=SNDKUSDC.P&interval=1d&range=1mo")
        self.assertEqual((st, closes(d)[0]), (200, 800.0))                    # as traded: nothing is known of a split
        y.chart_status = 200
        clock[0] += 6
        st, d = call(app, "chart", "symbol=SNDKUSDC.P&interval=1d&range=1mo")
        self.assertEqual((st, closes(d)[0]), (200, 100.0))

    def test_a_ticker_yahoo_does_not_have_is_no_split_for_ttl_splits(self):
        qs = "symbol=SNDKUSDC.P&interval=1d&range=1mo"
        app, y, _, clock = make_at(NOW)
        y.chart_status = 404

        def asked():
            return len([u for u in y.calls if "/chart/" in u])
        self.assertEqual(app._yahoo_splits("SNDK"), [])
        self.assertEqual(call(app, "chart", qs)[0], 200)
        n = asked()
        self.assertEqual(n, 1)
        for wait in (6, 600, shl.TTL_SPLITS - 700):                           # past ERROR_TTL each time, all within TTL_SPLITS
            clock[0] += wait
            self.assertEqual(call(app, "chart", qs)[0], 200)
            self.assertEqual(asked(), n, wait)
        clock[0] += 200                                                       # TTL_SPLITS over: asked again
        call(app, "chart", qs)
        self.assertEqual(asked(), n + 1)

    def test_any_other_failure_of_the_split_list_raises_and_recovers(self):
        qs = "symbol=SNDKUSDC.P&interval=1d&range=1mo"
        for status in (401, 403, 429, 500, 502, 503):
            app, y, _, clock = make_at(NOW)
            y.chart_status = status
            with self.assertRaises(sup.UpstreamError, msg=status):
                app._yahoo_splits("SNDK")
            st, d = call(app, "chart", qs)
            self.assertEqual((st, closes(d)[0]), (200, 800.0), status)        # as traded
            y.chart_status = 200
            clock[0] += 6                                                     # past ERROR_TTL
            st, d = call(app, "chart", qs)
            self.assertEqual((st, closes(d)[0]), (200, 100.0), status)

    def test_a_dex_that_does_not_answer_is_not_unknown_for_an_hour(self):
        qs = "symbol=SNDKUSDC.P&interval=1d&range=1mo"
        app, _, h, clock = make_at(NOW)
        h.no_dex = {"xyz"}
        self.assertEqual(call(app, "chart", qs)[0], 404)
        h.no_dex = set()
        clock[0] += shl.TTL_PARTIAL + 1
        self.assertEqual(call(app, "chart", qs)[0], 200)
        h.no_dex = {"xyz"}                                                    # later: its last good list
        clock[0] += shl.TTL_MARKETS + 1
        self.assertEqual(call(app, "chart", qs)[0], 200)

    def test_a_live_window_serves_its_last_answer(self):
        app, _, h, clock = make_at(NOW)
        h.until = DAY0 + 86400                                                # (the second window ends in 2286)
        for qs in ("symbol=BTCUSDC.P&interval=5m&range=5d", f"symbol=BTCUSDC.P&interval=5m&period1={DAY0}&period2=9999999999"):
            h.down = False
            clock[0] += 100
            st, first, _ = app.handle("chart", qs)
            h.down = True
            clock[0] += 70                                                    # another minute, another second: the same window
            st, body, headers = app.handle("chart", qs)
            self.assertEqual((st, headers["X-CD-Cache"], headers["X-CD-Age"]), (200, "stale", "70"), qs)
            self.assertEqual(json.loads(body)["chart"]["result"][0]["timestamp"], json.loads(first)["chart"]["result"][0]["timestamp"])
        self.assertEqual(app.handle("quote", "symbols=BTCUSDC.P")[2]["X-CD-Cache"], "stale")

    def test_past_windows_are_kept_by_their_exact_end(self):
        app, _, _ = make()
        a = DAY0 - 86400
        for end in (a, a + 300):                                              # (both in one TTL_PAST)
            _, d = call(app, "chart", f"symbol=BTCUSDC.P&interval=5m&period1={a - 3600}&period2={end}")
            self.assertEqual(d["chart"]["result"][0]["timestamp"][-1], end - 300)


class Days(unittest.TestCase):
    """The session's figures around 00:00 UTC."""

    def test_the_poll_after_midnight_holds_the_days_last_bar(self):
        app, _, _, _ = make_at(DAY0 + 5)
        for iv, step in (("1m", 60), ("5m", 300), ("60m", 3600), ("4h", 14400)):
            _, d = call(app, "chart", f"symbol=BTCUSDC.P&interval={iv}&range=1d")
            self.assertEqual(d["chart"]["result"][0]["timestamp"], [DAY0 - step, DAY0], iv)

    def test_open_is_todays(self):
        app, _, h = make()
        h.price = lambda coin, t: 45000.0 if t < DAY0 else 46000.0
        r = call(app, "quote", "symbols=BTCUSDC.P")[1]["quoteResponse"]["result"][0]
        self.assertEqual((r["regularMarketOpen"], r["regularMarketPreviousClose"]), (46000.0, 45000.0))
        app, _, h = make()
        h.until = DAY0                                                        # no trade yet today
        r = call(app, "quote", "symbols=BTCUSDC.P")[1]["quoteResponse"]["result"][0]
        self.assertEqual((r["regularMarketOpen"], r["regularMarketPreviousClose"]), (None, 45000.0))

    def test_seed_names_its_trades(self):
        app, _, h = make()
        h.trades = [{"px": "45001", "sz": "2", "time": NOW * 1000 + 5, "tid": 12}, {"px": "45000", "sz": "1", "time": NOW * 1000, "tid": 11}]
        for iv in ("tick", "1s"):
            m = call(app, "chart", f"symbol=BTCUSDC.P&interval={iv}&range=1d")[1]["chart"]["result"][0]["meta"]
            self.assertEqual(m["tickTids"][-2:], [11, 12], iv)
        app, _, _ = make()                                                    # no trades: the day's price is none of them
        m = call(app, "chart", "symbol=BTCUSDC.P&interval=tick&range=1d")[1]["chart"]["result"][0]["meta"]
        self.assertEqual(set(m["tickTids"]), {None})


class Straddles(unittest.TestCase):
    """Bars that hold a rebase, and months that only seem to."""
    MK = {"coin": "xyz:SNDK", "dex": "xyz", "base": "SNDK"}

    @staticmethod
    def bar(t, o, h, l, c, v="10"):
        return {"t": t * 1000, "o": str(o), "h": str(h), "l": str(l), "c": str(c), "v": v}

    @staticmethod
    def ohlc(r):
        return tuple(float(r[k]) for k in "ohlc")

    def hl(self, at, rows=None):
        hl = make()[0].hl
        hl.splits = lambda mk: [(at, 8.0)]
        asked = []

        def candles(coin, iv, start, end, ttl, live=None):
            asked.append(iv)
            return (rows or {}).get(iv, []), None
        hl.candles = candles
        return hl, asked

    def test_months_end_where_the_next_begins(self):
        day = lambda y, m, d: calendar.timegm((y, m, d, 0, 0, 0))
        self.assertEqual([shl.bar_end(day(2026, m, 1), "1M") for m in (2, 11, 12)], [day(2026, 3, 1), day(2026, 12, 1), day(2027, 1, 1)])
        hl, asked = self.hl(day(2026, 12, 1))                                 # the split on the 1st: November is all before it
        r = hl.adjust([self.bar(day(2026, 11, 1), 800, 808, 792, 800)], self.MK, "1M")[0]
        self.assertEqual((self.ohlc(r), r["v"], asked), ((100.0, 101.0, 99.0, 100.0), 80.0, []))

    def test_month_with_a_split_is_rebuilt_from_its_days(self):
        for gone in (set(), {"1h"}):                                          # (Hyperliquid keeps 5000 hours: older ones are gone)
            app, _, h = make()
            app.hl.splits = lambda mk: [(SPLIT, 8.0)]
            h.no_iv = gone
            st, d = call(app, "chart", "symbol=SNDKUSDC.P&interval=1mo&range=1y")
            q = d["chart"]["result"][0]["indicators"]["quote"][0]
            self.assertEqual((st, q["open"][-1], q["high"][-1], q["low"][-1], q["close"][-1]), (200, 100.0, 101.0, 99.0, 100.0), gone)
            self.assertEqual((q["high"][-2], q["close"][-2]), (100.125, 100.0))

    def test_close_from_before_the_split_is_adjusted(self):
        t = calendar.timegm((2026, 12, 1, 0, 0, 0))
        days = [self.bar(t + i * 86400, 800, 808, 792, 800) for i in range(3)]
        hl, _ = self.hl(t + 9 * 86400, {"1d": days})                          # no trade since the rebase
        self.assertEqual(self.ohlc(hl.adjust([self.bar(t, 800, 808, 792, 800)], self.MK, "1M")[0]), (100.0, 101.0, 99.0, 100.0))

    def test_day_without_its_hours(self):
        hl, asked = self.hl(DAY0 + 3600)
        r = hl.adjust([self.bar(DAY0, 800, 816, 95, 98)], self.MK, "1d")[0]
        self.assertEqual((self.ohlc(r), asked), ((100.0, 102.0, 95.0, 98.0), ["1h"]))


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

    def test_a_damaged_file_is_moved_aside_and_begun_again(self):
        with open(self.h.path, "wb") as f:
            f.write(b"this is not a database " * 200)
        st, d = call(self.app, "chart", "symbol=BTCUSDC.P&interval=5m&range=5d")
        self.assertEqual(st, 200)
        self.assertEqual(self.h.save("BTC", self.minutes(DAY0, 3), NOW), 3)
        self.assertEqual(self.h.last("BTC"), DAY0 + 120)
        self.assertEqual(len([n for n in os.listdir(self.dir) if n.startswith("hl-history.corrupt-")]), 1)

    def test_a_locked_file_never_fails_a_chart(self):
        self.h.save("BTC", self.minutes(DAY0, 3), NOW)
        self.h.close()
        busy, hlhistory.BUSY_S = hlhistory.BUSY_S, 0.05
        other = sqlite3.connect(self.h.path, isolation_level=None)
        try:
            other.execute("BEGIN EXCLUSIVE")
            for sym in ("BTCUSDC.P", "SNDKUSDC.P"):                              # (SNDK: its split is looked up and kept too)
                self.assertEqual(call(self.app, "chart", f"symbol={sym}&interval=5m&range=5d")[0], 200, sym)
            self.assertIsNone(self.h.last("BTC"))
            other.execute("ROLLBACK")
        finally:
            other.close()
            hlhistory.BUSY_S = busy
        self.h._retry_at = float("-inf")                                        # (RETRY_S later)
        self.assertEqual(self.h.last("BTC"), DAY0 + 120)

    def test_rows_without_finite_numbers(self):
        rows = self.minutes(DAY0, 5)
        rows[1]["c"], rows[2]["h"] = "NaN", None
        self.assertEqual(self.h.save("BTC", rows, NOW), 3)
        self.h._db.execute("INSERT INTO bars VALUES(1, ?, NULL, 1, 1, 1, 1)", ((DAY0 + 60) // 60,))      # one an older version kept
        got = self.h.bars("BTC", 300, DAY0, DAY0 + 300)
        self.assertEqual([(b["t"] // 1000, b["o"], b["h"], b["c"], b["v"]) for b in got], [(DAY0, 100.0, 105.0, 104.0, 3.0)])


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

    def test_after_hours_of_today_are_no_part_of_the_last_regular_bar(self):
        """Yahoo's list of periods lacked today's after hours (SPY, 2026-12-31: the 13:30 bar ran to 17:30)."""
        o = DAY0 + 52200
        pre, post = {"start": o - 19800, "end": o}, {"start": o + 23400, "end": o + 37800}
        reg = {"start": o, "end": o + 23400}
        ts = [o + i * 3600 for i in range(7)] + [o + 23400 + i * 3600 for i in range(4)]
        res = self.result(ts, {"pre": [[pre]], "regular": [[reg]], "post": [[]]})
        res["meta"]["currentTradingPeriod"] = {"pre": pre, "regular": reg, "post": post}
        r = intervals.aggregate(res, "4h")
        self.assertEqual(r["timestamp"], [o, o + 14400, o + 23400])
        self.assertEqual(r["indicators"]["quote"][0]["close"][1], 106.5, "the close of the 15:30 hour, not an after-hours one")

    def test_futures_count_from_eighteen_hundred_new_york(self):
        """A bar never spans the break from 17:00 to 18:00, in winter and in summer."""
        for day, off in (("2026-12-29", 18000), ("2026-07-14", 14400)):
            mid = calendar.timegm(time.strptime(day, "%Y-%m-%d")) + off          # local midnight, UTC
            ts = [mid + h * 3600 for h in range(24) if h != 17]
            res = self.result(ts, None)
            res["meta"].update(instrumentType="FUTURE", exchangeTimezoneName="America/New_York")
            hours = lambda iv: [(t - mid) // 3600 for t in intervals.aggregate(res, iv)["timestamp"]]      # noqa: E731
            self.assertEqual(hours("4h"), [-2, 2, 6, 10, 14, 18, 22])
            self.assertEqual(hours("12h"), [-6, 6, 18])
            self.assertEqual(hours("2h"), list(range(0, 18, 2)) + [18, 20, 22])
            b = intervals.aggregate(res, "4h")["indicators"]["quote"][0]
            self.assertEqual((b["open"][4], b["close"][4], b["open"][5]), (114, 116.5, 117), "14:00-17:00, then the next day")

    def test_short_columns_end_in_empty_rows(self):
        o = DAY0 + 52200
        res = self.result([o + i * 3600 for i in range(7)], [[{"start": o, "end": o + 23400}]])
        q = res["indicators"]["quote"][0]
        q["volume"], q["close"] = q["volume"][:5], q["close"][:6]
        del q["low"][6:]
        b = intervals.aggregate(res, "4h")["indicators"]["quote"][0]
        self.assertEqual((b["high"], b["close"], b["volume"]), ([104, 106], [103.5, 105.5], [40, 10]))

    def test_route_asks_yahoo_a_bar_more(self):
        app, y, _ = make()
        call(app, "chart", "symbol=SPY&interval=4h&range=1y")
        self.assertIn("interval=60m", y.calls[-1])
        call(app, "chart", f"symbol=SPY&interval=4h&period1={DAY0 - 864000}&period2={DAY0 - 86400}")
        self.assertIn(f"period1={DAY0 - 864000 - 14400}&period2={DAY0 - 86400 + 14400}", y.calls[-1])


if __name__ == "__main__":
    unittest.main(verbosity=1)
