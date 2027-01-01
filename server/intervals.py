# Local addition: bar sizes Yahoo does not serve, built from the ones it does (3m from 1m; 2h, 4h and 12h from 60m).
#
# Bars are counted from the start of their trading period (the answer's own tradingPeriods), as TradingView counts them:
# a US stock's 4h bars open at 09:30 and 13:30, its 2h bars at 09:30, 11:30, 13:30 and 15:30; with extended hours each
# part of the day (pre-market, regular, after hours) starts its own count; a coin's bars count from 00:00 UTC; those of
# the American exchanges' futures from 18:00 New York, where their day starts (no bar spans the break at 17:00).
# Yahoo's live row (the last trade, stamped with its second) joins the bar it falls in.
import bisect
import calendar
import json
import time

from .cache import Served

DERIVED = {"3m": ("1m", 180), "2h": ("60m", 7200), "4h": ("60m", 14400), "12h": ("60m", 43200)}


def _periods(meta):
    """[(start, end), ...] ascending, of every trading period the answer names, the current day's own included (Yahoo's
    list lacked the after hours of the day going on: 2026-12-31). A future of the American exchanges: its sessions from
    18:00 New York, where Yahoo names calendar days."""
    if meta.get("instrumentType") == "FUTURE" and str(meta.get("exchangeTimezoneName") or "").startswith("America/"):
        return None
    tp = meta.get("tradingPeriods")
    groups = list(tp.values()) if isinstance(tp, dict) else [tp]
    cur = meta.get("currentTradingPeriod")
    if isinstance(tp, dict) and isinstance(cur, dict):
        groups.append([p for p in cur.values() if isinstance(p, dict)])
    out = set()
    for g in groups:
        for day in g or []:
            for p in (day if isinstance(day, list) else [day]):
                if isinstance(p, dict) and p.get("start") is not None and p.get("end") is not None and p["end"] > p["start"]:
                    out.add((int(p["start"]), int(p["end"])))
    return sorted(out)


FUTURES_OPEN = 18 * 3600                    # New York (js/time.js FUTURES_OPEN_NY)


def _new_york(t):
    """New York's UTC offset at `t` (the rule since 2007; Python on Windows has no time zone data of its own)."""
    y = time.gmtime(t).tm_year
    sunday = lambda month, n: calendar.timegm((y, month, 1 + (6 - calendar.weekday(y, month, 1)) % 7 + 7 * (n - 1), 0, 0, 0))    # noqa: E731
    return -14400 if sunday(3, 2) + 7 * 3600 <= t < sunday(11, 1) + 6 * 3600 else -18000


def _futures_slots(ts, step):
    """Counted from each session's start at 18:00 New York."""
    out = []
    for t in ts:
        loc = t + _new_york(t)
        start = (loc - FUTURES_OPEN) // 86400 * 86400 + FUTURES_OPEN
        at = start + (loc - start) // step * step
        out.append(at - _new_york(at + 18000))
    return out


def slots(ts, step, periods):
    """The start of the `step`-second bar each row time falls in."""
    if periods is None:
        return _futures_slots(ts, step)
    starts = [p[0] for p in periods]
    out, anchor, prev = [], None, None
    for t in ts:
        i = bisect.bisect_right(starts, t) - 1
        if i >= 0 and t <= periods[i][1]:
            s, e = periods[i]
            anchor = s
            at = s + (min(t, e - 1) - s) // step * step      # the closing print belongs to the last bar
        elif periods and anchor is not None and prev is not None and t - prev <= 3600:
            at = anchor + (t - anchor) // step * step        # a row just past a period's end
        else:
            anchor = at = t // step * step if step < 3600 or not periods else t
        out.append(at)
        prev = t
    return out


def aggregate(result, interval, lo=None, hi=None):
    """Yahoo's chart result with its rows joined into `interval` bars; only bars starting in [lo, hi) are kept."""
    step = DERIVED[interval][1]
    meta = dict(result.get("meta") or {}, dataGranularity=interval)
    ts = result.get("timestamp") or []
    q = ((result.get("indicators") or {}).get("quote") or [{}])[0] or {}
    # a column shorter than the times: its missing rows are empty ones
    cols = [col + [None] * (len(ts) - len(col)) for col in (list(q.get(k) or []) for k in ("open", "high", "low", "close", "volume"))]
    bars = []
    for i, at in enumerate(slots(ts, step, _periods(meta))):
        if not bars or bars[-1][0] != at:
            bars.append([at, None, None, None, None, None])
        b = bars[-1]
        o, h, l, c, v = (col[i] for col in cols)
        if v is not None:
            b[5] = (b[5] or 0) + v
        if None in (o, h, l, c):
            continue
        b[1] = o if b[1] is None else b[1]
        b[2] = h if b[2] is None else max(b[2], h)
        b[3] = l if b[3] is None else min(b[3], l)
        b[4] = c
    bars = [b for b in bars if (lo is None or b[0] >= lo) and (hi is None or b[0] < hi)]
    quote = {k: [b[n] for b in bars] for n, k in enumerate(("open", "high", "low", "close", "volume"), 1)}
    return dict(result, meta=meta, timestamp=[b[0] for b in bars], indicators={"quote": [quote]})


def combine(interval, lo=None, hi=None):
    """The server/api.py Multi.combine of a derived interval: the one base answer, joined."""
    def run(parts):
        s = parts[0]
        if not 200 <= s.status < 300:
            return s
        d = json.loads(s.body)
        res = (d.get("chart") or {}).get("result") or []
        if not res:
            return s
        d["chart"]["result"] = [aggregate(res[0], interval, lo, hi)]
        return Served(s.status, json.dumps(d).encode("utf-8"), s.cache, s.age)
    return run
