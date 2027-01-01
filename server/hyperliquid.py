# Local addition: Hyperliquid perpetuals (free public API, no key) served in Yahoo's shapes.
#
# Yahoo has no perpetual futures. A symbol in TradingView's perp form, <BASE>USDC.P (also USDT.P, USDH.P,
# USD.P: the quote is Hyperliquid's collateral either way), is looked up among every Hyperliquid perp dex:
# the main dex (BTC, ETH, ...) and the HIP-3 dexes (xyz:SNDK, xyz:NVDA, ...). A base listed on several dexes
# is the main dex's, else the one with the most 24 h notional volume (SNDKUSDC.P -> xyz:SNDK).
#
# /api/chart, /api/quote and /api/spark answer such symbols from POST https://api.hyperliquid.xyz/info
# (candleSnapshot, metaAndAssetCtxs, perpDexs) in the bodies Yahoo gives for a crypto pair
# (instrumentType CRYPTOCURRENCY, UTC, always open), so the page treats a perp as it treats BTC-USD: polled
# every 10 s on intraday bars, sessions from 00:00 UTC, no Coinbase stream (stream-model.js wants BASE-QUOTE).
# A list mixing perps and Yahoo symbols is split: the Yahoo part goes the usual way and the answers merge.
# /api/search adds the perps whose base starts with the text typed.
#
# Splits: Hyperliquid rebases a stock perp at a split (xyz:SNDK, 8:1, 2026-11-20 00:00 UTC) and never
# adjusts the older candles. For a HIP-3 perp, Yahoo's split list of the same ticker gives each split's ratio;
# the rebase moment is the hour around the split date where the previous close over the open is nearest that
# ratio. Bars before it are divided by the ratio (volume multiplied), as Yahoo's own stock bars are.
#
# Limits that come from Hyperliquid: only the latest 5000 candles of each interval exist (5m reaches back
# about 17 days); older ones come from the minutes Chartbook saved itself (server/hlhistory.py: the watchlists' perps).
# Intervals 2m, 90m, 5d and 3mo do not exist (400). Volume is in the base asset (contracts). Hyperliquid's own weeks run
# Thursday to Thursday: W is built from its daily candles, Monday to Sunday.
import calendar
import collections
import json
import math
import re
import time
from concurrent.futures import ThreadPoolExecutor

from . import submin
from .cache import Served, error_body, is_failure
from .upstream import UpstreamError

HL_INFO = "https://api.hyperliquid.xyz/info"
PERP_RE = re.compile(r"^([A-Za-z0-9]{1,14}?)(USDC|USDT|USDH|USDE|USD)\.P$", re.IGNORECASE)
TTL_MARKETS = 3600
TTL_PARTIAL = 30      # the markets while a dex does not answer: asked again soon, so its perps are not "unknown" for an hour
TTL_LIVE = 4          # as Yahoo's chart / quote
TTL_PAST = 600
TTL_SPARK = 60
TTL_CTX = 5
TTL_SPLITS = 6 * 3600
MAX_CANDLES = 5000
HL_IV = {"1m": "1m", "3m": "3m", "2h": "2h", "4h": "4h", "12h": "12h", "5m": "5m", "15m": "15m", "30m": "30m", "60m": "1h", "1h": "1h",
         "1d": "1d", "1wk": "1w", "1mo": "1M"}
IV_S = {"1m": 60, "3m": 180, "2h": 7200, "4h": 14400, "12h": 43200, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": 86400, "1w": 604800, "1M": 2678400}
RANGE_S = {"1d": 86400, "2d": 2 * 86400, "5d": 5 * 86400, "7d": 7 * 86400, "10d": 10 * 86400, "20d": 20 * 86400,
           "30d": 30 * 86400, "60d": 60 * 86400, "1mo": 31 * 86400, "3mo": 92 * 86400, "6mo": 183 * 86400,
           "1y": 366 * 86400, "2y": 731 * 86400, "5y": 1827 * 86400, "10y": 3653 * 86400}


def week_start(t):
    """Monday 00:00 UTC of epoch second `t`'s week (1970-01-01 was a Thursday)."""
    return ((int(t) // 86400 + 3) // 7 * 7 - 3) * 86400


def weeks(days):
    """Daily candles -> weekly ones from Monday."""
    out = []
    for r in days:
        at = week_start(int(r["t"]) // 1000) * 1000
        o, h, l, c, v = (_f(r[k]) for k in "ohlcv")
        if out and out[-1]["t"] == at:
            w = out[-1]
            w.update(h=max(w["h"], h), l=min(w["l"], l), c=c, v=w["v"] + (v or 0))
        else:
            out.append({"t": at, "o": o, "h": h, "l": l, "c": c, "v": v or 0})
    return out


def bar_end(t, iv):
    """The epoch second the bar of Hyperliquid interval `iv` that begins at `t` ends (a month: where the next begins)."""
    if iv != "1M":
        return t + IV_S.get(iv, 86400)
    d = time.gmtime(t)
    return calendar.timegm((d.tm_year + d.tm_mon // 12, d.tm_mon % 12 + 1, 1, 0, 0, 0))


def is_perp(sym):
    return bool(PERP_RE.match(sym or ""))


def _f(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def _decimals(text):
    t = str(text or "")
    return len(t.split(".", 1)[1].rstrip("0")) if "." in t else 0


def place_perps(text, perps, quotes):
    """The search's list: each perp right under the market it follows (MU, then MUUSDC.P; BTC-USD, then BTCUSDC.P;
    EURUSD=X, then EURUSDC.P; silver: SI=F, then SILVERUSDC.P). A perp typed as one (MUUSDC), or whose exact name
    Yahoo lists no market for, comes first; the others last."""
    t = text.strip().upper()
    mine = {r["symbol"] for r in perps}
    rest = [x for x in quotes if x.get("symbol") not in mine]
    listed = {str(x.get("symbol") or "") for x in rest}
    pair = t + "=X" in listed or (t.endswith("USD") and t[:-3] + "-USD" in listed)      # EURUSD, BTCUSD: no perp typed
    if not pair and typed_as_perp(t, perps):
        return perps + rest
    out, left = [], {r["symbol"][:-6]: r for r in perps}          # (the base: without USDC.P)
    for x in rest:
        out.append(x)
        s = str(x.get("symbol") or "")
        for base in (s, s[:-4] if s.endswith("-USD") else "", s[:-5] if s.endswith("USD=X") else "", s[:-2] if s.endswith("=X") else ""):
            if base in left:
                out.append(left.pop(base))
                break
    first = left.pop(t, None)
    if first:
        # the perp of a metal is named by its word: the future of that name is the usual market
        usual = next((x for i, x in enumerate(rest) if str(x.get("symbol") or "").endswith("=F")
                      and (i == 0 or t in str(x.get("shortname") or t).upper())), None)
        if usual:
            out.remove(usual)
        out = ([usual] if usual else []) + [first] + out
    return out + list(left.values())


def typed_as_perp(t, perps):
    """Is the text `t` (upper case) a perp's own spelling, into its USDC.P (MUUSDC), not only its base (MU)?"""
    return len(t) > 3 and any(r["symbol"].startswith(t) and len(t) > len(r["symbol"]) - 6 for r in perps)


Keep = collections.namedtuple("Keep", "value ttl")       # Hyperliquid._cached: a value kept `ttl` seconds


class Hyperliquid:
    def __init__(self, client, cache, clock=time.time, base=HL_INFO, log=None, yahoo_splits=None,
                 history=None):
        """yahoo_splits(ticker) -> [(ts, ratio), ...] from Yahoo (None: no split adjustment)."""
        self.client, self.cache, self.clock, self.base = client, cache, clock, base
        self.yahoo_splits = yahoo_splits
        self.history = history           # server/hlhistory.py History, or None: nothing saved
        self.log = log or (lambda line: None)
        self._dex_good = {}             # dex -> its markets as it last answered (_safe_dex)

    # -- upstream --
    def _post(self, payload):
        r = self.client.post(self.base, json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        if not 200 <= r.status < 300:
            raise UpstreamError(f"Hyperliquid answered HTTP {r.status}")
        try:
            return json.loads(r.body)
        except ValueError:
            raise UpstreamError("Hyperliquid sent a body Chartbook cannot read") from None

    def _cached(self, key, ttl, make):
        """make() -> python value, or Keep(value, seconds) for one kept shorter than `ttl`; cached as JSON in the shared
        TTL cache (stale served on failure)."""
        def load():
            v, keep = make(), ttl
            if isinstance(v, Keep):
                v, keep = v
            return 200, json.dumps(v, separators=(",", ":")).encode("utf-8"), keep
        s = self.cache.fetch(("hl",) + key, ttl, load)
        if not 200 <= s.status < 300:
            raise UpstreamError(json.loads(s.body).get("detail") or "Hyperliquid unavailable")
        return json.loads(s.body), s

    # -- markets --
    def _dex_ctx(self, dex):
        payload = {"type": "metaAndAssetCtxs"}
        if dex:
            payload["dex"] = dex
        meta, ctxs = self._post(payload)
        out = []
        for u, c in zip(meta.get("universe") or [], ctxs or []):
            if u.get("isDelisted"):
                continue
            name = u.get("name") or ""
            out.append({"coin": name, "dex": dex, "base": name.split(":", 1)[-1].upper(),
                        "vol": _f(c.get("dayNtlVlm")) or 0.0, "mark": c.get("markPx"), "prev": c.get("prevDayPx")})
        return out

    def markets(self):
        def make():
            dexes = [""] + [d["name"] for d in self._post({"type": "perpDexs"}) if isinstance(d, dict) and d.get("name")]
            with ThreadPoolExecutor(max_workers=4) as ex:
                parts = list(ex.map(self._safe_dex, dexes))
            if not parts[0][0]:
                raise UpstreamError("Hyperliquid's main dex did not answer")
            rows = [m for p, _ in parts for m in p]
            return rows if all(ok for _, ok in parts) else Keep(rows, TTL_PARTIAL)
        return self._cached(("markets",), TTL_MARKETS, make)[0]

    def _safe_dex(self, dex):
        """(the dex's markets, True), or as it last answered (none: []) and False."""
        try:
            rows = self._dex_good[dex] = self._dex_ctx(dex)
            return rows, True
        except (UpstreamError, ValueError, TypeError, AttributeError):
            self.log(f"[hyperliquid] dex {dex or 'main'} unavailable")
            return self._dex_good.get(dex, []), False

    def resolve(self, sym):
        m = PERP_RE.match(sym or "")
        if not m:
            return None
        base = m.group(1).upper()
        hits = [x for x in self.markets() if x["base"] == base]
        if not hits:
            return None
        main = [x for x in hits if not x["dex"]]
        return main[0] if main else max(hits, key=lambda x: x["vol"])

    def search(self, text, n=10):
        t = re.sub(r"(USDC|USDT|USDH|USD)?(\.P)?$", "", (text or "").strip().upper())
        if not t or not re.match(r"^[A-Z0-9]{1,14}$", t):
            return []
        best = {}
        for x in self.markets():
            if x["base"].startswith(t):
                cur = best.get(x["base"])
                if cur is None or (cur["dex"] and (not x["dex"] or x["vol"] > cur["vol"])):
                    best[x["base"]] = x
        rows = sorted(best.values(), key=lambda x: (x["base"] != t, -x["vol"]))[:n]
        return [{"symbol": f"{x['base']}USDC.P", "shortname": self.name_of(x), "longname": self.name_of(x),
                 "exchange": "HL", "exchDisp": "Hyperliquid", "quoteType": "CRYPTOCURRENCY",
                 "typeDisp": "Perpetual", "isYahooFinance": False} for x in rows]

    @staticmethod
    def name_of(mk):
        return f"{mk['base']} perpetual (Hyperliquid{' ' + mk['dex'] if mk['dex'] else ''})"

    # -- candles --
    def candles(self, coin, iv, start_s, end_s, ttl, live=None):
        """Raw candles of [start_s, end_s] -> (rows, Served). `live` names a window that ends now and so moves every
        second ("5d", "day"): one cache key for all its moments, so that its last answer is there to serve stale when
        Hyperliquid does not answer. Any other window is kept under its exact start and end."""
        start_s, end_s = int(start_s), int(end_s)

        def make():
            return self._post({"type": "candleSnapshot", "req": {"coin": coin, "interval": iv,
                                                                  "startTime": start_s * 1000, "endTime": end_s * 1000}})
        window = ("live", live) if live is not None else (start_s, end_s)
        rows, served = self._cached(("candles", coin, iv) + window, ttl, make)
        return [r for r in rows if isinstance(r, dict)], served

    # -- the saved history --
    def record(self, sym):
        """Save the 1m candles of perp `sym` since the last ones saved. Returns how many (0: not a perp)."""
        mk = self.resolve(sym) if self.history is not None and is_perp(sym) else None
        if mk is None:
            return 0
        now = self.clock()
        start = max(self.history.last(mk["coin"]) or 0, int(now) - MAX_CANDLES * 60)
        rows = self._post({"type": "candleSnapshot", "req": {"coin": mk["coin"], "interval": "1m",
                                                              "startTime": int(start) * 1000, "endTime": int(now * 1000)}})
        return self.history.save(mk["coin"], [r for r in rows if isinstance(r, dict)], now)

    def _window(self, coin, hiv, start, end, ttl, now, chunk, live=None):
        """Raw candles of [start, end]: Hyperliquid's, the saved ones before its first. -> (rows, Served). `live`:
        candles' name of a window that ends now."""
        step = IV_S[hiv]
        if hiv == "1w":
            rows, served = self.candles(coin, "1d", max(0, week_start(max(0, start))), end, ttl,
                                        live and ("1w", live))
            return rows, served
        first = max(0, int(start), int(now) - step * (MAX_CANDLES + 2))     # nothing older is there to ask for
        rows, served = self.candles(coin, hiv, first, end, ttl, live) if first < end else ([], Served(200, b"", "hit", 0.0))
        if self.history is None or step >= 43200:
            return rows, served
        upto = int(rows[0]["t"]) // 1000 if rows else end
        old = self.history.bars(coin, step, start, upto) if start < upto else []
        if chunk and len(old) + len(rows) < 2:
            # an older chunk with nothing in it (Chartbook was closed for longer): the saved bars before that hole
            t = self.history.newest_before(coin, start)
            if t is not None:
                old = self.history.bars(coin, step, t - step * 2000, t + step) + old
        return old + rows, served

    def _day(self, coin, now):
        """Today's and the previous UTC day's candles (the session's open, previous close, high, low, volume)."""
        return self._day_aged(coin, now)[0]

    def _day_aged(self, coin, now):
        day0 = int(now // 86400) * 86400
        rows, served = self.candles(coin, "1d", day0 - 3 * 86400, now, TTL_LIVE, "day")
        mk = next((m for m in self.markets() if m["coin"] == coin), None)
        return (self.adjust(rows, mk, "1d") if mk else rows), served.age

    # -- splits --
    def splits(self, mk):
        """[(rebase_s, ratio), ...] oldest first, for a HIP-3 stock perp; [] for the main dex or no split."""
        if not mk["dex"] or self.yahoo_splits is None:
            return []
        def make():
            out = []
            for ts, ratio in self.yahoo_splits(mk["base"]) or []:
                if ratio and abs(ratio - 1) > 1e-9:
                    out.append([self._rebase_kept(mk["coin"], ts, ratio), ratio])
            return sorted(o for o in out if o[0] is not None)
        try:
            return [tuple(x) for x in self._cached(("splits", mk["coin"]), TTL_SPLITS, make)[0]]
        except UpstreamError:
            return []

    def _rebase_kept(self, coin, ts, ratio):
        """_rebase, remembered in the saved history (the hours around an old split are gone from Hyperliquid)."""
        # (a history that cannot be read answers None and [], server/hlhistory.py: Hyperliquid's own candles then)
        kept = self.history.split_at(coin, ts) if self.history is not None else None
        if kept is not None:
            return kept
        at = self._rebase(coin, ts, ratio)
        if at is not None and self.history is not None:
            self.history.keep_split(coin, ts, at)
        return at

    def _rebase(self, coin, ts, ratio):
        """The first 1h bar whose open sits at ~1/ratio of the previous close, within 3 days of `ts`."""
        rows = self._post({"type": "candleSnapshot", "req": {"coin": coin, "interval": "1h",
                                                              "startTime": int((ts - 3 * 86400) * 1000),
                                                              "endTime": int((ts + 2 * 86400) * 1000)}})
        best = None
        for a, b in zip(rows, rows[1:]):
            c, o = _f(a.get("c")), _f(b.get("o"))
            if not c or not o:
                continue
            err = abs((c / o) / ratio - 1)
            if err < 0.25 and (best is None or err < best[0]):
                best = (err, int(b["t"]) // 1000)
        return best[1] if best else None

    def adjust(self, rows, mk, iv):
        """Split-adjust raw candle dicts in place order (returns new dicts)."""
        sp = self.splits(mk)
        if not sp or not rows:
            return rows
        out = []
        for r in rows:
            t = int(r["t"]) // 1000
            end = bar_end(t, iv)
            if any(t < at < end for at, _ in sp):      # a bar that holds the rebase
                r = self._straddle(mk, r, t, end, iv, sp)
            else:
                f = self._factor(sp, end)
                if f != 1.0:
                    r = dict(r, o=_f(r["o"]) / f, h=_f(r["h"]) / f, l=_f(r["l"]) / f, c=_f(r["c"]) / f, v=_f(r["v"]) * f)
            out.append(r)
        return out

    @staticmethod
    def _factor(sp, end):
        """What a price of a bar that ended at `end` is divided by: the ratios of the splits since."""
        return math.prod(ratio for at, ratio in sp if end <= at)

    def _straddle(self, mk, r, t, end, iv, sp):
        """Bar `r` of [t, end) that holds a rebase, adjusted: rebuilt from its adjusted days (a month) or hours. Its close
        is `r`'s own (the newest), on the basis of the last of those: a bar whose last trade came before the rebase
        closed at the old price. Without them (Hyperliquid keeps 5000 hours) from `r` alone: the open is of before the
        rebase, the close of after it, and the extreme the ratio moved away from is the old price's."""
        step = "1d" if iv == "1M" else "1h"
        part = []
        if iv != step:
            now = self.clock()
            try:
                raw, _ = self.candles(mk["coin"], step, t, end, TTL_LIVE if end > now else TTL_PAST)
                part = [x for x in raw if t <= int(x["t"]) // 1000 < end]
            except UpstreamError:
                pass
        c = _f(r["c"])
        if part and int(part[0]["t"]) // 1000 < min(at for at, _ in sp if t < at < end):     # (else those before it are gone)
            last = int(part[-1]["t"]) // 1000
            part = self.adjust(part, mk, step)
            return dict(r, o=_f(part[0]["o"]), h=max(_f(x["h"]) for x in part), l=min(_f(x["l"]) for x in part),
                        c=c / self._factor(sp, bar_end(last, step)), v=sum(_f(x["v"]) or 0 for x in part))
        before, after = self._factor(sp, t + 1), self._factor(sp, end)
        o, c = _f(r["o"]) / before, c / after
        h, l = _f(r["h"]) / max(before, after), _f(r["l"]) / min(before, after)
        return dict(r, o=o, h=max(o, h, c), l=min(o, l, c), c=c, v=_f(r["v"]) * after)

    # -- Yahoo-shaped answers --
    def _meta(self, sym, mk, now, days, price_hint, extra=None):
        day0 = int(now // 86400) * 86400
        today = next((r for r in days if int(r["t"]) // 1000 == day0), None)
        prior = [r for r in days if int(r["t"]) // 1000 < day0]
        prev = _f(prior[-1]["c"]) if prior else (_f(today["o"]) if today else None)
        price = _f(today["c"]) if today else (_f(days[-1]["c"]) if days else None)
        name = self.name_of(mk)
        period = {"timezone": "UTC", "start": day0, "end": day0 + 86340, "gmtoffset": 0}
        meta = {"currency": "USD", "symbol": sym, "exchangeName": "HL", "fullExchangeName": "Hyperliquid",
                "instrumentType": "CRYPTOCURRENCY", "firstTradeDate": None, "regularMarketTime": int(now),
                "hasPrePostMarketData": False, "gmtoffset": 0, "timezone": "UTC", "exchangeTimezoneName": "UTC",
                "regularMarketPrice": price, "chartPreviousClose": prev, "previousClose": prev,
                "regularMarketDayHigh": _f(today["h"]) if today else None,
                "regularMarketDayLow": _f(today["l"]) if today else None,
                "regularMarketVolume": _f(today["v"]) if today else None,
                "longName": name, "shortName": name, "priceHint": price_hint, "scale": 3,
                "currentTradingPeriod": {"pre": dict(period, end=day0), "regular": period,
                                         "post": dict(period, start=day0 + 86340)},
                "hlCoin": mk["coin"]}
        if extra:
            meta.update(extra)
        return meta

    @staticmethod
    def _hint(rows, mk):
        # Hyperliquid's own strings only: a split-adjusted float has as many decimals as it likes
        d = max([_decimals(mk.get("mark"))] + [_decimals(r.get("c")) for r in rows[-50:] if isinstance(r.get("c"), str)])
        return max(2, min(6, d))

    # -- recent trades (for 1s and tick-by-tick sub-minute charts) --
    def recent_trades(self, coin):
        """Latest public trades for `coin`, ascending by timestamp."""
        def make():
            return self._post({"type": "recentTrades", "coin": coin})
        try:
            rows, _ = self._cached(("trades", coin), 1, make)
        except UpstreamError:
            return []
        out = []
        for r in rows if isinstance(rows, list) else []:
            if not isinstance(r, dict):
                continue
            px, sz, tms = _f(r.get("px")), _f(r.get("sz")), _f(r.get("time"))
            if px and px > 0 and tms and tms > 0:
                out.append({"price": px, "size": max(0.0, sz or 0.0), "ts_ms": int(tms), "tid": r.get("tid")})
        out.sort(key=lambda x: (x["ts_ms"], x["tid"] or 0))
        return out

    def _submin_chart(self, sym, mk, iv, now):
        """Build an initial 1s or tick chart answer from Hyperliquid recentTrades (with 1m fallback)."""
        trades = self.recent_trades(mk["coin"])
        days, day_age = self._day_aged(mk["coin"], now)
        hint = max([_decimals(mk.get("mark"))] + [_decimals(str(t["price"])) for t in trades[-20:]]) if trades else 2
        hint = max(2, min(6, hint))
        if not trades:
            # Fallback seed from latest day price so the chart always has a valid starting point
            last_px = _f(days[-1]["c"]) if days else _f(mk.get("mark"))
            if last_px and last_px > 0:
                trades = [{"price": last_px, "size": 0.0, "ts_ms": int(now * 1000), "tid": None}]
        # the minutes before the first of them (server/submin.py), so that the chart is full when it opens
        first = trades[0]["ts_ms"] // 1000 if trades else int(now)
        try:
            raw, _ = self._window(mk["coin"], "1m", now - submin.FILL_BARS / 3 * 60, now, TTL_LIVE, now, False, "submin")
            past = submin.fill([(int(r["t"]) // 1000, *(_f(r[k]) for k in "ohlcv")) for r in self.adjust(raw, mk, "1m")
                                if (_f(r["v"]) or 0) > 0 and int(r["t"]) // 1000 < first], iv, first)
        except (UpstreamError, ValueError, KeyError, TypeError):
            past = []
        extra = {
            "filled": len(past),
            "tickTids": [t["tid"] for t in trades],     # the trades the page's stream must not add again (stream-model.js)
            "dataGranularity": iv,
            "range": "1d",
            "validRanges": ["1d"],
            "subMinute": True,
            "regularMarketTime": int(trades[-1]["ts_ms"] / 1000) if trades else int(now - day_age),
        }
        if iv == "tick":
            bars = [(t["ts_ms"] / 1000.0, *(t["price"],) * 4, t["size"]) for t in trades]
            extra["isTick"] = True
            extra["tickTimes"] = [float(b[0]) for b in past + bars]
            extra["tickTids"] = [None] * len(past) + extra["tickTids"]
        else:
            bars = []
            for t in trades:
                sec, px, sz = t["ts_ms"] // 1000, t["price"], t["size"]
                if not bars or bars[-1][0] != sec:
                    bars.append((sec, px, px, px, px, sz))
                else:
                    _, o, h, l, _, v = bars[-1]
                    bars[-1] = (sec, o, max(h, px), min(l, px), px, v + sz)
        ts, q = submin.columns(past + bars)
        if iv == "tick":
            ts = list(range(1, len(ts) + 1))
        meta = self._meta(sym, mk, now, days, hint, extra)
        body = {"chart": {"result": [{"meta": meta, "timestamp": ts, "indicators": {"quote": [q]}}], "error": None}}
        return Served(200, json.dumps(body).encode("utf-8"), "miss", 0.0)

    def chart(self, sym, iv, rng, p1, p2, now):
        mk = self.resolve(sym)
        if mk is None:
            return Served(404, error_body("not_found", f"{sym}: no Hyperliquid perpetual"), "miss", 0.0)
        if iv in ("1s", "tick"):
            return self._submin_chart(sym, mk, iv, now)
        hiv = HL_IV.get(iv)
        if hiv is None:
            return Served(400, error_body("bad_request", f"interval {iv}: Hyperliquid has no such candles"), "miss", 0.0)
        if rng is not None:
            if rng == "max":
                start = now - IV_S[hiv] * MAX_CANDLES
            elif rng == "ytd":
                start = calendar.timegm((time.gmtime(now).tm_year, 1, 1, 0, 0, 0))
            else:
                start = now - RANGE_S.get(rng, 86400)
                if rng == "1d" and IV_S[hiv] < 86400:
                    # today's session, and always the bar before the forming one: the first poll after 00:00 UTC brings
                    # the final figures of the day's last bar (candles.js liveRangeFor polls range=1d)
                    step = IV_S[hiv]
                    start = min(int(now // 86400) * 86400, int(now // step) * step - step)
            end, ttl, live = now, TTL_LIVE, rng
        else:
            start, end = p1, p2
            ttl = TTL_LIVE if p2 + IV_S[hiv] + 600 >= now else TTL_PAST
            step = min(IV_S[hiv], 86400)
            live = ("from", p1) if p2 > now // step * step else None      # it holds the bar that is forming now
        raw, served = self._window(mk["coin"], hiv, start, end, ttl, now, rng is None, live)
        rows = weeks(self.adjust(raw, mk, "1d")) if hiv == "1w" else self.adjust(raw, mk, hiv)
        if rng is None:          # (an older chunk may reach back past `start`: _window's hole)
            rows = [r for r in rows if (hiv != "1w" or start <= int(r["t"]) // 1000) and int(r["t"]) // 1000 < end]
        days, day_age = self._day_aged(mk["coin"], now)
        # the moment the figures are of, not of this request: the page's live candles (js/hl-stream.js) are newer
        meta = self._meta(sym, mk, now, days, self._hint(raw, mk),
                          {"dataGranularity": iv, "range": rng or "", "validRanges": sorted(RANGE_S) + ["max", "ytd"],
                           "regularMarketTime": int(now - max(served.age, day_age))})
        ts = [int(r["t"]) // 1000 for r in rows]
        q = {k: [_f(r[c]) for r in rows] for k, c in (("open", "o"), ("high", "h"), ("low", "l"), ("close", "c"), ("volume", "v"))}
        body = {"chart": {"result": [{"meta": meta, "timestamp": ts, "indicators": {"quote": [q]}}], "error": None}}
        return Served(200, json.dumps(body).encode("utf-8"), served.cache, served.age)

    def _each(self, syms, row):
        """row(sym, market) of every symbol of `syms` that has one: a perp whose candles did not come is left out, as Yahoo
        leaves a bad symbol out of a list. The failure is raised only when it left nothing at all. Several at a time: while
        Hyperliquid hangs, each one waits for the request's timeout before its last answer is served."""
        def one(sym):
            try:
                mk = self.resolve(sym)
                return (row(sym, mk) if mk is not None else None), None
            except (UpstreamError, ValueError, KeyError, TypeError) as e:
                self.log(f"[hyperliquid] {sym}: {type(e).__name__}: {e}")
                return None, e
        if len(syms) > 1:
            with ThreadPoolExecutor(max_workers=8) as ex:
                got = list(ex.map(one, syms))
        else:
            got = [one(s) for s in syms]
        out = [r for r, _ in got if r is not None]
        failed = next((e for _, e in got if e is not None), None)
        if failed is not None and not out:
            raise failed
        return out

    def quote_rows(self, syms, now):
        def row(sym, mk):
            days, age = self._day_aged(mk["coin"], now)
            m = self._meta(sym, mk, now, days, self._hint(days, mk))
            today = next((r for r in days if int(r["t"]) // 1000 == int(now // 86400) * 86400), None)
            price, prev = m["regularMarketPrice"], m["previousClose"]
            ch = price - prev if price is not None and prev is not None else None
            return {"symbol": sym, "quoteType": "CRYPTOCURRENCY", "typeDisp": "Perpetual", "currency": "USD",
                    "marketState": "REGULAR", "exchange": "HL", "fullExchangeName": "Hyperliquid",
                    "exchangeTimezoneName": "UTC", "exchangeTimezoneShortName": "UTC", "gmtOffSetMilliseconds": 0,
                    "shortName": m["shortName"], "longName": m["longName"], "priceHint": m["priceHint"],
                    "regularMarketPrice": price, "regularMarketPreviousClose": prev,
                    "regularMarketChange": ch, "regularMarketChangePercent": (100 * ch / prev) if ch is not None and prev else None,
                    "regularMarketDayHigh": m["regularMarketDayHigh"], "regularMarketDayLow": m["regularMarketDayLow"],
                    "regularMarketVolume": m["regularMarketVolume"], "regularMarketOpen": _f(today["o"]) if today else None,
                    "regularMarketTime": int(now - age), "hasPrePostMarketData": False, "tradeable": False}
        return self._each(syms, row)

    def spark_rows(self, syms, rng, iv, now):
        hiv = HL_IV.get(iv, "5m")

        def row(sym, mk):
            start = int(now // 86400) * 86400 if rng == "1d" else now - RANGE_S.get(rng, 86400)
            rows, _ = self.candles(mk["coin"], hiv, start, now, TTL_SPARK, ("spark", rng))
            rows = self.adjust(rows, mk, hiv)
            days = self._day(mk["coin"], now)
            m = self._meta(sym, mk, now, days, 2)
            return {"timestamp": [int(r["t"]) // 1000 for r in rows], "symbol": sym, "start": int(start),
                    "end": int(start) + 86340, "dataGranularity": IV_S[hiv],
                    "previousClose": m["previousClose"], "chartPreviousClose": m["previousClose"],
                    "close": [_f(r["c"]) for r in rows]}
        return {r["symbol"]: r for r in self._each(syms, row)}


# ---- the /api hook (server/api.py App.handle calls this first) ----

def _split(raw):
    return [p.strip() for p in (raw or "").split(",") if p.strip()]


def handle(app, route, qs, yahoo):
    """-> (status, body, headers) when this request involves a perp, else None (Yahoo as before).
    `yahoo(qs)` answers a query string the usual way (for the Yahoo part of a mixed list)."""
    import urllib.parse
    if route not in ("chart", "quote", "spark", "search"):
        return None
    try:
        pairs = urllib.parse.parse_qsl(qs or "", keep_blank_values=True, max_num_fields=32)
    except ValueError:
        return None
    q = dict(pairs)
    now = app.clock()
    hl = app.hl
    try:
        if route == "chart":
            sym = q.get("symbol", "").strip()
            if not is_perp(sym):
                return None
            iv, rng = q.get("interval", ""), q.get("range")
            p1 = int(q["period1"]) if "period1" in q else None
            p2 = int(q["period2"]) if "period2" in q else None
            if rng is None and (p1 is None or p2 is None or p1 >= p2):
                return 400, error_body("bad_request", "range, or period1 and period2, is required"), {}
            s = hl.chart(sym, iv, rng, p1, p2, now)
            return s.status, s.body, {"X-CD-Cache": s.cache, "X-CD-Age": str(int(s.age))}
        if route == "search":
            text = q.get("q", "")
            try:            # Hyperliquid not answering never stands in the way of Yahoo's search
                rows = hl.search(text, int(q.get("count") or 10)) if re.match(r"^[A-Za-z0-9.]{1,20}$", text.strip() or "-") else []
            except Exception:
                rows = []
            if not rows:
                return None
            st, body, headers = yahoo(qs)
            try:
                d = json.loads(body) if 200 <= st < 300 else {"quotes": []}
            except ValueError:
                d = {"quotes": []}
            # Yahoo failed, or had nothing for a ticker it knows (it does at times): a perp that only starts like the text
            # would be the whole list, and Enter would open it (ko: KORUUSDC.P)
            if not d.get("quotes"):
                t = text.strip().upper()
                own = [r for r in rows if typed_as_perp(t, [r])]
                if not 200 <= st < 300 and not own:
                    return st, body, headers
                rows = own or [r for r in rows if r["symbol"][:-6] == t]
            d["quotes"] = place_perps(text, rows, d.get("quotes") or [])
            d["count"] = len(d["quotes"])
            return 200, json.dumps(d).encode("utf-8"), headers if 200 <= st < 300 else {}
        key = "symbols"
        syms = _split(q.get(key))
        perps = [s for s in syms if is_perp(s)]
        if not perps:
            return None
        rest = [s for s in syms if not is_perp(s)]
        try:
            mine = hl.quote_rows(perps, now) if route == "quote" else \
                hl.spark_rows(perps, q.get("range", "1d"), q.get("interval", "5m"), now)
        except (UpstreamError, ValueError, KeyError, TypeError):
            if not rest:
                raise
            mine = [] if route == "quote" else {}      # Hyperliquid is down: the list's Yahoo symbols are answered all the same
        # perps alone: how old the oldest row is (older than TTL_LIVE and a second of rounding: its last good answer)
        age = max((now - r["regularMarketTime"] for r in mine), default=0) if route == "quote" else 0
        st, body, headers = 200, None, {"X-CD-Cache": "stale" if age > TTL_LIVE + 1 else "miss", "X-CD-Age": str(int(age))}
        theirs = None
        if rest:
            q2 = urllib.parse.urlencode([(k, ",".join(rest) if k == key else v) for k, v in pairs])
            st, body, headers = yahoo(q2)
            if 200 <= st < 300:
                theirs = json.loads(body)
            elif is_failure(st) or not mine:
                return st, body, headers      # Yahoo is down: the feed health must see it (or no symbol has data)
        if route == "quote":
            res = (theirs or {}).get("quoteResponse", {}).get("result") or []
            d = {"quoteResponse": {"result": res + mine, "error": None}}
        else:
            d = dict(theirs or {})
            d.update(mine)
        return 200, json.dumps(d).encode("utf-8"), headers
    except UpstreamError as e:
        return e.status, error_body(e.code, str(e) or None), {}
    except (ValueError, KeyError, TypeError) as e:
        return 502, error_body("upstream_error", f"Hyperliquid: {e}"[:200]), {}
